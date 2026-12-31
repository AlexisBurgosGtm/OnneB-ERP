const express = require('express');
const { sqlCeroSiServicio } = require('../lib/existencia-medida');
const sql = require('mssql');
const { isDbConfigured } = require('../config/database');
const { parseFechaInput, fechaIsoFromRow, normalizeDocumentoRows } = require('../lib/documento-fecha');
const {
  SQL_TIPODOC_VENTA_IN,
  SQL_TIPODOC_DEV_IN,
  SQL_REPORTES_VENTAS_WHERE,
  SQL_REPORTES_VENTAS_WHERE_DOCS,
  SQL_DOC_IMPORTE_REPORTE,
  SQL_SIGNO_LINEA_UNIDADES,
  SQL_SIGNO_LINEA_IMPORTE,
} = require('../lib/reportes-ventas-neto');
const { STATUS_ANULADO } = require('../lib/documento-status');
const { TIPODOC_FPC } = require('../lib/tipodoc-fpc');

const router = express.Router();

function getEmpNitFromReq(req) {
  return String(req.query.empnit || req.body?.empnit || req.headers['x-emp-nit'] || '').trim();
}

function requireEmpNit(req, res) {
  const empnit = getEmpNitFromReq(req);
  if (!empnit) {
    res.status(400).json({ error: 'EMPNIT requerido (empresa de la sesión)' });
    return null;
  }
  return empnit;
}

function roundMoney(n) {
  return Math.round((Number(n) || 0) * 1000) / 1000;
}

function roundQty(n) {
  return Math.round((Number(n) || 0) * 10000) / 10000;
}

function resolveRango(req) {
  const ahora = new Date();
  const y = ahora.getFullYear();
  const m = String(ahora.getMonth() + 1).padStart(2, '0');
  const d = String(ahora.getDate()).padStart(2, '0');
  const hoy = `${y}-${m}-${d}`;

  const fechaUnica = parseFechaInput(req.query.fecha ?? req.body?.fecha);
  if (fechaUnica?.fecha) {
    return { desde: fechaUnica.fecha, hasta: fechaUnica.fecha, fecha: fechaUnica.fecha };
  }

  let desde = parseFechaInput(req.query.desde ?? req.body?.desde);
  let hasta = parseFechaInput(req.query.hasta ?? req.body?.hasta);
  if (desde?.fecha && !hasta?.fecha) {
    return { desde: desde.fecha, hasta: desde.fecha, fecha: desde.fecha };
  }
  if (!desde) desde = { fecha: hoy };
  if (!hasta) hasta = { fecha: hoy };
  if (desde.fecha > hasta.fecha) {
    const tmp = desde;
    desde = hasta;
    hasta = tmp;
  }
  const fecha = desde.fecha === hasta.fecha ? desde.fecha : null;
  return { desde: desde.fecha, hasta: hasta.fecha, fecha };
}

const SQL_BASE_WHERE = SQL_REPORTES_VENTAS_WHERE;
const SQL_DOCS_WHERE = SQL_REPORTES_VENTAS_WHERE_DOCS;
/** Solo documentos ya incluidos en un corte de caja (totales productos/marcas/resumen). */
const SQL_DOC_CON_CORTE = 'AND ISNULL(d.NOCORTE, 0) > 0';
const SQL_WHERE_NOCORTE = 'ISNULL(d.NOCORTE, 0) > 0';

/** Conteo de facturas válidas: FAC / FEL y equivalentes operativos (FEF, FEC, FES, FPC). */
const SQL_TIPODOC_FACTURA_CNT_IN = ['FAC', 'FEL', TIPODOC_FPC, 'FEF', 'FEC', 'FES'].map((t) => `'${t}'`).join(', ');
const SQL_DOC_NO_ANULADO = `UPPER(LTRIM(RTRIM(ISNULL(d.STATUS, '')))) <> '${STATUS_ANULADO}'`;
const SQL_IMPORTE_VENTA_CORTE = `
  CASE WHEN ${SQL_WHERE_NOCORTE} AND ${SQL_DOC_NO_ANULADO} AND t.TIPODOC IN (${SQL_TIPODOC_VENTA_IN})
    THEN ISNULL(d.TOTALPRECIO, 0) ELSE 0 END`;
