'use strict';
// ---------------------------------------------------------------------------
// Bitácora de diagnóstico diaria (v1.3.0)
//   <agente>/diagnostico/AAAA-MM-DD.log   líneas: "HH:mm:ss [CATEGORIA] mensaje"
//   <agente>/diagnostico/state.json        marcadores y estadísticas del día
// Nunca lanza: si no puede escribir, lo intenta en la próxima.
// ---------------------------------------------------------------------------
const fs = require('fs');
const path = require('path');
const { AGENT_ROOT } = require('./version');

const DIR = process.env.DIAG_DIR
  ? (path.isAbsolute(process.env.DIAG_DIR) ? process.env.DIAG_DIR : path.resolve(AGENT_ROOT, process.env.DIAG_DIR))
  : path.join(AGENT_ROOT, 'diagnostico');
const STATE_FILE = path.join(DIR, 'state.json');
const RX_FECHA = /^\d{4}-\d{2}-\d{2}$/;

const pad = (n) => String(n).padStart(2, '0');
function fechaLocal(d = new Date()) { return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
function horaLocal(d = new Date()) { return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`; }
function fechaHoraCorta(d) { return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`; }
function duracion(seg) {
  seg = Math.max(0, Math.round(Number(seg) || 0));
  const d = Math.floor(seg / 86400), h = Math.floor((seg % 86400) / 3600), m = Math.floor((seg % 3600) / 60);
  if (d) return `${d} d ${h} h ${m} min`;
  if (h) return `${h} h ${m} min`;
  if (m) return `${m} min`;
  return `${seg} s`;
}

function ensureDir() { try { fs.mkdirSync(DIR, { recursive: true }); } catch (_) {} }

// Nivel por defecto según el texto (info | aviso | error).
const RX_ERROR = /\bERROR\b|NO responde|dejó de responder|VPN caída|CAYÓ|INESPERAD|PANTALLA AZUL|sin haberse apagado|\bMALA\b|NO SE PUDO REVISAR/i;
const RX_AVISO = /se DETUVO|a "detenido"|Se perdió la conexión|\bREGULAR\b|sin alcance|No se pudo|No se encontró|ya no aparece|se reinició|pidió (REINICIAR|APAGAR)|APAGANDO|se APAGÓ|casi llena|no está corriendo|terminó inesperadamente/i;
function nivelDe(cat, msg) {
  if (cat === 'ALERTA') return 'error';
  const first = String(msg).split('\n')[0];
  if (RX_ERROR.test(first)) return 'error';
  if (RX_AVISO.test(first)) return 'aviso';
  return 'info';
}

// Registro estructurado: diagnostico/AAAA-MM-DD.jsonl  {ts, cat, nivel, msg, data}
function writeJson(fecha, obj) {
  try { fs.appendFileSync(path.join(DIR, `${fecha}.jsonl`), JSON.stringify(obj) + '\n', 'utf8'); } catch (_) {}
}

// Escribe una línea (o bloque: primera línea con categoría, resto indentado)
// en el .log de texto y el mismo evento en el .jsonl.
// opts: Date (compatibilidad) o { when, nivel, data }.
function write(cat, msg, opts) {
  try {
    ensureDir();
    const o = opts instanceof Date ? { when: opts } : (opts || {});
    const d = o.when || new Date();
    const lines = String(msg).split('\n');
    let txt = `${horaLocal(d)} [${cat}] ${lines[0]}\n`;
    for (const l of lines.slice(1)) txt += `         ${l}\n`;
    fs.appendFileSync(path.join(DIR, `${fechaLocal(d)}.log`), txt, 'utf8');
    writeJson(fechaLocal(d), { ts: d.toISOString(), cat, nivel: o.nivel || nivelDe(cat, msg), msg: String(msg), data: o.data || {} });
    return txt;
  } catch (_) { return ''; }
}

// Escribe en el archivo de una fecha dada (para el RESUMEN de un día pasado).
function writeToDate(fecha, cat, msg, data) {
  try {
    ensureDir();
    const lines = String(msg).split('\n');
    let txt = `${horaLocal()} [${cat}] ${lines[0]}\n`;
    for (const l of lines.slice(1)) txt += `         ${l}\n`;
    fs.appendFileSync(path.join(DIR, `${fecha}.log`), txt, 'utf8');
    // Hora del evento: fin de ese día (23:59:59 local) para que quede en su fecha.
    const [y, m, dd] = fecha.split('-').map(Number);
    writeJson(fecha, { ts: new Date(y, m - 1, dd, 23, 59, 59).toISOString(), cat, nivel: 'info', msg: String(msg), data: data || {} });
    return txt;
  } catch (_) { return ''; }
}

function loadState() {
  try { return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')); } catch (_) { return {}; }
}
function saveState(st) {
  try { ensureDir(); fs.writeFileSync(STATE_FILE + '.tmp', JSON.stringify(st, null, 1)); fs.renameSync(STATE_FILE + '.tmp', STATE_FILE); } catch (_) {}
}

// Borra AAAA-MM-DD.log más viejos que `dias`.
function purge(dias) {
  let n = 0;
  try {
    const lim = new Date(); lim.setHours(0, 0, 0, 0); lim.setDate(lim.getDate() - dias);
    for (const f of fs.readdirSync(DIR)) {
      const m = /^(\d{4})-(\d{2})-(\d{2})\.(log|jsonl)$/.exec(f);
      if (!m) continue;
      const d = new Date(+m[1], +m[2] - 1, +m[3]);
      if (d < lim) { try { fs.unlinkSync(path.join(DIR, f)); n++; } catch (_) {} }
    }
  } catch (_) {}
  return n;
}

const MAX_BYTES = 200 * 1024;

// Lee el log de una fecha (opcional: últimas N líneas). Limitado a 200 KB (se queda con el final).
function readLog(fecha, lineas) {
  fecha = fecha || fechaLocal();
  if (!RX_FECHA.test(fecha)) throw new Error(`fecha inválida: ${fecha} (use AAAA-MM-DD)`);
  const file = path.join(DIR, `${fecha}.log`);
  if (!fs.existsSync(file)) {
    let disponibles = [];
    try { disponibles = fs.readdirSync(DIR).filter((f) => /^\d{4}-\d{2}-\d{2}\.log$/.test(f)).sort().slice(-10).map((f) => f.slice(0, 10)); } catch (_) {}
    return { fecha, existe: false, texto: `No hay bitácora para ${fecha}.`, disponibles };
  }
  let texto = fs.readFileSync(file, 'utf8');
  const total = texto.split('\n').filter(Boolean).length;
  const n = parseInt(lineas, 10);
  if (Number.isInteger(n) && n > 0) texto = texto.split('\n').filter(Boolean).slice(-n).join('\n') + '\n';
  let recortado = false;
  if (Buffer.byteLength(texto) > MAX_BYTES) {
    texto = Buffer.from(texto).subarray(-MAX_BYTES).toString('utf8');
    texto = texto.slice(texto.indexOf('\n') + 1);
    recortado = true;
  }
  return { fecha, existe: true, lineasTotales: total, recortado, texto };
}

// Bloques RESUMEN + líneas ALERTA / MALA de los últimos N días.
function readResumen(dias) {
  dias = Math.min(Math.max(parseInt(dias, 10) || 7, 1), 60);
  const out = [];
  for (let i = dias - 1; i >= 0; i--) {
    const d = new Date(); d.setDate(d.getDate() - i);
    const fecha = fechaLocal(d);
    const file = path.join(DIR, `${fecha}.log`);
    if (!fs.existsSync(file)) continue;
    const lines = fs.readFileSync(file, 'utf8').split('\n');
    const sel = [];
    let enBloque = false;
    for (const l of lines) {
      if (/^\d{2}:\d{2}:\d{2} \[/.test(l)) {
        enBloque = /\[RESUMEN\]/.test(l);
        if (enBloque || /\[ALERTA\]/.test(l) || /\bMALA\b/.test(l)) sel.push(l);
      } else if (enBloque && l.trim()) sel.push(l);
    }
    if (sel.length) out.push(`===== ${fecha} =====\n` + sel.join('\n'));
  }
  let texto = out.join('\n\n') || `Sin resúmenes ni alertas en los últimos ${dias} días.`;
  if (Buffer.byteLength(texto) > MAX_BYTES) texto = Buffer.from(texto).subarray(-MAX_BYTES).toString('utf8');
  return { dias, texto };
}

// ------------------------- lectura estructurada (web) -------------------------
// Días disponibles (con .jsonl o .log), más reciente primero.
function dias() {
  const set = new Set();
  try { for (const f of fs.readdirSync(DIR)) { const m = /^(\d{4}-\d{2}-\d{2})\.(log|jsonl)$/.exec(f); if (m) set.add(m[1]); } } catch (_) {}
  return [...set].sort().reverse();
}

// Datos estructurados mínimos a partir del texto (para días anteriores a 1.4.0).
function dataDesdeTexto(cat, msg) {
  const data = {};
  if (cat === 'RECURSOS') {
    let m = /RAM (\d+) % usada de ([\d.]+) GB \| CPU (\d+) %/.exec(msg);
    if (m) { data.ramPct = +m[1]; data.ramTotalGB = +m[2]; data.cpuPct = +m[3]; }
    m = /más CPU: (\S+) \(PID (\d+), ([\d.]+) %\)/.exec(msg); if (m) data.topCpu = { name: m[1], pid: +m[2], pct: +m[3] };
    m = /más RAM: (\S+) \(PID (\d+), (\d+) MB\)/.exec(msg); if (m) data.topRam = { name: m[1], pid: +m[2], mb: +m[3] };
    m = /\| ([A-Za-z0-9_.\-]+): (\d+) MB \(PID ([\d,]+)\)\s*$/.exec(msg.split('\n')[0]); if (m) data.app = { name: m[1], mb: +m[2], pids: m[3], corriendo: true };
  } else if (cat === 'DISCO') {
    const m = /Salud del disco: (BUENA|REGULAR|MALA|NO SE PUDO REVISAR)/.exec(msg);
    if (m) {
      data.salud = m[1];
      for (const l of msg.split('\n')) {
        if (l.startsWith('Diagnóstico:')) data.diagnostico = l.slice(12).trim();
        else if (l.startsWith('Recomendación:')) data.recomendacion = l.trim();
      }
    }
  }
  return data;
}

// Parsea un .log de texto a eventos (fecha AAAA-MM-DD).
function parseLog(fecha) {
  const out = [];
  let txt;
  try { txt = fs.readFileSync(path.join(DIR, `${fecha}.log`), 'utf8'); } catch (_) { return out; }
  const [y, mo, d] = fecha.split('-').map(Number);
  let cur = null;
  for (const l of txt.split('\n')) {
    const m = /^(\d{2}):(\d{2}):(\d{2}) \[([^\]]+)\] (.*)$/.exec(l);
    if (m) {
      if (cur) out.push(cur);
      cur = { ts: new Date(y, mo - 1, d, +m[1], +m[2], +m[3]).toISOString(), cat: m[4], msg: m[5] };
    } else if (cur && l.trim()) cur.msg += '\n' + l.replace(/^ {9}/, '');
  }
  if (cur) out.push(cur);
  for (const e of out) { e.nivel = nivelDe(e.cat, e.msg); e.data = dataDesdeTexto(e.cat, e.msg); e.origen = 'log'; }
  return out;
}

// Eventos de un día: .jsonl + (líneas del .log anteriores al primer evento del .jsonl).
function eventosDia(fecha) {
  if (!RX_FECHA.test(fecha)) return [];
  const file = path.join(DIR, `${fecha}.jsonl`);
  let js = [];
  if (fs.existsSync(file)) {
    for (const l of fs.readFileSync(file, 'utf8').split('\n')) {
      if (!l.trim()) continue;
      try { js.push(JSON.parse(l)); } catch (_) {}
    }
  }
  let previos = [];
  const logEvs = parseLog(fecha);
  if (!js.length) previos = logEvs;
  else {
    const t0 = Math.min(...js.map((e) => Date.parse(e.ts)).filter(Number.isFinite));
    previos = logEvs.filter((e) => Date.parse(e.ts) < t0 - 1000);
  }
  return previos.concat(js);
}

module.exports = { dias, eventosDia, parseLog, nivelDe, DIR, write, writeToDate, loadState, saveState, purge, readLog, readResumen, fechaLocal, horaLocal, fechaHoraCorta, duracion, RX_FECHA };
