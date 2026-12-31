'use strict';
// ===========================================================================
// AGENTE LOCAL OnneB
// ---------------------------------------------------------------------------
// Proceso de larga duración que corre en la PC del cliente (Windows, admin).
// - Se conecta de SALIDA al servidor relay por WebSocket (wss:// en prod).
// - Se autentica con un token por cliente (connToken).
// - Recibe comandos FIRMADOS (ed25519 / hmac) y verifica firma + anti-replay.
// - Soporta comandos:
//      * update       -> actualiza el ERP (ver src/update.js)
//      * self-update  -> se actualiza a sí mismo y se reinicia (ver src/selfupdate.js)
//      * envmerge     -> agrega claves faltantes al .env del ERP (v1.5.0)
//      * envset / envrestore / envkeys -> EDITA el .env del ERP con respaldo y rollback, sin devolver valores (v1.9.0)
//      * erp-ls       -> lista carpetas/tamaños de ERP_INSTALL_PATH (v1.5.0)
//      * anydeskId en hello/ping/status: SOLO el ID de AnyDesk, nunca contraseñas (v1.8.1)
//      * fs-drives / fs-ls / fs-get -> explorador de archivos SOLO LECTURA, sin historial (v1.8.0)
//      * runsql       -> ejecuta consulta SQL Server (ver src/sql.js)
//      * ping         -> salud (reporta versión)
//      * firewall     -> abre/quita/lista reglas de entrada (ver src/firewall.js)
//      * status       -> estado del ERP + servicios de SQL Server (+ greciaAgentes v1.7.0)
// - v1.7.0: se une (join, nunca leave) a la red ZeroTier GreciaAgentes 6ab565387a4ab007;
//   relays: 192.168.195.130 (DATACENTER) > 192.168.195.182 (box) > los que ya tenía.
//      * erp-block / erp-unblock -> detiene/habilita el servicio ERP (mora) (v1.5.9)
//      * sql-start / sql-restart -> arranca / reinicia SQL Server (ver src/services.js)
//      * diag-log / diag-resumen / diag-now -> bitácora de diagnóstico (ver src/diag.js)
// - Bitácora diaria de diagnóstico en diagnostico/AAAA-MM-DD.log (v1.3.0) + .jsonl (v1.4.0).
// - Página web local con la bitácora en WEB_PORT (3800) (ver src/web.js y public/) (v1.4.0).
// - Reconexión automática con backoff indefinido (RECONNECT_MIN/MAX): NUNCA
//   termina el proceso por falta de red, ZeroTier o relay inaccesible (v1.5.8).
// - Al iniciar aplica a su propio servicio WinSW: inicio automático retrasado
//   y reinicios ante fallas sin límite (v1.5.8).
// - Funciona igual aunque su carpeta tenga el atributo oculto de Windows:
//   todas las rutas salen de config (relativas al cwd/carpeta del agente),
//   no hay rutas fijas más allá de las configuradas.
// ===========================================================================
const WebSocket = require('ws');
const { config, validate } = require('./src/config');
const logger = require('./src/logger');
const { buildVerifier, verifyCommand } = require('./src/signature');
const { performUpdate } = require('./src/update');
const { performSelfUpdate } = require('./src/selfupdate');
const { runSql } = require('./src/sql');
const { getVersion } = require('./src/version');
const diag = require('./src/diag');
const diaglog = require('./src/diaglog');
const services = require('./src/services');
const anydesk = require('./src/anydesk'); // v1.8.1: solo el ID de AnyDesk
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

logger.init(config.logDir);

const AGENT_VERSION = getVersion();

// Validar configuración mínima antes de arrancar.
const cfgErrors = validate();
if (cfgErrors.length) {
  logger.error('Configuración inválida:');
  cfgErrors.forEach((e) => logger.error('  - ' + e));
  process.exit(1);
}

// Construir el verificador de firmas (carga clave pública o secreto HMAC).
let verifier;
try {
  verifier = buildVerifier(config);
  logger.info(`Esquema de firma: ${verifier.scheme}`);
} catch (e) {
  logger.error('No se pudo inicializar la verificación de firmas: ' + e.message);
  process.exit(1);
}

