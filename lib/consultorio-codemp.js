/**
 * Código de empleado (médico) en sesión — consultorio.
 */
const sql = require('mssql');

/** @type {Map<string, boolean>} */
const columnExistsCache = new Map();

function poolCacheKey(pool) {
  const cfg = pool.config || pool.connectedPool?.config || {};
  return String(cfg.database || cfg.server || 'default');
}

async function tableHasColumn(pool, tableName, columnName) {
  const key = `${poolCacheKey(pool)}:dbo.${tableName}:${columnName}`;
  if (columnExistsCache.has(key)) return columnExistsCache.get(key);
  let ok = false;
  try {
    const r = await pool
      .request()
      .input('tableName', sql.NVarChar, tableName)
      .input('columnName', sql.NVarChar, columnName)
      .query(`
        SELECT 1 AS ok
        FROM sys.columns c
        INNER JOIN sys.objects o ON c.object_id = o.object_id
        WHERE o.type = 'U'
          AND SCHEMA_NAME(o.schema_id) = 'dbo'
          AND o.name = @tableName
          AND c.name = @columnName
      `);
    ok = (r.recordset || []).length > 0;
  } catch {
    ok = false;
  }
  columnExistsCache.set(key, ok);
  return ok;
}

function invalidateColumnCache(pool, tableName, columnName) {
  const key = `${poolCacheKey(pool)}:dbo.${tableName}:${columnName}`;
  columnExistsCache.set(key, false);
}

function parseCodempleadoFromReq(req) {
  return parseInt(
    String(
      req.query?.codempleado ||
        req.headers['x-cod-empleado'] ||
        req.headers['x-medico-codempleado'] ||
        req.body?.codempleado ||
        ''
    ).trim(),
    10
  );
}

/** Médico explícito (selector / query) — no usa cabecera de sesión (secretaría). */
function parseCodempleadoMedicoContext(req) {
  const raw =
    req.query?.codempleado ??
    req.query?.codMedico ??
    req.body?.codempleado ??
    req.body?.codMedico ??
    '';
  const cod = parseInt(String(raw).trim(), 10);
  return Number.isFinite(cod) && cod > 0 ? cod : null;
}

function requireCodempleadoFromReq(req, res) {
  const cod = parseCodempleadoFromReq(req);
  if (!Number.isFinite(cod) || cod <= 0) {
    if (res) res.status(400).json({ error: 'codempleado requerido' });
    return null;
  }
  return cod;
}

function pacientePerteneceMedico(row, codMedico) {
  const cod = parseInt(String(codMedico ?? '').trim(), 10);
  if (!Number.isFinite(cod) || cod <= 0) return false;
  if (!row) return false;
  if (row.CODEMP == null || row.CODEMP === '') return false;
  return Number(row.CODEMP) === cod;
}

async function pacientesTieneCodempCol(pool) {
  return tableHasColumn(pool, 'CONSULTORIO_PACIENTES', 'CODEMP');
}

async function consultasTieneCodempleadoCol(pool) {
  return tableHasColumn(pool, 'CONSULTORIO_CONSULTAS', 'CODEMPLEADO');
}

async function consultasTieneFechaProximaCol(pool) {
  return tableHasColumn(pool, 'CONSULTORIO_CONSULTAS', 'FECHA_PROXIMA_CITA');
}

/** Solo para recetas/documentos; el listado de consultas no usa DOCUMENTOS.CODEMP. */
async function documentosTieneCodempCol(pool) {
  return tableHasColumn(pool, 'DOCUMENTOS', 'CODEMP');
}

module.exports = {
  parseCodempleadoFromReq,
  parseCodempleadoMedicoContext,
  requireCodempleadoFromReq,
  pacientePerteneceMedico,
  tableHasColumn,
  pacientesTieneCodempCol,
  consultasTieneCodempleadoCol,
  consultasTieneFechaProximaCol,
  documentosTieneCodempCol,
  invalidateColumnCache,
};