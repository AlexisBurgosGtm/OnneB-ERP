const sql = require('mssql');
const { isDbConfigured } = require('../config/database');
const { parseCodconsulta } = require('./consultorio-consultas-handlers');
const {
  getTokensApiKey,
  hasTokensApiKey,
  refreshTokensApiKey,
} = require('./tokens-apikey');
const { chatWithGrok } = require('./grok-chat');

const DISCLAIMER =
  'Orientación de referencia generada por IA. No constituye diagnóstico médico ni sustituye la valoración de un profesional de la salud. Use su criterio clínico y las guías vigentes.';

const SYSTEM_PROMPT = `Eres un asistente de apoyo clínico SOLO DE REFERENCIA (ERP consultorio, Guatemala).
El médico es quien decide; tú ofreces orientación educativa sobre posibles diagnósticos diferenciales.

Reglas obligatorias:
- Responde en español, tono profesional y breve.
- Lista 3 a 8 posibles diagnósticos diferenciales ordenados por probabilidad razonable según los datos.
- Para cada uno: justificación en 1 línea y estudios o preguntas clave si faltan datos.
- Sección "Banderas rojas": cuándo derivar a emergencia.
- Sección "Limitaciones": qué no puede concluirse sin examen físico.
- NO prescribas medicamentos con dosis definitivas; solo menciona clases terapéuticas si aplica.
- NO afirmes un diagnóstico definitivo.
- Formato markdown claro (títulos ##).
- Incluye sección "## Datos adicionales que mejorarían la precisión" listando qué falta en el JSON (examen físico, labs, imagen, etc.).
- Usa historialClinico previo y recetaEnConsulta (si vienen) para coherencia, sin contradecir datos actuales.`;

function getEmpNitFromReq(req) {
  return String(req.query.empnit || req.body?.empnit || req.headers['x-emp-nit'] || '').trim();
}

function requireEmpNit(req, res) {
  const empnit = getEmpNitFromReq(req);
  if (!empnit) {
    res.status(400).json({ error: 'EMPNIT requerido' });
    return null;
  }
  return empnit;
}

function strField(body, key) {
  const v = body?.[key];
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  return s || null;
}

