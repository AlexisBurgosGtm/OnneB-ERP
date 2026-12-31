'use strict';
// ---------------------------------------------------------------------------
// Bloqueo persistente del servicio ERP del cliente (mora / no pago).
// - Flag en disco: data/erp-blocked.json (junto al agente). Sobrevive reinicios
//   del PC y arranques manuales: al iniciar el agente, si el flag existe, vuelve
//   a detener el servicio y lo deja Disabled.
// - Nunca toca el .env del ERP ni del agente.
// ---------------------------------------------------------------------------
const fs = require('fs');
const path = require('path');
const logger = require('./logger');
const winsvc = require('./winservice');
const { AGENT_ROOT } = require('./version');

const FLAG_DIR = path.join(AGENT_ROOT, 'data');
const FLAG = path.join(FLAG_DIR, 'erp-blocked.json');

function leerFlag() {
  try {
    if (!fs.existsSync(FLAG)) return null;
    const j = JSON.parse(fs.readFileSync(FLAG, 'utf8'));
    return j && j.bloqueado ? j : null;
  } catch (_) { return null; }
}

function isBlocked() { return !!leerFlag(); }

function escribirFlag(meta) {
  fs.mkdirSync(FLAG_DIR, { recursive: true });
  const tmp = FLAG + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(Object.assign({ bloqueado: true }, meta || {}, { at: new Date().toISOString() }), null, 2) + '\n');
  fs.renameSync(tmp, FLAG);
}

function clearFlag() {
  try { if (fs.existsSync(FLAG)) fs.unlinkSync(FLAG); } catch (_) {}
}

async function aplicarBloqueo(serviceName) {
  const name = String(serviceName || '').trim();
  if (!name || /^NO-APLICA/i.test(name)) throw new Error('No hay servicio ERP configurado para bloquear.');
  await winsvc.setStartMode(name, 'Disabled');
  try { await winsvc.stopService(name); } catch (e) {
    const st = await winsvc.getStatus(name);
    if (!/stopped|notfound/i.test(String(st))) throw e;
  }
  const st = await winsvc.getStatus(name);
  const det = await winsvc.getDetails(name);
  return { servicio: name, estado: st, startMode: det && det.startMode, found: !!(det && det.found) };
}

async function blockErp(config, motivo) {
  const r = await aplicarBloqueo(config.serviceName);
  escribirFlag({ motivo: String(motivo || 'bloqueo-panel').slice(0, 200), servicio: r.servicio });
  logger.warn(`[bloqueo] ERP bloqueado: ${r.servicio} (estado=${r.estado})`);
  return Object.assign({ ok: true, bloqueado: true }, r);
}

async function unblockErp(config) {
  const name = String(config.serviceName || '').trim();
  if (!name || /^NO-APLICA/i.test(name)) throw new Error('No hay servicio ERP configurado para desbloquear.');
  clearFlag();
  await winsvc.setStartMode(name, 'Automatic');
  let started = false, errStart = null;
  try { await winsvc.startService(name); started = true; } catch (e) { errStart = e.message; }
  const st = await winsvc.getStatus(name);
  const det = await winsvc.getDetails(name);
  logger.info(`[bloqueo] ERP desbloqueado: ${name} (estado=${st}${errStart ? '; start: ' + errStart : ''})`);
  return { ok: true, bloqueado: false, servicio: name, estado: st, startMode: det && det.startMode, started, errorStart: errStart || undefined };
}

// Si el flag existe, re-aplica Disabled+Stop (idempotente). Errores solo al log.
async function enforceIfBlocked(config) {
  if (!isBlocked()) return;
  try {
    const r = await aplicarBloqueo(config.serviceName);
    logger.warn(`[bloqueo] Reaplicación al arrancar: ${r.servicio} -> ${r.estado}`);
  } catch (e) {
    logger.error('[bloqueo] No se pudo reaplicar el bloqueo: ' + e.message);
  }
}

module.exports = { isBlocked, leerFlag, blockErp, unblockErp, enforceIfBlocked, FLAG };
