const sql = require('mssql');
const { STATUS_ANULADO } = require('./documento-status');
const { deduplicateInvSaldo, countDuplicateInvSaldo } = require('./invsaldo');
const { TIPODOC_ENTREGA_PARCIAL, ensureDocumentosEntregadoColumn } = require('./documentos-entregado');
const { ensureInventarioFisicoColumns } = require('./inventario');

/**
 * Movimientos desde DOCPRODUCTOS (documento no anulado).
 * SALDO/EXISTENCIA = SUM(TOTALUNIDADES × TIPOM)
 * FISICO = SUM(ENTREGADOS_TOTALUNIDADES × TIPOM)
 *
 * Rendimiento (perf/recalculo-inventario):
 * - Los movimientos se agregan UNA sola vez por ejecución en #SaldoCalc (indexada por CODPROD)
 *   y el registro principal de INVSALDO (RN = 1) en #PrimaryInv. Antes el CTE se re-evaluaba
 *   en cada subconsulta / UPDATE (≈13 pasadas sobre DOCPRODUCTOS ⋈ DOCUMENTOS) y los NOT EXISTS
 *   contra el CTE generaban planes de nested loops con estimación de 1 fila.
 * - El backfill ENTREGADOS_* va por lotes cortos FUERA de la transacción principal.
 * - La transacción solo cubre agregación + dedupe + escrituras sobre INVSALDO/PRODUCTOS.
 * Las reglas de negocio (filtros, RN = 1, puesta en cero solo si SALDO/FISICO ≠ 0) no cambian.
 */
const SQL_TIPODOCS_ENTREGA = TIPODOC_ENTREGA_PARCIAL.map((t) => `'${t}'`).join(', ');

/** Timeout por request SQL del recálculo/preview (ms). Variable opcional INV_RECALC_TIMEOUT_MS. */
const RECALC_REQUEST_TIMEOUT_MS = (() => {
  const n = parseInt(process.env.INV_RECALC_TIMEOUT_MS, 10);
  return Number.isFinite(n) && n > 0 ? n : 900_000;
})();

/** Filas por lote del backfill ENTREGADOS_* (lotes cortos = bloqueos cortos). */
const BACKFILL_BATCH_SIZE = 10_000;
/** Pausa entre lotes del backfill para dejar pasar ventas/otras transacciones (ms). */
const BACKFILL_PAUSA_MS = 50;
/** Línea anómala: |TOTALUNIDADES| mayor o igual a este valor. */
const UMBRAL_LINEA_ANOMALA = 100_000;
/** Máximo de líneas anómalas a listar en el resumen. */
const MAX_LINEAS_ANOMALAS = 20;

/** Filtro de líneas válidas (idéntico al CTE LineMov original). */
const LINE_MOV_FROM_WHERE = `
    FROM dbo.DOCPRODUCTOS l
    INNER JOIN dbo.DOCUMENTOS d
      ON d.EMPNIT = l.EMPNIT
      AND d.CODDOC = l.CODDOC
      AND d.CORRELATIVO = l.CORRELATIVO
    WHERE l.EMPNIT = @EMPNIT
      AND ISNULL(d.STATUS, '') <> @STATUS_ANULADO
      AND ISNULL(l.TIPOPROD, 'P') <> 'S'
      AND ISNULL(l.TIPOM, 0) <> 0
      AND (
        ISNULL(l.TOTALUNIDADES, 0) <> 0
        OR ISNULL(l.ENTREGADOS_TOTALUNIDADES, 0) <> 0
      )`;

