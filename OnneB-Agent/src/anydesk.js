'use strict';
// ---------------------------------------------------------------------------
// ID de AnyDesk de esta PC (v1.8.1) para mostrarlo en GRECIA.
// SOLO el ID: de cada archivo se extrae únicamente la línea ad.anynet.id=.
// Nunca se leen, guardan ni envían contraseñas ni otros datos de AnyDesk.
// Orden: C:\ProgramData\AnyDesk\system.conf -> system.conf/service.conf de
// instalaciones portables (%APPDATA% y perfiles de usuario) -> AnyDesk.exe --get-id
// (con tiempo límite). Caché de 10 min. Si no hay AnyDesk: null.
// ---------------------------------------------------------------------------
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const CACHE_MS = 10 * 60 * 1000;
const EXE_TIMEOUT_MS = 5000;
let cache = { ts: 0, id: null };
let enCurso = null;

const limpiarId = (v) => { const s = String(v || '').replace(/\s+/g, ''); return /^\d{6,12}$/.test(s) ? s : null; };

// Lee el archivo y devuelve SOLO el valor de ad.anynet.id (el resto se descarta).
function idDeConf(file) {
  try {
    const st = fs.statSync(file);
    if (!st.isFile() || st.size > 1024 * 1024) return null;
    const m = /^[ \t]*ad\.anynet\.id[ \t]*=[ \t]*(\d{6,12})[ \t]*\r?$/m.exec(fs.readFileSync(file, 'latin1'));
    return m ? limpiarId(m[1]) : null;
  } catch (_) { return null; }
}

function candidatosConf() {
  const out = [];
  if (process.platform === 'win32') {
    const pd = process.env.ProgramData || 'C:\\ProgramData';
    out.push(path.join(pd, 'AnyDesk', 'system.conf'));
    const appdatas = new Set();
    if (process.env.APPDATA) appdatas.add(process.env.APPDATA);
    const users = path.join(process.env.SystemDrive || 'C:', '\\Users');
    try {
      for (const u of fs.readdirSync(users, { withFileTypes: true })) {
        if (u.isDirectory() && !/^(Public|Default|Default User|All Users)$/i.test(u.name)) appdatas.add(path.join(users, u.name, 'AppData', 'Roaming'));
      }
    } catch (_) {}
    for (const a of appdatas) { out.push(path.join(a, 'AnyDesk', 'system.conf')); out.push(path.join(a, 'AnyDesk', 'service.conf')); }
  }
  // Solo pruebas fuera de Windows: rutas simuladas.
  if (process.env.ANYDESK_CONF_TEST) out.unshift(...String(process.env.ANYDESK_CONF_TEST).split(path.delimiter).filter(Boolean));
  return out;
}

function idDeExe() {
  const exes = process.platform === 'win32'
    ? ['C:\\Program Files (x86)\\AnyDesk\\AnyDesk.exe', 'C:\\Program Files\\AnyDesk\\AnyDesk.exe']
    : (process.env.ANYDESK_EXE_TEST ? [process.env.ANYDESK_EXE_TEST] : []);
  return exes.filter((e) => { try { return fs.statSync(e).isFile(); } catch (_) { return false; } })
    .reduce((p, exe) => p.then((ya) => ya || new Promise((ok) => {
      try {
        execFile(exe, ['--get-id'], { windowsHide: true, timeout: EXE_TIMEOUT_MS, maxBuffer: 64 * 1024 }, (err, stdout) => {
          const m = /(\d[\d ]{5,14}\d)/.exec(String(stdout || ''));
          ok(m ? limpiarId(m[1]) : null);
        });
      } catch (_) { ok(null); }
    })), Promise.resolve(null));
}

async function leer() {
  for (const f of candidatosConf()) { const id = idDeConf(f); if (id) return id; }
  return idDeExe();
}

// Devuelve el ID (string) o null. Nunca lanza.
async function getAnydeskId({ forzar = false } = {}) {
  if (!forzar && cache.ts && Date.now() - cache.ts < CACHE_MS) return cache.id;
  if (enCurso) return enCurso;
  enCurso = leer().catch(() => null).then((id) => { cache = { ts: Date.now(), id: id || null }; enCurso = null; return cache.id; });
  return enCurso;
}
// Valor en caché sin esperar (o null si aún no se leyó).
function anydeskIdCache() { return cache.id; }

module.exports = { getAnydeskId, anydeskIdCache, _idDeConf: idDeConf };
