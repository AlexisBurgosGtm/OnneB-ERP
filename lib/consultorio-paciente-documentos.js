const fs = require('fs');
const path = require('path');
const {
  SETTING_OPCION,
  getSettingValue,
  ensureSettingDefault,
  normalizeGuardadoFotos,
} = require('./settings');
const {
  createWebDavClient,
  ensureWebDavDir,
  isWebDavConfigured,
} = require('./storage-webdav');
const { consultorioDocumentosDir } = require('./app-paths');

const WEBDAV_ROOT = '/Consultorio_documentos';
const ALLOWED_EXT = ['.pdf', '.jpg', '.jpeg', '.png', '.webp', '.gif'];
const ALLOWED_EXT_SET = new Set(ALLOWED_EXT);
const MAX_BYTES = 12 * 1024 * 1024;

function sanitizeSegment(raw) {
  return String(raw ?? '')
    .trim()
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/\s+/g, '_')
    .slice(0, 80) || '_';
}

function normalizeExt(extRaw) {
  let ext = String(extRaw || '').toLowerCase();
  if (!ext.startsWith('.')) ext = `.${ext}`;
  if (ext === '.jpeg') ext = '.jpg';
  return ALLOWED_EXT_SET.has(ext) ? ext : null;
}

function localPatientDir(empnit, codpaciente) {
  return path.join(consultorioDocumentosDir(), sanitizeSegment(empnit), String(codpaciente));
}

function storedFileName(coddocumento, originalName) {
  const ext = normalizeExt(path.extname(originalName)) || '.bin';
  const base = sanitizeSegment(path.basename(originalName, path.extname(originalName))).slice(0, 60);
  return `${coddocumento}_${base}${ext}`;
}

function localFilePath(empnit, codpaciente, archivo) {
  return path.join(localPatientDir(empnit, codpaciente), archivo);
}

function webDavFilePath(empnit, codpaciente, archivo) {
  return `${WEBDAV_ROOT}/${sanitizeSegment(empnit)}/${codpaciente}/${archivo}`;
}

async function getGuardadoModo(pool) {
  await ensureSettingDefault(pool, SETTING_OPCION.GUARDADO_FOTOS);
  const raw = await getSettingValue(pool, SETTING_OPCION.GUARDADO_FOTOS);
  return normalizeGuardadoFotos(raw ?? 'LOCAL');
}

async function saveDocumentFile(pool, empnit, codpaciente, coddocumento, originalName, buffer, mimetype) {
  const ext = normalizeExt(path.extname(originalName));
  if (!ext) {
    const err = new Error('Formato no permitido. Use PDF o imagen (JPG, PNG, WEBP).');
    err.statusCode = 400;
    throw err;
  }
  if (!buffer || buffer.length > MAX_BYTES) {
    const err = new Error('Archivo demasiado grande (máx. 12 MB).');
    err.statusCode = 400;
    throw err;
  }
  const archivo = storedFileName(coddocumento, originalName);
  const modo = await getGuardadoModo(pool);
  if (modo === 'HOST') {
    if (!isWebDavConfigured()) {
      const err = new Error('WebDAV no configurado (Configuraciones → almacenamiento).');
      err.statusCode = 503;
      throw err;
    }
    const client = createWebDavClient();
    const remoteDir = `${WEBDAV_ROOT}/${sanitizeSegment(empnit)}/${codpaciente}`;
    await ensureWebDavDir(client, remoteDir);
    const remotePath = webDavFilePath(empnit, codpaciente, archivo);
    await client.putFileContents(remotePath, buffer, {
      headers: { 'Content-Type': mimetype || 'application/octet-stream' },
    });
    return { storage: 'HOST', archivo, mime: mimetype || null };
  }
  const dir = localPatientDir(empnit, codpaciente);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(localFilePath(empnit, codpaciente, archivo), buffer);
  return { storage: 'LOCAL', archivo, mime: mimetype || null };
}

async function readDocumentFile(pool, empnit, codpaciente, row) {
  const archivo = row.ARCHIVO;
  const storage = String(row.STORAGE || 'LOCAL').toUpperCase();
  if (storage === 'HOST') {
    if (!isWebDavConfigured()) {
      const err = new Error('Archivo en servidor remoto; WebDAV no disponible.');
      err.statusCode = 503;
      throw err;
    }
    const client = createWebDavClient();
    const remotePath = webDavFilePath(empnit, codpaciente, archivo);
    const buf = await client.getFileContents(remotePath);
    return { buffer: Buffer.from(buf), mime: row.MIME || 'application/octet-stream', archivo };
  }
  const abs = localFilePath(empnit, codpaciente, archivo);
  if (!fs.existsSync(abs)) {
    const err = new Error('Archivo no encontrado en disco.');
    err.statusCode = 404;
    throw err;
  }
  return {
    buffer: fs.readFileSync(abs),
    mime: row.MIME || 'application/octet-stream',
    archivo,
  };
}

async function deleteDocumentFile(row, empnit, codpaciente) {
  const archivo = row.ARCHIVO;
  const storage = String(row.STORAGE || 'LOCAL').toUpperCase();
  if (storage === 'HOST') {
    if (!isWebDavConfigured()) return;
    try {
      const client = createWebDavClient();
      await client.deleteFile(webDavFilePath(empnit, codpaciente, archivo));
    } catch {
      /* ignore */
    }
    return;
  }
  const abs = localFilePath(empnit, codpaciente, archivo);
  if (fs.existsSync(abs)) {
    try {
      fs.unlinkSync(abs);
    } catch {
      /* ignore */
    }
  }
}

module.exports = {
  MAX_BYTES,
  ALLOWED_EXT,
  saveDocumentFile,
  readDocumentFile,
  deleteDocumentFile,
  getGuardadoModo,
};