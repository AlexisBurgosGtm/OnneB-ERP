const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFile } = require('child_process');
const { promisify } = require('util');
const { pathToFileURL } = require('url');

const execFileAsync = promisify(execFile);

/** Perfil LibreOffice reutilizado (evita arranque en frío en cada receta). */
const LO_PROFILE_DIR = path.join(__dirname, '..', '.cache', 'lo-receta-profile');

function libreOfficeUserInstallArg() {
  try {
    fs.mkdirSync(LO_PROFILE_DIR, { recursive: true });
  } catch {
    /* ignore */
  }
  return `-env:UserInstallation=${pathToFileURL(LO_PROFILE_DIR).href}`;
}

const WIN_SOFFICE_CANDIDATES = [
  process.env.LIBREOFFICE_PATH,
  'C:\\Program Files\\LibreOffice\\program\\soffice.exe',
  'C:\\Program Files (x86)\\LibreOffice\\program\\soffice.exe',
].filter(Boolean);

function findSofficeExecutable() {
  if (process.env.SOFFICE_PATH && fs.existsSync(process.env.SOFFICE_PATH)) {
    return process.env.SOFFICE_PATH;
  }
  for (const p of WIN_SOFFICE_CANDIDATES) {
    if (p && fs.existsSync(p)) return p;
  }
  if (process.platform !== 'win32') {
    return 'soffice';
  }
  return null;
}

/**
 * Convierte un buffer .docx a PDF usando LibreOffice en modo headless.
 * @param {Buffer} docxBuffer
 * @returns {Promise<Buffer>}
 */
async function convertDocxBufferToPdf(docxBuffer) {
  const soffice = findSofficeExecutable();
  if (!soffice) {
    const err = new Error(
      'No se encontró LibreOffice (soffice). Instálelo o defina LIBREOFFICE_PATH con la ruta a soffice.exe para imprimir recetas desde plantilla Word.'
    );
    err.code = 'LIBREOFFICE_MISSING';
    throw err;
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'onneb-receta-'));
  const inputPath = path.join(tmpDir, 'receta.docx');
  const outPdf = path.join(tmpDir, 'receta.pdf');

  try {
    fs.writeFileSync(inputPath, docxBuffer);
    await execFileAsync(
      soffice,
      [
        '--headless',
        '--nologo',
        '--nofirststartwizard',
        libreOfficeUserInstallArg(),
        '--convert-to',
        'pdf',
        '--outdir',
        tmpDir,
        inputPath,
      ],
      { timeout: 120000, windowsHide: true }
    );
    if (!fs.existsSync(outPdf)) {
      throw new Error('LibreOffice no generó el archivo PDF');
    }
    return fs.readFileSync(outPdf);
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
}

module.exports = {
  convertDocxBufferToPdf,
  findSofficeExecutable,
};