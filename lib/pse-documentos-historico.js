/**
 * Histórico de líneas PSE (CODPROD PSE*) en documentos de venta/receta/pedido/cotización.
 */
const sql = require('mssql');
const { STATUS_ANULADO } = require('./documento-status');
const { TIPODOC_FPC } = require('./tipodoc-fpc');

const TIPODOC_PSE_HISTORICO = [
  'REC',
  'ENV',
  'PED',
  'COT',
  'FAC',
  TIPODOC_FPC,
  'FEF',
  'FES',
  'FEC',
];

const SQL_TIPODOC_PSE_HISTORICO_IN = TIPODOC_PSE_HISTORICO.map((t) => `'${String(t).replace(/'/g, "''")}'`).join(
  ', '
);

const PSE_LINE_FILTER = `LEFT(UPPER(LTRIM(RTRIM(ISNULL(l.CODPROD, '')))), 3) = 'PSE'`;

const DEFAULT_LIMIT = 1500;
const MAX_LIMIT = 5000;

function parseHistoricoLimit(raw) {
  const n = parseInt(String(raw ?? ''), 10);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_LIMIT;
  return Math.min(n, MAX_LIMIT);
}

/**
 * @param {import('mssql').ConnectionPool} pool
 * @param {object} opts
 * @param {string} opts.empnit
 * @param {Date|string} opts.desde
 * @param {Date|string} opts.hasta
 * @param {number} [opts.limit]
 */
async function listPseDocumentosHistorico(pool, { empnit, desde, hasta, limit }) {
  const empnitTrim = String(empnit || '').trim();
  if (!empnitTrim) throw new Error('EMPNIT requerido');
  if (!desde || !hasta) throw new Error('Rango de fechas requerido (desde y hasta)');

  const top = parseHistoricoLimit(limit);
  const req = pool.request();
  req.timeout = 120000;
  req.input('EMPNIT', sql.VarChar, empnitTrim);
  req.input('DESDE', sql.Date, desde);
  req.input('HASTA', sql.Date, hasta);
  req.input('LIMIT', sql.Int, top);

  const countRes = await req.query(`
    SELECT COUNT(*) AS total
    FROM dbo.DOCPRODUCTOS l
    INNER JOIN dbo.DOCUMENTOS d
      ON d.EMPNIT = l.EMPNIT AND d.CODDOC = l.CODDOC AND d.CORRELATIVO = l.CORRELATIVO
    INNER JOIN dbo.TIPODOCUMENTOS t
      ON t.EMPNIT = d.EMPNIT AND t.CODDOC = d.CODDOC
    WHERE d.EMPNIT = @EMPNIT
      AND d.FECHA >= @DESDE AND d.FECHA <= @HASTA
      AND ISNULL(d.STATUS, '') <> '${STATUS_ANULADO}'
      AND UPPER(LTRIM(RTRIM(ISNULL(t.TIPODOC, '')))) IN (${SQL_TIPODOC_PSE_HISTORICO_IN})
      AND ${PSE_LINE_FILTER}
  `);
  const total = Number(countRes.recordset?.[0]?.total) || 0;

  const listReq = pool.request();
  listReq.timeout = 120000;
  listReq.input('EMPNIT', sql.VarChar, empnitTrim);
  listReq.input('DESDE', sql.Date, desde);
  listReq.input('HASTA', sql.Date, hasta);
  listReq.input('LIMIT', sql.Int, top);

  const listRes = await listReq.query(`
    SELECT TOP (@LIMIT)
      LTRIM(RTRIM(ISNULL(emp.NOMEMPLEADO, ''))) AS NOMEMPLEADO,
      LTRIM(RTRIM(ISNULL(d.USUARIO, ''))) AS USUARIO,
      d.FECHA,
      d.HORA,
      d.MINUTO,
      d.CODDOC,
      d.CORRELATIVO,
      LTRIM(RTRIM(ISNULL(l.DESPROD, ''))) AS DESPROD,
      ISNULL(l.TOTALUNIDADES, 0) AS TOTALUNIDADES,
      ISNULL(l.COSTO, 0) AS COSTO,
      ISNULL(l.PRECIO, 0) AS PRECIO,
      UPPER(LTRIM(RTRIM(ISNULL(t.TIPODOC, '')))) AS TIPODOC
    FROM dbo.DOCPRODUCTOS l
    INNER JOIN dbo.DOCUMENTOS d
      ON d.EMPNIT = l.EMPNIT AND d.CODDOC = l.CODDOC AND d.CORRELATIVO = l.CORRELATIVO
    INNER JOIN dbo.TIPODOCUMENTOS t
      ON t.EMPNIT = d.EMPNIT AND t.CODDOC = d.CODDOC
    LEFT JOIN dbo.Empleados emp
      ON emp.EMPNIT = d.EMPNIT AND emp.CODEMPLEADO = d.CODVEN
    WHERE d.EMPNIT = @EMPNIT
      AND d.FECHA >= @DESDE AND d.FECHA <= @HASTA
      AND ISNULL(d.STATUS, '') <> '${STATUS_ANULADO}'
      AND UPPER(LTRIM(RTRIM(ISNULL(t.TIPODOC, '')))) IN (${SQL_TIPODOC_PSE_HISTORICO_IN})
      AND ${PSE_LINE_FILTER}
    ORDER BY d.FECHA DESC, d.HORA DESC, d.MINUTO DESC, d.CODDOC DESC, d.CORRELATIVO DESC, l.ID DESC
  `);

  const rows = (listRes.recordset || []).map((r) => ({
    EMPLEADO:
      String(r.NOMEMPLEADO || '').trim() || String(r.USUARIO || '').trim() || '—',
    FECHA: r.FECHA,
    HORA: r.HORA,
    MINUTO: r.MINUTO,
    CODDOC: r.CODDOC,
    CORRELATIVO: r.CORRELATIVO,
    DESPROD: r.DESPROD,
    TOTALUNIDADES: Number(r.TOTALUNIDADES) || 0,
    COSTO: Number(r.COSTO) || 0,
    PRECIO: Number(r.PRECIO) || 0,
    TIPODOC: r.TIPODOC,
  }));

  return {
    rows,
    total,
    truncated: total > rows.length,
    limit: top,
    tipodocs: TIPODOC_PSE_HISTORICO,
  };
}

module.exports = {
  TIPODOC_PSE_HISTORICO,
  listPseDocumentosHistorico,
  DEFAULT_LIMIT,
  MAX_LIMIT,
};