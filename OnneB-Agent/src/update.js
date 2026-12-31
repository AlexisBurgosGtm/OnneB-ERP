'use strict';
// ---------------------------------------------------------------------------
// Flujo completo de actualización del ERP OnneB:
//   1) obtener los archivos nuevos:
//        - httpUrl     -> DESCARGA por HTTP(S) + verificación sha256 (recomendado
//                         para builds grandes de 200-500 MB)
//        - sharedFolder-> copia desde carpeta compartida UNC (\\IP\carpeta)
//        - zipBase64   -> zip por el socket (SOLO para archivos pequeños)
//   2) detener el servicio de Windows
//   3) respaldar SOLO los archivos que se van a sobrescribir (+ manifiesto)
//   4) copiar los archivos nuevos sobre la instalación
//   5) iniciar el servicio y verificar que quedó Running
//   6) si algo falla -> rollback desde el respaldo y reportar
// ---------------------------------------------------------------------------
const fs = require('fs');
const path = require('path');
const logger = require('./logger');
const winsvc = require('./winservice');
const fileops = require('./fileops');
const erpapply = require('./erpapply');
const { downloadFile } = require('./download');

// Prepara un directorio temporal con los archivos nuevos y lo devuelve.
// `source` puede ser:
//   { type: 'httpUrl', url, sha256, filename } -> descarga + verificación hash
//   { type: 'sharedFolder', uncPath }          -> copiar desde \\IP\carpeta
//   { type: 'zipBase64', filename, dataBase64 }-> archivos vía socket (pequeños)
async function prepareNewFiles(source, tempDir) {
  fs.mkdirSync(tempDir, { recursive: true });
  const workDir = path.join(tempDir, `update-${Date.now()}`);
  fs.mkdirSync(workDir, { recursive: true });

  if (source.type === 'httpUrl') {
    if (!source.url) throw new Error('httpUrl sin url');
    if (!source.sha256) throw new Error('httpUrl sin sha256 (obligatorio por seguridad)');
    const zipPath = path.join(workDir, source.filename || 'update.zip');
    logger.info(`Descargando build desde ${source.url} ...`);
    await downloadFile(source.url, zipPath, { expectedSha256: source.sha256 });
    logger.info('sha256 verificado. Descomprimiendo...');
    const extractDir = path.join(workDir, 'extracted');
    await fileops.unzip(zipPath, extractDir);
    return extractDir;
  }

  if (source.type === 'zipBase64') {
    const zipPath = path.join(workDir, source.filename || 'update.zip');
    fs.writeFileSync(zipPath, Buffer.from(source.dataBase64, 'base64'));
    logger.info(`Zip recibido por socket (${fs.statSync(zipPath).size} bytes). Descomprimiendo...`);
    const extractDir = path.join(workDir, 'extracted');
    await fileops.unzip(zipPath, extractDir);
    return extractDir;
  }

  if (source.type === 'sharedFolder') {
    if (!source.uncPath) throw new Error('sharedFolder sin uncPath');
    logger.info(`Copiando archivos desde carpeta compartida: ${source.uncPath}`);
    const extractDir = path.join(workDir, 'fromShare');
    fileops.copyDir(source.uncPath, extractDir);
    return extractDir;
  }

  throw new Error(`Tipo de fuente de archivos no soportado: ${source.type}`);
}

// Ejecuta la actualización. Devuelve un objeto de resultado.
async function performUpdate({ source, config }) {
  const { erpInstallPath, serviceName, tempDir, backupDir } = config;
  const steps = [];
  let backupPath = null;

  if (!fs.existsSync(erpInstallPath)) {
    throw new Error(`La carpeta de instalación no existe: ${erpInstallPath}`);
  }

  // 1) Preparar archivos nuevos (descarga/verificación según el tipo de source)
  const newFilesDir = await prepareNewFiles(source, tempDir);
  steps.push('archivos-nuevos-listos');

  // 2) Detener servicio
  await winsvc.stopService(serviceName);
  steps.push('servicio-detenido');

  // 3) Respaldo INCREMENTAL (v1.5.0): solo lo que se va a sobrescribir + manifiesto.
  const addOnly = erpapply.parseAddOnly(config.erpAddOnlyDirs);
  const plan = erpapply.planear(newFilesDir, erpInstallPath, addOnly);
  if (plan.omitidosEnv.length) logger.warn(`Omitidos (.env nunca se copia): ${plan.omitidosEnv.join(', ')}`);
  if (plan.omitidosAddOnly.length) logger.info(`Omitidos por carpeta solo-agregar [${addOnly.join(', ')}] (ya existen): ${plan.omitidosAddOnly.join(', ')}`);
  backupPath = erpapply.respaldar(plan, erpInstallPath, backupDir);
  logger.info(`Respaldo creado en: ${backupPath} (${plan.sobrescribir.length} a sobrescribir, ${plan.nuevos.length} nuevos)`);
  steps.push('respaldo-creado');
  const resumen = { sobrescritos: plan.sobrescribir.length, nuevos: plan.nuevos.length,
    omitidosAddOnly: plan.omitidosAddOnly.length, omitidosEnv: plan.omitidosEnv };

  try {
    // 4) Aplicar archivos nuevos (solo los del zip; nunca borra nada)
    erpapply.aplicar(plan, newFilesDir, erpInstallPath);
    logger.info('Archivos nuevos copiados a la carpeta de instalación.');
    steps.push('archivos-aplicados');

    // 5) Iniciar servicio y verificar
    await winsvc.startService(serviceName);
    const running = await winsvc.isRunning(serviceName);
    if (!running) throw new Error('El servicio no quedó en estado Running tras iniciar.');
    steps.push('servicio-verificado');

    logger.info('Actualización completada con éxito.');
    return { ok: true, steps, backupPath, resumen };
  } catch (err) {
    // 6) Rollback
    logger.error(`Fallo durante la actualización: ${err.message}. Haciendo rollback...`);
    try {
      await winsvc.stopService(serviceName).catch(() => {});
      erpapply.restaurar(backupPath, erpInstallPath);
      await winsvc.startService(serviceName);
      logger.warn('Rollback aplicado y servicio reiniciado desde el respaldo.');
      steps.push('rollback-aplicado');
    } catch (rbErr) {
      logger.error(`ERROR en rollback: ${rbErr.message}`);
      steps.push('rollback-fallido');
      return { ok: false, steps, backupPath, error: err.message, rollbackError: rbErr.message, resumen };
    }
    return { ok: false, steps, backupPath, error: err.message, rolledBack: true, resumen };
  }
}

module.exports = { performUpdate, prepareNewFiles };
