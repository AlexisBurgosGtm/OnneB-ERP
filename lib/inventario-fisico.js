const sql = require('mssql');
const {
  aplicarDeltaInventarioLinea,
  getTipomDocumento,
  InventarioError,
  revertirMovimientoInventarioDocumento,
} = require('./inventario');
const { fetchProductoPrecioForLinea, pesoFromPreciosRow, calcLinePeso } = require('./producto-precio-linea');
const { lineProductMeta } = require('./doc-producto-linea');
const { coerceInventarioMovLineForSave } = require('./inventario-mov-precio');
const { calcDocproductosBono, bonoFromPrecioRow, bindDocproductosBonoInput } = require('./docproductos-bono');
const { nowParts } = require('./documento-fecha');
const { STATUS_BLOQUEADO, STATUS_ANULADO, SQL_STATUS_EDITABLE } = require('./documento-status');

const TIPODOC = 'INF';
const SCHEMA_SQL = `
IF COL_LENGTH('dbo.DOCPRODUCTOS', 'EXISTENCIA_SISTEMA') IS NULL
BEGIN
  ALTER TABLE dbo.DOCPRODUCTOS ADD EXISTENCIA_SISTEMA FLOAT NULL;
END
IF COL_LENGTH('dbo.DOCUMENTOS', 'CODBODEGA') IS NULL
BEGIN
  ALTER TABLE dbo.DOCUMENTOS ADD CODBODEGA INT NULL;
END
`;

let schemaReady = false;

function roundQty(n) {
  return Math.round(Number(n) * 1000) / 1000;
}

/** Conteo capturado en CODMEDIDA → unidades base (× EQUIVALE). */
function conteoEnUnidades(rawConteo, equivale) {
  const raw = Number(rawConteo) || 0;
  const eq = Number(equivale) || 1;
  return roundQty(raw * eq);
}

function roundMoney(n) {
  return Math.round(Number(n) * 1000) / 1000;
}

async function ensureInventarioFisicoSchema(db) {
  if (schemaReady) return;
  await db.request().query(SCHEMA_SQL);
  schemaReady = true;
}

