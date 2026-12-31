/**
 * PDF «Análisis de la semana» (iA) para envío programado por WhatsApp.
 */
const sql = require('mssql');
const { getTokensApiKey, refreshTokensApiKey } = require('./tokens-apikey');
const { chatWithGrok } = require('./grok-chat');
const { loadEmpresaGiro } = require('./empresa-giro');
const { buildDatasetSemana, promptForKind, isoDate } = require('./reportes-ia-dataset');
const { writeMarkdownPdf } = require('./whatsapp-pdf');

function addDaysIso(iso, deltaDays) {
  const d = new Date(`${String(iso).slice(0, 10)}T12:00:00`);
  d.setDate(d.getDate() + deltaDays);
  return isoDate(d);
}

function periodoSemanaAnteriorAHoy(hoyIso) {
  const hoy = String(hoyIso || isoDate()).trim().slice(0, 10);
  const hasta = addDaysIso(hoy, -1);
  const desde = addDaysIso(hoy, -7);
  return { desde, hasta, hoy };
}

async function empresaNombre(pool, empnit) {
  const result = await pool.request().input('EMPNIT', sql.VarChar(20), empnit).query(`
    SELECT TOP 1 ISNULL(NULLIF(LTRIM(RTRIM(EMPNOMBRE)), ''), EMPNIT) AS NOMBRE
    FROM dbo.Empresas
    WHERE EMPNIT = @EMPNIT
  `);
  return String(result.recordset[0]?.NOMBRE || empnit);
}

async function buildAnalisisSemanaIaPdf(pool, empnit, hoyIso) {
  let apiKey = getTokensApiKey();
  if (!apiKey) {
    await refreshTokensApiKey('whatsapp-analisis-semana');
    apiKey = getTokensApiKey();
  }
  if (!apiKey) {
    throw new Error('APIKEY de IA no configurada en TOKENS para esta instalación');
  }

  const { desde, hasta, hoy } = periodoSemanaAnteriorAHoy(hoyIso);
  let dataset = await buildDatasetSemana(pool, sql, empnit, desde, hasta, hoy);
  const giro = await loadEmpresaGiro(pool, empnit);
  if (giro) {
    dataset = { ...dataset, empresaGiro: giro, contextoNegocio: { giroComercial: giro } };
  }

  const system = promptForKind('semana');
  const user = `Datos del ERP (JSON):\n${JSON.stringify(dataset)}`;
  let grok;
  try {
    grok = await chatWithGrok({
      apiKey,
      system,
      user,
      maxTokens: 4500,
      temperature: 0.35,
      retryOnBusy: 2,
    });
  } catch (err) {
    const wrapped = new Error(`Análisis iA (Grok): ${err.message || err}`);
    wrapped.cause = err;
    throw wrapped;
  }
  if (!String(grok?.content || '').trim()) {
    throw new Error('Análisis iA: respuesta vacía de Grok');
  }

  const empresa = await empresaNombre(pool, empnit);
  const subtitle = `Semana del ${desde.split('-').reverse().join('/')} al ${hasta.split('-').reverse().join('/')} · generado ${hoy.split('-').reverse().join('/')}`;
  return writeMarkdownPdf({
    empresa,
    title: 'Análisis de la semana',
    subtitle,
    markdown: grok.content || '(Sin contenido)',
    fileName: `analisis-semana-ia-${hoy}.pdf`,
  });
}

module.exports = {
  buildAnalisisSemanaIaPdf,
  periodoSemanaAnteriorAHoy,
};