const SQL_IMPORTE_DEV_CORTE = `
  CASE WHEN ${SQL_WHERE_NOCORTE} AND ${SQL_DOC_NO_ANULADO} AND t.TIPODOC IN (${SQL_TIPODOC_DEV_IN})
    THEN ISNULL(d.TOTALPRECIO, 0) ELSE 0 END`;
const SQL_DOC_NETO_CORTE = `
  CASE WHEN ${SQL_WHERE_NOCORTE} THEN (${SQL_DOC_IMPORTE_REPORTE}) ELSE 0 END`;
const SQL_LINEA_IMP_VENTA_CORTE = `
  CASE WHEN ${SQL_WHERE_NOCORTE} AND t.TIPODOC IN (${SQL_TIPODOC_VENTA_IN})
    THEN ISNULL(dp.TOTALPRECIO, 0) ELSE 0 END`;
const SQL_LINEA_IMP_DEV_CORTE = `
  CASE WHEN ${SQL_WHERE_NOCORTE} AND t.TIPODOC IN (${SQL_TIPODOC_DEV_IN})
    THEN ISNULL(dp.TOTALPRECIO, 0) ELSE 0 END`;
const SQL_LINEA_IMP_NETO_CORTE = `
  CASE WHEN ${SQL_WHERE_NOCORTE} THEN (${SQL_SIGNO_LINEA_IMPORTE}) ELSE 0 END`;
const SQL_LINEA_UNID_VENTA_CORTE = `
  CASE WHEN ${SQL_WHERE_NOCORTE} AND t.TIPODOC IN (${SQL_TIPODOC_VENTA_IN})
    THEN ISNULL(dp.TOTALUNIDADES, 0) ELSE 0 END`;
const SQL_LINEA_UNID_DEV_CORTE = `
  CASE WHEN ${SQL_WHERE_NOCORTE} AND t.TIPODOC IN (${SQL_TIPODOC_DEV_IN})
    THEN ABS(ISNULL(dp.TOTALUNIDADES, 0)) ELSE 0 END`;
const SQL_LINEA_UNID_NETO_CORTE = `
  CASE WHEN ${SQL_WHERE_NOCORTE} THEN (${SQL_SIGNO_LINEA_UNIDADES}) ELSE 0 END`;

const SQL_EMPLEADO_LABEL = `
  ISNULL(
    NULLIF(LTRIM(RTRIM(emp.NOMEMPLEADO)), ''),
    ISNULL(NULLIF(LTRIM(RTRIM(d.USUARIO)), ''), 'Sin vendedor')
  )`;

function resolveFechaDia(req) {
  const rango = resolveRango(req);
  return {
    fecha: rango.fecha || rango.desde,
    desde: rango.desde,
    hasta: rango.hasta,
  };
}

function parseCodvenParam(raw) {
  if (raw === '0' || raw === '' || raw === 'null' || raw === 'undefined') return 0;
  const n = parseInt(raw, 10);
  return Number.isFinite(n) ? n : null;
}

function mapCorteListRow(r) {
  if (!r) return null;
  return {
    ID: r.ID,
    CORRELATIVO: r.CORRELATIVO,
    FECHA: fechaIsoFromRow({ FECHA: r.FECHA }) || null,
    ANIO: r.ANIO,
    MES: r.MES,
    DIA: r.DIA,
    HORA: r.HORA,
    MINUTO: r.MINUTO,
    CODCAJA: r.CODCAJA,
    DESCAJA: r.DESCAJA || '',
    TOTALMOVIMIENTOS: Number(r.TOTALMOVIMIENTOS) || 0,
    TOTALVENTA: roundMoney(r.TOTALVENTA),
    USUARIO: r.USUARIO || '',
  };
}