async function hasColumn(db, table, column) {
  const t = String(table || '').replace(/'/g, "''");
  const c = String(column || '').replace(/'/g, "''");
  const r = await db.request().query(`SELECT COL_LENGTH('${t}', '${c}') AS LEN`);
  return r.recordset[0]?.LEN != null;
}

/**
 * Saldo operativo (bodega 0 = fila genérica primero, como inventario-saldo).
 */
const { isProductoServicio } = require('./existencia-medida');

async function fetchExistenciaProducto(db, empnit, codprod, codbodega = 0) {
  const bodega = Number(codbodega) || 0;
  const tipoRes = await db
    .request()
    .input('EMPNIT', sql.VarChar, empnit)
    .input('CODPROD', sql.VarChar, codprod)
    .query(`
      SELECT TOP 1 TIPOPROD FROM dbo.PRODUCTOS
      WHERE EMPNIT = @EMPNIT AND LTRIM(RTRIM(CODPROD)) = LTRIM(RTRIM(@CODPROD))
    `);
  if (isProductoServicio(tipoRes.recordset?.[0]?.TIPOPROD)) return 0;

  const inv = await db
    .request()
    .input('EMPNIT', sql.VarChar, empnit)
    .input('CODPROD', sql.VarChar, codprod)
    .input('BODEGA', sql.Int, bodega)
    .query(`
      SELECT TOP 1 ISNULL(i.SALDO, 0) AS SALDO
      FROM dbo.INVSALDO i
      WHERE i.EMPNIT = @EMPNIT AND LTRIM(RTRIM(i.CODPROD)) = LTRIM(RTRIM(@CODPROD))
        AND (ISNULL(i.CODBODEGA, 0) = @BODEGA OR @BODEGA = 0)
      ORDER BY CASE WHEN ISNULL(i.CODBODEGA, 0) = @BODEGA THEN 0 ELSE 1 END, i.ID
    `);
  if (inv.recordset.length) return roundQty(inv.recordset[0].SALDO);
  const prod = await db
    .request()
    .input('EMPNIT', sql.VarChar, empnit)
    .input('CODPROD', sql.VarChar, codprod)
    .query(`
      SELECT TOP 1 ISNULL(EXISTENCIA, 0) AS EXISTENCIA
      FROM dbo.PRODUCTOS
      WHERE EMPNIT = @EMPNIT AND LTRIM(RTRIM(CODPROD)) = LTRIM(RTRIM(@CODPROD))
    `);
  return roundQty(prod.recordset[0]?.EXISTENCIA ?? 0);
}

function calcLineTotalsFromAjuste(ajuste, costo, precio) {
  const qty = roundQty(ajuste);
  const cost = Number(costo) || 0;
  const price = Number(precio) || 0;
  const totalUnidades = qty;
  const totalCosto = roundMoney(Math.abs(qty) * cost);
  const totalPrecio = roundMoney(Math.abs(qty) * price);
  return { cantidad: qty, totalUnidades, totalCosto, totalPrecio };
}

/** INF: PRECIO y TOTALPRECIO reflejan costo (sin precio de venta). */
function calcLineTotalsFromAjusteSoloCosto(ajuste, costo) {
  const cost = Number(costo) || 0;
  const { cantidad, totalUnidades, totalCosto } = calcLineTotalsFromAjuste(ajuste, cost, 0);
  return {
    cantidad,
    totalUnidades,
    totalCosto,
    totalPrecio: totalCosto,
    precioUnit: cost,
    costoUnit: cost,
  };
}

/**
 * Agrupa líneas de conteo (mismo producto/medida) para vista previa o finalizar.
 */
function agruparConteos(lines) {
  return agruparLineasDetalle(lines).map((g) => ({
    CODPROD: g.CODPROD,
    DESPROD: g.DESPROD,
    CODMEDIDA: g.CODMEDIDA,
    EQUIVALE: g.EQUIVALE,
    COSTO: g.COSTO,
    PRECIO: g.PRECIO,
    PESO: g.PESO,
    TIPOPROD: g.TIPOPROD,
    TIPOPRECIO: g.TIPOPRECIO,
    EXENTO: g.EXENTO,
    BONO: g.BONO,
    conteoTotal: g.conteoTotal,
    lineas: g.lineas,
  }));
}

/** Una fila por CODPROD; cada captura suma unidades (conteo × EQUIVALE de su medida). */
function agruparLineasDetalle(lines) {
  const map = new Map();
  for (const ln of lines || []) {
    const codprod = String(ln.CODPROD || '').trim();
    const codmedida = String(ln.CODMEDIDA || 'UNIDAD').trim();
    if (!codprod) continue;
    const key = codprod;
    const conteoRaw = roundQty(ln.CANTIDADBONIF ?? ln.CONTEO ?? 0);
    const equivale = Number(ln.EQUIVALE) || 1;
    const conteoUnidades = conteoEnUnidades(conteoRaw, equivale);
    const existenciaSistema =
      ln.EXISTENCIA_SISTEMA != null ? roundQty(ln.EXISTENCIA_SISTEMA) : null;
    const ajuste = roundQty(ln.CANTIDAD ?? ln.TOTALUNIDADES ?? 0);
    if (!map.has(key)) {
      map.set(key, {
        key,
        CODPROD: codprod,
        DESPROD: ln.DESPROD,
        CODMEDIDA: 'UNIDAD',
        EQUIVALE: 1,
        COSTO: ln.COSTO,
        PRECIO: ln.PRECIO,
        PESO: ln.PESO,
        TIPOPROD: ln.TIPOPROD,
        TIPOPRECIO: ln.TIPOPRECIO,
        EXENTO: ln.EXENTO,
        BONO: ln.BONO,
        DESMARCA: ln.DESMARCA,
        conteoTotal: 0,
        ajusteReferencial: 0,
        lineas: 0,
        conteos: [],
        aplicado: Number(ln.TIPOM) !== 0,
      });
    }
    const g = map.get(key);
    g.conteos.push({
      id: ln.ID ?? ln.Id,
      conteo: conteoRaw,
      conteoUnidades,
      codmedida,
      equivale,
      existenciaSistema,
      ajuste,
    });
    g.conteoTotal = roundQty(g.conteoTotal + conteoUnidades);
    g.ajusteReferencial = roundQty(g.ajusteReferencial + ajuste);
    g.lineas += 1;
    if (!g.DESPROD && ln.DESPROD) g.DESPROD = ln.DESPROD;
    if (ln.DESMARCA) g.DESMARCA = ln.DESMARCA;
    if (Number(ln.COSTO) != null && !g.COSTO) g.COSTO = ln.COSTO;
    if (Number(ln.TIPOM) !== 0) g.aplicado = true;
  }
  return [...map.values()];
}

/**
 * Finaliza INF: consolida conteos, aplica inventario, bloquea documento (STATUS I).
 */
async function finalizarInventarioFisico(transaction, opts) {
  const empnit = String(opts.empnit || '').trim();
  const coddoc = String(opts.coddoc || '').trim();
  const correlativo = Number(opts.correlativo);
  if (!empnit || !coddoc || !Number.isFinite(correlativo)) {
    throw new InventarioError('Parámetros de documento inválidos', 'INVENTARIO_PARAMS');
  }

  await ensureInventarioFisicoSchema(transaction);

  const hdr = await transaction
    .request()
    .input('EMPNIT', sql.VarChar, empnit)
    .input('CODDOC', sql.VarChar, coddoc)
    .input('CORRELATIVO', sql.Decimal(18, 0), correlativo)
    .query(`
      SELECT STATUS, ISNULL(CORTE, 'NO') AS CORTE
      FROM dbo.DOCUMENTOS
      WHERE EMPNIT = @EMPNIT AND CODDOC = @CODDOC AND CORRELATIVO = @CORRELATIVO
    `);
  if (!hdr.recordset.length) {
    throw new InventarioError('Documento no encontrado', 'NOT_FOUND');
  }
  const header = hdr.recordset[0];
  if (header.STATUS !== 'O') {
    throw new InventarioError('El documento ya fue aplicado o no está en edición');
  }
  if (String(header.CORTE).toUpperCase() === 'SI') {
    throw new InventarioError('El inventario físico ya fue aplicado');
  }

  const codbodega = 0;
  const tipom = await getTipomDocumento(transaction, empnit, coddoc);
  if (!tipom) {
    throw new InventarioError(
      'Configure TIPOM en TIPODOCUMENTOS para la serie INF (entrada, ej. +1)',
    );
  }

  const rawLines = await transaction
    .request()
    .input('EMPNIT', sql.VarChar, empnit)
    .input('CODDOC', sql.VarChar, coddoc)
    .input('CORRELATIVO', sql.Decimal(18, 0), correlativo)
    .query(`
      SELECT
        ID, CODPROD, DESPROD, CODMEDIDA, EQUIVALE, COSTO, PRECIO, PESO,
        TIPOPROD, TIPOPRECIO, EXENTO, CANTIDADBONIF, TOTALBONIF, BONO
      FROM dbo.DOCPRODUCTOS
      WHERE EMPNIT = @EMPNIT AND CODDOC = @CODDOC AND CORRELATIVO = @CORRELATIVO
        AND ISNULL(TIPOPROD, 'P') <> 'S'
    `);

  if (!rawLines.recordset.length) {
    throw new InventarioError('Agregue al menos un conteo');
  }

  const grupos = agruparConteos(
    rawLines.recordset.map((r) => ({
      ...r,
      CONTEO: r.CANTIDADBONIF,
    })),
  );

  await transaction
    .request()
    .input('EMPNIT', sql.VarChar, empnit)
    .input('CODDOC', sql.VarChar, coddoc)
    .input('CORRELATIVO', sql.Decimal(18, 0), correlativo)
    .query(`
      DELETE FROM dbo.DOCPRODUCTOS
      WHERE EMPNIT = @EMPNIT AND CODDOC = @CODDOC AND CORRELATIVO = @CORRELATIVO
    `);

  const hasExistCol = await hasColumn(transaction, 'dbo.DOCPRODUCTOS', 'EXISTENCIA_SISTEMA');
  const parts = nowParts();
  let lineasAplicadas = 0;
  let productosAjustados = 0;

  for (const g of grupos) {
    const existencia = await fetchExistenciaProducto(transaction, empnit, g.CODPROD, codbodega);
    const conteo = roundQty(g.conteoTotal);
    const ajuste = roundQty(conteo - existencia);

    const costo = Number(g.COSTO) || 0;
    const { cantidad, totalUnidades, totalCosto, totalPrecio, precioUnit } =
      calcLineTotalsFromAjusteSoloCosto(ajuste, costo);
    const totalPeso = calcLinePeso(Math.abs(cantidad), g.PESO);
    const lineBono = calcDocproductosBono(0, 1);

    const insReq = transaction
      .request()
      .input('EMPNIT', sql.VarChar, empnit)
      .input('ANIO', sql.Int, parts.anio)
      .input('MES', sql.Int, parts.mes)
      .input('DIA', sql.Int, parts.dia)
      .input('CODDOC', sql.VarChar, coddoc)
      .input('CORRELATIVO', sql.Decimal(18, 0), correlativo)
      .input('CODPROD', sql.VarChar, g.CODPROD)
      .input('DESPROD', sql.VarChar, g.DESPROD || g.CODPROD)
      .input('CODMEDIDA', sql.VarChar, g.CODMEDIDA || 'UNIDAD')
      .input('CANTIDAD', sql.Float, cantidad)
      .input('CONTEO', sql.Float, conteo)
      .input('EXIST_SIS', sql.Float, existencia)
      .input('EQUIVALE', sql.Int, Number(g.EQUIVALE) || 1)
      .input('TOTALUNIDADES', sql.Float, totalUnidades)
      .input('COSTO', sql.Decimal(18, 3), costo)
      .input('PRECIO', sql.Decimal(18, 3), precioUnit)
      .input('TOTALCOSTO', sql.Decimal(18, 3), totalCosto)
      .input('TOTALPRECIO', sql.Decimal(18, 3), totalPrecio)
      .input('ENT_U', sql.Float, totalUnidades)
      .input('ENT_C', sql.Decimal(18, 3), totalCosto)
      .input('ENT_P', sql.Decimal(18, 3), totalCosto)
      .input('EXENTO', sql.Decimal(18, 3), Number(g.EXENTO) || 0)
      .input('TIPOPROD', sql.VarChar, g.TIPOPROD || 'P')
      .input('TIPOPRECIO', sql.VarChar, g.TIPOPRECIO || 'P')
      .input('PESO', sql.Decimal(18, 3), Number(g.PESO) || 0)
      .input('TOTALPESO', sql.Decimal(18, 3), totalPeso)
      .input('TIPOM', sql.Int, tipom)
      .input('BODEGA', sql.Int, codbodega);
    bindDocproductosBonoInput(insReq, sql, lineBono);

    const existenciaSql = hasExistCol ? ', EXISTENCIA_SISTEMA' : '';
    const existenciaVal = hasExistCol ? ', @EXIST_SIS' : '';

    await insReq.query(`
      INSERT INTO dbo.DOCPRODUCTOS (
        EMPNIT, ANIO, MES, DIA, CODDOC, CORRELATIVO, CODPROD, DESPROD, CODMEDIDA,
        CANTIDAD, CANTIDADBONIF, EQUIVALE, TOTALUNIDADES, TOTALBONIF,
        COSTO, PRECIO, TOTALCOSTO, TOTALPRECIO,
        ENTREGADOS_TOTALUNIDADES, ENTREGADOS_TOTALCOSTO, ENTREGADOS_TOTALPRECIO,
        COSTOANTERIOR, COSTOPROMEDIO, CODBODEGAENTRADA, CODBODEGASALIDA,
        DESCUENTO, PORCDESCUENTO, NOSERIE, EXENTO, OBS,
        TIPOPROD, TIPOPRECIO, PESO, TOTALPESO, TIPOM, LASTUPDATE, BONO
        ${existenciaSql}
      ) VALUES (
        @EMPNIT, @ANIO, @MES, @DIA, @CODDOC, @CORRELATIVO, @CODPROD, @DESPROD, @CODMEDIDA,
        @CANTIDAD, @CONTEO, @EQUIVALE, @TOTALUNIDADES, @CONTEO,
        @COSTO, @PRECIO, @TOTALCOSTO, @TOTALPRECIO,
        @ENT_U, @ENT_C, @ENT_P,
        0, 0, @BODEGA, @BODEGA,
        0, 0, 'SN', @EXENTO, 'SN',
        @TIPOPROD, @TIPOPRECIO, @PESO, @TOTALPESO, @TIPOM, CAST(GETDATE() AS DATE), @BONO
        ${existenciaVal}
      )
    `);

    if (ajuste) {
      const delta = roundQty(totalUnidades * tipom);
      await aplicarDeltaInventarioLinea(transaction, {
        empnit,
        codprod: g.CODPROD,
        desprod: g.DESPROD,
        delta,
        deltaFisico: delta,
        codbodegaEntrada: codbodega,
        codbodegaSalida: codbodega,
        tipoprod: g.TIPOPROD || 'P',
      });
      productosAjustados += 1;
    }
    lineasAplicadas += 1;
  }

  await transaction
    .request()
    .input('EMPNIT', sql.VarChar, empnit)
    .input('CODDOC', sql.VarChar, coddoc)
    .input('CORRELATIVO', sql.Decimal(18, 0), correlativo)
    .query(`
      UPDATE dbo.DOCUMENTOS
      SET CORTE = 'SI', STATUS = '${STATUS_BLOQUEADO}',
        TOTALCOSTO = (
          SELECT ISNULL(SUM(l.TOTALCOSTO), 0)
          FROM dbo.DOCPRODUCTOS l
          WHERE l.EMPNIT = @EMPNIT AND l.CODDOC = @CODDOC AND l.CORRELATIVO = @CORRELATIVO
        ),
        TOTALPRECIO = (
          SELECT ISNULL(SUM(l.TOTALCOSTO), 0)
          FROM dbo.DOCPRODUCTOS l
          WHERE l.EMPNIT = @EMPNIT AND l.CODDOC = @CODDOC AND l.CORRELATIVO = @CORRELATIVO
        )
      WHERE EMPNIT = @EMPNIT AND CODDOC = @CODDOC AND CORRELATIVO = @CORRELATIVO
        AND ${SQL_STATUS_EDITABLE}
    `);

  return {
    tipom,
    lineas: lineasAplicadas,
    productos: productosAjustados,
    grupos: grupos.length,
  };
}

async function anularInventarioFisico(transaction, empnit, coddoc, correlativo) {
  await ensureInventarioFisicoSchema(transaction);
  const doc = await transaction
    .request()
    .input('EMPNIT', sql.VarChar, empnit)
    .input('CODDOC', sql.VarChar, coddoc)
    .input('CORRELATIVO', sql.Decimal(18, 0), correlativo)
    .query(`
      SELECT STATUS, ISNULL(CORTE, 'NO') AS CORTE
      FROM dbo.DOCUMENTOS
      WHERE EMPNIT = @EMPNIT AND CODDOC = @CODDOC AND CORRELATIVO = @CORRELATIVO
    `);
  if (!doc.recordset.length) {
    throw new InventarioError('Documento no encontrado', 'NOT_FOUND');
  }
  const row = doc.recordset[0];
  if (row.STATUS === STATUS_ANULADO) {
    throw new InventarioError('El documento ya está anulado');
  }
  if (String(row.CORTE).toUpperCase() === 'SI') {
    await revertirMovimientoInventarioDocumento(transaction, { empnit, coddoc, correlativo });
  }
  await transaction
    .request()
    .input('EMPNIT', sql.VarChar, empnit)
    .input('CODDOC', sql.VarChar, coddoc)
    .input('CORRELATIVO', sql.Decimal(18, 0), correlativo)
    .query(`
      UPDATE dbo.DOCUMENTOS
      SET STATUS = '${STATUS_ANULADO}', CORTE = 'NO'
      WHERE EMPNIT = @EMPNIT AND CODDOC = @CODDOC AND CORRELATIVO = @CORRELATIVO
    `);
  return { ok: true };
}

async function resolveProductoLinea(pool, empnit, codprod, codmedida, forceUnidad) {
  const medida = forceUnidad ? 'UNIDAD' : codmedida || 'UNIDAD';
  if (forceUnidad || medida.toUpperCase() === 'UNIDAD') {
    const prodRes = await pool
      .request()
      .input('EMPNIT', sql.VarChar, empnit)
      .input('CODPROD', sql.VarChar, codprod)
      .query(`
        SELECT CODPROD, DESPROD, TIPOPROD, COSTO, EXENTO, BONO
        FROM dbo.PRODUCTOS
        WHERE EMPNIT = @EMPNIT AND LTRIM(RTRIM(CODPROD)) = LTRIM(RTRIM(@CODPROD))
      `);
    if (!prodRes.recordset.length) return null;
    const prod = prodRes.recordset[0];
    let costo = Number(prod.COSTO) || 0;
    ({ costo, precio: precioOut } = coerceInventarioMovLineForSave(costo));
    return {
      codprod,
      desprod: prod.DESPROD,
      codmedida: 'UNIDAD',
      tipoprod: String(prod.TIPOPROD || 'P').trim() || 'P',
      tipoprecio: 'P',
      costo,
      precio: precioOut,
      equivale: 1,
      exento: Number(prod.EXENTO) ? Number(prod.EXENTO) : 0,
      peso: 0,
      lineBono: calcDocproductosBono(prod.BONO, 1),
    };
  }
  const found = await fetchProductoPrecioForLinea(pool, sql, { empnit, codprod, codmedida: medida });
  if (!found) return null;
  const prod = found.row;
  const meta = lineProductMeta(prod, 'PRECIO');
  let costo = Number(prod.COSTO ?? prod.COSTO_PROD) || 0;
  ({ costo, precio: precioOut } = coerceInventarioMovLineForSave(costo));
  return {
    codprod,
    desprod: prod.DESPROD,
    codmedida: found.codmedida,
    tipoprod: meta.tipoprod,
    tipoprecio: meta.tipoprecio,
    costo,
    precio: precioOut,
    equivale: Number(prod.EQUIVALE) || 1,
    exento: Number(prod.EXENTO) ? Number(prod.EXENTO) : 0,
    peso: pesoFromPreciosRow(prod),
    lineBono: bonoFromPrecioRow(prod, Number(prod.EQUIVALE) || 1),
  };
}

module.exports = {
  TIPODOC,
  ensureInventarioFisicoSchema,
  fetchExistenciaProducto,
  agruparConteos,
  agruparLineasDetalle,
  finalizarInventarioFisico,
  anularInventarioFisico,
  resolveProductoLinea,
  roundQty,
  calcLineTotalsFromAjuste,
  calcLineTotalsFromAjusteSoloCosto,
  conteoEnUnidades,
};