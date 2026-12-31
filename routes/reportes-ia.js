const express = require('express');
const sql = require('mssql');
const { isDbConfigured } = require('../config/database');
const {
  getTokensApiKey,
  getTokensApiKeyMeta,
  refreshTokensApiKey,
} = require('../lib/tokens-apikey');
const { chatWithGrok } = require('../lib/grok-chat');
const {
  buildDatasetDia,
  buildDatasetMes,
  buildDatasetAnio,
  buildDatasetInventario,
  promptForKind,
  isoDate,
} = require('../lib/reportes-ia-dataset');
const { loadEmpresaGiro } = require('../lib/empresa-giro');
const {
  buildProductosLookup,
  buildKpis,
  buildCharts,
} = require('../lib/reportes-ia-present');

const router = express.Router();

function getEmpNitFromReq(req) {
  return String(req.query.empnit || req.body?.empnit || req.headers['x-emp-nit'] || '').trim();
}

function requireEmpNit(req, res) {
  const empnit = getEmpNitFromReq(req);
  if (!empnit) {
    res.status(400).json({ error: 'EMPNIT requerido (empresa de la sesión)' });
    return null;
  }
  return empnit;
}

router.get('/status', async (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const meta = getTokensApiKeyMeta();
  res.json({
    ok: true,
    iaConfigured: meta.configured,
    source: meta.source,
    refreshedAt: meta.refreshedAt,
    hint: meta.configured
      ? null
      : 'Configure APIKEY en TOKENS del host de actualizaciones para este TOKEN, o IA_APIKEY en el servidor.',
  });
});

/** Refresco en segundo plano (login); no devuelve la clave. */
router.post('/sync-apikey', async (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const result = await refreshTokensApiKey('api');
  const meta = getTokensApiKeyMeta();
  res.json({
    ok: result.ok,
    iaConfigured: meta.configured,
    source: meta.source,
    refreshedAt: meta.refreshedAt,
    error: result.error || null,
  });
});

router.post('/analyze', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!isDbConfigured()) return res.status(503).json({ error: 'Base de datos no configurada' });
  const empnit = requireEmpNit(req, res);
  if (!empnit) return;

  const kind = String(req.body?.kind || '').trim().toLowerCase();
  const allowed = new Set(['dia', 'mes', 'anio', 'inventario']);
  if (!allowed.has(kind)) {
    return res.status(400).json({ error: 'kind inválido (dia | mes | anio | inventario)' });
  }

  let apiKey = getTokensApiKey();
  if (!apiKey) {
    await refreshTokensApiKey('analyze');
    apiKey = getTokensApiKey();
  }
  if (!apiKey) {
    return res.status(503).json({
      error:
        'APIKEY de IA no disponible. Verifique TOKENS.APIKEY en el host de actualizaciones para su TOKEN.',
    });
  }

  try {
    const pool = await req.app.locals.getDbPool();
    let dataset;
    const bodyAnio = Number(req.body?.anio);
    const bodyMes = Number(req.body?.mes);

    if (kind === 'dia') {
      const fecha = String(req.body?.fecha || isoDate()).trim().slice(0, 10);
      dataset = await buildDatasetDia(pool, sql, empnit, fecha);
    } else if (kind === 'mes') {
      dataset = await buildDatasetMes(pool, sql, empnit, bodyAnio, bodyMes);
    } else if (kind === 'anio') {
      const anio = Number.isFinite(bodyAnio) ? bodyAnio : new Date().getFullYear();
      dataset = await buildDatasetAnio(pool, sql, empnit, anio);
    } else {
      dataset = await buildDatasetInventario(pool, sql, empnit);
    }

    const giro = await loadEmpresaGiro(pool, empnit);
    if (giro) {
      dataset.empresaGiro = giro;
      dataset.contextoNegocio = { giroComercial: giro };
    }

    const system = promptForKind(kind);
    const user = `Datos del ERP (JSON):\n${JSON.stringify(dataset)}`;

    const maxTokens = kind === 'inventario' ? 4500 : kind === 'anio' ? 4800 : 4200;
    const retryOnBusy = kind === 'inventario' ? 2 : kind === 'anio' ? 1 : 0;

    const grok = await chatWithGrok({
      apiKey,
      system,
      user,
      maxTokens,
      temperature: kind === 'inventario' ? 0.3 : 0.35,
      retryOnBusy,
    });

    const presentation = {
      empresaGiro: giro || null,
      kpis: buildKpis(dataset, kind),
      charts: buildCharts(dataset, kind),
      productosLookup: buildProductosLookup(dataset),
    };

    res.json({
      ok: true,
      kind,
      generatedAt: new Date().toISOString(),
      analysis: grok.content,
      model: grok.model,
      presentation,
      datasetMeta: {
        tipo: dataset.tipo,
        empresa: dataset.empresa,
        fecha: dataset.fecha,
        periodo: dataset.periodo,
        anio: dataset.anio,
        empresaGiro: giro || null,
        productos:
          dataset.productos?.length ??
          dataset.productosBajaRotacionYDetenidos?.length ??
          null,
      },
    });
  } catch (err) {
    console.warn('[API POST /reportes-ia/analyze]', err.message);
    res.status(err.statusCode || 500).json({ error: err.message });
  }
});

module.exports = router;