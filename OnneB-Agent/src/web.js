'use strict';
// ===========================================================================
// FRONTEND WEB LOCAL DEL AGENTE (v1.4.0) — solo módulo http de Node.
//   WEB_ENABLED (true)  WEB_PORT (3800)  WEB_PASS (PIN del cliente, opcional)
//   Ingreso solo con PIN (página de inicio con PIN): vale WEB_PASS o el PIN maestro
//   (guardado solo como hash scrypt). Sesión con cookie HttpOnly (12 h, en memoria).
//   5 intentos fallidos desde una IP -> bloqueo 5 min.
//   WEB_ALLOW (loopback,private) lista de: loopback | private | IP | CIDR IPv4
// Sirve public/ (index.html, app.js, styles.css) y una API JSON de solo lectura
// (+ POST /api/diag-now). Nunca tumba al agente: errores -> log y sigue.
// ===========================================================================
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');
const L = require('./diaglog');
const logger = require('./logger');
const { AGENT_ROOT } = require('./version');

const PUBLIC_DIR = path.join(AGENT_ROOT, 'public');
const STATIC = { '/': 'index.html', '/index.html': 'index.html', '/app.js': 'app.js', '/styles.css': 'styles.css', '/favicon.svg': 'favicon.svg' };
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };

const CFG = {
  enabled: String(process.env.WEB_ENABLED || 'true').toLowerCase() !== 'false',
  port: (() => { const n = parseInt(process.env.WEB_PORT, 10); return Number.isInteger(n) && n > 0 && n < 65536 ? n : 3800; })(),
  pass: process.env.WEB_PASS || '',
  allow: String(process.env.WEB_ALLOW || 'loopback,private'),
};

// ------------------------- control de acceso por IP -------------------------
function ip4ToInt(ip) {
  const p = ip.split('.').map(Number);
  if (p.length !== 4 || p.some((x) => !Number.isInteger(x) || x < 0 || x > 255)) return null;
  return ((p[0] << 24) >>> 0) + (p[1] << 16) + (p[2] << 8) + p[3];
}
function enCidr(ip, cidr) {
  const [base, bitsS] = cidr.split('/');
  const bits = bitsS === undefined ? 32 : parseInt(bitsS, 10);
  const a = ip4ToInt(ip), b = ip4ToInt(base);
  if (a === null || b === null || !(bits >= 0 && bits <= 32)) return false;
  const mask = bits === 0 ? 0 : (0xFFFFFFFF << (32 - bits)) >>> 0;
  return ((a & mask) >>> 0) === ((b & mask) >>> 0);
}
const PRIVADAS = ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16'];
function normIp(raw) {
  let ip = String(raw || '');
  const m = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (m) ip = m[1];
  return ip;
}
function permitido(raw) {
  const ip = normIp(raw);
  for (const reglaRaw of CFG.allow.split(',')) {
    const regla = reglaRaw.trim().toLowerCase();
    if (!regla) continue;
    if (regla === 'any' || regla === '*') return true;
    if (regla === 'loopback' && (ip === '::1' || enCidr(ip, '127.0.0.0/8'))) return true;
    if (regla === 'private' && PRIVADAS.some((c) => enCidr(ip, c))) return true;
    if (/^[\d.]+(\/\d+)?$/.test(regla) && enCidr(ip, regla)) return true;
    if (regla === ip) return true;
  }
  return false;
}

// ------------------------- PIN y sesiones -------------------------
// PIN maestro (super usuario): solo su hash scrypt, nunca el PIN en claro.
const MASTER = { salt: 'a8a3ab7941946d4e2ba23ff4c64c2733', hash: '323f67d3035e970684e0359357e8e51b997f5c696d5e41000675eb05c3abd8f6' };
const SESION_MS = 12 * 3600 * 1000;
const MAX_FALLOS = 5, BLOQUEO_MS = 5 * 60 * 1000;
const COOKIE = 'onneb_sid';
const sesiones = new Map(); // token -> { exp, super, ip }
const fallos = new Map();   // ip -> { n, hasta }

