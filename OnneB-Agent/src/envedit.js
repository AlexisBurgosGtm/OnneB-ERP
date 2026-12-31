'use strict';
// ---------------------------------------------------------------------------
// v1.9.0 — envset / envrestore: EDITA el .env del ERP (ERP_INSTALL_PATH\.env).
// - envset: reemplaza el valor de claves existentes (en su misma línea) y agrega
//   al final las que falten. Respeta el resto de líneas, orden, comentarios,
//   BOM y finales de línea. Respaldo previo .env.bak-AAAAMMDD-HHMMSS junto al
//   .env; escritura atómica (temporal + rename) y verificación al releer.
// - envrestore: vuelve a un respaldo .env.bak-* (el más reciente o el indicado),
//   respaldando antes el .env actual (.env.bak-...-prerestore).
// - NUNCA devuelve ni registra valores (solo nombres de claves).
// - NUNCA toca el .env del agente ni el de ADMIN (C:\APP-ADMIN2).
// ---------------------------------------------------------------------------
const fs = require('fs');
const path = require('path');
const { AGENT_ROOT } = require('./version');

const CLAVE = /^[A-Za-z_][A-Za-z0-9_.]*$/;
const LINEA = /^(\s*(?:export\s+)?)([A-Za-z_][A-Za-z0-9_.]*)(\s*=\s*)(.*)$/;
const BAK = /^\.env\.bak-[0-9A-Za-z_-]+$/;
const PROHIBIDAS = ['C:\\APP-ADMIN2', 'C:\\OnneB-Agent'];

function norm(p) { return path.resolve(String(p || '')).replace(/[\\/]+$/, '').toLowerCase(); }
function dentroDe(hijo, padre) { const h = norm(hijo), p = norm(padre); return h === p || h.startsWith(p + path.sep) || h.startsWith(p + '/') || h.startsWith(p + '\\'); }

// Carpeta del ERP validada (nunca la del agente ni ADMIN).
function carpetaErp(installPath) {
  const dir = String(installPath || '').replace(/\\\\/g, '\\');
  if (!dir) throw new Error('ERP_INSTALL_PATH vacío.');
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw new Error(`No existe la carpeta del ERP: ${dir}`);
  if (dentroDe(dir, AGENT_ROOT) || dentroDe(AGENT_ROOT, dir)) throw new Error('Rechazado: la carpeta indicada es (o contiene) la del agente.');
  for (const x of PROHIBIDAS) if (dentroDe(dir, x)) throw new Error(`Rechazado: no se permite editar ${x}.`);
  if (/app-admin/i.test(dir)) throw new Error('Rechazado: no se permite editar el .env de ADMIN.');
  return dir;
}