router.get('/', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!isDbConfigured()) return res.status(503).json({ error: 'Base de datos no configurada' });
  const empnit = requireEmpNit(req, res);
  if (!empnit) return;

  const rango = resolveRango(req);
  const { desde, hasta } = rango;

  try {
    const pool = await req.app.locals.getDbPool();
    const baseReq = () =>
      pool.request().input('EMPNIT', sql.VarChar, empnit).input('DESDE', sql.Date, desde).input('HASTA', sql.Date, hasta);

    const [resumenRes, docsRes, prodsRes, marcasRes, cortesRes, vendedoresRes] = await Promise.all([
      baseReq().query(`
        SELECT
          SUM(CASE WHEN t.TIPODOC IN (${SQL_TIPODOC_VENTA_IN}) AND ISNULL(d.NOCORTE, 0) > 0 THEN ISNULL(d.TOTALPRECIO, 0) ELSE 0 END) AS VENTAS,
          SUM(CASE WHEN t.TIPODOC IN (${SQL_TIPODOC_DEV_IN}) AND ISNULL(d.NOCORTE, 0) > 0 THEN ISNULL(d.TOTALPRECIO, 0) ELSE 0 END) AS DEVOLUCIONES,
          SUM(CASE WHEN t.TIPODOC IN (${SQL_TIPODOC_VENTA_IN}) AND ISNULL(d.NOCORTE, 0) > 0 THEN 1 ELSE 0 END) AS DOCS_VENTA,
          SUM(CASE WHEN t.TIPODOC IN (${SQL_TIPODOC_DEV_IN}) AND ISNULL(d.NOCORTE, 0) > 0 THEN 1 ELSE 0 END) AS DOCS_DEV,
          SUM(CASE WHEN ${SQL_WHERE_NOCORTE} AND UPPER(LTRIM(RTRIM(ISNULL(d.CONCRE, 'CON')))) <> 'CRE' THEN (${SQL_DOC_IMPORTE_REPORTE}) ELSE 0 END) AS NETO_CONTADO,
          SUM(CASE WHEN ${SQL_WHERE_NOCORTE} AND UPPER(LTRIM(RTRIM(ISNULL(d.CONCRE, 'CON')))) = 'CRE' THEN (${SQL_DOC_IMPORTE_REPORTE}) ELSE 0 END) AS NETO_CREDITO
        FROM dbo.DOCUMENTOS d
        INNER JOIN dbo.TIPODOCUMENTOS t ON t.EMPNIT = d.EMPNIT AND t.CODDOC = d.CODDOC
        WHERE ${SQL_BASE_WHERE}
      `),
      baseReq().query(`
        SELECT
          d.ID, d.FECHA, d.ANIO, d.MES, d.DIA,
          d.CODDOC, d.CORRELATIVO,
          ISNULL(d.DOC_NOMCLIE, '') AS DOC_NOMCLIE,
          ISNULL(d.TOTALPRECIO, 0) AS TOTALPRECIO,
          ISNULL(d.STATUS, '') AS STATUS,
          ISNULL(d.NOCORTE, 0) AS NOCORTE,
          ISNULL(d.USUARIO, '') AS USUARIO,
          UPPER(LTRIM(RTRIM(ISNULL(d.CONCRE, 'CON')))) AS CONCRE,
          CASE WHEN UPPER(LTRIM(RTRIM(ISNULL(d.STATUS, '')))) = 'A' THEN 0 ELSE ISNULL(d.FPAGO_EFECTIVO, 0) END AS FPAGO_EFECTIVO,
          CASE WHEN UPPER(LTRIM(RTRIM(ISNULL(d.STATUS, '')))) = 'A' THEN 0 ELSE ISNULL(d.FPAGO_TARJETA, 0) END AS FPAGO_TARJETA,
          CASE WHEN UPPER(LTRIM(RTRIM(ISNULL(d.STATUS, '')))) = 'A' THEN 0 ELSE ISNULL(d.FPAGO_DEPOSITO, 0) END AS FPAGO_DEPOSITO,
          CASE WHEN UPPER(LTRIM(RTRIM(ISNULL(d.STATUS, '')))) = 'A' THEN 0 ELSE ISNULL(d.FPAGO_CHEQUE, 0) END AS FPAGO_CHEQUE,
          UPPER(LTRIM(RTRIM(ISNULL(t.TIPODOC, '')))) AS TIPODOC,
          ISNULL(t.DESDOC, '') AS DESDOC,
          (${SQL_DOC_IMPORTE_REPORTE}) AS IMPORTE
        FROM dbo.DOCUMENTOS d
        INNER JOIN dbo.TIPODOCUMENTOS t ON t.EMPNIT = d.EMPNIT AND t.CODDOC = d.CODDOC
        WHERE ${SQL_DOCS_WHERE}
        ORDER BY d.FECHA, d.CODDOC, d.CORRELATIVO
      `),
      baseReq().query(`
        SELECT
          LTRIM(RTRIM(dp.CODPROD)) AS CODPROD,
          MAX(LTRIM(RTRIM(ISNULL(dp.DESPROD, '')))) AS DESPROD,
          MAX(ISNULL(NULLIF(LTRIM(RTRIM(m.DESMARCA)), ''), 'Sin marca')) AS DESMARCA,
          SUM(${SQL_SIGNO_LINEA_UNIDADES}) AS TOTALUNIDADES,
          SUM(${SQL_SIGNO_LINEA_IMPORTE}) AS IMPORTE,
          MAX(${sqlCeroSiServicio('ISNULL(p.TIPOPROD, dp.TIPOPROD)', 'ISNULL(p.EXISTENCIA, 0)')}) AS EXISTENCIA
        FROM dbo.DOCPRODUCTOS dp
        INNER JOIN dbo.DOCUMENTOS d
          ON dp.EMPNIT = d.EMPNIT AND dp.CODDOC = d.CODDOC AND dp.CORRELATIVO = d.CORRELATIVO
        INNER JOIN dbo.TIPODOCUMENTOS t ON t.EMPNIT = d.EMPNIT AND t.CODDOC = d.CODDOC
        LEFT JOIN dbo.PRODUCTOS p
          ON p.EMPNIT = dp.EMPNIT AND LTRIM(RTRIM(p.CODPROD)) = LTRIM(RTRIM(dp.CODPROD))
        LEFT JOIN dbo.Marcas m ON m.EMPNIT = p.EMPNIT AND m.CODMARCA = p.CODMARCA
        WHERE ${SQL_BASE_WHERE}
          ${SQL_DOC_CON_CORTE}
        GROUP BY LTRIM(RTRIM(dp.CODPROD))
        ORDER BY SUM(${SQL_SIGNO_LINEA_IMPORTE}) DESC, LTRIM(RTRIM(dp.CODPROD))
      `),
      baseReq().query(`
        SELECT
          ISNULL(p.CODMARCA, 0) AS CODMARCA,
          ISNULL(NULLIF(LTRIM(RTRIM(m.DESMARCA)), ''), 'Sin marca') AS DESMARCA,
          SUM(${SQL_SIGNO_LINEA_UNIDADES}) AS TOTALUNIDADES,
          SUM(${SQL_SIGNO_LINEA_IMPORTE}) AS IMPORTE
        FROM dbo.DOCPRODUCTOS dp
        INNER JOIN dbo.DOCUMENTOS d
          ON dp.EMPNIT = d.EMPNIT AND dp.CODDOC = d.CODDOC AND dp.CORRELATIVO = d.CORRELATIVO
        INNER JOIN dbo.TIPODOCUMENTOS t ON t.EMPNIT = d.EMPNIT AND t.CODDOC = d.CODDOC
        LEFT JOIN dbo.PRODUCTOS p
          ON p.EMPNIT = dp.EMPNIT AND LTRIM(RTRIM(p.CODPROD)) = LTRIM(RTRIM(dp.CODPROD))
        LEFT JOIN dbo.Marcas m ON m.EMPNIT = p.EMPNIT AND m.CODMARCA = p.CODMARCA
        WHERE ${SQL_BASE_WHERE}
          ${SQL_DOC_CON_CORTE}
        GROUP BY ISNULL(p.CODMARCA, 0), ISNULL(NULLIF(LTRIM(RTRIM(m.DESMARCA)), ''), 'Sin marca')
        ORDER BY SUM(${SQL_SIGNO_LINEA_IMPORTE}) DESC, DESMARCA
      `),
      baseReq().query(`
        SELECT
          c.ID, c.CORRELATIVO, c.FECHA, c.ANIO, c.MES, c.DIA, c.HORA, c.MINUTO,
          c.CODCAJA, c.TOTALMOVIMIENTOS, c.TOTALVENTA, c.USUARIO,
          ISNULL(cj.DESCAJA, '') AS DESCAJA
        FROM dbo.CORTES c
        LEFT JOIN dbo.Cajas cj ON cj.EMPNIT = c.EMPNIT AND cj.CODCAJA = c.CODCAJA
        WHERE c.EMPNIT = @EMPNIT
          AND CAST(c.FECHA AS DATE) BETWEEN @DESDE AND @HASTA
        ORDER BY c.FECHA DESC, c.HORA DESC, c.MINUTO DESC, c.ID DESC
      `),
      baseReq().query(`
        SELECT
          ISNULL(d.CODVEN, 0) AS CODVEN,
          MAX(${SQL_EMPLEADO_LABEL}) AS EMPLEADO,
          SUM(CASE WHEN ${SQL_WHERE_NOCORTE} AND ${SQL_DOC_NO_ANULADO}
            AND t.TIPODOC IN (${SQL_TIPODOC_FACTURA_CNT_IN}) THEN 1 ELSE 0 END) AS FACTURAS,
          SUM((${SQL_IMPORTE_VENTA_CORTE})) AS IMPORTE_VENTAS,
          SUM((${SQL_IMPORTE_DEV_CORTE})) AS DEVOLUCIONES,
          SUM((${SQL_DOC_NETO_CORTE})) AS TOTAL
        FROM dbo.DOCUMENTOS d
        INNER JOIN dbo.TIPODOCUMENTOS t ON t.EMPNIT = d.EMPNIT AND t.CODDOC = d.CODDOC
        LEFT JOIN dbo.Empleados emp ON emp.EMPNIT = d.EMPNIT AND emp.CODEMPLEADO = d.CODVEN
        WHERE ${SQL_BASE_WHERE}
        GROUP BY ISNULL(d.CODVEN, 0)
        HAVING
          SUM(CASE WHEN ${SQL_WHERE_NOCORTE} AND ${SQL_DOC_NO_ANULADO}
            AND t.TIPODOC IN (${SQL_TIPODOC_FACTURA_CNT_IN}) THEN 1 ELSE 0 END) > 0
          OR SUM((${SQL_IMPORTE_VENTA_CORTE})) <> 0
          OR SUM((${SQL_IMPORTE_DEV_CORTE})) <> 0
          OR SUM((${SQL_DOC_NETO_CORTE})) <> 0
        ORDER BY SUM((${SQL_DOC_NETO_CORTE})) DESC, MIN(${SQL_EMPLEADO_LABEL})
      `),
    ]);

    const r = resumenRes.recordset[0] || {};
    const ventas = roundMoney(r.VENTAS);
    const devoluciones = roundMoney(r.DEVOLUCIONES);
    const neto = roundMoney(ventas - devoluciones);
    const netoContado = roundMoney(r.NETO_CONTADO);
    const netoCredito = roundMoney(r.NETO_CREDITO);

    const documentos = normalizeDocumentoRows(docsRes.recordset || []).map((row) => {
      const concre = String(row.CONCRE || 'CON').trim().toUpperCase();
      const nocorte = Number(row.NOCORTE) || 0;
      return {
        ID: row.ID,
        FECHA: fechaIsoFromRow(row) || null,
        CODDOC: row.CODDOC,
        CORRELATIVO: row.CORRELATIVO,
        CLIENTE: row.DOC_NOMCLIE || '',
        USUARIO: String(row.USUARIO || '').trim(),
        CONCRE: concre === 'CRE' ? 'CRE' : 'CON',
        TIPODOC: String(row.TIPODOC || '').trim().toUpperCase(),
        DESDOC: row.DESDOC || '',
        TOTALPRECIO: roundMoney(row.TOTALPRECIO),
        IMPORTE: roundMoney(row.IMPORTE),
        NOCORTE: nocorte,
        SIN_CORTE: nocorte <= 0,
        STATUS: String(row.STATUS || '').trim().toUpperCase(),
        FPAGO_EFECTIVO: roundMoney(row.FPAGO_EFECTIVO),
        FPAGO_TARJETA: roundMoney(row.FPAGO_TARJETA),
        FPAGO_DEPOSITO: roundMoney(row.FPAGO_DEPOSITO),
        FPAGO_CHEQUE: roundMoney(row.FPAGO_CHEQUE),
      };
    });

    const productos = (prodsRes.recordset || []).map((row) => ({
      CODPROD: row.CODPROD,
      DESPROD: row.DESPROD || '',
      DESMARCA: row.DESMARCA || 'Sin marca',
      TOTALUNIDADES: roundQty(row.TOTALUNIDADES),
      IMPORTE: roundMoney(row.IMPORTE),
      EXISTENCIA: roundQty(row.EXISTENCIA),
    }));

    const marcas = (marcasRes.recordset || []).map((row) => ({
      CODMARCA: row.CODMARCA,
      DESMARCA: row.DESMARCA || 'Sin marca',
      TOTALUNIDADES: roundQty(row.TOTALUNIDADES),
      IMPORTE: roundMoney(row.IMPORTE),
    }));

    const cortes = (cortesRes.recordset || []).map(mapCorteListRow).filter(Boolean);

    const vendedores = (vendedoresRes.recordset || []).map((row) => ({
      CODVEN: Number(row.CODVEN) || 0,
      EMPLEADO: row.EMPLEADO || 'Sin vendedor',
      FACTURAS: Number(row.FACTURAS) || 0,
      IMPORTE_VENTAS: roundMoney(row.IMPORTE_VENTAS),
      DEVOLUCIONES: roundMoney(row.DEVOLUCIONES),
      TOTAL: roundMoney(row.TOTAL),
    }));

    res.json({
      desde,
      hasta,
      fecha: rango.fecha || desde,
      resumen: {
        ventas,
        devoluciones,
        neto,
        docsVenta: Number(r.DOCS_VENTA) || 0,
        docsDev: Number(r.DOCS_DEV) || 0,
        netoContado,
        netoCredito,
      },
      documentos,
      productos,
      marcas,
      cortes,
      vendedores,
    });
  } catch (err) {
    console.warn('[API GET /reportes-usuarios]', err.message);
    res.status(500).json({ error: err.message });
  }
});

