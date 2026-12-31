'use strict';
// ---------------------------------------------------------------------------
// Operaciones de archivos: copia recursiva, respaldos y extracción de zip.
// Sin dependencias externas (usa fs nativo y PowerShell para descomprimir).
// ---------------------------------------------------------------------------
const fs = require('fs');
const path = require('path');
const { runPowerShell } = require('./winservice');

// Copia recursiva de un directorio a otro (crea destino si no existe).
// `excludeTopLevel` (opcional): Set/array con nombres de primer nivel a OMITIR
// (p.ej. 'node_modules', 'backups', '.env'). Solo aplica a la raíz de `src`.
function copyDir(src, dest, excludeTopLevel) {
  const exclude = toSet(excludeTopLevel);
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (exclude.has(entry.name)) continue; // omitir en la raíz
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) copyDir(s, d); // subniveles: sin exclusiones
    else if (entry.isSymbolicLink()) {
      try { fs.symlinkSync(fs.readlinkSync(s), d); } catch { fs.copyFileSync(s, d); }
    } else fs.copyFileSync(s, d);
  }
}

function toSet(v) {
  if (!v) return new Set();
  if (v instanceof Set) return v;
  return new Set(v);
}

// Respalda la carpeta de instalación a un directorio con timestamp.
function backupInstall(installPath, backupDir) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const dest = path.join(backupDir, `backup-${stamp}`);
  fs.mkdirSync(backupDir, { recursive: true });
  copyDir(installPath, dest);
  return dest;
}

// Restaura desde un respaldo: vacía el install y copia el backup de vuelta.
function restoreBackup(backupPath, installPath) {
  // Borra contenido actual del install.
  for (const entry of fs.readdirSync(installPath)) {
    fs.rmSync(path.join(installPath, entry), { recursive: true, force: true });
  }
  copyDir(backupPath, installPath);
}

// Copia el contenido de srcDir SOBRE installPath (sobrescribe).
function applyFiles(srcDir, installPath) {
  copyDir(srcDir, installPath);
}

// Igual que applyFiles pero sin pisar ciertos nombres de primer nivel
// (p.ej. '.env', 'vpns.json', 'keys', 'logs', 'backups'). Se usa en la
// auto-actualización del agente para NO borrar su config ni sus secretos.
function applyFilesExcluding(srcDir, destDir, excludeTopLevel) {
  copyDir(srcDir, destDir, excludeTopLevel);
}

// Respaldo con exclusiones (para la auto-actualización del propio agente,
// donde no queremos copiar node_modules ni los propios backups/logs).
function backupDirExcluding(srcDir, backupDir, prefix, excludeTopLevel) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const dest = path.join(backupDir, `${prefix || 'backup'}-${stamp}`);
  fs.mkdirSync(backupDir, { recursive: true });
  copyDir(srcDir, dest, excludeTopLevel);
  return dest;
}

// Descomprime un .zip a un directorio destino usando PowerShell Expand-Archive.
async function unzip(zipPath, destDir) {
  fs.mkdirSync(destDir, { recursive: true });
  const r = await runPowerShell(
    `Expand-Archive -LiteralPath '${zipPath}' -DestinationPath '${destDir}' -Force`
  );
  if (r.code !== 0) throw new Error(`Error al descomprimir: ${r.stderr || r.stdout}`);
  return destDir;
}

module.exports = {
  copyDir, backupInstall, restoreBackup, applyFiles,
  applyFilesExcluding, backupDirExcluding, unzip,
};
