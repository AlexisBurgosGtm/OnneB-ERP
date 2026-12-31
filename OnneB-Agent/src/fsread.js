'use strict';
// ---------------------------------------------------------------------------
// EXPLORADOR DE ARCHIVOS DE SOLO LECTURA (v1.8.0)
//
// Acciones firmadas (ver agent.js):
//   fs-drives -> unidades locales con su espacio (sin unidades de red)
//   fs-ls     -> lista una carpeta (nombre, tipo, tamaño, fecha) con paginación
//   fs-get    -> lee un archivo por trozos (base64) con sha256 por trozo y total
//
// Reglas:
//   * SOLO LECTURA: este módulo únicamente usa readdir/lstat/stat/realpath/
//     statfs y open(...,'r')+read. No existe ninguna operación de escritura,
//     borrado, renombrado ni movimiento.
//   * SIN HISTORIAL: no escribe nada en logs ni en disco (ni rutas, ni nombres).
//     El único estado es un hash incremental en memoria mientras dura una
//     descarga, que se borra al terminar o a los 10 min sin actividad.
//   * Rutas normalizadas: solo rutas absolutas de unidad local (C:\...). Se
//     rechazan UNC (\\servidor\...), rutas de dispositivo (\\?\, \\.\),
//     '..', flujos alternos (archivo:flujo), comodines y nombres reservados
//     (CON, NUL, COM1...). Si un enlace/junction apunta a una ruta UNC, se rechaza.
//   * Los mensajes de error nunca incluyen la ruta.
// ---------------------------------------------------------------------------
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');

const IS_WIN = process.platform === 'win32';
const MAX_PATH_LEN = 1024;
const LS_DEFAULT = 300;
const LS_MAX = 1000;
const CHUNK_DEFAULT = 4 * 1024 * 1024;
const CHUNK_MAX = 8 * 1024 * 1024;
function maxFileBytes() {
  const mb = parseInt(process.env.FS_GET_MAX_MB || '', 10);
  return (Number.isFinite(mb) && mb > 0 ? mb : 500) * 1024 * 1024;
}

const RESERVADOS = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$|clock\$)(\..*)?$/i;

class FsError extends Error { constructor(msg) { super(msg); this.fsSafe = true; } }

