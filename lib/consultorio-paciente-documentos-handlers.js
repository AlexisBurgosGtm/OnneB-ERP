const sql = require('mssql');
const { isDbConfigured } = require('../config/database');
const { requireEmpNit } = require('../routes/lib/catalogo-empresa');
const { fechaIsoFromValue } = require('./documento-fecha');
const {
  saveDocumentFile,
  readDocumentFile,
  deleteDocumentFile,
} = require('./consultorio-paciente-documentos');

function parseCodpaciente(req, res) {
  const cod = parseInt(req.params.codpaciente, 10);
  if (!Number.isFinite(cod) || cod <= 0) {
    res.status(400).json({ error: 'CODPACIENTE inválido' });
    return null;
  }
  return cod;
}

function parseCoddocumento(req, res) {
  const cod = parseInt(req.params.coddocumento, 10);
  if (!Number.isFinite(cod) || cod <= 0) {
    res.status(400).json({ error: 'CODDOCUMENTO inválido' });
    return null;
  }
  return cod;
}

async function assertPaciente(pool, empnit, codpaciente) {
  const chk = await pool
    .request()
    .input('EMPNIT', sql.VarChar, empnit)
    .input('CODPACIENTE', sql.Int, codpaciente)
    .query(`
      SELECT 1 AS ok FROM dbo.CONSULTORIO_PACIENTES
      WHERE EMPNIT = @EMPNIT AND CODPACIENTE = @CODPACIENTE
    `);
  return Boolean(chk.recordset?.length);
}

async function nextCoddocumento(pool, empnit) {
  const result = await pool
    .request()
    .input('EMPNIT', sql.VarChar, empnit)
    .query(`
      SELECT ISNULL(MAX(CODDOCUMENTO), 0) + 1 AS nextId
      FROM dbo.CONSULTORIO_PACIENTES_DOCUMENTOS
      WHERE EMPNIT = @EMPNIT
    `);
  return result.recordset[0]?.nextId;
}

async function handleListPacienteDocumentos(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (!isDbConfigured()) return res.status(503).json({ error: 'Base de datos no configurada' });
  const empnit = requireEmpNit(req, res);
  if (!empnit) return;
  const codpaciente = parseCodpaciente(req, res);
  if (codpaciente == null) return;
  try {
    const pool = await req.app.locals.getDbPool();
    if (!(await assertPaciente(pool, empnit, codpaciente))) {
      return res.status(404).json({ error: 'Paciente no encontrado' });
    }
    const result = await pool
      .request()
      .input('EMPNIT', sql.VarChar, empnit)
      .input('CODPACIENTE', sql.Int, codpaciente)
      .query(`
        SELECT CODDOCUMENTO, CODPACIENTE, FECHA, TITULO, ARCHIVO, MIME, STORAGE
        FROM dbo.CONSULTORIO_PACIENTES_DOCUMENTOS
        WHERE EMPNIT = @EMPNIT AND CODPACIENTE = @CODPACIENTE
        ORDER BY FECHA DESC, CODDOCUMENTO DESC
      `);
    const rows = (result.recordset || []).map((r) => ({
      ...r,
      FECHA: fechaIsoFromValue(r.FECHA) || null,
    }));
    res.json({ rows, codpaciente, empnit });
  } catch (err) {
    console.warn('[API GET consultorio/pacientes/documentos]', err.message);
    res.status(500).json({ error: err.message });
  }
}

async function handleUploadPacienteDocumento(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (!isDbConfigured()) return res.status(503).json({ error: 'Base de datos no configurada' });
  const empnit = requireEmpNit(req, res);
  if (!empnit) return;
  const codpaciente = parseCodpaciente(req, res);
  if (codpaciente == null) return;
  const file = req.file;
  if (!file?.buffer?.length) return res.status(400).json({ error: 'Archivo requerido' });
  const fechaRaw = String(req.body?.fecha || req.body?.FECHA || '').trim().slice(0, 10);
  const titulo = String(req.body?.titulo || req.body?.TITULO || '').trim().slice(0, 300) || null;
  const fecha = /^\d{4}-\d{2}-\d{2}$/.test(fechaRaw) ? fechaRaw : null;
  try {
    const pool = await req.app.locals.getDbPool();
    if (!(await assertPaciente(pool, empnit, codpaciente))) {
      return res.status(404).json({ error: 'Paciente no encontrado' });
    }
    const coddocumento = await nextCoddocumento(pool, empnit);
    const saved = await saveDocumentFile(
      pool,
      empnit,
      codpaciente,
      coddocumento,
      file.originalname || 'documento',
      file.buffer,
      file.mimetype
    );
    await pool
      .request()
      .input('EMPNIT', sql.VarChar, empnit)
      .input('CODDOCUMENTO', sql.Int, coddocumento)
      .input('CODPACIENTE', sql.Int, codpaciente)
      .input('FECHA', sql.Date, fecha ? new Date(`${fecha}T12:00:00`) : null)
      .input('TITULO', sql.VarChar, titulo)
      .input('ARCHIVO', sql.VarChar, saved.archivo)
      .input('MIME', sql.VarChar, saved.mime)
      .input('STORAGE', sql.VarChar, saved.storage)
      .query(`
        INSERT INTO dbo.CONSULTORIO_PACIENTES_DOCUMENTOS (
          EMPNIT, CODDOCUMENTO, CODPACIENTE, FECHA, TITULO, ARCHIVO, MIME, STORAGE
        ) VALUES (
          @EMPNIT, @CODDOCUMENTO, @CODPACIENTE, @FECHA, @TITULO, @ARCHIVO, @MIME, @STORAGE
        )
      `);
    res.status(201).json({ ok: true, CODDOCUMENTO: coddocumento });
  } catch (err) {
    const code = err.statusCode || 500;
    if (code >= 500) console.warn('[API POST consultorio/pacientes/documentos]', err.message);
    res.status(code).json({ error: err.message });
  }
}

