const sql = require('mssql');
const { isDbConfigured } = require('../config/database');
const { requireEmpNit } = require('../routes/lib/catalogo-empresa');
const { fechaIsoFromValue } = require('./documento-fecha');
const {
  parseCodempleadoFromReq,
  pacientePerteneceMedico,
  pacientesTieneCodempCol,
} = require('./consultorio-codemp');
const {
  saveDocumentFile,
  readDocumentFile,
  deleteDocumentFile,
} = require('./consultorio-paciente-documentos');
const { opinionLesionIa, DISCLAIMER } = require('./consultorio-lesion-ia');

const SINTOMA_KEYS = new Set([
  'DOLOR',
  'PRURITO',
  'SECRECION',
  'ERITEMA',
  'ESCAMAS',
  'FIEBRE',
  'HINCHAZON',
  'SANGRADO',
  'ULCERACION',
  'CAMBIOS_COLOR',
]);

function parseCodpaciente(req, res) {
  const cod = parseInt(req.params.codpaciente, 10);
  if (!Number.isFinite(cod) || cod <= 0) {
    res.status(400).json({ error: 'CODPACIENTE inválido' });
    return null;
  }
  return cod;
}

function parseCodlesion(req, res) {
  const cod = parseInt(req.params.codlesion, 10);
  if (!Number.isFinite(cod) || cod <= 0) {
    res.status(400).json({ error: 'CODLESION inválido' });
    return null;
  }
  return cod;
}