/**
 * IMPORTANTE (mssql/tedious): `request.query()` SIEMPRE se ejecuta con sp_executesql, y una #temp creada
 * dentro de sp_executesql se destruye al terminar ese request. Por eso las #temp se CREAN con
 * `request.batch()` (batch plano, sin parámetros) y las consultas con parámetros solo las LLENAN
 * (INSERT … SELECT) o las leen; una tabla creada en el ámbito externo sí es visible dentro de sp_executesql.
 * Toda la secuencia debe correr en la MISMA conexión: se usa `new sql.Transaction(pool)`.
 *
 * Crea (vacías, con los tipos/collation reales de las tablas de origen) #SaldoCalc y #PrimaryInv.
 * SELECT TOP (0) … INTO copia tipos y collation; `ID + 0` evita heredar la propiedad IDENTITY.
 */
const SQL_CREATE_TEMPS = `
  IF OBJECT_ID('tempdb..#SaldoCalc') IS NOT NULL DROP TABLE #SaldoCalc;
  IF OBJECT_ID('tempdb..#PrimaryInv') IS NOT NULL DROP TABLE #PrimaryInv;

  SELECT TOP (0)
    LTRIM(RTRIM(CODPROD)) AS CODPROD,
    CAST(0 AS FLOAT) AS SALDO,
    CAST(0 AS FLOAT) AS FISICO,
    CAST(0 AS FLOAT) AS TOTAL_ENTRADAS,
    CAST(0 AS FLOAT) AS TOTAL_SALIDAS,
    CAST(0 AS INT) AS LINEAS,
    CAST(0 AS INT) AS ANOMALAS
  INTO #SaldoCalc
  FROM dbo.DOCPRODUCTOS;

  CREATE CLUSTERED INDEX IX_SaldoCalc_CODPROD ON #SaldoCalc (CODPROD);

  SELECT TOP (0) ID + 0 AS ID, LTRIM(RTRIM(CODPROD)) AS CODPROD
  INTO #PrimaryInv
  FROM dbo.INVSALDO;

  CREATE CLUSTERED INDEX IX_PrimaryInv_CODPROD ON #PrimaryInv (CODPROD);
  CREATE NONCLUSTERED INDEX IX_PrimaryInv_ID ON #PrimaryInv (ID);
`;

/**
 * Llena #SaldoCalc: una fila por CODPROD (trim) con los mismos agregados que el CTE SaldoCalc
 * original, más ANOMALAS (conteo de líneas con |TOTALUNIDADES| >= umbral).
 * Una sola pasada; OPTION evita joins por nested loops sobre millones de filas.
 * Requiere que #SaldoCalc ya exista (SQL_CREATE_TEMPS) y @EMPNIT/@STATUS_ANULADO/@UMBRAL_ANOMALO.
 */
const SQL_FILL_SALDO_CALC = `
  INSERT INTO #SaldoCalc (CODPROD, SALDO, FISICO, TOTAL_ENTRADAS, TOTAL_SALIDAS, LINEAS, ANOMALAS)
  SELECT
    LTRIM(RTRIM(l.CODPROD)) AS CODPROD,
    SUM(m.DELTA) AS SALDO,
    SUM(m.DELTA_FISICO) AS FISICO,
    SUM(CASE WHEN m.DELTA > 0 THEN m.DELTA ELSE 0 END) AS TOTAL_ENTRADAS,
    SUM(CASE WHEN m.DELTA < 0 THEN ABS(m.DELTA) ELSE 0 END) AS TOTAL_SALIDAS,
    COUNT(*) AS LINEAS,
    SUM(CASE WHEN ABS(CAST(ISNULL(l.TOTALUNIDADES, 0) AS FLOAT)) >= @UMBRAL_ANOMALO THEN 1 ELSE 0 END) AS ANOMALAS
  ${LINE_MOV_FROM_WHERE.replace(
    'WHERE l.EMPNIT = @EMPNIT',
    `CROSS APPLY (
      SELECT
        CAST(ISNULL(l.TOTALUNIDADES, 0) AS FLOAT) * CAST(ISNULL(l.TIPOM, 0) AS FLOAT) AS DELTA,
        CAST(ISNULL(l.ENTREGADOS_TOTALUNIDADES, 0) AS FLOAT) * CAST(ISNULL(l.TIPOM, 0) AS FLOAT) AS DELTA_FISICO
    ) m
    WHERE l.EMPNIT = @EMPNIT`,
  )}
  GROUP BY LTRIM(RTRIM(l.CODPROD))
  OPTION (HASH JOIN, MERGE JOIN);
`;

