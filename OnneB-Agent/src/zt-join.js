'use strict';
// v1.7.0: une la PC a la red ZeroTier ÚNICA de agentes (GreciaAgentes).
// - Solo hace `join` si ZeroTier está instalado y la red NO aparece localmente.
// - NUNCA hace `leave` de ninguna red (SQL Server / AnyDesk dependen de las actuales).
// - Idempotente: si ya es miembro solo lee estado/IP.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const NETWORK_ID = '6ab565387a4ab007';
const NETWORK_NAME = 'GreciaAgentes';
const PREFIX = '192.168.195.';

function candidates(env = process.env) {
  const dirs = [
    path.win32.join(env.ProgramData || 'C:\\ProgramData', 'ZeroTier', 'One'),
    path.win32.join(env.ProgramFiles || 'C:\\Program Files', 'ZeroTier', 'One'),
    path.win32.join(env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'ZeroTier', 'One'),
  ];
  const out = [];
  for (const d of dirs) {
    for (const exe of ['zerotier-one_x64.exe', 'zerotier-one_x86.exe']) out.push({ file: path.win32.join(d, exe), kind: 'exe' });
  }
  for (const d of dirs) out.push({ file: path.win32.join(d, 'zerotier-cli.bat'), kind: 'bat' });
  return out;
}

function findCli({ exists = fs.existsSync, platform = process.platform, env = process.env } = {}) {
  if (platform !== 'win32') {
    for (const f of ['/usr/sbin/zerotier-cli', '/usr/bin/zerotier-cli', '/usr/local/bin/zerotier-cli']) if (exists(f)) return { file: f, kind: 'posix' };
    return null;
  }
  return candidates(env).find((c) => exists(c.file)) || null;
}

// Argumentos fijos (sin entrada externa): no hay inyección posible.
function defaultRun(cli, args) {
  return new Promise((resolve) => {
    let file = cli.file, argv = args;
    if (cli.kind === 'exe') argv = ['-q', ...args];
    else if (cli.kind === 'bat') { file = process.env.ComSpec || 'cmd.exe'; argv = ['/d', '/c', cli.file, ...args]; }
    execFile(file, argv, { timeout: 20000, windowsHide: true, maxBuffer: 1 << 20 }, (err, so, se) => resolve({ code: err ? (err.code || 1) : 0, out: String(so || ''), err: String(se || (err && err.message) || '') }));
  });
}

function ipFromInterfaces(nets = os.networkInterfaces()) {
  for (const a of Object.values(nets).flat()) if (a && a.family === 'IPv4' && !a.internal && a.address.startsWith(PREFIX)) return a.address;
  return null;
}

function parseNetworks(text) {
  try { const j = JSON.parse(text); return Array.isArray(j) ? j : null; } catch (_) { return null; }
}

function summarize(n) {
  if (!n) return { member: false, status: null, ip: null };
  const ip = (n.assignedAddresses || []).map((x) => String(x).split('/')[0]).find((x) => x.startsWith(PREFIX)) || null;
  return { member: true, status: n.status || null, ip, nameOnController: n.name || null };
}

async function ensureGreciaNetwork({ log, run = defaultRun, find = findCli, interfaces = ipFromInterfaces, allowJoin = true, waitMs = 4000, tries = 4 } = {}) {
  const base = { network: NETWORK_ID, name: NETWORK_NAME, checkedAt: new Date().toISOString() };
  const cli = find();
  if (!cli) { const ip = interfaces(); return Object.assign(base, { installed: false, member: !!ip, joinedNow: false, status: null, ip, error: 'ZeroTier no encontrado' }); }
  const list = async () => { const r = await run(cli, ['-j', 'listnetworks']); return { r, nets: parseNetworks(r.out) }; };
  let { r, nets } = await list();
  if (!nets) {
    const ip = interfaces();
    log.warn(`[zt] No se pudo leer listnetworks (code=${r.code}): ${(r.err || r.out).trim().slice(0, 200)}`);
    return Object.assign(base, { installed: true, member: !!ip, joinedNow: false, status: null, ip, error: 'listnetworks falló' });
  }
  const otras = nets.filter((n) => n.nwid !== NETWORK_ID).map((n) => n.nwid);
  let joinedNow = false, joinResult = null;
  if (!nets.some((n) => n.nwid === NETWORK_ID) && allowJoin) {
    const j = await run(cli, ['join', NETWORK_ID]);
    joinResult = (j.out || j.err).trim().slice(0, 200);
    joinedNow = j.code === 0 && /200|OK/i.test(j.out);
    log.info(`[zt] join ${NETWORK_ID} (${NETWORK_NAME}): code=${j.code} ${joinResult}`);
    // Esperar a que el controlador asigne IP (sin bloquear indefinidamente).
    for (let i = 0; i < tries; i++) {
      await new Promise((ok) => setTimeout(ok, waitMs));
      ({ nets } = await list());
      const s = summarize(nets && nets.find((n) => n.nwid === NETWORK_ID));
      if (s.ip) break;
    }
  }
  const s = summarize(nets && nets.find((n) => n.nwid === NETWORK_ID));
  const ip = s.ip || interfaces();
  const res = Object.assign(base, { installed: true, member: s.member, joinedNow, joinResult, status: s.status, ip, otrasRedes: otras.length });
  log.info(`[zt] ${NETWORK_NAME}: miembro=${res.member ? 'sí' : 'no'} estado=${res.status || '-'} ip=${res.ip || '-'} otrasRedes=${otras.length} (ninguna se abandona)`);
  return res;
}

module.exports = { ensureGreciaNetwork, findCli, candidates, ipFromInterfaces, NETWORK_ID, NETWORK_NAME };