function esMaestro(pin) {
  try {
    const h = crypto.scryptSync(String(pin), MASTER.salt, 32, { N: 16384, r: 8, p: 1 });
    return crypto.timingSafeEqual(h, Buffer.from(MASTER.hash, 'hex'));
  } catch (_) { return false; }
}
function esPinCliente(pin) {
  if (!CFG.pass) return false;
  const a = crypto.createHash('sha256').update(String(pin)).digest();
  const b = crypto.createHash('sha256').update(String(CFG.pass)).digest();
  return crypto.timingSafeEqual(a, b);
}
function leerCookie(req) {
  const m = new RegExp('(?:^|;\\s*)' + COOKIE + '=([A-Za-z0-9_-]{20,})').exec(String(req.headers.cookie || ''));
  return m ? m[1] : null;
}
function sesionDe(req) {
  const t = leerCookie(req);
  if (!t) return null;
  const s = sesiones.get(t);
  if (!s) return null;
  if (Date.now() > s.exp) { sesiones.delete(t); return null; }
  return Object.assign({ token: t }, s);
}
function bloqueada(ip) {
  const f = fallos.get(ip);
  if (f && f.hasta && Date.now() < f.hasta) return Math.ceil((f.hasta - Date.now()) / 1000);
  if (f && f.hasta && Date.now() >= f.hasta) fallos.delete(ip);
  return 0;
}
function registrarFallo(ip) {
  const f = fallos.get(ip) || { n: 0, hasta: 0 };
  f.n++;
  if (f.n >= MAX_FALLOS) { f.hasta = Date.now() + BLOQUEO_MS; f.n = 0; }
  fallos.set(ip, f);
  return f;
}
setInterval(() => {
  const now = Date.now();
  for (const [t, s] of sesiones) if (now > s.exp) sesiones.delete(t);
  for (const [ip, f] of fallos) if (f.hasta && now > f.hasta) fallos.delete(ip);
}, 10 * 60 * 1000).unref();

function leerBody(req, max = 4096) {
  return new Promise((resolve) => {
    let b = '';
    req.on('data', (c) => { b += c; if (b.length > max) { req.destroy(); resolve(''); } });
    req.on('end', () => resolve(b));
    req.on('error', () => resolve(''));
  });
}

// ------------------------- datos -------------------------
let ctx = { config: {}, version: '?', diag: null, services: null };
let svcCache = { t: 0, data: null };

async function serviciosEstado() {
  if (svcCache.data && Date.now() - svcCache.t < 30000) return svcCache.data;
  try {
    const r = await ctx.services.getServices({ names: [ctx.config.serviceName], autoSql: true });
    const lista = (r.services || []).map((s) => ({ name: s.name, displayName: s.displayName, state: s.state, startMode: s.startMode, pid: s.pid, uptimeSec: s.uptimeSec,
      tipo: s.name.toLowerCase() === String(ctx.config.serviceName).toLowerCase() ? 'app' : s.kind }));
    const data = { ok: r.ok, error: r.error, lista };
    svcCache = { t: Date.now(), data };
    return data;
  } catch (e) { return { ok: false, error: e.message, lista: [] }; }
}

// Último evento de una categoría (busca hasta 7 días atrás).
function ultimo(cat) {
  const ds = L.dias().slice(0, 7);
  for (const d of ds) {
    const evs = L.eventosDia(d).filter((e) => e.cat === cat);
    if (evs.length) return evs[evs.length - 1];
  }
  return null;
}

function rangoFechas(desde, hasta) {
  const hoy = L.fechaLocal();
  if (!L.RX_FECHA.test(desde || '')) desde = hoy;
  if (!L.RX_FECHA.test(hasta || '')) hasta = desde > hoy ? desde : hoy;
  if (desde > hasta) [desde, hasta] = [hasta, desde];
  const out = [];
  const [y, m, d] = desde.split('-').map(Number);
  const cur = new Date(y, m - 1, d);
  for (let i = 0; i < 366; i++) {
    const f = L.fechaLocal(cur);
    if (f > hasta) break;
    out.push(f);
    cur.setDate(cur.getDate() + 1);
  }
  return out;
}

