const crypto = require('crypto');

const SESSION_TTL_MS = 15 * 60 * 1000;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

/** @type {Map<string, object>} */
const byToken = new Map();

function purgeExpired() {
  const now = Date.now();
  for (const [token, s] of byToken.entries()) {
    if (s.expiresAt <= now) byToken.delete(token);
  }
}

setInterval(purgeExpired, 60 * 1000).unref?.();

function createSession(purpose = 'generic') {
  purgeExpired();
  const token = crypto.randomBytes(24).toString('base64url');
  const now = Date.now();
  const session = {
    token,
    purpose: String(purpose || 'generic').slice(0, 64),
    status: 'pending',
    createdAt: now,
    expiresAt: now + SESSION_TTL_MS,
    fileName: null,
    mimeType: null,
    buffer: null,
  };
  byToken.set(token, session);
  return session;
}

function getSession(token) {
  purgeExpired();
  const key = String(token || '').trim();
  if (!key) return null;
  const s = byToken.get(key);
  if (!s) return null;
  if (s.expiresAt <= Date.now()) {
    byToken.delete(key);
    return null;
  }
  return s;
}

function setCancelled(token) {
  const s = getSession(token);
  if (!s || s.status === 'uploaded') return null;
  s.status = 'cancelled';
  s.buffer = null;
  return s;
}

function setUploaded(token, { buffer, mimeType, fileName }) {
  const s = getSession(token);
  if (!s) return null;
  if (!buffer || buffer.length > MAX_IMAGE_BYTES) {
    const err = new Error('Imagen demasiado grande o vacía');
    err.statusCode = 400;
    throw err;
  }
  s.status = 'uploaded';
  s.buffer = buffer;
  s.mimeType = mimeType || 'image/jpeg';
  s.fileName = fileName || 'foto.jpg';
  return s;
}

function takeImageBuffer(token) {
  const s = getSession(token);
  if (!s || s.status !== 'uploaded' || !s.buffer) return null;
  const out = {
    buffer: s.buffer,
    mimeType: s.mimeType,
    fileName: s.fileName,
  };
  s.buffer = null;
  byToken.delete(token);
  return out;
}

module.exports = {
  SESSION_TTL_MS,
  MAX_IMAGE_BYTES,
  createSession,
  getSession,
  setCancelled,
  setUploaded,
  takeImageBuffer,
};