/** Llena #PrimaryInv: registro principal (RN = 1 por ID) de INVSALDO por CODPROD (trim). Requiere @EMPNIT. */
const SQL_FILL_PRIMARY_INV = `
  INSERT INTO #PrimaryInv (ID, CODPROD)
  SELECT x.ID, x.CODPROD
  FROM (
    SELECT
      i.ID,
      LTRIM(RTRIM(i.CODPROD)) AS CODPROD,
      ROW_NUMBER() OVER (
        PARTITION BY LTRIM(RTRIM(i.CODPROD))
        ORDER BY i.ID
      ) AS RN
    FROM dbo.INVSALDO i
    WHERE i.EMPNIT = @EMPNIT
  ) x
  WHERE x.RN = 1;
`;

/** Resumen a partir de #SaldoCalc / #PrimaryInv (mismas métricas que el preview original). */
const SQL_RESUMEN = `
  SELECT
    (SELECT ISNULL(SUM(CAST(LINEAS AS BIGINT)), 0) FROM #SaldoCalc) AS lineas,
    (SELECT COUNT(*) FROM #SaldoCalc) AS productos,
    (SELECT ISNULL(SUM(TOTAL_ENTRADAS), 0) FROM #SaldoCalc) AS totalEntradas,
    (SELECT ISNULL(SUM(TOTAL_SALIDAS), 0) FROM #SaldoCalc) AS totalSalidas,
    (SELECT ISNULL(SUM(SALDO), 0) FROM #SaldoCalc) AS saldoNeto,
    (SELECT ISNULL(SUM(FISICO), 0) FROM #SaldoCalc) AS fisicoNeto,
    (
      SELECT COUNT(*)
      FROM #SaldoCalc sc
      INNER JOIN #PrimaryInv pi ON pi.CODPROD = sc.CODPROD
      INNER JOIN dbo.INVSALDO i ON i.ID = pi.ID
      WHERE ABS(ISNULL(i.SALDO, 0) - ISNULL(sc.SALDO, 0)) > 0.0005
         OR ABS(ISNULL(i.FISICO, ISNULL(i.SALDO, 0)) - ISNULL(sc.FISICO, 0)) > 0.0005
    ) AS discrepancias,
    (
      SELECT COUNT(*)
      FROM #PrimaryInv pi
      INNER JOIN dbo.INVSALDO i ON i.ID = pi.ID
      LEFT JOIN #SaldoCalc sc ON sc.CODPROD = pi.CODPROD
      WHERE sc.CODPROD IS NULL
        AND (ISNULL(i.SALDO, 0) <> 0 OR ISNULL(i.FISICO, 0) <> 0)
    ) AS invsaldoSinMovimiento,
    (
      SELECT COUNT(*)
      FROM #SaldoCalc sc
      LEFT JOIN #PrimaryInv pi ON pi.CODPROD = sc.CODPROD
      WHERE pi.ID IS NULL
    ) AS productosSinInvSaldo,
    (SELECT ISNULL(SUM(CAST(ANOMALAS AS BIGINT)), 0) FROM #SaldoCalc) AS lineasAnomalas;
`;

