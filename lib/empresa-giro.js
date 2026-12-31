/**
 * Giro comercial en dbo.Empresas.GIRO + respaldo en SETTINGS (si aún no hay columna).
 */
const sql = require('mssql');
const { getSettingValue, setSettingValue } = require('./settings');

const GIRO_SETTING_PREFIX = 'GIRO COMERCIAL EMPRESA';

function giroSettingOpcion(empnit) {
  const nit = String(empnit || '').trim().toUpperCase();
  return nit ? `${GIRO_SETTING_PREFIX} ${nit}` : GIRO_SETTING_PREFIX;
}

async function empresasTieneGiro(pool) {
  try {
    const result = await pool.request().query(`
      SELECT COL_LENGTH('dbo.Empresas', 'GIRO') AS len
    `);
    const len = result.recordset?.[0]?.len;
    return len !== null && len !== undefined;
  } catch {
    return false;
  }
}

async function loadEmpresaGiroFromColumn(pool, empnit) {
  if (!(await empresasTieneGiro(pool))) return null;
  const emp = String(empnit || '').trim();
  if (!emp) return null;
  const result = await pool
    .request()
    .input('EMPNIT', sql.VarChar, emp)
    .query(`
      SELECT LTRIM(RTRIM(ISNULL(CAST(GIRO AS NVARCHAR(MAX)), ''))) AS GIRO
      FROM dbo.Empresas
      WHERE UPPER(LTRIM(RTRIM(ISNULL(EMPNIT, '')))) = UPPER(LTRIM(RTRIM(@EMPNIT)))
    `);
  const raw = result.recordset?.[0]?.GIRO;
  const giro = raw == null ? '' : String(raw).trim();
  return giro || null;
}

async function loadEmpresaGiro(pool, empnit) {
  const fromCol = await loadEmpresaGiroFromColumn(pool, empnit);
  if (fromCol) return fromCol;
  const fromSettings = await getSettingValue(pool, giroSettingOpcion(empnit));
  const s = fromSettings == null ? '' : String(fromSettings).trim();
  return s || null;
}

async function persistEmpresaGiro(pool, empnit, giro) {
  const nit = String(empnit || '').trim();
  if (!nit) return;
  const val = giro == null ? '' : String(giro).trim();
  await setSettingValue(pool, giroSettingOpcion(nit), val);

  if (!(await empresasTieneGiro(pool))) return;

  await pool
    .request()
    .input('EMPNIT', sql.VarChar, nit)
    .input('GIRO', sql.NVarChar(sql.MAX), val || null)
    .query(`
      UPDATE dbo.Empresas
      SET GIRO = @GIRO
      WHERE UPPER(LTRIM(RTRIM(ISNULL(EMPNIT, '')))) = UPPER(LTRIM(RTRIM(@EMPNIT)))
    `);
}

module.exports = {
  empresasTieneGiro,
  loadEmpresaGiro,
  persistEmpresaGiro,
  giroSettingOpcion,
};