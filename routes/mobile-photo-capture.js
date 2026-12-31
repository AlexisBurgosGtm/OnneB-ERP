const express = require('express');
const multer = require('multer');
const store = require('../lib/mobile-photo-capture-store');
const { resolvePublicOrigin, listSuggestedOrigins, isLoopbackOrigin } = require('../lib/lan-public-origin');

const router = express.Router();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: store.MAX_IMAGE_BYTES },
});

router.get('/network-hints', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const hints = listSuggestedOrigins(req);
  res.json(hints);
});

router.post('/session', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const purpose = String(req.body?.purpose || 'generic').trim();
  const session = store.createSession(purpose);
  const clientOrigin = String(req.body?.origin || '').trim();
  const { origin, source } = resolvePublicOrigin(req, clientOrigin);
  const captureUrl = `${origin}/captura-foto.html?t=${encodeURIComponent(session.token)}`;
  const loopbackQr = isLoopbackOrigin(origin);
  const hints = loopbackQr ? listSuggestedOrigins(req) : null;
  res.json({
    token: session.token,
    captureUrl,
    publicOrigin: origin,
    originSource: source,
    loopbackQr,
    suggestedOrigins: hints?.origins || [],
    preferredOrigin: hints?.preferred || null,
    expiresAt: new Date(session.expiresAt).toISOString(),
  });
});

router.get('/session/:token/status', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const session = store.getSession(req.params.token);
  if (!session) {
    return res.json({ status: 'expired' });
  }
  const token = session.token;
  res.json({
    status: session.status,
    fileName: session.fileName,
    mimeType: session.mimeType,
    downloadUrl:
      session.status === 'uploaded'
        ? `/api/mobile-photo-capture/session/${encodeURIComponent(token)}/image`
        : null,
  });
});

router.get('/session/:token/image', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const payload = store.takeImageBuffer(req.params.token);
  if (!payload) {
    return res.status(404).json({ error: 'Imagen no disponible' });
  }
  res.setHeader('Content-Type', payload.mimeType || 'image/jpeg');
  res.setHeader(
    'Content-Disposition',
    `inline; filename="${String(payload.fileName || 'foto.jpg').replace(/"/g, '')}"`
  );
  res.send(payload.buffer);
});

router.post('/session/:token/upload', upload.single('foto'), (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const session = store.getSession(req.params.token);
  if (!session) {
    return res.status(410).json({ error: 'Sesión expirada' });
  }
  if (session.status === 'cancelled') {
    return res.status(409).json({ error: 'Sesión cancelada' });
  }
  const file = req.file;
  if (!file || !file.buffer?.length) {
    return res.status(400).json({ error: 'Envíe una foto' });
  }
  if (!String(file.mimetype || '').startsWith('image/')) {
    return res.status(400).json({ error: 'El archivo debe ser una imagen' });
  }
  try {
    store.setUploaded(session.token, {
      buffer: file.buffer,
      mimeType: file.mimetype,
      fileName: file.originalname || 'foto.jpg',
    });
    res.json({ ok: true });
  } catch (err) {
    res.status(err.statusCode || 500).json({ error: err.message || 'Error al guardar foto' });
  }
});

router.post('/session/:token/cancel', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  store.setCancelled(req.params.token);
  res.json({ ok: true });
});

router.post('/session/:token/host-close', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const session = store.getSession(req.params.token);
  if (session && session.status === 'pending') {
    store.setCancelled(req.params.token);
  }
  res.json({ ok: true });
});

module.exports = router;