// Normaliza y valida una ruta. Devuelve la ruta canónica o lanza FsError.
function normalizar(entrada) {
  if (typeof entrada !== 'string') throw new FsError('Ruta inválida.');
  let s = entrada.trim();
  if (!s) throw new FsError('Ruta vacía.');
  if (s.length > MAX_PATH_LEN) throw new FsError('Ruta demasiado larga.');
  if (/[\u0000-\u001f\u007f]/.test(s)) throw new FsError('Ruta con caracteres no permitidos.');
  if (!IS_WIN) return normalizarPosix(s);
  s = s.replace(/\//g, '\\');
  if (s.startsWith('\\')) throw new FsError('Solo se permiten unidades locales (no rutas de red ni de dispositivo).');
  const m = /^([A-Za-z]):(\\.*)?$/.exec(s);
  if (!m) throw new FsError('La ruta debe empezar con una unidad, por ejemplo C:\\');
  const unidad = m[1].toUpperCase();
  const segs = [];
  for (const seg of (m[2] || '').split('\\')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') throw new FsError('Ruta no permitida (..).');
    if (/[:*?"<>|]/.test(seg)) throw new FsError('Ruta con caracteres no permitidos.');
    if (/[. ]$/.test(seg)) throw new FsError('Ruta no permitida.');
    if (RESERVADOS.test(seg.trim())) throw new FsError('Nombre reservado de Windows.');
    segs.push(seg);
  }
  return unidad + ':\\' + segs.join('\\');
}
function normalizarPosix(s) {
  if (!s.startsWith('/')) throw new FsError('La ruta debe ser absoluta.');
  const segs = [];
  for (const seg of s.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') throw new FsError('Ruta no permitida (..).');
    segs.push(seg);
  }
  return '/' + segs.join('/');
}
// Tras resolver enlaces/junctions, la ruta real también debe ser local.
async function verificarReal(p) {
  if (!IS_WIN) return;
  let real;
  try { real = await fsp.realpath(p); } catch (e) { if (e && (e.code === 'EPERM' || e.code === 'EACCES')) return; throw e; }
  let r = String(real);
  if (/^\\\\\?\\[A-Za-z]:\\/.test(r)) r = r.slice(4);
  if (r.startsWith('\\\\') || !/^[A-Za-z]:\\?/.test(r)) throw new FsError('El enlace apunta a una ruta de red; no se permite.');
}
function padre(p) {
  if (IS_WIN) { if (/^[A-Z]:\\$/.test(p)) return null; const d = path.win32.dirname(p); return /^[A-Z]:$/.test(d) ? d + '\\' : d; }
  if (p === '/') return null; return path.posix.dirname(p);
}
function base(p) { return IS_WIN ? path.win32.basename(p) : path.posix.basename(p); }
function unir(dir, nombre) { return IS_WIN ? (dir.endsWith('\\') ? dir + nombre : dir + '\\' + nombre) : (dir === '/' ? '/' + nombre : dir + '/' + nombre); }

function mensaje(e, que) {
  if (e && e.fsSafe) return e.message;
  const c = (e && e.code) || '';
  if (c === 'EACCES' || c === 'EPERM') return `Sin permiso para leer ${que}.`;
  if (c === 'ENOENT') return `${que === 'esta carpeta' ? 'La carpeta' : 'El archivo'} no existe.`;
  if (c === 'ENOTDIR') return 'No es una carpeta.';
  if (c === 'EISDIR') return 'Es una carpeta, no un archivo.';
  if (c === 'EBUSY') return 'El archivo está bloqueado por otro programa.';
  if (c === 'ENODEV' || c === 'ENXIO' || c === 'EIO') return 'La unidad no está disponible.';
  if (c === 'ELOOP') return 'Enlace circular.';
  return `No se pudo leer ${que}${c ? ' (' + c + ')' : ''}.`;
}
const fallo = (e, que) => ({ ok: false, fs: true, error: mensaje(e, que), code: (e && e.code) || undefined });

// ---------------- fs-drives ----------------
async function espacio(raiz) {
  try { if (typeof fsp.statfs === 'function') { const s = await fsp.statfs(raiz); return { total: s.blocks * s.bsize, libre: s.bavail * s.bsize }; } } catch (_) {}
  return { total: null, libre: null };
}
async function drives() {
  try {
    if (!IS_WIN) { const e = await espacio('/'); return { ok: true, fs: true, unidades: [{ ruta: '/', nombre: '/', etiqueta: 'Sistema', tipo: 'local', total: e.total, libre: e.libre }] }; }
    let lista = null;
    try {
      const { runPs } = require('./ps');
      const r = await runPs("Get-CimInstance Win32_LogicalDisk | Select-Object DeviceID,DriveType,VolumeName,Size,FreeSpace | ConvertTo-Json -Compress", 20000);
      if (r.ok && r.stdout) {
        let j = JSON.parse(r.stdout); if (!Array.isArray(j)) j = [j];
        const TIPOS = { 2: 'extraible', 3: 'local', 5: 'cd', 6: 'ram' };
        lista = j.filter((d) => d && /^[A-Z]:$/i.test(d.DeviceID) && Number(d.DriveType) !== 4 && TIPOS[Number(d.DriveType)])
          .map((d) => ({ ruta: d.DeviceID.toUpperCase() + '\\', nombre: d.DeviceID.toUpperCase(), etiqueta: d.VolumeName || '', tipo: TIPOS[Number(d.DriveType)],
            total: d.Size != null ? Number(d.Size) : null, libre: d.FreeSpace != null ? Number(d.FreeSpace) : null }));
      }
    } catch (_) { lista = null; }
    if (!lista) {
      lista = [];
      for (const L of 'CDEFGHIJKLMNOPQRSTUVWXYZ') {
        const raiz = L + ':\\';
        try { await fsp.access(raiz, fs.constants.R_OK); } catch (_) { continue; }
        const e = await espacio(raiz);
        lista.push({ ruta: raiz, nombre: L + ':', etiqueta: '', tipo: 'local', total: e.total, libre: e.libre });
      }
    }
    return { ok: true, fs: true, unidades: lista };
  } catch (e) { return fallo(e, 'las unidades'); }
}

// ---------------- fs-ls ----------------
async function ls(p) {
  let ruta;
  try {
    ruta = normalizar(p && p.ruta);
    await verificarReal(ruta);
    const st = await fsp.stat(ruta);
    if (!st.isDirectory()) throw new FsError('No es una carpeta.');
    const filtro = String((p && p.filtro) || '').trim().toLowerCase().slice(0, 100);
    let ents = await fsp.readdir(ruta, { withFileTypes: true });
    if (filtro) ents = ents.filter((d) => d.name.toLowerCase().includes(filtro));
    const esDir = (d) => d.isDirectory();
    ents.sort((a, b) => (esDir(b) - esDir(a)) || a.name.localeCompare(b.name, 'es', { sensitivity: 'base', numeric: true }));
    const total = ents.length;
    let offset = parseInt(p && p.offset, 10); if (!Number.isFinite(offset) || offset < 0) offset = 0;
    let limit = parseInt(p && p.limit, 10); if (!Number.isFinite(limit) || limit <= 0) limit = LS_DEFAULT; limit = Math.min(limit, LS_MAX);
    const pagina = ents.slice(offset, offset + limit);
    const entradas = await Promise.all(pagina.map(async (d) => {
      const full = unir(ruta, d.name);
      const o = { nombre: d.name, tipo: d.isDirectory() ? 'dir' : d.isFile() ? 'file' : d.isSymbolicLink() ? 'link' : 'otro' };
      try {
        const l = await fsp.lstat(full);
        o.fecha = l.mtimeMs;
        if (l.isSymbolicLink()) {
          o.enlace = true;
          try { const t = await fsp.stat(full); o.tipo = t.isDirectory() ? 'dir' : t.isFile() ? 'file' : 'otro'; if (t.isFile()) o.tamano = t.size; o.fecha = t.mtimeMs; }
          catch (_) { o.tipo = 'link'; o.roto = true; }
        } else if (l.isFile()) o.tamano = l.size;
      } catch (e) { o.error = (e && (e.code === 'EACCES' || e.code === 'EPERM')) ? 'sin permiso' : 'no se pudo leer'; }
      return o;
    }));
    return { ok: true, fs: true, ruta, padre: padre(ruta), separador: IS_WIN ? '\\' : '/', total, offset, limit, entradas, hayMas: offset + entradas.length < total };
  } catch (e) { return fallo(e, 'esta carpeta'); }
}

// ---------------- fs-get ----------------
const transfers = new Map(); // id -> { ruta, size, mtimeMs, next, hash, toque }
function limpiar() { const t = Date.now(); for (const [k, v] of transfers) if (t - v.toque > 10 * 60 * 1000) transfers.delete(k); }
setInterval(limpiar, 60 * 1000).unref();

async function hashCompleto(ruta) {
  return new Promise((ok, ko) => { const h = crypto.createHash('sha256'); const r = fs.createReadStream(ruta, { flags: 'r' }); r.on('data', (c) => h.update(c)); r.on('end', () => ok(h.digest('hex'))); r.on('error', ko); });
}

async function get(p) {
  let fh = null;
  try {
    const ruta = normalizar(p && p.ruta);
    await verificarReal(ruta);
    const st = await fsp.stat(ruta);
    if (st.isDirectory()) throw new FsError('Es una carpeta, no un archivo.');
    if (!st.isFile()) throw new FsError('No es un archivo normal.');
    const max = maxFileBytes();
    if (st.size > max) throw new FsError(`El archivo pesa ${(st.size / 1048576).toFixed(1)} MB y el límite es ${Math.round(max / 1048576)} MB.`);
    let offset = parseInt(p && p.offset, 10); if (!Number.isFinite(offset) || offset < 0) offset = 0;
    if (offset > st.size) throw new FsError('Posición fuera del archivo.');
    let len = parseInt(p && p.length, 10); if (!Number.isFinite(len) || len <= 0) len = CHUNK_DEFAULT; len = Math.min(len, CHUNK_MAX);
    const id = String((p && p.transferId) || '').slice(0, 64);
    let t = id ? transfers.get(id) : null;
    if (t && (t.ruta !== ruta)) { transfers.delete(id); t = null; }
    if (t && (t.size !== st.size || t.mtimeMs !== st.mtimeMs)) { transfers.delete(id); throw new FsError('El archivo cambió mientras se descargaba. Vuelve a intentarlo.'); }
    if (!t && id && offset === 0) {
      if (transfers.size >= 16) limpiar();
      if (transfers.size < 16) { t = { ruta, size: st.size, mtimeMs: st.mtimeMs, next: 0, hash: crypto.createHash('sha256'), toque: Date.now() }; transfers.set(id, t); }
    }
    fh = await fsp.open(ruta, 'r');
    const buf = Buffer.alloc(Math.min(len, st.size - offset));
    let n = 0;
    while (n < buf.length) { const r = await fh.read(buf, n, buf.length - n, offset + n); if (!r.bytesRead) break; n += r.bytesRead; }
    await fh.close(); fh = null;
    const chunk = n === buf.length ? buf : buf.subarray(0, n);
    const eof = offset + n >= st.size;
    if (t) {
      if (t.hash && offset === t.next) { t.hash.update(chunk); t.next += n; } else if (offset !== t.next) t.hash = null;
      t.toque = Date.now();
    }
    const out = { ok: true, fs: true, nombre: base(ruta), tamano: st.size, fecha: st.mtimeMs, offset, bytes: n, eof,
      data: chunk.toString('base64'), chunkSha256: crypto.createHash('sha256').update(chunk).digest('hex') };
    if (eof) {
      out.sha256 = (t && t.hash && t.next === st.size) ? t.hash.digest('hex') : await hashCompleto(ruta);
      if (id) transfers.delete(id);
    }
    return out;
  } catch (e) {
    if (fh) { try { await fh.close(); } catch (_) {} }
    return fallo(e, 'el archivo');
  }
}

module.exports = { drives, ls, get, normalizar, _transfers: transfers };