function eventos(qs) {
  const fechas = rangoFechas(qs.get('desde'), qs.get('hasta'));
  const cats = (qs.get('cat') || '').split(',').map((s) => s.trim().toUpperCase()).filter(Boolean);
  const niveles = (qs.get('nivel') || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  const q = (qs.get('q') || '').trim().toLowerCase();
  const limit = Math.min(Math.max(parseInt(qs.get('limit'), 10) || 200, 1), 5000);
  const offset = Math.max(parseInt(qs.get('offset'), 10) || 0, 0);
  let todos = [];
  for (const f of fechas) todos = todos.concat(L.eventosDia(f));
  let r = todos;
  if (cats.length) r = r.filter((e) => cats.includes(String(e.cat).toUpperCase()));
  if (niveles.length) r = r.filter((e) => niveles.includes(e.nivel));
  if (q) r = r.filter((e) => String(e.msg).toLowerCase().includes(q) || String(e.cat).toLowerCase().includes(q));
  r.sort((a, b) => (a.ts < b.ts ? 1 : a.ts > b.ts ? -1 : 0));
  return { desde: fechas[0], hasta: fechas[fechas.length - 1], total: r.length, offset, limit, eventos: r.slice(offset, offset + limit) };
}

function recursos(fecha) {
  if (!L.RX_FECHA.test(fecha || '')) fecha = L.fechaLocal();
  const serie = L.eventosDia(fecha).filter((e) => e.cat === 'RECURSOS' && e.data && Number.isFinite(e.data.ramPct))
    .map((e) => ({ ts: e.ts, ram: e.data.ramPct, cpu: e.data.cpuPct, appMB: e.data.appMB != null ? e.data.appMB : (e.data.app && e.data.app.mb) }))
    .sort((a, b) => (a.ts < b.ts ? -1 : 1));
  return { fecha, serie };
}

async function info() {
  const st = (ctx.diag && ctx.diag.estado && ctx.diag.estado()) || L.loadState();
  const boot = st.bootIso || null;
  const svc = await serviciosEstado();
  return {
    clientId: ctx.config.clientId, version: ctx.version, app: ctx.diag ? ctx.diag.APP : 'ERP', proceso: ctx.diag ? ctx.diag.PROC_NAME : null,
    servicioApp: ctx.config.serviceName, equipo: os.hostname(),
    ahora: new Date().toISOString(), bootIso: boot, uptimeSec: boot ? Math.round((Date.now() - Date.parse(boot)) / 1000) : Math.round(os.uptime()),
    agenteUptimeSec: Math.round(process.uptime()),
    disco: ultimo('DISCO'), recursos: ultimo('RECURSOS'), resumen: ultimo('RESUMEN'),
    servicios: svc,
    web: { puerto: CFG.port, pinCliente: !!CFG.pass },
  };
}

// ------------------------- servidor -------------------------
function sendJson(res, code, obj) {
  const b = Buffer.from(JSON.stringify(obj));
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': b.length, 'Cache-Control': 'no-store' });
  res.end(b);
}

let diagEnCurso = null;
async function handler(req, res) {
  const ip = normIp(req.socket.remoteAddress);
  if (!permitido(ip)) { res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Acceso no permitido desde ' + ip); }
  let u;
  try { u = new URL(req.url, 'http://x'); } catch (_) { return sendJson(res, 400, { error: 'url inválida' }); }
  const p = u.pathname;
  try {
    if (req.method === 'GET' && STATIC[p]) {
      const f = path.join(PUBLIC_DIR, STATIC[p]);
      fs.readFile(f, (err, buf) => {
        if (err) { res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('no encontrado'); }
        res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' });
        res.end(buf);
      });
      return;
    }
    // --- sesión ---
    if (req.method === 'POST' && p === '/api/login') {
      const espera = bloqueada(ip);
      if (espera) return sendJson(res, 429, { ok: false, error: `Demasiados intentos. Espere ${Math.ceil(espera / 60)} min.`, esperaSeg: espera });
      let pin = '';
      try { pin = String((JSON.parse((await leerBody(req)) || '{}')).pin || ''); } catch (_) {}
      pin = pin.trim();
      const sup = pin.length > 0 && pin.length <= 64 && esMaestro(pin);
      const ok = sup || (pin.length > 0 && pin.length <= 64 && esPinCliente(pin));
      if (!ok) {
        const f = registrarFallo(ip);
        L.write('AGENTE', `Página web: PIN incorrecto desde ${ip}${f.hasta ? ' — IP bloqueada 5 min por demasiados intentos' : ''}.`, { nivel: f.hasta ? 'aviso' : 'info' });
        return sendJson(res, f.hasta ? 429 : 401, { ok: false, error: f.hasta ? 'Demasiados intentos. Espere 5 min.' : 'PIN incorrecto.', restantes: f.hasta ? 0 : MAX_FALLOS - f.n });
      }
      fallos.delete(ip);
      const token = crypto.randomBytes(32).toString('base64url');
      sesiones.set(token, { exp: Date.now() + SESION_MS, super: sup, ip });
      L.write('AGENTE', `Página web: ingreso ${sup ? 'como super usuario' : 'con el PIN del cliente'} desde ${ip}.`);
      res.setHeader('Set-Cookie', `${COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESION_MS / 1000}`);
      return sendJson(res, 200, { ok: true, super: sup });
    }
    if (req.method === 'POST' && p === '/api/logout') {
      const s = sesionDe(req);
      if (s) sesiones.delete(s.token);
      res.setHeader('Set-Cookie', `${COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`);
      return sendJson(res, 200, { ok: true });
    }
    const ses = sesionDe(req);
    if (req.method === 'GET' && p === '/api/sesion') return ses ? sendJson(res, 200, { ok: true, super: ses.super, pinCliente: !!CFG.pass }) : sendJson(res, 401, { ok: false });
    if (p.startsWith('/api/') && !ses) return sendJson(res, 401, { ok: false, error: 'Inicie sesión con el PIN.' });

    if (req.method === 'GET' && p === '/api/info') return sendJson(res, 200, Object.assign(await info(), { sesion: { super: ses.super } }));
    if (req.method === 'GET' && p === '/api/dias') return sendJson(res, 200, { dias: L.dias() });
    if (req.method === 'GET' && p === '/api/eventos') return sendJson(res, 200, eventos(u.searchParams));
    if (req.method === 'GET' && p === '/api/recursos') return sendJson(res, 200, recursos(u.searchParams.get('fecha')));
    if (req.method === 'POST' && p === '/api/diag-now') {
      if (!ctx.diag) return sendJson(res, 503, { error: 'diagnóstico no disponible' });
      if (!diagEnCurso) diagEnCurso = ctx.diag.ahora().finally(() => { diagEnCurso = null; });
      const r = await diagEnCurso;
      svcCache.t = 0;
      return sendJson(res, 200, { ok: true, fecha: r.fecha, texto: r.texto });
    }
    if (p.startsWith('/api/')) return sendJson(res, 404, { error: 'no existe' });
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('no encontrado');
  } catch (e) {
    logger.error('[web] ' + e.message);
    try { sendJson(res, 500, { error: e.message }); } catch (_) {}
  }
}

function nombreRegla() {
  const s = String(ctx.config.serviceName || '');
  return /^[A-Za-z0-9_.\-]{1,40}$/.test(s) ? `${s}-WEB-${CFG.port}` : `OnneB-Agent-WEB-${CFG.port}`;
}

async function abrirFirewall() {
  if (process.platform !== 'win32') return;
  try {
    const { firewall } = require('./firewall');
    const r = await firewall({ op: 'add', port: CFG.port, protocol: 'TCP', remote: PRIVADAS.join(','), name: nombreRegla() });
    if (r.ok) L.write('AGENTE', `Firewall: regla "${nombreRegla()}" lista (TCP ${CFG.port} desde redes privadas).`);
    else L.write('DIAG', `ERROR creando la regla de firewall de la web: ${r.error}`, { nivel: 'error' });
  } catch (e) { L.write('DIAG', `ERROR creando la regla de firewall de la web: ${e.message}`, { nivel: 'error' }); }
}

let server = null;
let listenAttempt = 0;
let listenTimer = null;

function createWebServer() {
  const s = http.createServer((req, res) => { handler(req, res).catch((e) => { try { sendJson(res, 500, { error: e.message }); } catch (_) {} }); });
  s.on('error', (e) => {
    const msg = e.code === 'EADDRINUSE' ? `el puerto ${CFG.port} ya está en uso` : e.message;
    logger.error('[web] No se pudo iniciar la web: ' + msg + ' (se reintenta)');
    L.write('DIAG', `ERROR: no se pudo iniciar la página web del agente: ${msg}. Se reintenta; el agente sigue funcionando.`, { nivel: 'error' });
    scheduleListenRetry();
  });
  return s;
}

function scheduleListenRetry() {
  if (listenTimer) return;
  listenAttempt += 1;
  const delay = Math.min(2000 * Math.pow(2, Math.min(listenAttempt - 1, 5)), 60000);
  listenTimer = setTimeout(() => {
    listenTimer = null;
    try { if (server) server.close(); } catch (_) {}
    tryListen();
  }, delay);
}

function tryListen() {
  try {
    server = createWebServer();
    server.listen(CFG.port, '0.0.0.0', () => {
      listenAttempt = 0;
      logger.info(`[web] Frontend en http://0.0.0.0:${CFG.port}/ (PIN cliente=${CFG.pass ? 'sí' : 'no'}, permitido=${CFG.allow})`);
      L.write('AGENTE', `Página web del agente activa en el puerto ${CFG.port} (ingreso con PIN${CFG.pass ? ' del cliente o maestro' : ': solo PIN maestro, WEB_PASS vacío'}); acceso permitido: ${CFG.allow}.`);
      abrirFirewall();
    });
  } catch (e) {
    logger.error('[web] ' + e.message + ' (se reintenta)');
    scheduleListenRetry();
  }
}

function start(c) {
  ctx = Object.assign(ctx, c || {});
  if (!CFG.enabled) { logger.info('[web] Frontend web desactivado (WEB_ENABLED=false).'); return null; }
  try {
    tryListen();
  } catch (e) {
    logger.error('[web] ' + e.message);
    scheduleListenRetry();
  }
  return server;
}

module.exports = { start, permitido, normIp, eventos, recursos, info, CFG, _handler: handler };
