/**
 * APIKEY de IA publicada en dbo.TOKENS del host UPDATE_* (campo APIKEY).
 * Solo se conserva en memoria del proceso Node; no se expone al navegador.
 */
const sql = require('mssql');
const { getAppToken } = require('./app-token');
const { isUpdateDbConfigured } = require('../config/update-database');
const { getUpdateDbPool } = require('./update-db-pool');

let cachedKey = '';
let cachedAt = null;
let lastError = null;
let refreshInFlight = null;

function getEnvFallbackKey() {
  const raw = process.env.IA_APIKEY || process.env.GROK_API_KEY || '';
  return String(raw).trim();
}

function getTokensApiKey() {
  if (cachedKey) return cachedKey;
  const env = getEnvFallbackKey();
  return env;
}

function hasTokensApiKey() {
  return Boolean(getTokensApiKey());
}

function getTokensApiKeyMeta() {
  const key = getTokensApiKey();
  if (!key) {
    return { configured: false, source: null, refreshedAt: cachedAt, lastError };
  }
  let source = 'env';
  if (cachedKey && key === cachedKey) source = 'host';
  if (cachedKey && getEnvFallbackKey() && key !== cachedKey) source = 'host';
  return { configured: true, source, refreshedAt: cachedAt, lastError: null };
}

async function refreshTokensApiKey(reason = 'manual') {
  if (refreshInFlight) return refreshInFlight;
  refreshInFlight = (async () => {
    lastError = null;
    if (!isUpdateDbConfigured()) {
      const env = getEnvFallbackKey();
      if (env) cachedAt = new Date().toISOString();
      return { ok: Boolean(env), reason, source: env ? 'env' : null };
    }
    const token = getAppToken();
    if (!token) {
      lastError = 'TOKEN no configurado en .env';
      return { ok: false, reason, error: lastError };
    }
    try {
      const pool = await getUpdateDbPool();
      if (!pool) {
        lastError = 'Sin conexión al host de actualizaciones';
        return { ok: false, reason, error: lastError };
      }
      const result = await pool.request().input('TOKEN', sql.VarChar(100), token).query(`
        SELECT TOP 1
          LTRIM(RTRIM(ISNULL(CAST(APIKEY AS NVARCHAR(500)), ''))) AS APIKEY
        FROM dbo.TOKENS
        WHERE LTRIM(RTRIM(CAST(TOKEN AS VARCHAR(100)))) = LTRIM(RTRIM(@TOKEN))
      `);
      const raw = result.recordset?.[0]?.APIKEY;
      const key = raw == null ? '' : String(raw).trim();
      if (key) {
        cachedKey = key;
        cachedAt = new Date().toISOString();
        return { ok: true, reason, source: 'host' };
      }
      lastError = 'APIKEY vacía en TOKENS para esta instalación';
      if (!getEnvFallbackKey()) cachedKey = '';
      cachedAt = new Date().toISOString();
      return { ok: Boolean(getEnvFallbackKey()), reason, source: getEnvFallbackKey() ? 'env' : null };
    } catch (err) {
      const msg = String(err.message || err);
      lastError = msg;
      if (/Invalid column name 'APIKEY'/i.test(msg)) {
        lastError = 'La tabla TOKENS del host no tiene columna APIKEY';
      }
      console.warn(`[IA APIKEY refresh:${reason}]`, lastError);
      return { ok: Boolean(getEnvFallbackKey()), reason, error: lastError, source: getEnvFallbackKey() ? 'env' : null };
    } finally {
      refreshInFlight = null;
    }
  })();
  return refreshInFlight;
}

function scheduleTokensApiKeyRefresh(reason = 'background') {
  setImmediate(() => {
    refreshTokensApiKey(reason).catch((err) => {
      console.warn('[IA APIKEY schedule]', err?.message || err);
    });
  });
}

module.exports = {
  getTokensApiKey,
  hasTokensApiKey,
  getTokensApiKeyMeta,
  refreshTokensApiKey,
  scheduleTokensApiKeyRefresh,
};