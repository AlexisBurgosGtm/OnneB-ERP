const express = require('express');
const { getTokensApiKeyMeta, refreshTokensApiKey } = require('../lib/tokens-apikey');

const router = express.Router();

/** Estado global de IA (APIKEY del TOKEN / env). No expone la clave. */
router.get('/status', async (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  await refreshTokensApiKey('ia-status').catch(() => {});
  const meta = getTokensApiKeyMeta();
  res.json({
    ok: true,
    iaConfigured: meta.configured,
    source: meta.source,
    refreshedAt: meta.refreshedAt,
  });
});

module.exports = router;