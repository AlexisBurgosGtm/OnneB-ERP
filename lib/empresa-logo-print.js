/**
 * Logo de empresa para impresión / vista previa (evita megabytes de data URL en HTML).
 */

function detectMimeFromHex(hex) {
  const h = String(hex || '')
    .trim()
    .replace(/^0x/i, '')
    .toUpperCase();
  if (h.startsWith('89504E47')) return 'image/png';
  if (h.startsWith('FFD8FF')) return 'image/jpeg';
  if (h.startsWith('47494638')) return 'image/gif';
  if (h.startsWith('52494646')) return 'image/webp';
  return 'image/png';
}

function hexToBuffer(hex) {
  const raw = String(hex || '')
    .trim()
    .replace(/^0x/i, '')
    .replace(/\s/g, '');
  if (!raw || raw.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(raw)) return null;
  try {
    return Buffer.from(raw, 'hex');
  } catch {
    return null;
  }
}

function empresaLogoFilePath(empnit) {
  const nit = String(empnit || '').trim();
  if (!nit) return '';
  return `/api/empresas/${encodeURIComponent(nit)}/logo/file`;
}

let logoColumnCache;

async function resolveLogoColumn(pool) {
  if (logoColumnCache !== undefined) return logoColumnCache;
  try {
    const r = await pool.request().query(`
      SELECT COLUMN_NAME
      FROM INFORMATION_SCHEMA.COLUMNS
      WHERE TABLE_SCHEMA = 'dbo' AND TABLE_NAME = 'Empresas'
        AND COLUMN_NAME IN ('LOGO', 'EMPLOGO')
    `);
    const names = new Set(
      r.recordset.map((row) => String(row.COLUMN_NAME || '').trim().toUpperCase())
    );
    if (names.has('LOGO')) logoColumnCache = 'LOGO';
    else if (names.has('EMPLOGO')) logoColumnCache = 'EMPLOGO';
    else logoColumnCache = false;
  } catch {
    logoColumnCache = false;
  }
  return logoColumnCache;
}

async function loadEmpresaLogoBinary(pool, empnit) {
  const logoCol = await resolveLogoColumn(pool);
  if (!logoCol) return null;
  const sql = require('mssql');
  const result = await pool
    .request()
    .input('EMPNIT', sql.VarChar, String(empnit).trim())
    .query(`
      SELECT ${logoCol} AS LOGO_VAL
      FROM dbo.Empresas
      WHERE EMPNIT = @EMPNIT
    `);
  if (!result.recordset.length) return null;
  const hex = result.recordset[0].LOGO_VAL ?? null;
  const buf = hexToBuffer(hex);
  if (!buf || !buf.length) return null;
  return { buffer: buf, mime: detectMimeFromHex(hex) };
}

/** Prefer URL de archivo; si no hay logo en BD, conserva data URL corta del cliente. */
function resolveLogoUrlForPrint(empnit, logoUrlClient, hasLogoInDb) {
  const client = String(logoUrlClient || '').trim();
  if (hasLogoInDb) return empresaLogoFilePath(empnit);
  if (client) return client;
  return '';
}

async function empresaHasLogoInDb(pool, empnit) {
  const row = await loadEmpresaLogoBinary(pool, empnit);
  return !!(row && row.buffer && row.buffer.length);
}

module.exports = {
  detectMimeFromHex,
  hexToBuffer,
  empresaLogoFilePath,
  loadEmpresaLogoBinary,
  resolveLogoUrlForPrint,
  empresaHasLogoInDb,
};