function sello() {
  const d = new Date(), z = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${z(d.getMonth() + 1)}${z(d.getDate())}-${z(d.getHours())}${z(d.getMinutes())}${z(d.getSeconds())}`;
}
function rutaLibre(base) { let p = base, i = 1; while (fs.existsSync(p)) p = `${base}-${i++}`; return p; }

function leer(envPath) {
  const buf = fs.readFileSync(envPath);
  const bom = buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf;
  const txt = buf.slice(bom ? 3 : 0).toString('utf8');
  const eol = txt.includes('\r\n') ? '\r\n' : '\n';
  return { bom, txt, eol };
}
function valores(txt) {
  const out = {};
  for (const l of txt.split(/\r?\n/)) { const m = LINEA.exec(l); if (m) out[m[2]] = m[4].trim().replace(/^(['"])(.*)\1$/, '$2'); }
  return out;
}
function escribirAtomico(envPath, contenido) {
  const tmp = envPath + '.tmp-envset';
  fs.writeFileSync(tmp, contenido);
  fs.renameSync(tmp, envPath);
}

// set = { CLAVE: 'valor', ... }
function envSet(installPath, set) {
  if (!set || typeof set !== 'object' || Array.isArray(set) || !Object.keys(set).length) throw new Error("envset sin claves ('set').");
  if (Object.keys(set).length > 50) throw new Error('envset: máximo 50 claves por comando.');
  for (const [k, v] of Object.entries(set)) {
    if (!CLAVE.test(k)) throw new Error(`Clave inválida: ${k}`);
    if (typeof v !== 'string' || /[\r\n\0]/.test(v)) throw new Error(`Valor inválido para ${k} (texto de una línea).`);
  }
  const dir = carpetaErp(installPath);
  const envPath = path.join(dir, '.env');
  if (!fs.existsSync(envPath)) throw new Error(`No existe el .env del ERP: ${envPath} (no se crea uno nuevo).`);
  const { bom, txt, eol } = leer(envPath);
  const antes = valores(txt);

  const lineas = txt.split(/\r?\n/);
  const reemplazadas = [], sinCambio = [], agregadas = [], vistos = new Set();
  for (let i = 0; i < lineas.length; i++) {
    const m = LINEA.exec(lineas[i]);
    if (!m || !Object.prototype.hasOwnProperty.call(set, m[2])) continue;
    const k = m[2]; vistos.add(k);
    const viejo = m[4];
    const q = /^(['"]).*\1\s*$/.exec(viejo.trim()); // conservar comillas si las tenía
    const nuevo = q ? `${q[1]}${set[k]}${q[1]}` : set[k];
    lineas[i] = `${m[1]}${k}${m[3]}${nuevo}`;
  }
  for (const k of Object.keys(set)) {
    if (!vistos.has(k)) agregadas.push(k);
    else if (antes[k] === set[k]) sinCambio.push(k);
    else reemplazadas.push(k);
  }
  let nuevoTxt = lineas.join(eol);
  if (agregadas.length) {
    if (nuevoTxt.length && !/\r?\n$/.test(nuevoTxt)) nuevoTxt += eol;
    nuevoTxt += agregadas.map((k) => `${k}=${set[k]}`).join(eol) + eol;
  }
  if (!agregadas.length && !reemplazadas.length) {
    return { envset: true, ok: true, envPath, reemplazadas, agregadas, sinCambio, respaldo: null, verificado: true };
  }
  const respaldo = rutaLibre(path.join(dir, `.env.bak-${sello()}`));
  fs.copyFileSync(envPath, respaldo);
  try {
    escribirAtomico(envPath, Buffer.concat([bom ? Buffer.from([0xef, 0xbb, 0xbf]) : Buffer.alloc(0), Buffer.from(nuevoTxt, 'utf8')]));
    const despues = valores(leer(envPath).txt);
    const malas = Object.keys(set).filter((k) => despues[k] !== set[k]);
    // Las demás claves deben quedar exactamente igual.
    const alteradas = Object.keys(antes).filter((k) => !Object.prototype.hasOwnProperty.call(set, k) && despues[k] !== antes[k]);
    if (malas.length || alteradas.length) throw new Error(`verificación falló (claves: ${malas.concat(alteradas).join(', ')})`);
  } catch (e) {
    try { fs.copyFileSync(respaldo, envPath); } catch (_) {}
    return { envset: true, ok: false, envPath, error: 'No se pudo editar el .env: ' + e.message + ' (se restauró el respaldo).', respaldo, rolledBack: true };
  }
  return { envset: true, ok: true, envPath, reemplazadas, agregadas, sinCambio, respaldo, verificado: true };
}

function listarRespaldos(dir) {
  return fs.readdirSync(dir).filter((n) => BAK.test(n))
    .map((n) => ({ n, t: fs.statSync(path.join(dir, n)).mtimeMs }))
    .sort((a, b) => b.t - a.t).map((x) => x.n);
}

// archivo = nombre .env.bak-... (opcional; por defecto el más reciente que no sea -prerestore)
function envRestore(installPath, archivo) {
  const dir = carpetaErp(installPath);
  const envPath = path.join(dir, '.env');
  const lista = listarRespaldos(dir);
  let elegido = null;
  if (archivo) {
    const b = path.basename(String(archivo));
    if (!BAK.test(b) || !lista.includes(b)) throw new Error(`Respaldo no encontrado: ${b}`);
    elegido = b;
  } else elegido = lista.find((n) => !/-prerestore/.test(n)) || null;
  if (!elegido) throw new Error('No hay respaldos .env.bak-* en la carpeta del ERP.');
  let previo = null;
  if (fs.existsSync(envPath)) { previo = rutaLibre(path.join(dir, `.env.bak-${sello()}-prerestore`)); fs.copyFileSync(envPath, previo); }
  escribirAtomico(envPath, fs.readFileSync(path.join(dir, elegido)));
  return { envrestore: true, ok: true, envPath, restaurado: path.join(dir, elegido), respaldoPrevio: previo, claves: Object.keys(valores(leer(envPath).txt)), disponibles: lista.slice(0, 20) };
}

// Solo nombres de claves y respaldos (sin valores).
function envKeys(installPath) {
  const dir = carpetaErp(installPath);
  const envPath = path.join(dir, '.env');
  if (!fs.existsSync(envPath)) throw new Error(`No existe el .env del ERP: ${envPath}`);
  return { envkeys: true, ok: true, envPath, claves: Object.keys(valores(leer(envPath).txt)), respaldos: listarRespaldos(dir).slice(0, 20) };
}

// Decodifica el mapa de 'soporte envset b64=...' (base64/base64url de un JSON {CLAVE: valor}).
function mapaDeB64(b64) {
  const j = JSON.parse(Buffer.from(String(b64 || ''), 'base64').toString('utf8'));
  if (!j || typeof j !== 'object' || Array.isArray(j)) throw new Error('b64 debe ser un JSON {CLAVE: valor}.');
  return j;
}

// Texto corto (sin valores) para la CLI.
function resumen(r) {
  if (!r.ok) return 'FALLO: ' + (r.error || '?');
  if (r.envset) return `${r.envPath}: reemplazadas=[${r.reemplazadas.join(', ')}] agregadas=[${r.agregadas.join(', ')}] sin cambio=[${r.sinCambio.join(', ')}]${r.respaldo ? ' respaldo=' + r.respaldo : ''}${r.verificado ? ' verificado' : ''}`;
  if (r.envrestore) return `${r.envPath} restaurado desde ${r.restaurado}${r.respaldoPrevio ? ' (antes se respaldó en ' + r.respaldoPrevio + ')' : ''}`;
  if (r.envkeys) return `${r.envPath}: claves=[${r.claves.join(', ')}] respaldos=[${r.respaldos.join(', ')}]`;
  return '';
}

module.exports = { envSet, envRestore, envKeys, mapaDeB64, resumen };
