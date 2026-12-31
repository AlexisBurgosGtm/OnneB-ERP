/**
 * Resuelve carta vs ticket: TIPODOCUMENTOS.FORMATO_IMP (NINGUNO/CARTA/TICKET) o config general.
 */
const sql = require('mssql');
const { getSettingFormatoImpresion, SETTING_OPCION } = require('./settings');

let _hasFormatoImpCol = null;

async function tipodocumentosHasFormatoImp(pool) {
  if (_hasFormatoImpCol !== null) return _hasFormatoImpCol;
  if (!pool) {
    _hasFormatoImpCol = false;
    return false;
  }
  try {
    const r = await pool.request().query(`
      SELECT CASE WHEN COL_LENGTH('dbo.TIPODOCUMENTOS', 'FORMATO_IMP') IS NOT NULL THEN 1 ELSE 0 END AS ok
    `);
    _hasFormatoImpCol = Number(r.recordset[0]?.ok) === 1;
  } catch {
    _hasFormatoImpCol = false;
  }
  return _hasFormatoImpCol;
}

function normalizeFormatoImp(raw) {
  const v = String(raw ?? 'NINGUNO')
    .trim()
    .toUpperCase();
  if (v === 'TICKET') return 'TICKET';
  if (v === 'CARTA') return 'CARTA';
  return 'NINGUNO';
}

function normalizePapelImpresion(raw) {
  return String(raw || 'CARTA').trim().toUpperCase() === 'TICKET' ? 'TICKET' : 'CARTA';
}

async function loadFormatoImpTipodocumento(pool, empnit, coddoc) {
  if (!pool || !empnit || !coddoc) return 'NINGUNO';
  if (!(await tipodocumentosHasFormatoImp(pool))) return 'NINGUNO';
  const cod = String(coddoc).trim();
  if (!cod) return 'NINGUNO';
  try {
    const r = await pool
      .request()
      .input('EMPNIT', sql.VarChar, empnit)
      .input('CODDOC', sql.VarChar, cod)
      .query(`
        SELECT TOP 1 FORMATO_IMP
        FROM dbo.TIPODOCUMENTOS
        WHERE EMPNIT = @EMPNIT AND LTRIM(RTRIM(CODDOC)) = LTRIM(RTRIM(@CODDOC))
      `);
    return normalizeFormatoImp(r.recordset[0]?.FORMATO_IMP);
  } catch {
    return 'NINGUNO';
  }
}

async function resolvePapelImpresionDocumento(pool, empnit, coddoc) {
  const imp = await loadFormatoImpTipodocumento(pool, empnit, coddoc);
  if (imp === 'TICKET' || imp === 'CARTA') return imp;
  const globalFmt = await getSettingFormatoImpresion(pool, SETTING_OPCION.FORMATO_IMPRESION);
  return normalizePapelImpresion(globalFmt);
}

module.exports = {
  normalizeFormatoImp,
  normalizePapelImpresion,
  tipodocumentosHasFormatoImp,
  loadFormatoImpTipodocumento,
  resolvePapelImpresionDocumento,
};