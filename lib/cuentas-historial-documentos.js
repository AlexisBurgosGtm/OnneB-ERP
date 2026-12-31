const { STATUS_OPERADO, SQL_TIPODOC_REPORTES_SI } = require('./documento-status');
const { fechaIsoFromValue } = require('./documento-fecha');
const { SQL_TIPODOC_CUENTAS_COBRAR_IN } = require('./cuentas-docs');
const { SQL_TIPODOC_CUENTAS_PAGAR_IN } = require('./cuentas-pagar-docs');

function toNumber(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function parseIsoDate(value) {
  const s = String(value || '').trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  return s;
}

function parseRangoFechas(query = {}) {
  let desde = parseIsoDate(query.desde ?? query.fechaDesde);
  let hasta = parseIsoDate(query.hasta ?? query.fechaHasta);
  const now = new Date();
  if (!hasta) {
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    hasta = `${y}-${m}-${d}`;
  }
  if (!desde) {
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    desde = `${y}-${m}-01`;
  }
  if (desde > hasta) {
    const tmp = desde;
    desde = hasta;
    hasta = tmp;
  }
  return { desde, hasta };
}

function normalizeTipo(value) {
  const t = String(value || 'facturas').trim().toLowerCase();
  return t === 'pagos' ? 'pagos' : 'facturas';
}

function formatHoraSql(alias = 'd') {
  return `CASE
    WHEN ${alias}.HORA IS NOT NULL AND LTRIM(RTRIM(CAST(${alias}.HORA AS VARCHAR(20)))) <> ''
      THEN LTRIM(RTRIM(CAST(${alias}.HORA AS VARCHAR(20))))
    ELSE NULL
  END`;
}

const SQL_PAGO_CXC_HISTORIAL = `(
  t.TIPODOC = 'RCC'
  OR (
    t.TIPODOC = 'PRC'
    AND UPPER(LTRIM(RTRIM(ISNULL(d.CODEMBARQUE, '')))) = 'CXC'
    AND ISNULL(d.CODCAJA, 0) > 0
  )
)`;

const SQL_PAGO_CXP_HISTORIAL = `(t.TIPODOC = 'RCP')`;

const SQL_FACTURAS_REFS_APPLY = `
  OUTER APPLY (
    SELECT
      STRING_AGG(x.DOC_REF, '; ') WITHIN GROUP (ORDER BY x.DOC_REF) AS FACTURAS_DOC,
      STRING_AGG(NULLIF(x.FEL_REF, ''), '; ') WITHIN GROUP (ORDER BY x.DOC_REF) AS FACTURAS_FEL
    FROM (
      SELECT DISTINCT
        CONCAT(LTRIM(RTRIM(a.CODDOC_FAC)), ' #', CAST(a.CORRELATIVO_FAC AS VARCHAR(24))) AS DOC_REF,
        LTRIM(RTRIM(ISNULL(f.FEL_SERIE, '')))
          + CASE
              WHEN NULLIF(LTRIM(RTRIM(ISNULL(CAST(f.FEL_NUMERO AS VARCHAR(30)), ''))), '') IS NOT NULL
                THEN CONCAT('-', LTRIM(RTRIM(CAST(f.FEL_NUMERO AS VARCHAR(30)))))
              ELSE ''
            END AS FEL_REF
      FROM dbo.DOCUMENTOS_FACTURAS_ABONADAS a
      LEFT JOIN dbo.DOCUMENTOS f
        ON f.EMPNIT = a.EMPNIT
        AND LTRIM(RTRIM(f.CODDOC)) = LTRIM(RTRIM(a.CODDOC_FAC))
        AND f.CORRELATIVO = CAST(a.CORRELATIVO_FAC AS DECIMAL(18, 0))
      WHERE a.EMPNIT = d.EMPNIT
        AND a.CODDOC = d.CODDOC
        AND a.CORRELATIVO = d.CORRELATIVO
        AND LTRIM(RTRIM(ISNULL(a.CODDOC_FAC, ''))) <> ''
        AND a.CORRELATIVO_FAC IS NOT NULL
      UNION
      SELECT DISTINCT
        CONCAT(LTRIM(RTRIM(d.SERIEFAC)), ' #', LTRIM(RTRIM(CAST(d.NOFAC AS VARCHAR(24))))) AS DOC_REF,
        LTRIM(RTRIM(ISNULL(hf.FEL_SERIE, '')))
          + CASE
              WHEN NULLIF(LTRIM(RTRIM(ISNULL(CAST(hf.FEL_NUMERO AS VARCHAR(30)), ''))), '') IS NOT NULL
                THEN CONCAT('-', LTRIM(RTRIM(CAST(hf.FEL_NUMERO AS VARCHAR(30)))))
              ELSE ''
            END AS FEL_REF
      FROM (SELECT 1 AS x) z
      LEFT JOIN dbo.DOCUMENTOS hf
        ON hf.EMPNIT = d.EMPNIT
        AND LTRIM(RTRIM(hf.CODDOC)) = LTRIM(RTRIM(d.SERIEFAC))
        AND hf.CORRELATIVO = TRY_CAST(LTRIM(RTRIM(d.NOFAC)) AS DECIMAL(18, 0))
      WHERE LTRIM(RTRIM(ISNULL(d.SERIEFAC, ''))) <> ''
        AND TRY_CAST(LTRIM(RTRIM(d.NOFAC)) AS DECIMAL(18, 0)) IS NOT NULL
    ) x
    WHERE x.DOC_REF IS NOT NULL
  ) refs`;

function mapFacturaHistorialRow(r, partyLabel) {
  return {
    FECHA: fechaIsoFromValue(r.FECHA) || null,
    VENCIMIENTO: fechaIsoFromValue(r.VENCIMIENTO) || null,
    CODDOC: r.CODDOC ?? null,
    DESDOC: r.DESDOC ?? null,
    TIPODOC: r.TIPODOC ?? null,
    CORRELATIVO: r.CORRELATIVO ?? null,
    DOC_NOMCLIE: r.DOC_NOMCLIE ?? null,
    DOC_NIT: r.DOC_NIT ?? null,
    NEGOCIO: r.NEGOCIO ?? null,
    DESRUTA: String(r.DESRUTA ?? '').trim() || null,
    VENDEDOR: String(r.VENDEDOR ?? r.NOMEMPLEADO ?? '').trim() || null,
    EMPLEADO: String(r.EMPLEADO ?? r.NOMEMPLEADO ?? r.VENDEDOR ?? '').trim() || null,
    CODCLIENTE: r.CODCLIENTE ?? null,
    TOTALPRECIO: toNumber(r.TOTALPRECIO),
    DOC_SALDO: toNumber(r.DOC_SALDO),
    DOC_ABONO: toNumber(r.DOC_ABONO),
    FEL_SERIE: r.FEL_SERIE ?? null,
    FEL_NUMERO: r.FEL_NUMERO ?? null,
    partyLabel,
  };
}

function mapPagoHistorialRow(r) {
  const parts = [];
  const efe = toNumber(r.FPAGO_EFECTIVO);
  const tar = toNumber(r.FPAGO_TARJETA);
  const dep = toNumber(r.FPAGO_DEPOSITO);
  const che = toNumber(r.FPAGO_CHEQUE);
  if (efe > 0.0005) parts.push(`Efectivo ${efe}`);
  if (tar > 0.0005) parts.push(`Tarjeta ${tar}`);
  if (dep > 0.0005) parts.push(`Depósito ${dep}`);
  if (che > 0.0005) parts.push(`Cheque ${che}`);
  const desc = String(r.FPAGO_DESCRIPCION ?? '').trim();
  if (desc) parts.push(desc);
  return {
    FECHA: fechaIsoFromValue(r.FECHA) || null,
    HORA: r.HORA ?? null,
    CODDOC: r.CODDOC ?? null,
    DESDOC: r.DESDOC ?? null,
    TIPODOC: r.TIPODOC ?? null,
    CORRELATIVO: r.CORRELATIVO ?? null,
    DOC_NOMCLIE: r.DOC_NOMCLIE ?? null,
    NEGOCIO: r.NEGOCIO ?? null,
    TOTALPRECIO: toNumber(r.TOTALPRECIO),
    CODCAJA: r.CODCAJA ?? null,
    USUARIO: r.USUARIO ?? null,
    OBS: r.OBS ?? null,
    FPAGO_EFECTIVO: efe,
    FPAGO_TARJETA: tar,
    FPAGO_DEPOSITO: dep,
    FPAGO_CHEQUE: che,
    FPAGO_DESCRIPCION: desc || null,
    FORMAS_PAGO: parts.join(' · ') || '—',
    FACTURAS_DOC: String(r.FACTURAS_DOC ?? '').trim() || null,
    FACTURAS_FEL: String(r.FACTURAS_FEL ?? '').trim() || null,
    SERIEFAC: r.SERIEFAC ?? null,
    NOFAC: r.NOFAC ?? null,
  };
}

async function fetchHistorialDocumentos(pool, sql, empnit, query, config) {
  const { desde, hasta } = parseRangoFechas(query);
  const tipo = normalizeTipo(query.tipo);
  const limit = Math.min(Math.max(parseInt(query.limit, 10) || 2500, 1), 5000);

  const sqlEmpleadoNombre = `ISNULL((
    SELECT TOP 1 e.NOMEMPLEADO
    FROM dbo.Empleados e
    WHERE e.EMPNIT = d.EMPNIT AND e.CODEMPLEADO = d.CODVEN
  ), '')`;

  if (tipo === 'facturas') {
    const result = await pool
      .request()
      .input('EMPNIT', sql.VarChar, empnit)
      .input('DESDE', sql.Date, desde)
      .input('HASTA', sql.Date, hasta)
      .input('LIM', sql.Int, limit)
      .query(`
        SELECT TOP (@LIM)
          d.FECHA,
          d.VENCIMIENTO,
          d.CODDOC,
          t.DESDOC,
          t.TIPODOC,
          d.CORRELATIVO,
          d.DOC_NOMCLIE,
          d.DOC_NIT,
          ${config.negocioSql} AS NEGOCIO,
          ISNULL(r.DESRUTA, '') AS DESRUTA,
          ${sqlEmpleadoNombre} AS NOMEMPLEADO,
          ${sqlEmpleadoNombre} AS EMPLEADO,
          ${sqlEmpleadoNombre} AS VENDEDOR,
          d.CODCLIENTE,
          ISNULL(d.TOTALPRECIO, 0) AS TOTALPRECIO,
          ISNULL(d.DOC_SALDO, 0) AS DOC_SALDO,
          ISNULL(d.DOC_ABONO, 0) AS DOC_ABONO,
          d.FEL_SERIE,
          d.FEL_NUMERO
        FROM dbo.DOCUMENTOS d
        INNER JOIN dbo.TIPODOCUMENTOS t ON d.CODDOC = t.CODDOC AND d.EMPNIT = t.EMPNIT
        ${config.partyJoinSql}
        ${config.rutaJoinSql || ''}
        WHERE d.EMPNIT = @EMPNIT
          AND t.TIPODOC IN (${config.tipodocFacturasIn})
          AND d.STATUS = '${STATUS_OPERADO}'
          AND ISNULL(d.CONCRE, 'CON') = 'CRE'
          ${config.extraFacturaWhereSql || ''}
          AND CAST(d.FECHA AS DATE) >= @DESDE
          AND CAST(d.FECHA AS DATE) <= @HASTA
        ORDER BY d.FECHA DESC, d.CORRELATIVO DESC
      `);
    const rows = (result.recordset || []).map((r) => mapFacturaHistorialRow(r, config.partyLabel));
    return { tipo, desde, hasta, rows, total: rows.length, limit };
  }

  const result = await pool
    .request()
    .input('EMPNIT', sql.VarChar, empnit)
    .input('DESDE', sql.Date, desde)
    .input('HASTA', sql.Date, hasta)
    .input('LIM', sql.Int, limit)
    .query(`
      SELECT TOP (@LIM)
        d.FECHA,
        ${formatHoraSql('d')} AS HORA,
        d.CODDOC,
        t.DESDOC,
        t.TIPODOC,
        d.CORRELATIVO,
        d.DOC_NOMCLIE,
        ${config.negocioSql} AS NEGOCIO,
        ISNULL(d.TOTALPRECIO, 0) AS TOTALPRECIO,
        ISNULL(d.FPAGO_EFECTIVO, 0) AS FPAGO_EFECTIVO,
        ISNULL(d.FPAGO_TARJETA, 0) AS FPAGO_TARJETA,
        ISNULL(d.FPAGO_DEPOSITO, 0) AS FPAGO_DEPOSITO,
        ISNULL(d.FPAGO_CHEQUE, 0) AS FPAGO_CHEQUE,
        ISNULL(d.FPAGO_DESCRIPCION, '') AS FPAGO_DESCRIPCION,
        d.SERIEFAC,
        d.NOFAC,
        d.CODCAJA,
        d.USUARIO,
        d.OBS,
        refs.FACTURAS_DOC,
        refs.FACTURAS_FEL
      FROM dbo.DOCUMENTOS d
      INNER JOIN dbo.TIPODOCUMENTOS t ON d.CODDOC = t.CODDOC AND d.EMPNIT = t.EMPNIT
      ${config.partyJoinSql}
      ${SQL_FACTURAS_REFS_APPLY}
      WHERE d.EMPNIT = @EMPNIT
        AND d.STATUS = '${STATUS_OPERADO}'
        AND ${config.pagoFilterSql}
        AND CAST(d.FECHA AS DATE) >= @DESDE
        AND CAST(d.FECHA AS DATE) <= @HASTA
      ORDER BY d.FECHA DESC, d.HORA DESC, d.CORRELATIVO DESC
    `);
  const rows = (result.recordset || []).map(mapPagoHistorialRow);
  return { tipo, desde, hasta, rows, total: rows.length, limit };
}

async function fetchHistorialDocumentosCxc(pool, sql, empnit, query) {
  return fetchHistorialDocumentos(pool, sql, empnit, query, {
    partyLabel: 'Cliente',
    tipodocFacturasIn: SQL_TIPODOC_CUENTAS_COBRAR_IN,
    extraFacturaWhereSql: `AND ${SQL_TIPODOC_REPORTES_SI}`,
    pagoFilterSql: SQL_PAGO_CXC_HISTORIAL,
    partyJoinSql:
      'LEFT JOIN dbo.CLIENTES c ON c.EMPNIT = d.EMPNIT AND c.CODCLIENTE = d.CODCLIENTE',
    rutaJoinSql: 'LEFT JOIN dbo.Rutas r ON c.EMPNIT = r.EMPNIT AND c.CODRUTA = r.CODRUTA',
    negocioSql: `ISNULL(c.NEGOCIO, '')`,
  });
}

async function fetchHistorialDocumentosCxp(pool, sql, empnit, query) {
  return fetchHistorialDocumentos(pool, sql, empnit, query, {
    partyLabel: 'Proveedor',
    tipodocFacturasIn: SQL_TIPODOC_CUENTAS_PAGAR_IN,
    extraFacturaWhereSql: '',
    pagoFilterSql: SQL_PAGO_CXP_HISTORIAL,
    partyJoinSql:
      'LEFT JOIN dbo.PROVEEDORES c ON c.EMPNIT = d.EMPNIT AND c.CODPROV = d.CODCLIENTE',
    rutaJoinSql: '',
    negocioSql: `ISNULL(c.EMPRESA, '')`,
  });
}

const { parseCorrelativo } = require('./cuentas-abono');

function mapDocumentoConsultaRow(r) {
  return {
    FECHA: fechaIsoFromValue(r.FECHA) || null,
    VENCIMIENTO: fechaIsoFromValue(r.VENCIMIENTO) || null,
    CODDOC: r.CODDOC ?? null,
    DESDOC: r.DESDOC ?? null,
    TIPODOC: r.TIPODOC ?? null,
    CORRELATIVO: r.CORRELATIVO ?? null,
    DOC_NOMCLIE: r.DOC_NOMCLIE ?? null,
    DOC_NIT: r.DOC_NIT ?? null,
    NEGOCIO: r.NEGOCIO ?? null,
    CODCLIENTE: r.CODCLIENTE ?? null,
    TOTALPRECIO: toNumber(r.TOTALPRECIO),
    DOC_SALDO: toNumber(r.DOC_SALDO),
    DOC_ABONO: toNumber(r.DOC_ABONO),
    FEL_SERIE: r.FEL_SERIE ?? null,
    FEL_NUMERO: r.FEL_NUMERO ?? null,
  };
}

function mapLineaRow(r) {
  return {
    CODPROD: r.CODPROD ?? null,
    DESPROD: r.DESPROD ?? null,
    CODMEDIDA: r.CODMEDIDA ?? null,
    TOTALUNIDADES: toNumber(r.TOTALUNIDADES),
    PRECIO: toNumber(r.PRECIO),
    TOTALPRECIO: toNumber(r.TOTALPRECIO),
  };
}

async function fetchLineasDocumento(pool, sql, empnit, coddoc, correlativo, tipodoc = null) {
  const corr = parseCorrelativo(correlativo);
  if (!coddoc || corr === null) return [];
  const { resolveDocLineasOrder, docLineasKindFromTipodoc } = require('./doc-lineas-order');
  const kind = tipodoc ? docLineasKindFromTipodoc(tipodoc) : 'ventas';
  const lineOrder = await resolveDocLineasOrder(pool, kind);
  const result = await pool
    .request()
    .input('EMPNIT', sql.VarChar, empnit)
    .input('CODDOC', sql.VarChar, String(coddoc).trim())
    .input('CORRELATIVO', sql.Decimal(18, 0), corr)
    .query(`
      SELECT
        LTRIM(RTRIM(ISNULL(l.CODPROD, ''))) AS CODPROD,
        LTRIM(RTRIM(ISNULL(l.DESPROD, ''))) AS DESPROD,
        LTRIM(RTRIM(ISNULL(l.CODMEDIDA, ''))) AS CODMEDIDA,
        ISNULL(l.TOTALUNIDADES, 0) AS TOTALUNIDADES,
        ISNULL(l.PRECIO, 0) AS PRECIO,
        ISNULL(l.TOTALPRECIO, 0) AS TOTALPRECIO
      FROM dbo.DOCPRODUCTOS l
      ${lineOrder.marcaJoinSql}
      WHERE l.EMPNIT = @EMPNIT
        AND l.CODDOC = @CODDOC
        AND l.CORRELATIVO = @CORRELATIVO
      ${lineOrder.orderBySql}
    `);
  return (result.recordset || []).map(mapLineaRow);
}

async function loadDocumentoConsulta(pool, sql, empnit, coddoc, correlativo, config) {
  const corr = parseCorrelativo(correlativo);
  if (!coddoc || corr === null) return null;
  const result = await pool
    .request()
    .input('EMPNIT', sql.VarChar, empnit)
    .input('CODDOC', sql.VarChar, String(coddoc).trim())
    .input('CORRELATIVO', sql.Decimal(18, 0), corr)
    .query(`
      SELECT
        d.FECHA,
        d.VENCIMIENTO,
        d.CODDOC,
        t.DESDOC,
        t.TIPODOC,
        d.CORRELATIVO,
        d.DOC_NOMCLIE,
        d.DOC_NIT,
        ${config.negocioSql} AS NEGOCIO,
        d.CODCLIENTE,
        ISNULL(d.TOTALPRECIO, 0) AS TOTALPRECIO,
        ISNULL(d.DOC_SALDO, 0) AS DOC_SALDO,
        ISNULL(d.DOC_ABONO, 0) AS DOC_ABONO,
        d.FEL_SERIE,
        d.FEL_NUMERO
      FROM dbo.DOCUMENTOS d
      INNER JOIN dbo.TIPODOCUMENTOS t ON d.CODDOC = t.CODDOC AND d.EMPNIT = t.EMPNIT
      ${config.partyJoinSql}
      WHERE d.EMPNIT = @EMPNIT
        AND d.CODDOC = @CODDOC
        AND d.CORRELATIVO = @CORRELATIVO
        AND d.STATUS = '${STATUS_OPERADO}'
        AND t.TIPODOC IN (${config.tipodocFacturasIn})
        AND ISNULL(d.CONCRE, 'CON') = 'CRE'
        ${config.extraFacturaWhereSql || ''}
    `);
  const row = result.recordset[0];
  return row ? mapDocumentoConsultaRow(row) : null;
}

async function listFacturaRefsFromRecibo(pool, sql, empnit, coddocRec, correlativoRec) {
  const corr = parseCorrelativo(correlativoRec);
  const cod = String(coddocRec || '').trim();
  if (!cod || corr === null) return [];

  const abRes = await pool
    .request()
    .input('EMPNIT', sql.VarChar, empnit)
    .input('CODDOC', sql.VarChar, cod)
    .input('CORRELATIVO', sql.Decimal(18, 0), corr)
    .query(`
      SELECT
        LTRIM(RTRIM(a.CODDOC_FAC)) AS CODDOC_FAC,
        CAST(a.CORRELATIVO_FAC AS DECIMAL(18, 0)) AS CORRELATIVO_FAC,
        ISNULL(SUM(ISNULL(a.ABONO, 0)), 0) AS MONTO
      FROM dbo.DOCUMENTOS_FACTURAS_ABONADAS a
      WHERE a.EMPNIT = @EMPNIT
        AND a.CODDOC = @CODDOC
        AND a.CORRELATIVO = @CORRELATIVO
        AND LTRIM(RTRIM(ISNULL(a.CODDOC_FAC, ''))) <> ''
        AND a.CORRELATIVO_FAC IS NOT NULL
      GROUP BY LTRIM(RTRIM(a.CODDOC_FAC)), CAST(a.CORRELATIVO_FAC AS DECIMAL(18, 0))
    `);

  const refs = new Map();
  for (const r of abRes.recordset || []) {
    const key = `${r.CODDOC_FAC}#${r.CORRELATIVO_FAC}`;
    refs.set(key, {
      coddoc: r.CODDOC_FAC,
      correlativo: r.CORRELATIVO_FAC,
      monto: toNumber(r.MONTO),
    });
  }

  if (!refs.size) {
    const recRes = await pool
      .request()
      .input('EMPNIT', sql.VarChar, empnit)
      .input('CODDOC', sql.VarChar, cod)
      .input('CORRELATIVO', sql.Decimal(18, 0), corr)
      .query(`
        SELECT
          LTRIM(RTRIM(d.SERIEFAC)) AS SERIEFAC,
          TRY_CAST(LTRIM(RTRIM(d.NOFAC)) AS DECIMAL(18, 0)) AS CORRELATIVO_FAC,
          ISNULL(d.TOTALPRECIO, 0) AS TOTALPRECIO
        FROM dbo.DOCUMENTOS d
        WHERE d.EMPNIT = @EMPNIT AND d.CODDOC = @CODDOC AND d.CORRELATIVO = @CORRELATIVO
      `);
    const rec = recRes.recordset[0];
    const facCod = String(rec?.SERIEFAC || '').trim();
    const facCorr = rec?.CORRELATIVO_FAC;
    if (facCod && facCorr != null) {
      const key = `${facCod}#${facCorr}`;
      refs.set(key, {
        coddoc: facCod,
        correlativo: facCorr,
        monto: toNumber(rec.TOTALPRECIO),
      });
    }
  }

  return [...refs.values()];
}

async function fetchReciboFacturasDetalle(pool, sql, empnit, coddocRec, correlativoRec, docConfig) {
  const corr = parseCorrelativo(correlativoRec);
  const cod = String(coddocRec || '').trim();
  if (!cod || corr === null) {
    const err = new Error('Recibo inválido');
    err.statusCode = 400;
    throw err;
  }

  const refs = await listFacturaRefsFromRecibo(pool, sql, empnit, cod, corr);
  const aplicaciones = [];
  for (const ref of refs) {
    const factura = await loadDocumentoConsulta(pool, sql, empnit, ref.coddoc, ref.correlativo, docConfig);
    if (!factura) continue;
    const lineas = await fetchLineasDocumento(pool, sql, empnit, ref.coddoc, ref.correlativo);
    aplicaciones.push({
      montoAplicado: ref.monto,
      factura,
      lineas,
    });
  }

  return {
    recibo: { CODDOC: cod, CORRELATIVO: corr },
    aplicaciones,
  };
}

async function fetchReciboFacturasDetalleCxc(pool, sql, empnit, coddoc, correlativo) {
  return fetchReciboFacturasDetalle(pool, sql, empnit, coddoc, correlativo, {
    tipodocFacturasIn: SQL_TIPODOC_CUENTAS_COBRAR_IN,
    extraFacturaWhereSql: `AND ${SQL_TIPODOC_REPORTES_SI}`,
    partyJoinSql:
      'LEFT JOIN dbo.CLIENTES c ON c.EMPNIT = d.EMPNIT AND c.CODCLIENTE = d.CODCLIENTE',
    negocioSql: `ISNULL(c.NEGOCIO, '')`,
  });
}

async function fetchReciboFacturasDetalleCxp(pool, sql, empnit, coddoc, correlativo) {
  return fetchReciboFacturasDetalle(pool, sql, empnit, coddoc, correlativo, {
    tipodocFacturasIn: SQL_TIPODOC_CUENTAS_PAGAR_IN,
    extraFacturaWhereSql: '',
    partyJoinSql:
      'LEFT JOIN dbo.PROVEEDORES c ON c.EMPNIT = d.EMPNIT AND c.CODPROV = d.CODCLIENTE',
    negocioSql: `ISNULL(c.EMPRESA, '')`,
  });
}

module.exports = {
  parseRangoFechas,
  normalizeTipo,
  fetchHistorialDocumentosCxc,
  fetchHistorialDocumentosCxp,
  fetchReciboFacturasDetalleCxc,
  fetchReciboFacturasDetalleCxp,
};