/** Detalle de líneas anómalas (solo si existen; una pasada extra acotada). */
const SQL_LINEAS_ANOMALAS = `
  IF EXISTS (SELECT 1 FROM #SaldoCalc WHERE ANOMALAS > 0)
  BEGIN
    SELECT TOP (${MAX_LINEAS_ANOMALAS})
      LTRIM(RTRIM(l.CODPROD)) AS codprod,
      LTRIM(RTRIM(l.CODDOC)) AS coddoc,
      l.CORRELATIVO AS correlativo,
      CAST(ISNULL(l.TOTALUNIDADES, 0) AS FLOAT) AS totalUnidades
    ${LINE_MOV_FROM_WHERE}
      AND ABS(CAST(ISNULL(l.TOTALUNIDADES, 0) AS FLOAT)) >= @UMBRAL_ANOMALO
    ORDER BY ABS(CAST(ISNULL(l.TOTALUNIDADES, 0) AS FLOAT)) DESC
    OPTION (HASH JOIN, MERGE JOIN);
  END
  ELSE
    SELECT TOP (0) CAST(NULL AS VARCHAR(50)) AS codprod;
`;

const SQL_DROP_TEMPS = `
  IF OBJECT_ID('tempdb..#SaldoCalc') IS NOT NULL DROP TABLE #SaldoCalc;
  IF OBJECT_ID('tempdb..#PrimaryInv') IS NOT NULL DROP TABLE #PrimaryInv;
`;

const SQL_RESET_PRIMARY_INV = `TRUNCATE TABLE #PrimaryInv;`;

function newRequest(db, timeoutMs = RECALC_REQUEST_TIMEOUT_MS) {
  const request = db.request();
  request.timeout = timeoutMs;
  return request;
}

function bindRecalcParams(request, empnit) {
  request.input('EMPNIT', sql.VarChar, empnit);
  request.input('STATUS_ANULADO', sql.VarChar, STATUS_ANULADO);
  request.input('UMBRAL_ANOMALO', sql.Float, UMBRAL_LINEA_ANOMALA);
}

/** Crea las #temp vacías (batch plano, misma conexión que `db`). */
async function crearTemporales(db) {
  await newRequest(db).batch(SQL_CREATE_TEMPS);
}

async function llenarSaldoCalc(db, empnit) {
  const req = newRequest(db);
  bindRecalcParams(req, empnit);
  await req.query(SQL_FILL_SALDO_CALC);
}

async function llenarPrimaryInv(db, empnit, { reiniciar = false } = {}) {
  if (reiniciar) await newRequest(db).batch(SQL_RESET_PRIMARY_INV);
  const req = newRequest(db);
  req.input('EMPNIT', sql.VarChar, empnit);
  await req.query(SQL_FILL_PRIMARY_INV);
}

async function soltarTemporales(db) {
  await newRequest(db).batch(SQL_DROP_TEMPS);
}

