'use strict';
// ---------------------------------------------------------------------------
// Lee la versión del agente para reportarla al servidor (en hello/ping).
// Prioridad: archivo VERSION (si existe) > campo "version" de package.json.
// Permite confirmar que una auto-actualización realmente cambió la versión.
// ---------------------------------------------------------------------------
const fs = require('fs');
const path = require('path');

// Raíz del agente = carpeta padre de src/.
const AGENT_ROOT = path.resolve(__dirname, '..');

function getVersion() {
  // 1) Archivo VERSION (texto plano).
  try {
    const vf = path.join(AGENT_ROOT, 'VERSION');
    if (fs.existsSync(vf)) {
      const v = fs.readFileSync(vf, 'utf8').trim();
      if (v) return v;
    }
  } catch (_) {}
  // 2) package.json
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(AGENT_ROOT, 'package.json'), 'utf8'));
    if (pkg && pkg.version) return String(pkg.version);
  } catch (_) {}
  return 'desconocida';
}

module.exports = { getVersion, AGENT_ROOT };
