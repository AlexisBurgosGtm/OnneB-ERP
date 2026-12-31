'use strict';
// ---------------------------------------------------------------------------
// Carga y valida la configuración desde variables de entorno (.env).
// ---------------------------------------------------------------------------
const path = require('path');
require('dotenv').config();

// v1.8.0: ruta por defecto del ERP nuevo. Solo aplica si el .env no trae ERP_INSTALL_PATH;
// se publica también en process.env para soporte.js/sqlps.js. La carpeta del agente (C:\\OnneB-Agent) no cambia.
const DEFAULT_ERP_INSTALL_PATH = 'C:\\ONNEB-PLUS';
if (!process.env.ERP_INSTALL_PATH) process.env.ERP_INSTALL_PATH = DEFAULT_ERP_INSTALL_PATH;

function bool(v, def) {
  if (v === undefined) return def;
  return String(v).toLowerCase() === 'true';
}
function int(v, def) {
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? n : def;
}
function resolve(p) {
  if (!p) return p;
  return path.isAbsolute(p) ? p : path.resolve(process.cwd(), p);
}

const config = {
  serverUrl: process.env.SERVER_URL || 'ws://localhost:8080',
  relayUrls: require('./relay-env').agentRelayUrls(process.env),
  clientToken: process.env.CLIENT_TOKEN || '',
  clientId: process.env.CLIENT_ID || 'cliente-sin-nombre',

  // v1.8.0: por defecto C:\\ONNEB-PLUS (antes quedaba vacío y en las plantillas salía C:\\OnneB).
  erpInstallPath: process.env.ERP_INSTALL_PATH || DEFAULT_ERP_INSTALL_PATH,
  serviceName: process.env.SERVICE_NAME || 'OnneB-Server',
  // v1.5.0: carpetas 'solo agregar' (coma-separadas, relativas a ERP_INSTALL_PATH).
  erpAddOnlyDirs: process.env.ERP_ADD_ONLY_DIRS || 'DATA,Fotos_productos,EMPLEADOS',

  vpnListPath: resolve(process.env.VPN_LIST_PATH || './vpns.json'),
  tempDir: resolve(process.env.TEMP_DIR || './tmp'),
  backupDir: resolve(process.env.BACKUP_DIR || './backups'),
  logDir: resolve(process.env.LOG_DIR || './logs'),

  signatureScheme: (process.env.SIGNATURE_SCHEME || 'ed25519').toLowerCase(),
  publicKeyPath: resolve(process.env.PUBLIC_KEY_PATH || './keys/alexis_public.pem'),
  hmacSecret: process.env.HMAC_SECRET || '',
  commandMaxAgeSeconds: int(process.env.COMMAND_MAX_AGE_SECONDS, 120),

  reconnectMinMs: int(process.env.RECONNECT_MIN_MS, 2000),
  reconnectMaxMs: int(process.env.RECONNECT_MAX_MS, 30000),
};

function validate() {
  const errors = [];
  for (const url of config.relayUrls) {
    try { const u = new URL(url); if (!['ws:', 'wss:'].includes(u.protocol) || u.username || u.password) throw new Error('URL inválida'); }
    catch (_) { errors.push('URL de relay inválida: ' + url); }
  }
  if (!config.clientToken) errors.push('CLIENT_TOKEN está vacío.');
  if (!config.erpInstallPath) errors.push('ERP_INSTALL_PATH está vacío.');
  if (!config.serviceName) errors.push('SERVICE_NAME está vacío.');
  if (config.signatureScheme === 'hmac' && !config.hmacSecret) {
    errors.push('SIGNATURE_SCHEME=hmac pero HMAC_SECRET está vacío.');
  }
  return errors;
}

module.exports = { config, validate };
