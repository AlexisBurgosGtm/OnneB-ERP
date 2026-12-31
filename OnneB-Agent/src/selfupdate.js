'use strict';
// ---------------------------------------------------------------------------
// AUTO-ACTUALIZACIÓN DEL PROPIO AGENTE.
//
// El servidor manda (firmado) un comando 'self-update' con un source httpUrl
// que apunta a un zip con la versión NUEVA del agente (agent.js, src/,
// package.json, VERSION, etc.). El agente:
//   1) descarga el zip y VERIFICA el sha256 (si no coincide, aborta sin tocar nada)
//   2) respalda su propia carpeta (sin node_modules/backups/logs/tmp)
//   3) aplica los archivos nuevos SIN pisar: .env, vpns.json, keys/, logs/,
//      backups/, tmp/  (node_modules solo se reemplaza si viene en el zip)
//   4) hace `node --check` del nuevo agent.js para no reiniciar hacia código roto
//      - si el check falla -> restaura el backup y NO reinicia (sigue vivo el
//        proceso actual, que ya tiene el código viejo cargado en memoria)
//   5) deja un marcador last-selfupdate.json para rollback manual
//   6) devuelve { ok, restart } ; agent.js reinicia el servicio (src/restart.js:
//      tarea programada SYSTEM; respaldo process.exit(1) + WinSW onfailure)
//
// ¿Por qué process.exit(75) y no "exe restart"?
//   El agente corre bajo WinSW con <onfailure action="restart">. Salir con 0
//   hace que WinSW relance el proceso con el código ya actualizado en disco,
//   sin depender de la ruta del .exe (que puede estar en carpeta oculta) ni de
//   permisos extra para auto-invocar el wrapper. Es lo más robusto y portable.
//
// Anti-bucle: si la versión nueva no arranca, el backup queda en backups/ y el
// marcador last-selfupdate.json indica qué restaurar manualmente (ver README).
// ---------------------------------------------------------------------------
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const logger = require('./logger');
const fileops = require('./fileops');
const { downloadFile } = require('./download');
const { getVersion, AGENT_ROOT } = require('./version');

// Nombres de primer nivel que NUNCA se pisan al auto-actualizar.
const PROTEGIDOS = ['.env', 'vpns.json', 'keys', 'logs', 'backups', 'tmp', 'diagnostico', 'OnneB-Update-Agent.xml', 'OnneB-Update-Agent.exe', 'last-selfupdate.json'];
// Excluidos del respaldo del propio agente (pesados o recursivos).
const NO_RESPALDAR = ['node_modules', 'backups', 'logs', 'tmp', 'diagnostico'];

async function performSelfUpdate({ source, config }) {
  const steps = [];
  const versionAnterior = getVersion();

  if (!source || source.type !== 'httpUrl') {
    throw new Error("self-update requiere source.type='httpUrl' (zip del agente).");
  }
  if (!source.sha256) throw new Error('self-update sin sha256 (obligatorio).');

  const tempDir = config.tempDir;
  const backupDir = config.backupDir;
  fs.mkdirSync(tempDir, { recursive: true });

  const workDir = path.join(tempDir, `selfupdate-${Date.now()}`);
  const zipPath = path.join(workDir, source.filename || 'agent-update.zip');

  // 1) Descargar + verificar hash.
  logger.info(`[self-update] Descargando nueva versión del agente desde ${source.url} ...`);
  await downloadFile(source.url, zipPath, { expectedSha256: source.sha256 });
  logger.info('[self-update] sha256 verificado. Descomprimiendo...');
  const extractDir = path.join(workDir, 'extracted');
  await fileops.unzip(zipPath, extractDir);
  steps.push('descarga-verificada');

  // Si el zip trae todo dentro de una sola subcarpeta, usar esa carpeta.
  const srcRoot = resolveSrcRoot(extractDir);

  // 2) Respaldo del agente actual (sin node_modules/backups/logs/tmp).
  const backupPath = fileops.backupDirExcluding(AGENT_ROOT, backupDir, 'selfupdate-backup', NO_RESPALDAR);
  logger.info(`[self-update] Respaldo del agente en: ${backupPath}`);
  steps.push('respaldo-agente');

  // 3) Aplicar archivos nuevos sin pisar config ni secretos.
  try {
    fileops.applyFilesExcluding(srcRoot, AGENT_ROOT, PROTEGIDOS);
    steps.push('archivos-aplicados');
  } catch (e) {
    logger.error(`[self-update] Error aplicando archivos: ${e.message}. Restaurando...`);
    restaurar(backupPath);
    return { ok: false, steps: steps.concat('rollback-aplicado'), backupPath, error: e.message, rolledBack: true };
  }

  // 4) Verificar sintaxis del nuevo agent.js (no reiniciar hacia código roto).
  const nuevoAgent = path.join(AGENT_ROOT, 'agent.js');
  const check = spawnSync(process.execPath, ['--check', nuevoAgent], { encoding: 'utf8' });
  if (check.status !== 0) {
    const detalle = (check.stderr || check.stdout || '').trim();
    logger.error(`[self-update] El nuevo agent.js NO pasa 'node --check'. Restaurando. Detalle: ${detalle}`);
    restaurar(backupPath);
    return {
      ok: false,
      steps: steps.concat('check-fallido', 'rollback-aplicado'),
      backupPath,
      error: 'node --check falló en el nuevo agent.js: ' + detalle,
      rolledBack: true,
    };
  }
  steps.push('check-ok');

  // 5) Marcador para rollback manual + lectura de la versión nueva.
  const versionNueva = getVersion();
  const marcador = {
    ts: new Date().toISOString(),
    versionAnterior,
    versionNueva,
    backupPath,
    nota: 'Para revertir: detenga el agente, copie el contenido de backupPath sobre la carpeta del agente y reinícielo.',
  };
  try {
    fs.writeFileSync(path.join(AGENT_ROOT, 'last-selfupdate.json'), JSON.stringify(marcador, null, 2));
  } catch (_) {}
  steps.push('marcador-escrito');

  logger.info(`[self-update] Listo. ${versionAnterior} -> ${versionNueva}. Reiniciando para aplicar...`);
  return { ok: true, steps, backupPath, versionAnterior, versionNueva, restart: true };
}

// Si el zip descomprime a una única subcarpeta que contiene agent.js, úsala.
function resolveSrcRoot(extractDir) {
  if (fs.existsSync(path.join(extractDir, 'agent.js'))) return extractDir;
  const entries = fs.readdirSync(extractDir, { withFileTypes: true }).filter((e) => e.isDirectory());
  if (entries.length === 1) {
    const sub = path.join(extractDir, entries[0].name);
    if (fs.existsSync(path.join(sub, 'agent.js'))) return sub;
  }
  // Si no encontramos agent.js, devolvemos extractDir igual (aplicará lo que haya).
  return extractDir;
}

function restaurar(backupPath) {
  try {
    // Restaura SOLO lo que se respaldó (código del agente), sin tocar protegidos.
    fileops.applyFilesExcluding(backupPath, AGENT_ROOT, PROTEGIDOS);
  } catch (e) {
    logger.error(`[self-update] ERROR restaurando el respaldo: ${e.message}`);
  }
}

module.exports = { performSelfUpdate };
