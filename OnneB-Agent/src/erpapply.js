'use strict';
// ---------------------------------------------------------------------------
// v1.5.0 — Aplicación INCREMENTAL de un update del ERP con rollback ligero.
//  * Solo se copian los archivos que vienen en el zip (recursivo). Nunca se borra
//    nada que no venga en el zip.
//  * Carpetas "solo agregar" (ERP_ADD_ONLY_DIRS, default 'DATA'): dentro de ellas
//    solo se copian archivos que NO existen; los existentes nunca se sobrescriben.
//  * Nunca se copia ningún '.env' (a cualquier nivel; '.env.example' sí).
//  * Respaldo: SOLO los archivos que se van a sobrescribir + lista de archivos y
//    carpetas nuevas (manifiesto). Rollback = restaurar esos archivos y borrar
//    solo los nuevos. Nunca se vacía la carpeta de instalación.
// ---------------------------------------------------------------------------
const fs = require('fs');
const path = require('path');

const esEnv = (nombre) => nombre.toLowerCase() === '.env';
const norm = (rel) => rel.split(/[\\/]+/).filter(Boolean).join('/').toLowerCase();

function parseAddOnly(v) {
  const s = v == null || String(v).trim() === '' ? 'DATA' : String(v);
  return s.split(',').map((x) => norm(x.trim())).filter((x) => x && !x.split('/').includes('..'));
}

function enAddOnly(relNorm, addOnly) {
  return addOnly.some((d) => relNorm === d || relNorm.startsWith(d + '/'));
}

// Recorre src y clasifica cada archivo. No toca disco.
function planear(srcDir, installPath, addOnly) {
  const plan = { sobrescribir: [], nuevos: [], dirsNuevos: [], omitidosAddOnly: [], omitidosEnv: [] };
  (function walk(rel) {
    for (const ent of fs.readdirSync(path.join(srcDir, rel), { withFileTypes: true })) {
      const r = rel ? rel + '/' + ent.name : ent.name;
      const dest = path.join(installPath, r);
      if (ent.isDirectory()) {
        if (!fs.existsSync(dest)) plan.dirsNuevos.push(r);
        else if (!fs.statSync(dest).isDirectory()) throw new Error(`Conflicto: '${r}' es carpeta en el zip pero archivo en la instalación.`);
        walk(r);
        continue;
      }
      if (esEnv(ent.name)) { plan.omitidosEnv.push(r); continue; }
      const existe = fs.existsSync(dest);
      if (existe && fs.statSync(dest).isDirectory()) throw new Error(`Conflicto: '${r}' es archivo en el zip pero carpeta en la instalación.`);
      if (enAddOnly(norm(r), addOnly)) { if (existe) { plan.omitidosAddOnly.push(r); continue; } }
      (existe ? plan.sobrescribir : plan.nuevos).push(r);
    }
  })('');
  return plan;
}

// Respalda solo lo que se va a sobrescribir y escribe el manifiesto.
function respaldar(plan, installPath, backupDir) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const dest = path.join(backupDir, `backup-${stamp}`);
  fs.mkdirSync(path.join(dest, 'files'), { recursive: true });
  for (const r of plan.sobrescribir) {
    const d = path.join(dest, 'files', r);
    fs.mkdirSync(path.dirname(d), { recursive: true });
    fs.copyFileSync(path.join(installPath, r), d);
  }
  const manifiesto = { formato: 'incremental-1', fecha: new Date().toISOString(), installPath,
    sobrescritos: plan.sobrescribir, nuevos: plan.nuevos, dirsNuevos: plan.dirsNuevos };
  fs.writeFileSync(path.join(dest, 'manifest.json'), JSON.stringify(manifiesto, null, 2));
  return dest;
}

function aplicar(plan, srcDir, installPath) {
  for (const r of plan.dirsNuevos) fs.mkdirSync(path.join(installPath, r), { recursive: true });
  for (const r of plan.sobrescribir.concat(plan.nuevos)) {
    const d = path.join(installPath, r);
    fs.mkdirSync(path.dirname(d), { recursive: true });
    fs.copyFileSync(path.join(srcDir, r), d);
  }
}

// Rollback: borra SOLO archivos/carpetas nuevos y restaura los sobrescritos.
function restaurar(backupPath, installPath) {
  const m = JSON.parse(fs.readFileSync(path.join(backupPath, 'manifest.json'), 'utf8'));
  for (const r of m.nuevos) fs.rmSync(path.join(installPath, r), { force: true });
  for (const r of m.sobrescritos) {
    const d = path.join(installPath, r);
    fs.mkdirSync(path.dirname(d), { recursive: true });
    fs.copyFileSync(path.join(backupPath, 'files', r), d);
  }
  // Carpetas creadas por el update: solo si quedaron vacías (más profundas primero).
  for (const r of m.dirsNuevos.slice().sort((a, b) => b.length - a.length)) {
    const d = path.join(installPath, r);
    try { if (fs.readdirSync(d).length === 0) fs.rmdirSync(d); } catch (_) {}
  }
  return { restaurados: m.sobrescritos.length, borrados: m.nuevos.length };
}

module.exports = { parseAddOnly, planear, respaldar, aplicar, restaurar };
