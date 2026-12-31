const sql = require('mssql');
const {
  STATUS_OPERADO,
  STATUS_BLOQUEADO,
  normalizeStatus,
} = require('./documento-status');

/** Tipos con bloqueo desde el listado del módulo (compras, inventario, cotizaciones, etc.). */
const TIPODOCS_BLOQUEO_LISTA = new Set(['COM', 'COP', 'OCM', 'ENT', 'SAL', 'COT']);

async function loadDocumentoTipodocStatus(pool, empnit, coddoc, correlativo) {
  const result = await pool
    .request()
    .input('EMPNIT', sql.VarChar, empnit)
    .input('CODDOC', sql.VarChar, coddoc)
    .input('CORRELATIVO', sql.Decimal(18, 0), correlativo)
    .query(`
      SELECT d.STATUS, UPPER(LTRIM(RTRIM(ISNULL(t.TIPODOC, '')))) AS TIPODOC
      FROM dbo.DOCUMENTOS d
      LEFT JOIN dbo.TIPODOCUMENTOS t ON t.EMPNIT = d.EMPNIT AND t.CODDOC = d.CODDOC
      WHERE d.EMPNIT = @EMPNIT AND d.CODDOC = @CODDOC AND d.CORRELATIVO = @CORRELATIVO
    `);
  return result.recordset[0] || null;
}

async function desbloquearDocumento(pool, empnit, coddoc, correlativo) {
  const row = await loadDocumentoTipodocStatus(pool, empnit, coddoc, correlativo);
  if (!row) {
    const err = new Error('Documento no encontrado');
    err.statusCode = 404;
    throw err;
  }
  const status = normalizeStatus(row.STATUS);
  const tipodoc = String(row.TIPODOC || '').trim().toUpperCase();
  if (!TIPODOCS_BLOQUEO_LISTA.has(tipodoc)) {
    const err = new Error('Este tipo de documento no admite desbloqueo desde Archivo');
    err.statusCode = 400;
    throw err;
  }
  if (status !== STATUS_BLOQUEADO) {
    const err = new Error('El documento no está bloqueado');
    err.statusCode = 400;
    throw err;
  }
  const result = await pool
    .request()
    .input('EMPNIT', sql.VarChar, empnit)
    .input('CODDOC', sql.VarChar, coddoc)
    .input('CORRELATIVO', sql.Decimal(18, 0), correlativo)
    .query(`
      UPDATE dbo.DOCUMENTOS SET STATUS = '${STATUS_OPERADO}'
      WHERE EMPNIT = @EMPNIT AND CODDOC = @CODDOC AND CORRELATIVO = @CORRELATIVO
        AND STATUS = '${STATUS_BLOQUEADO}'
    `);
  if (!result.rowsAffected[0]) {
    const err = new Error('No se pudo desbloquear el documento');
    err.statusCode = 404;
    throw err;
  }
  return { ok: true, STATUS: STATUS_OPERADO };
}

module.exports = {
  TIPODOCS_BLOQUEO_LISTA,
  desbloquearDocumento,
};