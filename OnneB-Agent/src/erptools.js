'use strict';
// v1.5.0 — envmerge (agrega claves faltantes al .env del ERP) y erp-ls (listado
// de solo lectura de carpetas/tamaños en ERP_INSTALL_PATH).
const fs = require('fs');
const path = require('path');

const CLAVE = /^[A-Za-z_][A-Za-z0-9_.]*$/;

// add = { CLAVE: 'valor', ... }. Nunca cambia valores existentes. No devuelve valores.
function envMerge(installPath, backupDir, add) {
  if (!add || typeof add !== 'object' || Array.isArray(add) || !Object.keys(add).length) throw new Error("envmerge sin claves ('add').");
  for (const [k, v] of Object.entries(add)) {
    if (!CLAVE.test(k)) throw new Error(`Clave inválida: ${k}`);
    if (typeof v !== 'string' || /[\r\n]/.test(v)) throw new Error(`Valor inválido para ${k} (debe ser texto de una línea).`);
  }
  const envPath = path.join(installPath, '.env');
  if (!fs.existsSync(envPath)) throw new Error(`No existe el .env del ERP: ${envPath} (no se crea uno nuevo).`);
  const txt = fs.readFileSync(envPath, 'utf8');
  const eol = txt.includes('\r\n') ? '\r\n' : '\n';
  const existentes = new Set();
  for (const l of txt.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_.]*)\s*=/.exec(l);
    if (m) existentes.add(m[1]);
  }
  const agregadas = [], yaExistian = [];
  for (const k of Object.keys(add)) (existentes.has(k) ? yaExistian : agregadas).push(k);
  if (!agregadas.length) return { envmerge: true, ok: true, agregadas, yaExistian, respaldo: null };
  fs.mkdirSync(backupDir, { recursive: true });
  const respaldo = path.join(backupDir, `erp-env-${new Date().toISOString().replace(/[:.]/g, '-')}.env`);
  fs.copyFileSync(envPath, respaldo);
  let nuevo = txt;
  if (nuevo.length && !/\r?\n$/.test(nuevo)) nuevo += eol;
  nuevo += agregadas.map((k) => `${k}=${add[k]}`).join(eol) + eol;
  fs.writeFileSync(envPath, nuevo);
  return { envmerge: true, ok: true, agregadas, yaExistian, respaldo };
}

function tamDir(dir) {
  let bytes = 0, archivos = 0;
  const pila = [dir];
  while (pila.length) {
    const d = pila.pop();
    let ents; try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch (_) { continue; }
    for (const e of ents) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) pila.push(p);
      else { try { bytes += fs.statSync(p).size; archivos++; } catch (_) {} }
    }
  }
  return { bytes, archivos };
}

function erpLs(installPath) {
  if (!installPath || !fs.existsSync(installPath)) throw new Error(`La carpeta de instalación no existe: ${installPath}`);
  const carpetas = [], archivos = [];
  for (const e of fs.readdirSync(installPath, { withFileTypes: true })) {
    const p = path.join(installPath, e.name);
    if (e.isDirectory()) carpetas.push(Object.assign({ nombre: e.name }, tamDir(p)));
    else { let st = null; try { st = fs.statSync(p); } catch (_) {} archivos.push({ nombre: e.name, bytes: st ? st.size : null, modificado: st ? st.mtime.toISOString() : null }); }
  }
  carpetas.sort((a, b) => b.bytes - a.bytes);
  return { erpls: true, ok: true, installPath, carpetas, archivos };
}

module.exports = { envMerge, erpLs };