function mapResumenRow(empnitTrim, row, extras) {
  return {
    empnit: empnitTrim,
    lineas: Number(row.lineas ?? 0),
    productos: row.productos ?? 0,
    totalEntradas: row.totalEntradas ?? 0,
    totalSalidas: row.totalSalidas ?? 0,
    saldoNeto: row.saldoNeto ?? 0,
    fisicoNeto: row.fisicoNeto ?? 0,
    discrepancias: row.discrepancias ?? 0,
    invsaldoSinMovimiento: row.invsaldoSinMovimiento ?? 0,
    registrosDuplicados: extras.duplicados,
    productosSinInvSaldo: row.productosSinInvSaldo ?? 0,
    tipomNulos: extras.tipomNulos,
    lineasAnomalas: Number(row.lineasAnomalas ?? 0),
    umbralAnomalo: UMBRAL_LINEA_ANOMALA,
    anomalias: extras.anomalias || [],
  };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const SQL_BACKFILL_NO_ENTREGA = `
  UPDATE TOP (@BATCH) l
  SET
    l.ENTREGADOS_TOTALUNIDADES = ISNULL(l.TOTALUNIDADES, 0),
    l.ENTREGADOS_TOTALCOSTO = ISNULL(l.TOTALCOSTO, 0),
    l.ENTREGADOS_TOTALPRECIO = ISNULL(l.TOTALPRECIO, 0)
  FROM dbo.DOCPRODUCTOS l
  INNER JOIN dbo.TIPODOCUMENTOS t
    ON t.EMPNIT = l.EMPNIT AND t.CODDOC = l.CODDOC
  WHERE l.EMPNIT = @EMPNIT
    AND UPPER(LTRIM(RTRIM(ISNULL(t.TIPODOC, l.CODDOC)))) NOT IN (${SQL_TIPODOCS_ENTREGA})
    AND (
      ISNULL(l.ENTREGADOS_TOTALUNIDADES, 0) <> ISNULL(l.TOTALUNIDADES, 0)
      OR ISNULL(l.ENTREGADOS_TOTALCOSTO, 0) <> ISNULL(l.TOTALCOSTO, 0)
      OR ISNULL(l.ENTREGADOS_TOTALPRECIO, 0) <> ISNULL(l.TOTALPRECIO, 0)
    )
`;

const SQL_BACKFILL_ENTREGADOS_COMPLETOS = `
  UPDATE TOP (@BATCH) l
  SET
    l.ENTREGADOS_TOTALUNIDADES = ISNULL(l.TOTALUNIDADES, 0),
    l.ENTREGADOS_TOTALCOSTO = ISNULL(l.TOTALCOSTO, 0),
    l.ENTREGADOS_TOTALPRECIO = ISNULL(l.TOTALPRECIO, 0)
  FROM dbo.DOCPRODUCTOS l
  INNER JOIN dbo.DOCUMENTOS d
    ON d.EMPNIT = l.EMPNIT AND d.CODDOC = l.CODDOC AND d.CORRELATIVO = l.CORRELATIVO
  INNER JOIN dbo.TIPODOCUMENTOS t
    ON t.EMPNIT = l.EMPNIT AND t.CODDOC = l.CODDOC
  WHERE l.EMPNIT = @EMPNIT
    AND UPPER(LTRIM(RTRIM(ISNULL(t.TIPODOC, l.CODDOC)))) IN (${SQL_TIPODOCS_ENTREGA})
    AND ISNULL(TRY_CAST(d.ENTREGADO AS INT), 0) = 1
    AND (
      ISNULL(l.ENTREGADOS_TOTALUNIDADES, 0) <> ISNULL(l.TOTALUNIDADES, 0)
      OR ISNULL(l.ENTREGADOS_TOTALCOSTO, 0) <> ISNULL(l.TOTALCOSTO, 0)
      OR ISNULL(l.ENTREGADOS_TOTALPRECIO, 0) <> ISNULL(l.TOTALPRECIO, 0)
    )
`;

async function runBackfillLoop(db, empnit, sqlText, opts, onBatch) {
  const batchSize = Math.max(500, Number(opts.batchSize) || BACKFILL_BATCH_SIZE);
  const pausaMs = opts.pausaMs ?? BACKFILL_PAUSA_MS;
  let total = 0;
  for (;;) {
    const request = newRequest(db);
    request.input('EMPNIT', sql.VarChar, empnit);
    request.input('BATCH', sql.Int, batchSize);
    const result = await request.query(sqlText);
    const n = result.rowsAffected?.[0] ?? 0;
    total += n;
    if (onBatch) onBatch(total);
    if (n < batchSize) break;
    if (pausaMs > 0) await sleep(pausaMs);
  }
  return total;
}

/**
 * Alinea ENTREGADOS_* antes del recalc de físico (por lotes, cada lote con su propio autocommit):
 * - tipodocs sin entrega parcial → ENTREGADOS = TOTAL*
 * - tipodocs con entrega y DOCUMENTOS.ENTREGADO = 1 → ENTREGADOS = TOTAL*
 * Idempotente: si ya se aplicó el update query de una sola vez, ambos bucles terminan en 0 filas.
 * @param {import('mssql').ConnectionPool|import('mssql').Transaction} db
 */
async function backfillEntregadosParaFisico(db, empnit, opts = {}) {
  await ensureDocumentosEntregadoColumn(db);
  const onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : null;
  let noEntrega = 0;
  let entregadosCompletos = 0;
  noEntrega = await runBackfillLoop(db, empnit, SQL_BACKFILL_NO_ENTREGA, opts, (n) => {
    noEntrega = n;
    if (onProgress) onProgress({ noEntrega, entregadosCompletos });
  });
  entregadosCompletos = await runBackfillLoop(db, empnit, SQL_BACKFILL_ENTREGADOS_COMPLETOS, opts, (n) => {
    entregadosCompletos = n;
    if (onProgress) onProgress({ noEntrega, entregadosCompletos });
  });
  return { noEntrega, entregadosCompletos };
}

/**
 * Resumen previo a la actualización global de inventario.
 * Un solo batch: agrega movimientos una vez (#SaldoCalc) y calcula todas las métricas.
 * @param {import('mssql').ConnectionPool} pool
 */
async function previewRecalcInventario(pool, empnit) {
  const empnitTrim = String(empnit || '').trim();
  if (!empnitTrim) throw new Error('EMPNIT requerido');

  await ensureInventarioFisicoColumns(pool);
  const duplicados = await countDuplicateInvSaldo(pool, empnitTrim);

  const tipomNulos = await countTipomNulos(pool, empnitTrim);

  // Una transacción = una conexión dedicada: las #temp creadas por batch viven hasta el rollback.
  const transaction = new sql.Transaction(pool);
  await transaction.begin();
  try {
    await crearTemporales(transaction);
    await llenarSaldoCalc(transaction, empnitTrim);
    await llenarPrimaryInv(transaction, empnitTrim);

    const resReq = newRequest(transaction);
    const resultado = await resReq.query(SQL_RESUMEN);
    const row = resultado.recordset?.[0] || {};

    const anomReq = newRequest(transaction);
    bindRecalcParams(anomReq, empnitTrim);
    const anom = await anomReq.query(SQL_LINEAS_ANOMALAS);

    return mapResumenRow(empnitTrim, row, {
      duplicados,
      tipomNulos,
      anomalias: anom.recordset || [],
    });
  } finally {
    // Solo lectura (aparte de tempdb): rollback descarta las #temp.
    try {
      await transaction.rollback();
    } catch {
      /* ya cerrada */
    }
  }
}

/** Timeout por lote (ms) en corrección masiva de TIPOM. */
const CORREGIR_TIPOM_REQUEST_TIMEOUT_MS = 3_600_000;
const CORREGIR_TIPOM_BATCH_SIZE = 50_000;

async function countTipomNulos(pool, empnit) {
  const empnitTrim = String(empnit || '').trim();
  const request = pool.request();
  request.timeout = 300_000;
  request.input('EMPNIT', sql.VarChar, empnitTrim);
  const result = await request.query(`
    SELECT COUNT(*) AS cnt
    FROM dbo.DOCPRODUCTOS
    WHERE EMPNIT = @EMPNIT AND TIPOM IS NULL
  `);
  return Number(result.recordset[0]?.cnt) || 0;
}

/**
 * Rellena DOCPRODUCTOS.TIPOM NULL con TIPODOCUMENTOS.TIPOM actual (por lotes).
 */
async function corregirTipomNulos(pool, empnit, opts = {}) {
  const empnitTrim = String(empnit || '').trim();
  if (!empnitTrim) throw new Error('EMPNIT requerido');

  const batchSize = Math.max(1000, Number(opts.batchSize) || CORREGIR_TIPOM_BATCH_SIZE);
  const requestTimeout = Number(opts.requestTimeout) || CORREGIR_TIPOM_REQUEST_TIMEOUT_MS;
  let actualizados = 0;

  for (;;) {
    const request = pool.request();
    request.timeout = requestTimeout;
    request.input('EMPNIT', sql.VarChar, empnitTrim);
    request.input('BATCH', sql.Int, batchSize);
    const result = await request.query(`
      UPDATE TOP (@BATCH) l
      SET l.TIPOM = ISNULL(t.TIPOM, 0)
      FROM dbo.DOCPRODUCTOS l
      INNER JOIN dbo.TIPODOCUMENTOS t
        ON t.EMPNIT = l.EMPNIT AND t.CODDOC = l.CODDOC
      WHERE l.EMPNIT = @EMPNIT
        AND l.TIPOM IS NULL
    `);
    const n = result.rowsAffected?.[0] ?? 0;
    actualizados += n;
    if (n < batchSize) break;
  }

  const tipomNulosRestantes = await countTipomNulos(pool, empnitTrim);
  return {
    ok: true,
    actualizados,
    tipomNulosRestantes,
    resumen: { tipomNulos: tipomNulosRestantes },
  };
}

/**
 * Recalcula INVSALDO (SALDO + FISICO) y PRODUCTOS.EXISTENCIA + PRODUCTOS.FISICO.
 * Fases: backfill ENTREGADOS_* por lotes (fuera de transacción) → transacción corta
 * (agregación única, dedupe, UPDATE INVSALDO, ceros, UPDATE PRODUCTOS, ceros, resumen) → commit.
 * @param {import('mssql').ConnectionPool} pool
 * @param {string} empnit
 * @param {{ onProgress?: (fase: string, datos?: object) => void, batchSize?: number }} [opts]
 */
async function ejecutarRecalcInventario(pool, empnit, opts = {}) {
  const empnitTrim = String(empnit || '').trim();
  if (!empnitTrim) throw new Error('EMPNIT requerido');
  const progress = typeof opts.onProgress === 'function' ? opts.onProgress : () => {};
  const t0 = Date.now();
  const tiempos = {};

  progress('preparando');
  await ensureInventarioFisicoColumns(pool);

  progress('backfill', { noEntrega: 0, entregadosCompletos: 0 });
  let tFase = Date.now();
  const backfill = await backfillEntregadosParaFisico(pool, empnitTrim, {
    batchSize: opts.batchSize,
    onProgress: (datos) => progress('backfill', datos),
  });
  tiempos.backfillMs = Date.now() - tFase;

  const transaction = new sql.Transaction(pool);
  await transaction.begin();
  try {
    // Una transacción = una conexión dedicada: las #temp (creadas por batch) viven en ella.
    progress('calculando');
    tFase = Date.now();
    await crearTemporales(transaction);
    await llenarSaldoCalc(transaction, empnitTrim);
    tiempos.calculoMs = Date.now() - tFase;

    progress('escribiendo');
    tFase = Date.now();
    const dedupe = await deduplicateInvSaldo(transaction, empnitTrim);
    await llenarPrimaryInv(transaction, empnitTrim);

    const updReq = newRequest(transaction);
    updReq.input('EMPNIT', sql.VarChar, empnitTrim);
    const upd = await updReq.query(`
      UPDATE i
      SET i.SALDO = sc.SALDO,
          i.FISICO = sc.FISICO
      FROM dbo.INVSALDO i
      INNER JOIN #PrimaryInv pi ON pi.ID = i.ID
      INNER JOIN #SaldoCalc sc ON sc.CODPROD = pi.CODPROD
      WHERE i.EMPNIT = @EMPNIT
    `);

    const zeroReq = newRequest(transaction);
    zeroReq.input('EMPNIT', sql.VarChar, empnitTrim);
    const zero = await zeroReq.query(`
      UPDATE i
      SET i.SALDO = 0,
          i.FISICO = 0
      FROM dbo.INVSALDO i
      INNER JOIN #PrimaryInv pi ON pi.ID = i.ID
      LEFT JOIN #SaldoCalc sc ON sc.CODPROD = pi.CODPROD
      WHERE i.EMPNIT = @EMPNIT
        AND sc.CODPROD IS NULL
        AND (ISNULL(i.SALDO, 0) <> 0 OR ISNULL(i.FISICO, 0) <> 0)
    `);

    const dupAfter = await deduplicateInvSaldo(transaction, empnitTrim);
    if ((dupAfter.eliminados ?? 0) > 0) {
      // Igual que la lógica original: PRODUCTOS usa el registro principal vigente tras el segundo dedupe.
      await llenarPrimaryInv(transaction, empnitTrim, { reiniciar: true });
    }

    const prodReq = newRequest(transaction);
    prodReq.input('EMPNIT', sql.VarChar, empnitTrim);
    const prod = await prodReq.query(`
      UPDATE p
      SET p.EXISTENCIA = ISNULL(sc.SALDO, 0),
          p.FISICO = ISNULL(sc.FISICO, 0)
      FROM dbo.PRODUCTOS p
      INNER JOIN #PrimaryInv pi ON pi.CODPROD = LTRIM(RTRIM(p.CODPROD))
      LEFT JOIN #SaldoCalc sc ON sc.CODPROD = LTRIM(RTRIM(p.CODPROD))
      WHERE p.EMPNIT = @EMPNIT
        AND ISNULL(p.TIPOPROD, 'P') <> 'S'
    `);

    const prodZeroReq = newRequest(transaction);
    prodZeroReq.input('EMPNIT', sql.VarChar, empnitTrim);
    const prodZero = await prodZeroReq.query(`
      UPDATE p
      SET p.EXISTENCIA = 0,
          p.FISICO = 0
      FROM dbo.PRODUCTOS p
      LEFT JOIN #PrimaryInv pi ON pi.CODPROD = LTRIM(RTRIM(p.CODPROD))
      WHERE p.EMPNIT = @EMPNIT
        AND ISNULL(p.TIPOPROD, 'P') <> 'S'
        AND (ISNULL(p.EXISTENCIA, 0) <> 0 OR ISNULL(p.FISICO, 0) <> 0)
        AND pi.ID IS NULL
    `);
    tiempos.escrituraMs = Date.now() - tFase;

    // Resumen post-escritura desde las mismas #temp (reemplaza el preview completo que corría tras el commit).
    progress('resumen');
    const resReq = newRequest(transaction);
    const res = await resReq.query(SQL_RESUMEN);
    const resumenRow = res.recordset?.[0] || {};
    await soltarTemporales(transaction);

    await transaction.commit();

    let duplicados = 0;
    let tipomNulos = 0;
    try {
      duplicados = await countDuplicateInvSaldo(pool, empnitTrim);
      tipomNulos = await countTipomNulos(pool, empnitTrim);
    } catch (e) {
      // El recálculo ya se confirmó; un fallo aquí solo afecta el resumen informativo.
      console.warn('[inventario-recalc] resumen post-commit:', e.message);
    }
    tiempos.totalMs = Date.now() - t0;

    const resumen = mapResumenRow(empnitTrim, resumenRow, { duplicados, tipomNulos, anomalias: [] });
    return {
      ok: true,
      entregadosAlineados: backfill,
      duplicadosEliminados: (dedupe.eliminados ?? 0) + (dupAfter.eliminados ?? 0),
      bodegasNormalizadas: (dedupe.bodegasNormalizadas ?? 0) + (dupAfter.bodegasNormalizadas ?? 0),
      actualizados: upd.rowsAffected[0] ?? 0,
      puestosEnCero: zero.rowsAffected[0] ?? 0,
      productosActualizados: prod.rowsAffected[0] ?? 0,
      productosEnCero: prodZero.rowsAffected[0] ?? 0,
      tiempos,
      resumen,
    };
  } catch (err) {
    try {
      await transaction.rollback();
    } catch {
      /* la transacción pudo abortarse ya en SQL Server */
    }
    throw err;
  }
}

module.exports = {
  previewRecalcInventario,
  ejecutarRecalcInventario,
  corregirTipomNulos,
  countTipomNulos,
  CORREGIR_TIPOM_REQUEST_TIMEOUT_MS,
  RECALC_REQUEST_TIMEOUT_MS,
  UMBRAL_LINEA_ANOMALA,
  backfillEntregadosParaFisico,
};
