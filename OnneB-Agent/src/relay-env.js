'use strict';
// Migración aditiva EXCLUSIVAMENTE del .env situado en la carpeta del agente.
// Se ejecuta al PRIMER ARRANQUE: la self-update antigua aún corre en memoria.
const fs = require('fs');
const path = require('path');
const net = require('net');
const dotenv = require('dotenv');
const DATACENTER = 'ws://10.147.17.130:8080';
function relayUrls(env) {
  const list = [env.SERVER_URL || 'ws://localhost:8080', ...(env.RELAY_URLS || '').split(/[,;\s]+/), env.RELAY_URL_2 || ''].filter(Boolean);
  return [...new Set(list)];
}
// v1.7.0: red única GreciaAgentes. Orden en código (el .env del agente no se toca):
// DATACENTER principal, box respaldo, y luego TODO lo que el agente ya tenía
// (SERVER_URL, RELAY_URLS, RELAY_URL_2) como respaldo extra para no quedar varado.
// GRECIA_RELAY_URLS (opcional, .env del agente) reemplaza la lista por defecto; 'off' la desactiva.
const GRECIA_RELAYS = ['ws://192.168.195.130:8080', 'ws://192.168.195.182:8080'];
function agentRelayUrls(env) {
  const raw = env.GRECIA_RELAY_URLS;
  const prefix = raw === undefined || raw === '' ? GRECIA_RELAYS : (String(raw).toLowerCase() === 'off' ? [] : String(raw).split(/[,;\s]+/).filter(Boolean));
  return [...new Set([...prefix, ...relayUrls(env)])];
}
function reachable(host, port) {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port }); let done = false;
    const finish = (ok) => { if (done) return; done = true; socket.destroy(); resolve(ok); };
    socket.setTimeout(3500, () => finish(false));
    socket.on('connect', () => finish(true));
    // Rechazo TCP demuestra una ruta válida aunque el servicio aún no escuche.
    socket.on('error', (e) => finish(e.code === 'ECONNREFUSED'));
  });
}
async function ensureBackupRelay({ root, erpInstallPath, log, canReach = reachable }) {
  const envPath = path.join(root, '.env');
  if (!fs.existsSync(envPath)) return { changed: false, reason: 'sin .env de agente' };
  const erpEnv = erpInstallPath && path.join(erpInstallPath, '.env');
  if (erpEnv && path.resolve(envPath).toLowerCase() === path.resolve(erpEnv).toLowerCase()) throw new Error('Se rechazó migración: carpeta del agente coincide con ERP');
  if (erpEnv && fs.existsSync(erpEnv) && fs.realpathSync(envPath).toLowerCase() === fs.realpathSync(erpEnv).toLowerCase()) throw new Error('Se rechazó migración: .env enlazado al ERP');
  if (fs.lstatSync(envPath).isSymbolicLink()) throw new Error('Se rechazó .env de agente simbólico');
  const before = fs.readFileSync(envPath); const text = before.toString('utf8'); const env = dotenv.parse(before);
  if (Object.prototype.hasOwnProperty.call(env, 'RELAY_URL_2') || Object.prototype.hasOwnProperty.call(env, 'RELAY_URLS') || process.env.RELAY_URL_2 || process.env.RELAY_URLS) return { changed: false, reason: 'configuración dual ya existe' };
  let primary; try { primary = new URL(env.SERVER_URL || process.env.SERVER_URL); } catch (_) { return { changed: false, reason: 'principal inválido' }; }
  // En backup_onne DATACENTER comparte la misma VPN. Otras redes: demostrar ruta.
  const sameVpn = /^10\.147\.17\.\d+$/.test(primary.hostname);
  if (!sameVpn && !await canReach('10.147.17.130', 3800)) {
    log.warn('[relay-env] DATACENTER no alcanzable desde esta VPN; no se agrega RELAY_URL_2');
    return { changed: false, reason: 'DATACENTER no alcanzable' };
  }
  if (!fs.readFileSync(envPath).equals(before)) throw new Error('.env cambió durante migración; se deja intacto');
  fs.copyFileSync(envPath, envPath + '.bak-relay-1.6.0-' + Date.now(), fs.constants.COPYFILE_EXCL);
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  fs.appendFileSync(envPath, (text.endsWith('\n') ? '' : eol) + 'RELAY_URL_2=' + DATACENTER + eol);
  process.env.RELAY_URL_2 = DATACENTER;
  log.info('[relay-env] Agregada segunda dirección al .env DEL AGENTE (respaldo guardado)');
  return { changed: true, url: DATACENTER };
}
module.exports = { relayUrls, agentRelayUrls, GRECIA_RELAYS, ensureBackupRelay, reachable, DATACENTER };