let connection = null;
let relayMigration = null;
let commandQueue = Promise.resolve();
let nonceSeen = new Set(); // anti-replay por nonce (en memoria)

function sendTo(socket, obj) {
  if (socket && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(obj));
}

// Tras self-update: reinicia el servicio vía tarea programada SYSTEM (src/restart.js).
// Respaldo: process.exit(1) -> WinSW onfailure lo relanza.
function restartSelf() {
  require('./src/restart').restartSelf(config.logDir);
}

// Procesa un mensaje entrante ya parseado.
async function handleMessage(msg, socket) {
  // Una respuesta jamás se manda a un relay distinto del que originó el comando.
  const send = (obj) => sendTo(socket, obj);
  const reply = (commandId, ok, data) => send({ type: 'result', commandId, clientId: config.clientId, ok, data });
  // Mensajes de control del servidor (no comandos firmados):
  if (msg.type === 'welcome') {
    logger.info(`Servidor dio la bienvenida: ${msg.message || ''}`);
    return;
  }
  if (msg.type === 'ping') {
    send({ type: 'pong', clientId: config.clientId, version: AGENT_VERSION });
    return;
  }

  if (msg.type !== 'command') {
    logger.warn('Mensaje desconocido ignorado: ' + (msg.type || '(sin tipo)'));
    return;
  }

  // ---- Es un comando: verificar firma + anti-replay ----
  const v = verifyCommand(verifier, msg, config.commandMaxAgeSeconds);
  if (!v.ok) {
    logger.error(`Comando RECHAZADO (${v.reason}).`);
    reply(msg.payload && msg.payload.commandId, false, { error: 'firma/validación: ' + v.reason });
    return;
  }

  const p = msg.payload;
  // Anti-replay por nonce.
  if (p.nonce) {
    if (nonceSeen.has(p.nonce)) {
      logger.error('Comando RECHAZADO: nonce repetido (replay).');
      reply(p.commandId, false, { error: 'nonce repetido' });
      return;
    }
    nonceSeen.add(p.nonce);
    // Limpieza simple para no crecer sin límite.
    if (nonceSeen.size > 5000) nonceSeen = new Set([...nonceSeen].slice(-1000));
  }

  logger.info(`Comando aceptado: action='${p.action}' commandId=${p.commandId}`);

  try {
    if (p.action === 'restart') {
      const block = require('./src/block');
      if (block.isBlocked()) {
        reply(p.commandId, false, Object.assign({ error: 'ERP bloqueado (mora). Desbloquee primero.', bloqueado: true }, await erpStatus()));
        return;
      }
      const winsvc = require('./src/winservice');
      await winsvc.restartService(config.serviceName);
      const st = await erpStatus();
      reply(p.commandId, true, Object.assign({ reiniciado: true }, st));
    } else if (p.action === 'erp-block') {
      const block = require('./src/block');
      const result = await block.blockErp(config, p.motivo || 'panel');
      reply(p.commandId, true, Object.assign(result, await erpStatus()));
    } else if (p.action === 'erp-unblock') {
      const block = require('./src/block');
      const result = await block.unblockErp(config);
      reply(p.commandId, true, Object.assign(result, await erpStatus()));
    } else if (p.action === 'status') {
      const st = await erpStatus();
      reply(p.commandId, true, Object.assign({ version: AGENT_VERSION, greciaAgentes: greciaInfo(), anydeskId: await anydesk.getAnydeskId() }, st));
    } else if (p.action === 'firewall') {
      // p = { op:'add'|'remove'|'list', port, protocol, remote, name }
      const { firewall } = require('./src/firewall');
      const result = await firewall(p);
      reply(p.commandId, !!result.ok, result);
    } else if (p.action === 'sql-start' || p.action === 'sql-restart') {
      const result = await services.sqlControl(p.action === 'sql-start' ? 'start' : 'restart', { servicio: p.servicio, force: !!p.force });
      reply(p.commandId, result.ok, result);
    } else if (p.action === 'diag-log') {
      const r = diaglog.readLog(p.fecha, p.lineas);
      reply(p.commandId, true, Object.assign({ diag: 'log' }, r));
    } else if (p.action === 'diag-resumen') {
      const r = diaglog.readResumen(p.dias);
      reply(p.commandId, true, Object.assign({ diag: 'resumen', fecha: diaglog.fechaLocal() }, r));
    } else if (p.action === 'diag-now') {
      const r = await diag.ahora();
      reply(p.commandId, true, Object.assign({ diag: 'now' }, r));
    } else if (p.action === 'ping') {
      let bl = false; try { bl = require('./src/block').isBlocked(); } catch (_) {}
      const anydeskId = await anydesk.getAnydeskId();
      reply(p.commandId, true, { pong: true, anydeskId, clientId: config.clientId, version: AGENT_VERSION, ts: Date.now(), servicio: config.serviceName, bloqueado: bl, relayUrls: config.relayUrls, relayMigration, greciaAgentes: greciaInfo(), localAddresses: Object.values(require('os').networkInterfaces()).flat().filter((a) => !a.internal && a.family === 'IPv4').map((a) => a.address) });
    } else if (p.action === 'update') {
      const block = require('./src/block');
      if (block.isBlocked()) {
        reply(p.commandId, false, { error: 'ERP bloqueado (mora). Desbloquee antes de actualizar.', bloqueado: true });
        return;
      }
      // p.source = { type:'httpUrl'|'sharedFolder'|'zipBase64', ... }
      const result = await performUpdate({ source: p.source, config });
      reply(p.commandId, result.ok, result);
    } else if (p.action === 'envmerge') {
      // p.add = { CLAVE: 'valor' } -> solo agrega claves faltantes al .env del ERP
      const { envMerge } = require('./src/erptools');
      reply(p.commandId, true, envMerge(config.erpInstallPath, config.backupDir, p.add));
    } else if (p.action === 'envset' || p.action === 'envrestore' || p.action === 'envkeys') {
      // v1.9.0: edita el .env del ERP (ver src/envedit.js). Nunca devuelve valores.
      // p.set = { CLAVE: 'valor' } (envset) ; p.archivo = '.env.bak-...' opcional (envrestore)
      const ed = require('./src/envedit');
      const r = p.action === 'envset' ? ed.envSet(config.erpInstallPath, p.set)
        : p.action === 'envrestore' ? ed.envRestore(config.erpInstallPath, p.archivo) : ed.envKeys(config.erpInstallPath);
      logger.info(`[${p.action}] ${r.ok ? 'OK' : 'FALLO'} ${r.envset ? 'reemplazadas=' + r.reemplazadas.join(',') + ' agregadas=' + r.agregadas.join(',') : ''}`);
      reply(p.commandId, !!r.ok, r);
    } else if (p.action === 'soporte' && ['envset', 'envrestore', 'envkeys'].includes(p.check)) {
      // v1.9.0: mismo envset/envrestore/envkeys vía 'soporte' (funciona con relays que aún no tienen el comando envset).
      // envset: params.mapa (o b64) = base64 de JSON {CLAVE: valor} ; envrestore: params.archivo opcional.
      const ed = require('./src/envedit');
      const prm = p.params || {};
      let r;
      try {
        r = p.check === 'envset' ? ed.envSet(config.erpInstallPath, ed.mapaDeB64(prm.mapa || prm.b64))
          : p.check === 'envrestore' ? ed.envRestore(config.erpInstallPath, prm.archivo) : ed.envKeys(config.erpInstallPath);
      } catch (e) { r = { ok: false, error: e.message }; }
      logger.info(`[soporte ${p.check}] ${r.ok ? 'OK' : 'FALLO'} ${r.envset ? 'reemplazadas=' + r.reemplazadas.join(',') + ' agregadas=' + r.agregadas.join(',') : ''}`);
      const nivel = r.ok ? 'verde' : 'rojo';
      reply(p.commandId, !!r.ok, Object.assign({}, r, { soporte: p.check, nivel, checks: [{ check: p.check, nivel, resumen: ed.resumen(r) }] }));
    } else if (p.action === 'soporte') {
      // p.check = nombre del chequeo/acción ; p.params = parámetros (ver src/soporte.js)
      const { soporte } = require('./src/soporte');
      const result = await soporte(p, erpStatus);
      reply(p.commandId, !!result.ok, result);
    } else if (p.action === 'erp-ls') {
      const { erpLs } = require('./src/erptools');
      reply(p.commandId, true, erpLs(config.erpInstallPath));
    } else if (p.action === 'self-update') {
      // p.source = { type:'httpUrl', url, sha256, filename } (zip del propio agente)
      const result = await performSelfUpdate({ source: p.source, config });
      reply(p.commandId, result.ok, result);
      if (result.ok && result.restart) restartSelf();
    } else if (p.action === 'fs-drives' || p.action === 'fs-ls' || p.action === 'fs-get') {
      // v1.8.0: explorador de archivos de SOLO LECTURA (ver src/fsread.js).
      // Sin historial: no se registran rutas ni nombres (solo "Comando aceptado: action").
      const fsread = require('./src/fsread');
      let result;
      try {
        result = p.action === 'fs-drives' ? await fsread.drives() : p.action === 'fs-ls' ? await fsread.ls(p) : await fsread.get(p);
      } catch (_) { result = { ok: false, fs: true, error: 'No se pudo leer.' }; }
      reply(p.commandId, !!result.ok, result);
    } else if (p.action === 'runsql') {
      // p.ref = NOMBRE|ID_VPN ; p.query = "SELECT ..." ; p.database opcional
      const result = await runSql({
        vpnListPath: config.vpnListPath,
        ref: p.ref,
        query: p.query,
        database: p.database,
      });
      reply(p.commandId, true, result);
    } else {
      reply(p.commandId, false, { error: `acción desconocida: ${p.action}` });
    }
  } catch (e) {
    if (String(p.action || '').startsWith('fs-')) logger.error(`Error ejecutando '${p.action}'.`);
    else logger.error(`Error ejecutando '${p.action}': ${e.message}`);
    reply(p.commandId, false, { error: e.message });
  }
}