function parseSintomasBody(body) {
  let raw = body?.sintomas ?? body?.SINTOMAS_JSON ?? body?.sintomasJson;
  if (typeof raw === 'string' && raw.trim()) {
    try {
      raw = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!raw || typeof raw !== 'object') return {};
  const out = {};
  for (const key of SINTOMA_KEYS) {
    if (raw[key] === true || raw[key] === 'true' || raw[key] === 1 || raw[key] === '1' || raw[key] === 'SI') {
      out[key] = true;
    }
  }
  return out;
}

function iaOpinionFromBody(body) {
  const raw = body?.iaOpinion ?? body?.IA_OPINION ?? body?.ia_opinion;
  if (raw == null || raw === '') return null;
  const s = String(raw).trim();
  return s ? s.slice(0, 120000) : null;
}

function wantsIa(body) {
  const v = body?.solicitarIa ?? body?.solicitar_ia ?? body?.ia;
  return v === true || v === 1 || v === '1' || String(v).toLowerCase() === 'true' || String(v).toLowerCase() === 'si';
}

function tituloDocumentoLesion(localizacion) {
  const loc = String(localizacion || '').trim();
  const base = loc ? `Lesión dermatología — ${loc}` : 'Lesión dermatología (foto)';
  return base.slice(0, 300);
}

async function lesionesTableReady(pool) {
  const r = await pool.request().query(`
    SELECT 1 AS ok FROM sys.tables
    WHERE name = 'CONSULTORIO_LESIONES' AND schema_id = SCHEMA_ID('dbo')
  `);
  return Boolean(r.recordset?.length);
}

async function assertPacienteDelMedico(pool, empnit, codpaciente, codMedico) {
  const tienePacCodemp = await pacientesTieneCodempCol(pool);
  if (tienePacCodemp && (!Number.isFinite(codMedico) || codMedico <= 0)) {
    return { ok: false, status: 400, error: 'codempleado requerido' };
  }
  const r = await pool
    .request()
    .input('EMPNIT', sql.VarChar, empnit)
    .input('CODPACIENTE', sql.Int, codpaciente)
    .query(`
      SELECT ${tienePacCodemp ? 'CODEMP' : 'CODPACIENTE'}
      FROM dbo.CONSULTORIO_PACIENTES
      WHERE EMPNIT = @EMPNIT AND CODPACIENTE = @CODPACIENTE
    `);
  const row = r.recordset?.[0];
  if (!row) return { ok: false, status: 404, error: 'Paciente no encontrado' };
  if (tienePacCodemp && !pacientePerteneceMedico(row, codMedico)) {
    return { ok: false, status: 404, error: 'Paciente no encontrado' };
  }
  return { ok: true };
}

async function nextCodlesion(pool, empnit) {
  const result = await pool
    .request()
    .input('EMPNIT', sql.VarChar, empnit)
    .query(`
      SELECT ISNULL(MAX(CODLESION), 0) + 1 AS nextId
      FROM dbo.CONSULTORIO_LESIONES
      WHERE EMPNIT = @EMPNIT
    `);
  return result.recordset[0]?.nextId;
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

function normalizeLesionRow(r) {
  let sintomas = null;
  if (r.SINTOMAS_JSON) {
    try {
      sintomas = JSON.parse(r.SINTOMAS_JSON);
    } catch {
      sintomas = null;
    }
  }
  return {
    CODLESION: r.CODLESION,
    CODCONSULTA: r.CODCONSULTA ?? null,
    CODPACIENTE: r.CODPACIENTE,
    CODDOCUMENTO: r.CODDOCUMENTO ?? null,
    LOCALIZACION: r.LOCALIZACION ?? null,
    EVOLUCION: r.EVOLUCION ?? null,
    NOTAS: r.NOTAS ?? null,
    SINTOMAS: sintomas,
    IA_OPINION: r.IA_OPINION ?? null,
    FECHA_REGISTRO: fechaIsoFromValue(r.FECHA_REGISTRO) || null,
    ARCHIVO: r.ARCHIVO ?? null,
    MIME: r.MIME ?? null,
    TITULO: r.TITULO ?? null,
  };
}

async function handleListPacienteLesiones(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (!isDbConfigured()) return res.status(503).json({ error: 'Base de datos no configurada' });
  const empnit = requireEmpNit(req, res);
  if (!empnit) return;
  const codpaciente = parseCodpaciente(req, res);
  if (codpaciente == null) return;
  try {
    const pool = await req.app.locals.getDbPool();
    if (!(await lesionesTableReady(pool))) {
      return res.status(503).json({
        error: 'Ejecute Actualizador BD (2026 / P): CONSULTORIO_LESIONES',
      });
    }
    const codMedico = parseCodempleadoFromReq(req);
    const chk = await assertPacienteDelMedico(pool, empnit, codpaciente, codMedico);
    if (!chk.ok) return res.status(chk.status).json({ error: chk.error });

    const result = await pool
      .request()
      .input('EMPNIT', sql.VarChar, empnit)
      .input('CODPACIENTE', sql.Int, codpaciente)
      .query(`
        SELECT l.*, d.ARCHIVO, d.MIME, d.TITULO
        FROM dbo.CONSULTORIO_LESIONES l
        LEFT JOIN dbo.CONSULTORIO_PACIENTES_DOCUMENTOS d
          ON d.EMPNIT = l.EMPNIT AND d.CODDOCUMENTO = l.CODDOCUMENTO
        WHERE l.EMPNIT = @EMPNIT AND l.CODPACIENTE = @CODPACIENTE
        ORDER BY l.FECHA_REGISTRO DESC, l.CODLESION DESC
      `);
    const rows = (result.recordset || []).map(normalizeLesionRow);
    res.json({ rows, codpaciente, empnit });
  } catch (err) {
    console.warn('[API GET consultorio/pacientes/lesiones]', err.message);
    res.status(500).json({ error: err.message });
  }
}

async function handleAnalizarPacienteLesionIa(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (!isDbConfigured()) return res.status(503).json({ error: 'Base de datos no configurada' });
  const empnit = requireEmpNit(req, res);
  if (!empnit) return;
  const codpaciente = parseCodpaciente(req, res);
  if (codpaciente == null) return;

  const sintomas = parseSintomasBody(req.body);
  if (sintomas === null) return res.status(400).json({ error: 'sintomas JSON inválido' });

  const localizacion = String(req.body?.localizacion || req.body?.LOCALIZACION || '').trim().slice(0, 500) || null;
  const evolucion = String(req.body?.evolucion || req.body?.EVOLUCION || '').trim().slice(0, 8000) || null;
  const notas = String(req.body?.notas || req.body?.NOTAS || '').trim().slice(0, 8000) || null;
  const file = req.file;
  if (!file?.buffer?.length) {
    return res.status(400).json({ error: 'La foto de la lesión es obligatoria' });
  }

  try {
    const pool = await req.app.locals.getDbPool();
    const codMedico = parseCodempleadoFromReq(req);
    const chk = await assertPacienteDelMedico(pool, empnit, codpaciente, codMedico);
    if (!chk.ok) return res.status(chk.status).json({ error: chk.error });

    const ia = await opinionLesionIa(
      pool,
      {
        localizacion,
        evolucion,
        notas,
        sintomasJson: JSON.stringify(sintomas),
      },
      file.buffer,
      file.mimetype
    );

    if (ia.skipped) {
      return res.json({
        ok: true,
        iaGenerada: false,
        iaDisponible: false,
        motivo: ia.reason || 'IA no configurada',
        opinion: null,
        opinionPlano: null,
      });
    }

    const opinion = ia.content ? `${ia.content}\n\n---\n${DISCLAIMER}` : null;
    res.json({
      ok: true,
      iaGenerada: Boolean(opinion),
      iaDisponible: true,
      opinion,
      opinionPlano: ia.content || null,
      model: ia.model || null,
    });
  } catch (err) {
    const code = err.statusCode || 500;
    if (code >= 500) console.warn('[API POST lesiones/analizar-ia]', err.message);
    res.status(code).json({ error: err.message });
  }
}

async function handleReanalizarPacienteLesionIa(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (!isDbConfigured()) return res.status(503).json({ error: 'Base de datos no configurada' });
  const empnit = requireEmpNit(req, res);
  if (!empnit) return;
  const codpaciente = parseCodpaciente(req, res);
  if (codpaciente == null) return;
  const codlesion = parseCodlesion(req, res);
  if (codlesion == null) return;

  try {
    const pool = await req.app.locals.getDbPool();
    if (!(await lesionesTableReady(pool))) {
      return res.status(503).json({
        error: 'Ejecute Actualizador BD (2026 / P): CONSULTORIO_LESIONES',
      });
    }
    const codMedico = parseCodempleadoFromReq(req);
    const chk = await assertPacienteDelMedico(pool, empnit, codpaciente, codMedico);
    if (!chk.ok) return res.status(chk.status).json({ error: chk.error });

    const rowRes = await pool
      .request()
      .input('EMPNIT', sql.VarChar, empnit)
      .input('CODPACIENTE', sql.Int, codpaciente)
      .input('CODLESION', sql.Int, codlesion)
      .query(`
        SELECT l.*, d.ARCHIVO, d.MIME, d.STORAGE
        FROM dbo.CONSULTORIO_LESIONES l
        LEFT JOIN dbo.CONSULTORIO_PACIENTES_DOCUMENTOS d
          ON d.EMPNIT = l.EMPNIT AND d.CODDOCUMENTO = l.CODDOCUMENTO
        WHERE l.EMPNIT = @EMPNIT AND l.CODPACIENTE = @CODPACIENTE AND l.CODLESION = @CODLESION
      `);
    const row = rowRes.recordset?.[0];
    if (!row) return res.status(404).json({ error: 'Lesión no encontrada' });
    if (!row.CODDOCUMENTO || !row.ARCHIVO) {
      return res.status(400).json({ error: 'La lesión no tiene foto para analizar' });
    }

    const { buffer, mime } = await readDocumentFile(pool, empnit, codpaciente, row);
    let sintomas = {};
    try {
      sintomas = row.SINTOMAS_JSON ? JSON.parse(row.SINTOMAS_JSON) : {};
    } catch {
      sintomas = {};
    }

    const ia = await opinionLesionIa(
      pool,
      {
        localizacion: row.LOCALIZACION,
        evolucion: row.EVOLUCION,
        notas: row.NOTAS,
        sintomasJson: JSON.stringify(sintomas),
      },
      buffer,
      mime || row.MIME
    );

    if (ia.skipped) {
      return res.json({
        ok: true,
        iaGenerada: false,
        iaDisponible: false,
        motivo: ia.reason || 'IA no configurada',
        opinion: null,
        opinionPlano: null,
      });
    }

    const opinion = ia.content ? `${ia.content}\n\n---\n${DISCLAIMER}` : null;
    if (!opinion) {
      return res.json({
        ok: true,
        iaGenerada: false,
        iaDisponible: true,
        motivo: 'Sin respuesta de Grok',
        opinion: null,
        opinionPlano: null,
      });
    }

    await pool
      .request()
      .input('EMPNIT', sql.VarChar, empnit)
      .input('CODPACIENTE', sql.Int, codpaciente)
      .input('CODLESION', sql.Int, codlesion)
      .input('IA_OPINION', sql.NVarChar, opinion)
      .query(`
        UPDATE dbo.CONSULTORIO_LESIONES
        SET IA_OPINION = @IA_OPINION
        WHERE EMPNIT = @EMPNIT AND CODPACIENTE = @CODPACIENTE AND CODLESION = @CODLESION
      `);

    res.json({
      ok: true,
      iaGenerada: true,
      iaDisponible: true,
      opinion,
      opinionPlano: ia.content || null,
      model: ia.model || null,
      CODLESION: codlesion,
    });
  } catch (err) {
    const code = err.statusCode || 500;
    if (code >= 500) console.warn('[API POST lesiones/:id/analizar-ia]', err.message);
    res.status(code).json({ error: err.message });
  }
}

async function handleCreatePacienteLesion(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (!isDbConfigured()) return res.status(503).json({ error: 'Base de datos no configurada' });
  const empnit = requireEmpNit(req, res);
  if (!empnit) return;
  const codpaciente = parseCodpaciente(req, res);
  if (codpaciente == null) return;

  const sintomas = parseSintomasBody(req.body);
  if (sintomas === null) return res.status(400).json({ error: 'sintomas JSON inválido' });

  const localizacion = String(req.body?.localizacion || req.body?.LOCALIZACION || '').trim().slice(0, 500) || null;
  const evolucion = String(req.body?.evolucion || req.body?.EVOLUCION || '').trim().slice(0, 8000) || null;
  const notas = String(req.body?.notas || req.body?.NOTAS || '').trim().slice(0, 8000) || null;
  const solicitarIa = wantsIa(req.body);
  const file = req.file;

  if (!file?.buffer?.length) {
    return res.status(400).json({ error: 'La foto de la lesión es obligatoria' });
  }

  try {
    const pool = await req.app.locals.getDbPool();
    if (!(await lesionesTableReady(pool))) {
      return res.status(503).json({
        error: 'Ejecute Actualizador BD (2026 / P): CONSULTORIO_LESIONES',
      });
    }
    const codMedico = parseCodempleadoFromReq(req);
    const chk = await assertPacienteDelMedico(pool, empnit, codpaciente, codMedico);
    if (!chk.ok) return res.status(chk.status).json({ error: chk.error });

    const codlesion = await nextCodlesion(pool, empnit);
    const coddocumento = await nextCoddocumento(pool, empnit);
    const titulo = tituloDocumentoLesion(localizacion);
    const saved = await saveDocumentFile(
      pool,
      empnit,
      codpaciente,
      coddocumento,
      file.originalname || 'lesion.jpg',
      file.buffer,
      file.mimetype
    );

    await pool
      .request()
      .input('EMPNIT', sql.VarChar, empnit)
      .input('CODDOCUMENTO', sql.Int, coddocumento)
      .input('CODPACIENTE', sql.Int, codpaciente)
      .input('FECHA', sql.Date, new Date())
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

    let iaOpinion = iaOpinionFromBody(req.body);
    if (!iaOpinion && solicitarIa) {
      const ia = await opinionLesionIa(
        pool,
        {
          localizacion,
          evolucion,
          notas,
          sintomasJson: JSON.stringify(sintomas),
        },
        file.buffer,
        saved.mime || file.mimetype
      );
      if (ia.content) {
        iaOpinion = `${ia.content}\n\n---\n${DISCLAIMER}`;
      }
    }

    const sintomasJson = Object.keys(sintomas).length ? JSON.stringify(sintomas) : null;
    await pool
      .request()
      .input('EMPNIT', sql.VarChar, empnit)
      .input('CODLESION', sql.Int, codlesion)
      .input('CODCONSULTA', sql.Int, null)
      .input('CODPACIENTE', sql.Int, codpaciente)
      .input('CODDOCUMENTO', sql.Int, coddocumento)
      .input('LOCALIZACION', sql.VarChar, localizacion)
      .input('EVOLUCION', sql.VarChar, evolucion)
      .input('NOTAS', sql.VarChar, notas)
      .input('SINTOMAS_JSON', sql.NVarChar, sintomasJson)
      .input('IA_OPINION', sql.NVarChar, iaOpinion)
      .query(`
        INSERT INTO dbo.CONSULTORIO_LESIONES (
          EMPNIT, CODLESION, CODCONSULTA, CODPACIENTE, CODDOCUMENTO,
          LOCALIZACION, EVOLUCION, NOTAS, SINTOMAS_JSON, IA_OPINION
        ) VALUES (
          @EMPNIT, @CODLESION, @CODCONSULTA, @CODPACIENTE, @CODDOCUMENTO,
          @LOCALIZACION, @EVOLUCION, @NOTAS, @SINTOMAS_JSON, @IA_OPINION
        )
      `);

    res.status(201).json({
      ok: true,
      CODLESION: codlesion,
      CODDOCUMENTO: coddocumento,
      CODPACIENTE: codpaciente,
      iaSolicitada: solicitarIa || Boolean(iaOpinionFromBody(req.body)),
      iaGenerada: Boolean(iaOpinion),
      iaOpinion: iaOpinion || undefined,
    });
  } catch (err) {
    const code = err.statusCode || 500;
    if (code >= 500) console.warn('[API POST consultorio/pacientes/lesiones]', err.message);
    res.status(code).json({ error: err.message });
  }
}

function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function sintomasHtml(sintomas) {
  const labels = {
    DOLOR: 'Dolor',
    PRURITO: 'Prurito',
    SECRECION: 'Secreción',
    ERITEMA: 'Eritema',
    ESCAMAS: 'Escamas',
    FIEBRE: 'Fiebre',
    HINCHAZON: 'Hinchazón',
    SANGRADO: 'Sangrado',
    ULCERACION: 'Ulceración',
    CAMBIOS_COLOR: 'Cambios de color',
  };
  const items = [];
  for (const [k, label] of Object.entries(labels)) {
    if (sintomas?.[k]) items.push(label);
  }
  if (!items.length) return '<em>Sin síntomas marcados</em>';
  return items.map((x) => `<li>${escapeHtml(x)}</li>`).join('');
}

async function handleDeletePacienteLesion(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (!isDbConfigured()) return res.status(503).json({ error: 'Base de datos no configurada' });
  const empnit = requireEmpNit(req, res);
  if (!empnit) return;
  const codpaciente = parseCodpaciente(req, res);
  if (codpaciente == null) return;
  const codlesion = parseCodlesion(req, res);
  if (codlesion == null) return;

  try {
    const pool = await req.app.locals.getDbPool();
    if (!(await lesionesTableReady(pool))) {
      return res.status(503).json({
        error: 'Ejecute Actualizador BD (2026 / P): CONSULTORIO_LESIONES',
      });
    }
    const codMedico = parseCodempleadoFromReq(req);
    const chk = await assertPacienteDelMedico(pool, empnit, codpaciente, codMedico);
    if (!chk.ok) return res.status(chk.status).json({ error: chk.error });

    const rowRes = await pool
      .request()
      .input('EMPNIT', sql.VarChar, empnit)
      .input('CODPACIENTE', sql.Int, codpaciente)
      .input('CODLESION', sql.Int, codlesion)
      .query(`
        SELECT CODLESION, CODDOCUMENTO FROM dbo.CONSULTORIO_LESIONES
        WHERE EMPNIT = @EMPNIT AND CODPACIENTE = @CODPACIENTE AND CODLESION = @CODLESION
      `);
    const lesion = rowRes.recordset?.[0];
    if (!lesion) return res.status(404).json({ error: 'Lesión no encontrada' });

    const coddocumento = lesion.CODDOCUMENTO;

    await pool
      .request()
      .input('EMPNIT', sql.VarChar, empnit)
      .input('CODPACIENTE', sql.Int, codpaciente)
      .input('CODLESION', sql.Int, codlesion)
      .query(`
        DELETE FROM dbo.CONSULTORIO_LESIONES
        WHERE EMPNIT = @EMPNIT AND CODPACIENTE = @CODPACIENTE AND CODLESION = @CODLESION
      `);

    if (coddocumento != null && coddocumento !== '') {
      const docRes = await pool
        .request()
        .input('EMPNIT', sql.VarChar, empnit)
        .input('CODPACIENTE', sql.Int, codpaciente)
        .input('CODDOCUMENTO', sql.Int, coddocumento)
        .query(`
          SELECT ARCHIVO, STORAGE FROM dbo.CONSULTORIO_PACIENTES_DOCUMENTOS
          WHERE EMPNIT = @EMPNIT AND CODPACIENTE = @CODPACIENTE AND CODDOCUMENTO = @CODDOCUMENTO
        `);
      const docRow = docRes.recordset?.[0];
      if (docRow) {
        await deleteDocumentFile(docRow, empnit, codpaciente);
        await pool
          .request()
          .input('EMPNIT', sql.VarChar, empnit)
          .input('CODDOCUMENTO', sql.Int, coddocumento)
          .query(`
            DELETE FROM dbo.CONSULTORIO_PACIENTES_DOCUMENTOS
            WHERE EMPNIT = @EMPNIT AND CODDOCUMENTO = @CODDOCUMENTO
          `);
      }
    }

    res.json({ ok: true, CODLESION: codlesion });
  } catch (err) {
    console.warn('[API DELETE consultorio/pacientes/lesiones]', err.message);
    res.status(500).json({ error: err.message });
  }
}

async function handleImprimirPacienteLesion(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (!isDbConfigured()) return res.status(503).json({ error: 'Base de datos no configurada' });
  const empnit = requireEmpNit(req, res);
  if (!empnit) return;
  const codpaciente = parseCodpaciente(req, res);
  if (codpaciente == null) return;
  const codlesion = parseCodlesion(req, res);
  if (codlesion == null) return;

  try {
    const pool = await req.app.locals.getDbPool();
    if (!(await lesionesTableReady(pool))) {
      return res.status(503).send('Actualizador BD pendiente: CONSULTORIO_LESIONES');
    }
    const codMedico = parseCodempleadoFromReq(req);
    const chk = await assertPacienteDelMedico(pool, empnit, codpaciente, codMedico);
    if (!chk.ok) return res.status(chk.status).send(chk.error);

    const result = await pool
      .request()
      .input('EMPNIT', sql.VarChar, empnit)
      .input('CODPACIENTE', sql.Int, codpaciente)
      .input('CODLESION', sql.Int, codlesion)
      .query(`
        SELECT l.*, d.ARCHIVO, d.MIME, d.STORAGE,
          LTRIM(RTRIM(ISNULL(p.NOMBRE, ''))) AS PACIENTE
        FROM dbo.CONSULTORIO_LESIONES l
        INNER JOIN dbo.CONSULTORIO_PACIENTES p
          ON p.EMPNIT = l.EMPNIT AND p.CODPACIENTE = l.CODPACIENTE
        LEFT JOIN dbo.CONSULTORIO_PACIENTES_DOCUMENTOS d
          ON d.EMPNIT = l.EMPNIT AND d.CODDOCUMENTO = l.CODDOCUMENTO
        WHERE l.EMPNIT = @EMPNIT AND l.CODPACIENTE = @CODPACIENTE AND l.CODLESION = @CODLESION
      `);
    const row = result.recordset?.[0];
    if (!row) return res.status(404).send('Lesión no encontrada');

    let imgTag = '';
    if (row.CODDOCUMENTO && row.ARCHIVO) {
      try {
        const { buffer, mime } = await readDocumentFile(pool, empnit, row.CODPACIENTE, row);
        const b64 = buffer.toString('base64');
        imgTag = `<img src="data:${escapeHtml(mime)};base64,${b64}" alt="Lesión" style="max-width:100%;max-height:320px;border:1px solid #ccc;border-radius:4px;">`;
      } catch {
        imgTag = '<p><em>No se pudo cargar la imagen.</em></p>';
      }
    }

    let sintomas = {};
    try {
      sintomas = row.SINTOMAS_JSON ? JSON.parse(row.SINTOMAS_JSON) : {};
    } catch {
      sintomas = {};
    }

    const iaBlock = row.IA_OPINION
      ? `<h2>Opinión asistida por IA (referencia)</h2><pre style="white-space:pre-wrap;font-family:inherit;font-size:13px;">${escapeHtml(row.IA_OPINION)}</pre>`
      : '';

    const consultaLine =
      row.CODCONSULTA != null
        ? `<div><strong>Consulta vinculada:</strong> #${escapeHtml(row.CODCONSULTA)}</div>`
        : '';

    const html = `<!DOCTYPE html>
<html lang="es"><head>
<meta charset="utf-8">
<title>Lesión dermatología #${codlesion}</title>
<style>
body{font-family:Segoe UI,Arial,sans-serif;margin:24px;color:#222;font-size:14px;}
h1{font-size:18px;margin:0 0 8px;}
.meta{color:#555;margin-bottom:16px;}
section{margin-bottom:16px;}
ul{margin:4px 0 0 18px;}
@media print{body{margin:12px;} button{display:none;}}
</style>
</head><body>
<button type="button" onclick="window.print()">Imprimir</button>
<h1>Registro de lesión dermatológica</h1>
<div class="meta">
  <div><strong>Paciente:</strong> ${escapeHtml(row.PACIENTE)}</div>
  <div><strong>Lesión:</strong> #${codlesion}</div>
  ${consultaLine}
  <div><strong>Fecha registro:</strong> ${escapeHtml(fechaIsoFromValue(row.FECHA_REGISTRO) || '')}</div>
</div>
<section>
  <strong>Localización:</strong> ${escapeHtml(row.LOCALIZACION || '—')}<br>
  <strong>Evolución:</strong><br>${escapeHtml(row.EVOLUCION || '—')}<br>
  <strong>Notas:</strong><br>${escapeHtml(row.NOTAS || '—')}
</section>
<section>
  <strong>Síntomas</strong>
  <ul>${sintomasHtml(sintomas)}</ul>
</section>
<section>${imgTag || '<p><em>Sin imagen adjunta</em></p>'}</section>
${iaBlock}
</body></html>`;

    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(html);
  } catch (err) {
    console.warn('[API GET lesión imprimir]', err.message);
    res.status(500).send(err.message);
  }
}

module.exports = {
  handleListPacienteLesiones,
  handleAnalizarPacienteLesionIa,
  handleReanalizarPacienteLesionIa,
  handleCreatePacienteLesion,
  handleDeletePacienteLesion,
  handleImprimirPacienteLesion,
};