/** Productos vendidos por vendedor (día del reporte). */
router.get('/vendedores/:codven/productos', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!isDbConfigured()) return res.status(503).json({ error: 'Base de datos no configurada' });
  const empnit = requireEmpNit(req, res);
  if (!empnit) return;

  const codven = parseCodvenParam(req.params.codven);
  if (codven === null) return res.status(400).json({ error: 'Vendedor inválido' });

  const { desde, hasta } = resolveFechaDia(req);

  try {
    const pool = await req.app.locals.getDbPool();
    const result = await pool
      .request()
      .input('EMPNIT', sql.VarChar, empnit)
      .input('DESDE', sql.Date, desde)
      .input('HASTA', sql.Date, hasta)
      .input('CODVEN', sql.Int, codven)
      .query(`
        SELECT
          LTRIM(RTRIM(dp.CODPROD)) AS CODPROD,
          MAX(LTRIM(RTRIM(ISNULL(dp.DESPROD, '')))) AS DESPROD,
          SUM((${SQL_LINEA_UNID_NETO_CORTE})) AS TOTALUNIDADES,
          SUM((${SQL_LINEA_IMP_VENTA_CORTE})) AS VENTA,
          SUM((${SQL_LINEA_IMP_DEV_CORTE})) AS DEVOLUCION,
          SUM((${SQL_LINEA_IMP_NETO_CORTE})) AS TOTAL
        FROM dbo.DOCPRODUCTOS dp
        INNER JOIN dbo.DOCUMENTOS d
          ON dp.EMPNIT = d.EMPNIT AND dp.CODDOC = d.CODDOC AND dp.CORRELATIVO = d.CORRELATIVO
        INNER JOIN dbo.TIPODOCUMENTOS t ON t.EMPNIT = d.EMPNIT AND t.CODDOC = d.CODDOC
        WHERE ${SQL_BASE_WHERE}
          AND ISNULL(d.CODVEN, 0) = @CODVEN
        GROUP BY LTRIM(RTRIM(dp.CODPROD))
        HAVING
          SUM((${SQL_LINEA_IMP_VENTA_CORTE})) <> 0
          OR SUM((${SQL_LINEA_IMP_DEV_CORTE})) <> 0
        ORDER BY SUM((${SQL_LINEA_IMP_NETO_CORTE})) DESC, DESPROD
      `);

    const empleadoRes = await pool
      .request()
      .input('EMPNIT', sql.VarChar, empnit)
      .input('CODVEN', sql.Int, codven)
      .query(`
        SELECT TOP 1 LTRIM(RTRIM(ISNULL(NOMEMPLEADO, ''))) AS NOMEMPLEADO
        FROM dbo.Empleados
        WHERE EMPNIT = @EMPNIT AND CODEMPLEADO = @CODVEN
      `);

    const productos = (result.recordset || []).map((row) => ({
      CODPROD: row.CODPROD,
      DESPROD: row.DESPROD || '',
      TOTALUNIDADES: roundQty(row.TOTALUNIDADES),
      VENTA: roundMoney(row.VENTA),
      DEVOLUCION: roundMoney(row.DEVOLUCION),
      TOTAL: roundMoney(row.TOTAL),
    }));

    res.json({
      codven,
      empleado: empleadoRes.recordset[0]?.NOMEMPLEADO || (codven === 0 ? 'Sin vendedor' : `Vendedor ${codven}`),
      fecha: desde,
      productos,
    });
  } catch (err) {
    console.warn('[API GET /reportes-usuarios/vendedores/:codven/productos]', err.message);
    res.status(500).json({ error: err.message });
  }
});