function numOrNull(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function intOrNull(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? n : null;
}

function calcImc(pesoKg, tallaCm) {
  const p = numOrNull(pesoKg);
  const t = intOrNull(tallaCm);
  if (!(p > 0) || !(t > 0)) return null;
  const m = t / 100;
  return Math.round((p / (m * m)) * 10) / 10;
}

function trimPayloadForGrok(payload) {
  const copy = JSON.parse(JSON.stringify(payload));
  const ca = copy.consultaActual;
  if (ca?.guiaDiagnosticaIaPrevia && ca.guiaDiagnosticaIaPrevia.length > 4500) {
    ca.guiaDiagnosticaIaPrevia = `${ca.guiaDiagnosticaIaPrevia.slice(0, 4500)}… [texto truncado]`;
  }
  if (Array.isArray(copy.historialClinico)) {
    copy.historialClinico = copy.historialClinico.slice(0, 6).map((h) => ({
      ...h,
      motivo: h.motivo ? String(h.motivo).slice(0, 500) : h.motivo,
      sintomas: h.sintomas ? String(h.sintomas).slice(0, 800) : h.sintomas,
      impresionDiagnostica: h.impresionDiagnostica
        ? String(h.impresionDiagnostica).slice(0, 500)
        : h.impresionDiagnostica,
      tratamiento: h.tratamiento ? String(h.tratamiento).slice(0, 500) : h.tratamiento,
    }));
  }
  return copy;
}

function buildDatosFaltantes(payload) {
  const faltantes = ['Examen físico / hallazgos al examen (no disponibles en ERP)'];
  const c = payload.consultaActual?.signosVitales || {};
  if (!c.presionArterial) faltantes.push('Presión arterial');
  if (c.frecuenciaCardiaca == null) faltantes.push('Frecuencia cardiaca');
  if (c.frecuenciaRespiratoria == null) faltantes.push('Frecuencia respiratoria');
  if (c.temperaturaC == null) faltantes.push('Temperatura');
  if (!payload.consultaActual?.evolucion?.sintomas) faltantes.push('Descripción detallada de síntomas');
  if (!payload.consultaActual?.evolucion?.motivoConsulta) faltantes.push('Motivo de consulta');
  faltantes.push('Resultados de laboratorio o imagen si aplican');
  faltantes.push('Medicación actual y tiempo de evolución exacto si no consta en textos');
  return faltantes;
}

function buildClinicalPayload(body, empnit) {
  const consultaIn = body.consulta && typeof body.consulta === 'object' ? body.consulta : {};
  const pacienteIn = body.paciente && typeof body.paciente === 'object' ? body.paciente : {};
  const historial = Array.isArray(body.historialClinico) ? body.historialClinico.slice(0, 8) : [];
  const receta = Array.isArray(body.recetaEnConsulta) ? body.recetaEnConsulta.slice(0, 40) : [];

  const legacyMotivo = strField(body, 'motivo');
  const legacySintomas = strField(body, 'sintomas');

  const evolucion = consultaIn.evolucion && typeof consultaIn.evolucion === 'object' ? consultaIn.evolucion : {};
  const motivo = strField(evolucion, 'motivoConsulta') || legacyMotivo;
  const sintomas = strField(evolucion, 'sintomas') || legacySintomas;

  const vitalsIn =
    consultaIn.signosVitales && typeof consultaIn.signosVitales === 'object'
      ? consultaIn.signosVitales
      : {};
  const peso = numOrNull(vitalsIn.pesoKg ?? body.peso);
  const talla = intOrNull(vitalsIn.tallaCm ?? body.talla);

  const signosVitales = {
    presionArterial: strField(vitalsIn, 'presionArterial') || strField(body, 'pa'),
    frecuenciaCardiaca: intOrNull(vitalsIn.frecuenciaCardiaca ?? body.fc),
    frecuenciaRespiratoria: intOrNull(vitalsIn.frecuenciaRespiratoria ?? body.fr),
    temperaturaC: numOrNull(vitalsIn.temperaturaC ?? body.temperatura),
    pesoKg: peso,
    tallaCm: talla,
    imc: calcImc(peso, talla) ?? numOrNull(vitalsIn.imc),
  };

  const consultaActual = {
    codconsulta: consultaIn.codconsulta ?? null,
    tipo: strField(consultaIn, 'tipo'),
    fecha: strField(consultaIn, 'fecha'),
    hora: strField(consultaIn, 'hora'),
    edadPaciente: strField(consultaIn, 'edadPaciente') || strField(body, 'edad'),
    signosVitales,
    guiaDiagnosticaIaPrevia: strField(consultaIn, 'guiaDiagnosticaIaPrevia'),
    datosGinecologicos:
      consultaIn.datosGinecologicos && typeof consultaIn.datosGinecologicos === 'object'
        ? consultaIn.datosGinecologicos
        : null,
    evolucion: {
      motivoConsulta: motivo,
      sintomas,
      impresionDiagnosticaPrevia:
        strField(evolucion, 'impresionDiagnosticaPrevia') ||
        strField(evolucion, 'impresionDiagnostica') ||
        strField(body, 'impresionDiagnostica'),
      tratamientoPropuesto:
        strField(evolucion, 'tratamientoPropuesto') ||
        strField(evolucion, 'tratamiento') ||
        strField(body, 'tratamiento'),
    },
  };

  const paciente = {
    codpaciente: pacienteIn.codpaciente ?? null,
    nombre: strField(pacienteIn, 'nombre'),
    fechaNacimiento: strField(pacienteIn, 'fechaNacimiento'),
    edadTexto: strField(pacienteIn, 'edadTexto') || consultaActual.edadPaciente,
    telefonos: strField(pacienteIn, 'telefonos'),
    email: strField(pacienteIn, 'email'),
    direccion: strField(pacienteIn, 'direccion'),
    notas: strField(pacienteIn, 'notas'),
    antecedentesConEtiqueta:
      pacienteIn.antecedentesConEtiqueta && typeof pacienteIn.antecedentesConEtiqueta === 'object'
        ? pacienteIn.antecedentesConEtiqueta
        : pacienteIn.antecedentes || null,
    antecedentesMarcados:
      pacienteIn.antecedentesMarcados && typeof pacienteIn.antecedentesMarcados === 'object'
        ? pacienteIn.antecedentesMarcados
        : null,
    perfilGinecologico:
      pacienteIn.perfilGinecologico && typeof pacienteIn.perfilGinecologico === 'object'
        ? pacienteIn.perfilGinecologico
        : null,
  };

  const payload = {
    contexto: 'Consulta general — guía diferencial de referencia',
    empresa: empnit,
    consultaActual,
    paciente,
    historialClinico: historial,
    recetaEnConsulta: receta,
  };

  return { payload, motivo, sintomas, datosRecomendados: buildDatosFaltantes(payload) };
}

async function handleIaDisponible(_req, res) {
  res.setHeader('Cache-Control', 'no-store');
  await refreshTokensApiKey('consultorio-ia-check');
  res.json({
    ok: true,
    disponible: hasTokensApiKey(),
  });
}

async function handleDiagnosticoReferencia(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const empnit = requireEmpNit(req, res);
  if (!empnit) return;

  let apiKey = getTokensApiKey();
  if (!apiKey) {
    await refreshTokensApiKey('consultorio-diagnostico');
    apiKey = getTokensApiKey();
  }
  if (!apiKey) {
    return res.status(503).json({
      error: 'IA no disponible: configure APIKEY en TOKENS del host para esta instalación.',
    });
  }

  const body = req.body || {};
  const { payload, motivo, sintomas, datosRecomendados } = buildClinicalPayload(body, empnit);

  if (!sintomas && !motivo) {
    return res.status(400).json({
      error: 'Indique al menos el motivo de consulta o los síntomas.',
    });
  }

  const grokPayload = trimPayloadForGrok(payload);
  const user = `Datos clínicos disponibles (JSON):\n${JSON.stringify(grokPayload, null, 2)}\n\nElabora la guía de referencia solicitada.`;

  try {
    const grok = await chatWithGrok({
      apiKey,
      system: SYSTEM_PROMPT,
      user,
      maxTokens: 3600,
      temperature: 0.25,
    });
    res.json({
      ok: true,
      analysis: grok.content,
      disclaimer: DISCLAIMER,
      model: grok.model,
      generatedAt: new Date().toISOString(),
      datosRecomendados,
    });
  } catch (err) {
    console.warn('[API POST /consultorio/diagnostico-ia]', err.message);
    res.status(err.statusCode || 500).json({ error: err.message });
  }
}

async function handleSaveDiagnosticoIaRef(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (!isDbConfigured()) return res.status(503).json({ error: 'Base de datos no configurada' });
  const empnit = requireEmpNit(req, res);
  if (!empnit) return;
  const codconsulta = parseCodconsulta(req, res);
  if (codconsulta == null) return;

  const texto = String(req.body?.texto ?? req.body?.DIAGNOSTICO_IA_REF ?? '').trim();
  if (!texto) {
    return res.status(400).json({ error: 'Texto de diagnóstico de referencia vacío' });
  }

  try {
    const pool = await req.app.locals.getDbPool();
    const result = await pool
      .request()
      .input('EMPNIT', sql.VarChar, empnit)
      .input('CODCONSULTA', sql.Int, codconsulta)
      .input('DIAGNOSTICO_IA_REF', sql.NVarChar(sql.MAX), texto)
      .query(`
        UPDATE dbo.CONSULTORIO_CONSULTAS
        SET DIAGNOSTICO_IA_REF = @DIAGNOSTICO_IA_REF
        WHERE EMPNIT = @EMPNIT AND CODCONSULTA = @CODCONSULTA
      `);
    if (!result.rowsAffected[0]) {
      return res.status(404).json({ error: 'Consulta no encontrada' });
    }
    res.json({ ok: true, CODCONSULTA: codconsulta });
  } catch (err) {
    console.warn('[API PUT /consultorio/consultas/:id/diagnostico-ia-ref]', err.message);
    if (/DIAGNOSTICO_IA_REF|Invalid column/i.test(String(err.message))) {
      return res.status(503).json({
        error: 'Falta columna DIAGNOSTICO_IA_REF. Ejecute Actualizador BD (2026 / P) en el cliente.',
      });
    }
    res.status(500).json({ error: err.message });
  }
}

module.exports = {
  handleIaDisponible,
  handleDiagnosticoReferencia,
  handleSaveDiagnosticoIaRef,
  DISCLAIMER,
};