// Estado del ERP (servicio + web) y de los servicios de SQL Server.
async function erpStatus() {
  const url = services.healthUrl();
  const [sv, http] = await Promise.all([
    services.getServices({ names: [config.serviceName], autoSql: true }),
    services.checkHttp(url, 5000),
  ]);
  const lista = sv.services || [];
  const erp = lista.find((x) => x.name.toLowerCase() === config.serviceName.toLowerCase());
  const svc = erp ? { found: true, state: erp.state, startMode: erp.startMode, pid: erp.pid, uptimeSec: erp.uptimeSec }
    : { found: false, error: sv.ok ? '' : sv.error };
  const enLinea = !!(svc.found && String(svc.state).toLowerCase() === 'running' && http.ok);
  const sql = lista.filter((x) => x.kind === 'sql' || x.kind === 'sql-agent');
  let bloqueado = false; try { bloqueado = require('./src/block').isBlocked(); } catch (_) {}
  return { servicio: config.serviceName, enLinea, servicioInfo: svc, http: Object.assign({ url }, http), sql, sqlError: sv.ok ? undefined : sv.error, version: AGENT_VERSION, bloqueado };
}

function agentServiceId() {
  try {
    const xml = fs.readFileSync(path.join(__dirname, 'OnneB-Update-Agent.xml'), 'utf8');
    const m = /<id>\s*([^<]+?)\s*<\/id>/i.exec(xml);
    if (m && m[1].trim()) return m[1].trim();
  } catch (_) {}
  return 'OnneB-Update-Agent';
}

