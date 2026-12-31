const express = require('express');
const sql = require('mssql');
const { isDbConfigured } = require('../config/database');
const { getTokensApiKey, refreshTokensApiKey } = require('../lib/tokens-apikey');
const { chatWithGrok } = require('../lib/grok-chat');
const {
  buildSugeridoPayload,
  SYSTEM,
  stripJsonFenceFromSuggestion,
  resolveSugeridosEnCatalogo,
} = require('../lib/ventas-ia-sugerido');

const router = express.Router();

function getEmpNitFromReq(req) {
  return String(req.query.empnit || req.body?.empnit || req.headers['x-emp-nit'] || '').trim();
}

router.post('/sugerido-productos', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!isDbConfigured()) return res.status(503).json({ error: 'Base de datos no configurada' });

  const empnit = getEmpNitFromReq(req);
  if (!empnit) return res.status(400).json({ error: 'EMPNIT requerido' });

  let apiKey = getTokensApiKey();
  if (!apiKey) {
    await refreshTokensApiKey('ventas-sugerido-ia');
    apiKey = getTokensApiKey();
  }
  if (!apiKey) {
    return res.status(503).json({
      error: 'APIKEY de IA no disponible para esta instalación.',
    });
  }

  try {
    const body = req.body || {};
    const lineas = Array.isArray(body.lineas) ? body.lineas : [];
    const usoMercaderia = String(body.usoMercaderia || body.uso || '').trim();
    if (!lineas.length && !usoMercaderia) {
      return res.status(400).json({
        error: 'Indique el uso de la mercadería o agregue productos al documento.',
      });
    }

    const pool = await req.app.locals.getDbPool();
    const payload = await buildSugeridoPayload(pool, sql, empnit, body);
    const user = `Datos (JSON):\n${JSON.stringify(payload)}`;

    const grok = await chatWithGrok({
      apiKey,
      system: SYSTEM,
      user,
      maxTokens: 2200,
      temperature: 0.4,
      retryOnBusy: 1,
    });

    const rawSuggestion = grok.content || '';
    const suggestion = stripJsonFenceFromSuggestion(rawSuggestion);
    const sugeridosCatalogo = await resolveSugeridosEnCatalogo(
      pool,
      sql,
      empnit,
      rawSuggestion,
      payload.catalogoMuestra
    );

    res.json({
      ok: true,
      suggestion,
      sugeridosCatalogo,
      model: grok.model,
      generatedAt: new Date().toISOString(),
    });
  } catch (err) {
    console.warn('[API POST /ventas-ia/sugerido-productos]', err.message);
    res.status(err.statusCode || 500).json({ error: err.message });
  }
});

module.exports = router;