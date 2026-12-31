const sql = require('mssql');
const { STATUS_ANULADO } = require('./documento-status');
const { SQL_COL_DESMARCA, SQL_JOIN_MARCA_DESDE_LINEA } = require('./doc-lineas-marca');

const TIPODOC = 'INF';

function normalizeCodembarque(raw) {
  return String(raw ?? '').trim();
}

function isCodembarqueValido(raw) {
  const s = normalizeCodembarque(raw);
  if (!s) return false;
  return s.toUpperCase() !== 'SN';
}

async function hasExistenciaSistemaColumn(pool) {
  const r = await pool.request().query(`SELECT COL_LENGTH('dbo.DOCPRODUCTOS', 'EXISTENCIA_SISTEMA') AS LEN`);
  return r.recordset[0]?.LEN != null;
}

async function fetchCodembarquesInventario(pool, empnit, mes, anio) {
  const result = await pool
    .request()
    .input('EMPNIT', sql.VarChar, empnit)
    .input('MES', sql.Int, mes)
    .input('ANIO', sql.Int, anio)
    .input('ANULADO', sql.VarChar, STATUS_ANULADO)
    .query(`
      SELECT DISTINCT LTRIM(RTRIM(d.CODEMBARQUE)) AS CODEMBARQUE
      FROM dbo.DOCUMENTOS d
      JOIN dbo.TIPODOCUMENTOS t ON d.CODDOC = t.CODDOC AND d.EMPNIT = t.EMPNIT
      WHERE d.EMPNIT = @EMPNIT
        AND t.TIPODOC = '${TIPODOC}'
        AND d.MES = @MES AND d.ANIO = @ANIO
        AND d.STATUS <> @ANULADO
        AND LTRIM(RTRIM(ISNULL(d.CODEMBARQUE, ''))) <> ''
        AND UPPER(LTRIM(RTRIM(d.CODEMBARQUE))) <> 'SN'
      ORDER BY LTRIM(RTRIM(d.CODEMBARQUE))
    `);
  return (result.recordset || []).map((r) => normalizeCodembarque(r.CODEMBARQUE)).filter(Boolean);
}

/**
 * Todas las líneas DOCPRODUCTOS de documentos INF con el mismo CODEMBARQUE (sin fusionar productos).
 */
async function fetchLineasAgrupadasCodembarque(pool, empnit, opts) {
  const mes = Number(opts.mes);
  const anio = Number(opts.anio);
  const codembarque = normalizeCodembarque(opts.codembarque);
  if (!empnit || !isCodembarqueValido(codembarque) || !Number.isFinite(mes) || !Number.isFinite(anio)) {
    return { codembarque, documentos: 0, rows: [] };
  }

  const hasExist = await hasExistenciaSistemaColumn(pool);
  const existCol = hasExist ? 'l.EXISTENCIA_SISTEMA,' : '';

  const result = await pool
    .request()
    .input('EMPNIT', sql.VarChar, empnit)
    .input('MES', sql.Int, mes)
    .input('ANIO', sql.Int, anio)
    .input('CODEMBARQUE', sql.VarChar, codembarque)
    .input('ANULADO', sql.VarChar, STATUS_ANULADO)
    .query(`
      SELECT
        d.CODDOC,
        d.CORRELATIVO,
        d.FECHA,
        d.STATUS,
        d.USUARIO,
        d.OBS,
        d.CODEMBARQUE,
        l.Id AS LINE_ID,
        l.CODPROD,
        l.DESPROD,
        l.CODMEDIDA,
        l.CANTIDADBONIF AS CONTEO,
        ${existCol}
        l.CANTIDAD AS AJUSTE,
        l.COSTO,
        l.TOTALCOSTO,
        l.TIPOM,
        ${SQL_COL_DESMARCA}
      FROM dbo.DOCUMENTOS d
      JOIN dbo.TIPODOCUMENTOS t ON d.CODDOC = t.CODDOC AND d.EMPNIT = t.EMPNIT
      JOIN dbo.DOCPRODUCTOS l
        ON l.EMPNIT = d.EMPNIT AND l.CODDOC = d.CODDOC AND l.CORRELATIVO = d.CORRELATIVO
      ${SQL_JOIN_MARCA_DESDE_LINEA}
      WHERE d.EMPNIT = @EMPNIT
        AND t.TIPODOC = '${TIPODOC}'
        AND d.MES = @MES AND d.ANIO = @ANIO
        AND d.STATUS <> @ANULADO
        AND LTRIM(RTRIM(d.CODEMBARQUE)) = @CODEMBARQUE
        AND ISNULL(l.TIPOPROD, 'P') <> 'S'
      ORDER BY d.CODDOC, d.CORRELATIVO, l.Id
    `);

  const rows = result.recordset || [];
  const docKeys = new Set();
  for (const r of rows) {
    docKeys.add(`${r.CODDOC}|${r.CORRELATIVO}`);
  }

  return {
    codembarque,
    mes,
    anio,
    documentos: docKeys.size,
    lineas: rows.length,
    rows,
  };
}

module.exports = {
  normalizeCodembarque,
  isCodembarqueValido,
  fetchCodembarquesInventario,
  fetchLineasAgrupadasCodembarque,
};