async function handleDownloadPacienteDocumento(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (!isDbConfigured()) return res.status(503).json({ error: 'Base de datos no configurada' });
  const empnit = requireEmpNit(req, res);
  if (!empnit) return;
  const codpaciente = parseCodpaciente(req, res);
  if (codpaciente == null) return;
  const coddocumento = parseCoddocumento(req, res);
  if (coddocumento == null) return;
  try {
    const pool = await req.app.locals.getDbPool();
    const rowRes = await pool
      .request()
      .input('EMPNIT', sql.VarChar, empnit)
      .input('CODPACIENTE', sql.Int, codpaciente)
      .input('CODDOCUMENTO', sql.Int, coddocumento)
      .query(`
        SELECT ARCHIVO, MIME, STORAGE
        FROM dbo.CONSULTORIO_PACIENTES_DOCUMENTOS
        WHERE EMPNIT = @EMPNIT AND CODPACIENTE = @CODPACIENTE AND CODDOCUMENTO = @CODDOCUMENTO
      `);
    const row = rowRes.recordset?.[0];
    if (!row) return res.status(404).json({ error: 'Documento no encontrado' });
    const { buffer, mime, archivo } = await readDocumentFile(pool, empnit, codpaciente, row);
    res.setHeader('Content-Type', mime);
    const inline = String(req.query.disposicion || '').toLowerCase() === 'inline';
    res.setHeader(
      'Content-Disposition',
      `${inline ? 'inline' : 'attachment'}; filename="${encodeURIComponent(archivo)}"`
    );
    res.send(buffer);
  } catch (err) {
    const code = err.statusCode || 500;
    res.status(code).json({ error: err.message });
  }
}

async function handleDeletePacienteDocumento(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (!isDbConfigured()) return res.status(503).json({ error: 'Base de datos no configurada' });
  const empnit = requireEmpNit(req, res);
  if (!empnit) return;
  const codpaciente = parseCodpaciente(req, res);
  if (codpaciente == null) return;
  const coddocumento = parseCoddocumento(req, res);
  if (coddocumento == null) return;
  try {
    const pool = await req.app.locals.getDbPool();
    const rowRes = await pool
      .request()
      .input('EMPNIT', sql.VarChar, empnit)
      .input('CODPACIENTE', sql.Int, codpaciente)
      .input('CODDOCUMENTO', sql.Int, coddocumento)
      .query(`
        SELECT ARCHIVO, STORAGE FROM dbo.CONSULTORIO_PACIENTES_DOCUMENTOS
        WHERE EMPNIT = @EMPNIT AND CODPACIENTE = @CODPACIENTE AND CODDOCUMENTO = @CODDOCUMENTO
      `);
    const row = rowRes.recordset?.[0];
    if (!row) return res.status(404).json({ error: 'Documento no encontrado' });
    await deleteDocumentFile(row, empnit, codpaciente);
    await pool
      .request()
      .input('EMPNIT', sql.VarChar, empnit)
      .input('CODDOCUMENTO', sql.Int, coddocumento)
      .query(`
        DELETE FROM dbo.CONSULTORIO_PACIENTES_DOCUMENTOS
        WHERE EMPNIT = @EMPNIT AND CODDOCUMENTO = @CODDOCUMENTO
      `);
    res.json({ ok: true });
  } catch (err) {
    console.warn('[API DELETE consultorio/pacientes/documentos]', err.message);
    res.status(500).json({ error: err.message });
  }
}

module.exports = {
  handleListPacienteDocumentos,
  handleUploadPacienteDocumento,
  handleDownloadPacienteDocumento,
  handleDeletePacienteDocumento,
};