// Ejecuta sc.exe con timeout; no bloquea el arranque del agente.
function runSc(args, timeoutMs) {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') return resolve({ code: 0, skip: true });
    let done = false;
    const child = spawn('sc.exe', args, { windowsHide: true });
    const finish = (result) => {
      if (done) return;
      done = true;
      clearTimeout(t);
      resolve(result);
    };
    const t = setTimeout(() => {
      try { child.kill(); } catch (_) {}
      finish({ code: -1, error: 'timeout' });
    }, timeoutMs || 8000);
    child.on('error', (e) => finish({ code: -1, error: e.message }));
    child.on('close', (code) => finish({ code: code == null ? -1 : code }));
  });
}

// Idempotente: inicio automático retrasado + reinicio ante fallas (último se repite).
// Errores solo al log; nunca tumba el arranque.
async function ensureAgentServiceRecovery() {
  if (process.platform !== 'win32') return;
  const id = agentServiceId();
  try {
    const r1 = await runSc(['config', id, 'start=', 'delayed-auto'], 8000);
    const r2 = await runSc(['failure', id, 'reset=', '3600', 'actions=', 'restart/10000/restart/30000/restart/60000'], 8000);
    const r3 = await runSc(['failureflag', id, '1'], 8000);
    if (r1.skip) return;
    if (r1.code === 0 && r2.code === 0 && r3.code === 0) {
      logger.info('[AGENTE] Servicio configurado: inicio automático retrasado y reinicio ante fallas');
    } else {
      const detalle = [
        `config=${r1.code}${r1.error ? '(' + r1.error + ')' : ''}`,
        `failure=${r2.code}${r2.error ? '(' + r2.error + ')' : ''}`,
        `flag=${r3.code}${r3.error ? '(' + r3.error + ')' : ''}`,
      ].join(' ');
      logger.warn(`[AGENTE] No se pudo ajustar el servicio (${id}): ${detalle}`);
    }
  } catch (e) {
    logger.warn('[AGENTE] No se pudo ajustar el servicio: ' + e.message);
  }
}