/** Facturas del día que incluyen un producto (línea). */
router.get('/productos/:codprod/documentos', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!isDbConfigured()) return res.status(503).json({ error: 'Base de datos no configurada' });
  const empnit = requireEmpNit(req, res);
  if (!empnit) return;

  const codprod = String(req.params.codprod || '').trim();
  if (!codprod) return res.status(400).json({ error: 'Código de producto requerido' });

  const { desde, hasta } = resolveFechaDia(req);

  try {
    const pool = await req.app.locals.getDbPool();
    const result = await pool
      .request()
      .input('EMPNIT', sql.VarChar, empnit)
      .input('DESDE', sql.Date, desde)
      .input('HASTA', sql.Date, hasta)
      .input('CODPROD', sql.VarChar, codprod)
      .query(`
        SELECT
          d.CODDOC,
          d.CORRELATIVO,
          d.HORA,
          d.MINUTO,
          ISNULL(d.NOCORTE, 0) AS NOCORTE,
          UPPER(LTRIM(RTRIM(ISNULL(d.STATUS, '')))) AS STATUS,
          ISNULL(d.DOC_NOMCLIE, '') AS DOC_NOMCLIE,
          ${SQL_EMPLEADO_LABEL} AS EMPLEADO,
          SUM((${SQL_LINEA_UNID_NETO_CORTE})) AS TOTALUNIDADES,
          SUM((${SQL_LINEA_IMP_NETO_CORTE})) AS IMPORTE
        FROM dbo.DOCPRODUCTOS dp
        INNER JOIN dbo.DOCUMENTOS d
          ON dp.EMPNIT = d.EMPNIT AND dp.CODDOC = d.CODDOC AND dp.CORRELATIVO = d.CORRELATIVO
        INNER JOIN dbo.TIPODOCUMENTOS t ON t.EMPNIT = d.EMPNIT AND t.CODDOC = d.CODDOC
        LEFT JOIN dbo.Empleados emp ON emp.EMPNIT = d.EMPNIT AND emp.CODEMPLEADO = d.CODVEN
        WHERE ${SQL_BASE_WHERE}
          AND LTRIM(RTRIM(dp.CODPROD)) = LTRIM(RTRIM(@CODPROD))
        GROUP BY
          d.CODDOC, d.CORRELATIVO, d.HORA, d.MINUTO, d.NOCORTE, d.STATUS, d.DOC_NOMCLIE, ${SQL_EMPLEADO_LABEL}
        ORDER BY d.HORA, d.MINUTO, d.CODDOC, d.CORRELATIVO
      `);

    const rows = (result.recordset || []).map((row) => {
      const nocorte = Number(row.NOCORTE) || 0;
      const sinCorte = nocorte <= 0;
      return {
        EMPLEADO: row.EMPLEADO || '—',
        CODDOC: row.CODDOC,
        CORRELATIVO: row.CORRELATIVO,
        HORA: row.HORA,
        MINUTO: row.MINUTO,
        CLIENTE: row.DOC_NOMCLIE || '',
        TOTALUNIDADES: sinCorte ? 0 : roundQty(row.TOTALUNIDADES),
        IMPORTE: sinCorte ? 0 : roundMoney(row.IMPORTE),
        SIN_CORTE: sinCorte,
        NOCORTE: nocorte,
      };
    });

    res.json({
      codprod,
      fecha: desde,
      rows,
    });
  } catch (err) {
    console.warn('[API GET /reportes-usuarios/productos/:codprod/documentos]', err.message);
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;