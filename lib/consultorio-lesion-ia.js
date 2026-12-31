const {
  getTokensApiKey,
  hasTokensApiKey,
  refreshTokensApiKey,
} = require('./tokens-apikey');
const { chatWithGrok } = require('./grok-chat');

const DISCLAIMER =
  'Orientación de referencia generada por IA sobre una imagen dermatológica. No sustituye examen físico ni diagnóstico profesional.';

const SYSTEM_PROMPT = `Actúas como dermatólogo de referencia en un consultorio (Guatemala).
El médico titular decide el diagnóstico y tratamiento definitivos; tú entregas una opinión dermatológica de apoyo.

Responde en español, formato markdown (## títulos).
Incluye:
- Descripción objetiva de lo visible en la imagen (si hay imagen).
- 3–6 diagnósticos diferenciales ordenados con breve justificación.
- Estudios o datos adicionales que ayudarían.
- Banderas rojas / cuándo derivar urgente.
- Limitaciones (no afirmar diagnóstico definitivo).
No prescribas dosis; solo clases terapéuticas si aplica.`;

function parseSymptoms(jsonRaw) {
  if (!jsonRaw) return {};
  try {
    const obj = typeof jsonRaw === 'string' ? JSON.parse(jsonRaw) : jsonRaw;
    return obj && typeof obj === 'object' ? obj : {};
  } catch {
    return {};
  }
}

function symptomsToText(symptoms) {
  const labels = {
    DOLOR: 'Dolor',
    PRURITO: 'Prurito (picazón)',
    SECRECION: 'Secreción',
    ERITEMA: 'Eritema',
    ESCAMAS: 'Escamas',
    FIEBRE: 'Fiebre asociada',
    HINCHAZON: 'Hinchazón',
    SANGRADO: 'Sangrado',
    ULCERACION: 'Ulceración',
    CAMBIOS_COLOR: 'Cambios de color',
  };
  const lines = [];
  for (const [key, label] of Object.entries(labels)) {
    if (symptoms[key] === true || symptoms[key] === 'SI' || symptoms[key] === '1') {
      lines.push(`- ${label}: sí`);
    }
  }
  return lines.length ? lines.join('\n') : '- Sin síntomas marcados en checklist';
}

async function opinionLesionIa(pool, payload, imageBuffer, mime) {
  if (!(await hasTokensApiKey(pool))) {
    return { skipped: true, reason: 'IA no configurada' };
  }
  let apiKey = await getTokensApiKey(pool);
  if (!apiKey) return { skipped: true, reason: 'IA no configurada' };

  const symptoms = parseSymptoms(payload.sintomasJson);
  const userText = `Datos de lesión (referencia clínica):
Localización: ${payload.localizacion || '—'}
Evolución: ${payload.evolucion || '—'}
Notas: ${payload.notas || '—'}

Checklist de síntomas:
${symptomsToText(symptoms)}

${DISCLAIMER}`;

  const images =
    imageBuffer?.length && mime
      ? [{ base64: imageBuffer.toString('base64'), mime }]
      : undefined;

  const run = async (key) =>
    chatWithGrok({
      apiKey: key,
      system: SYSTEM_PROMPT,
      user: userText,
      images,
      temperature: 0.3,
      maxTokens: 2500,
      retryOnBusy: 1,
    });

  try {
    const result = await run(apiKey);
    return { content: result.content, model: result.model, skipped: false };
  } catch (err) {
    const msg = String(err?.message || '');
    if (/no configurada|APIKEY/i.test(msg)) {
      return { skipped: true, reason: msg };
    }
    try {
      apiKey = await refreshTokensApiKey(pool);
      if (!apiKey) throw err;
      const result = await run(apiKey);
      return { content: result.content, model: result.model, skipped: false };
    } catch (retryErr) {
      console.warn('[consultorio lesión IA]', retryErr.message);
      return { skipped: true, reason: retryErr.message || 'Error al consultar IA' };
    }
  }
}

module.exports = {
  opinionLesionIa,
  DISCLAIMER,
};