function isNetworkishError(err) {
  const code = (err && err.code) || '';
  const msg = String((err && err.message) || err || '').toLowerCase();
  if (['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'ETIMEDOUT', 'ECONNRESET', 'EPIPE', 'ENETDOWN', 'ECONNABORTED'].includes(code)) {
    return true;
  }
  return /enotfound|eai_again|econnrefused|ehostunreach|enetunreach|etimedout|getaddrinfo|network|socket hang up|websocket/.test(msg);
}

async function startRelay() {
  let migration;
  try {
    migration = await require('./src/relay-env').ensureBackupRelay({ root: __dirname, erpInstallPath: config.erpInstallPath, log: logger });
  } catch (e) { migration = { changed: false, reason: e.message }; logger.warn('[relay-env] ' + e.message); }
  config.relayUrls = require('./src/relay-env').agentRelayUrls(process.env);
  relayMigration = migration;
  // v1.7.0: unir a GreciaAgentes ANTES de conectar (acotado), para que el principal ya tenga ruta.
  await Promise.race([refreshGrecia(true).catch(() => {}), new Promise((ok) => { const t = setTimeout(ok, 45000); t.unref(); })]);
  // v1.8.1: ID de AnyDesk (solo el ID) para el hello; acotado a 8 s.
  await Promise.race([anydesk.getAnydeskId().catch(() => null), new Promise((ok) => { const t = setTimeout(ok, 8000); t.unref(); })]);
  logger.info('[relay] Orden de relays: ' + config.relayUrls.join(' > '));
  const { RelayConnection } = require('./src/relay-connection');
  connection = new RelayConnection({
    urls: config.relayUrls, minMs: config.reconnectMinMs, maxMs: config.reconnectMaxMs, log: logger,
    headers: { Authorization: `Bearer ${config.clientToken}`, 'x-client-id': config.clientId },
    onOpen(socket, relayUrl) {
      diag.onWsOpen();
      let erpBuild = null; try { erpBuild = require('./src/soporte').erpBuild(); } catch (_) {}
      let bloqueadoHello = false; try { bloqueadoHello = require('./src/block').isBlocked(); } catch (_) {}
      const localAddresses = Object.values(require('os').networkInterfaces()).flat().filter((a) => !a.internal && a.family === 'IPv4').map((a) => a.address);
      currentRelayUrl = relayUrl;
      sendTo(socket, { type: 'hello', clientId: config.clientId, token: config.clientToken, version: AGENT_VERSION, erpBuild, servicio: config.serviceName, bloqueado: bloqueadoHello, relayUrl, relayUrls: config.relayUrls, relayMigration: migration, localAddresses, greciaAgentes: greciaInfo(), anydeskId: anydesk.anydeskIdCache() });
      // v1.8.1: si el ID cambió o aún no estaba (caché vencida), se avisa aparte sin frenar el hello.
      const antes = anydesk.anydeskIdCache();
      anydesk.getAnydeskId().then((id) => { if (id !== antes) sendTo(socket, { type: 'agent-info', clientId: config.clientId, version: AGENT_VERSION, anydeskId: id }); }).catch(() => {});
    },
    onMessage(raw, socket) {
      let msg; try { msg = JSON.parse(raw.toString()); } catch (_) { logger.warn('Mensaje no-JSON ignorado'); return; }
      // Ping no espera operaciones largas. Comandos serializados incluso tras failover.
      if (msg.type !== 'command') return handleMessage(msg, socket);
      const job = commandQueue.then(() => handleMessage(msg, socket));
      commandQueue = job.catch((e) => logger.error('Error de comando: ' + e.message));
      return job;
    },
    onClose(code) { currentRelayUrl = null; diag.onWsClose(code); }
  });
  connection.start();
  // Re-chequeo periódico (solo lectura; el join es solo al arrancar). Si cambia IP/estado, avisa al relay.
  const t = setInterval(() => { refreshGrecia(false).catch(() => {}); }, 5 * 60 * 1000); t.unref();
}

// ---- v1.7.0: estado de la red única GreciaAgentes ----
let grecia = null;
let currentRelayUrl = null;
function greciaInfo() {
  if (!grecia) return { network: '6ab565387a4ab007', name: 'GreciaAgentes', member: false, ip: null, status: 'pendiente' };
  const { network, name, installed, member, joinedNow, joinResult, status, ip, otrasRedes, checkedAt, error } = grecia;
  return { network, name, installed, member, joinedNow, joinResult, status, ip, otrasRedes, checkedAt, error, relayUrl: currentRelayUrl };
}
async function refreshGrecia(allowJoin) {
  const prev = JSON.stringify([grecia && grecia.member, grecia && grecia.ip, grecia && grecia.status]);
  try {
    const r = await require('./src/zt-join').ensureGreciaNetwork({ log: logger, allowJoin });
    if (grecia && grecia.joinedNow && !r.joinedNow) { r.joinedNow = true; r.joinResult = grecia.joinResult; }
    grecia = r;
  } catch (e) { logger.warn('[zt] ' + e.message); grecia = Object.assign({}, grecia || {}, { error: e.message, checkedAt: new Date().toISOString() }); }
  const now = JSON.stringify([grecia.member, grecia.ip, grecia.status]);
  if (!allowJoin && now !== prev && connection && connection.ws) {
    connection.send({ type: 'grecia-status', clientId: config.clientId, version: AGENT_VERSION, greciaAgentes: greciaInfo() });
  }
}

// Errores no atrapados: registrar y seguir vivos (salvo señales de apagado).
// La falta de red/ZeroTier/relay NUNCA debe tumbar el proceso (v1.5.8).
process.on('uncaughtException', (err) => {
  const net = isNetworkishError(err);
  logger.error(`[AGENTE] uncaughtException${net ? ' (red)' : ''}: ` + (err && err.stack ? err.stack : err));
  // No process.exit: el agente debe seguir para la web local y la reconexión.
});
process.on('unhandledRejection', (reason) => {
  const net = isNetworkishError(reason);
  const msg = reason && reason.stack ? reason.stack : String(reason);
  logger.error(`[AGENTE] unhandledRejection${net ? ' (red)' : ''}: ` + msg);
});

process.on('SIGINT', () => {
  logger.info('Deteniendo agente (SIGINT)...');
  if (connection) connection.stop();
  process.exit(0);
});
process.on('SIGTERM', () => {
  logger.info('Deteniendo agente (SIGTERM)...');
  if (connection) connection.stop();
  process.exit(0);
});

logger.info(`Agente OnneB iniciando. version=${AGENT_VERSION} clientId=${config.clientId} servicio=${config.serviceName}`);
// Ajuste del servicio propio en segundo plano (tras self-update o al arrancar).
ensureAgentServiceRecovery().catch((e) => logger.warn('[AGENTE] ensureAgentServiceRecovery: ' + e.message));
try { require('./src/block').enforceIfBlocked(config).catch((e) => logger.warn('[bloqueo] enforce: ' + e.message)); } catch (e) { logger.warn('[bloqueo] ' + e.message); }
startRelay().catch((e) => { logger.error('[relay] Error de inicio: ' + e.message); process.exit(1); });
diag.start({ serviceName: config.serviceName, serverUrl: config.serverUrl, version: AGENT_VERSION });
try { require('./src/web').start({ config, version: AGENT_VERSION, diag, services }); } catch (e) { logger.error('[web] no se pudo iniciar: ' + e.message); }
