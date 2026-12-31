'use strict';
// ---------------------------------------------------------------------------
// Verificación de firmas de comandos. Usa SOLO el módulo 'crypto' nativo.
//
// Cada comando que llega del servidor debe venir con:
//   { payload: {...}, signature: "<base64>", ts: <epoch_ms> }
// La firma se calcula sobre el JSON canónico de `payload` (que incluye `ts`
// y un `nonce`). El agente verifica:
//   1) firma válida (ed25519 con clave pública, o HMAC-SHA256 con secreto)
//   2) que el comando no sea viejo (anti-replay por ventana de tiempo)
// ---------------------------------------------------------------------------
const crypto = require('crypto');
const fs = require('fs');

// Serialización determinista: ordena llaves para que firma y verificación
// produzcan exactamente los mismos bytes.
function canonical(obj) {
  if (obj === null || typeof obj !== 'object') return JSON.stringify(obj);
  if (Array.isArray(obj)) return '[' + obj.map(canonical).join(',') + ']';
  const keys = Object.keys(obj).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonical(obj[k])).join(',') + '}';
}

function buildVerifier(config) {
  const scheme = config.signatureScheme;

  if (scheme === 'ed25519') {
    const pem = fs.readFileSync(config.publicKeyPath, 'utf8');
    const publicKey = crypto.createPublicKey(pem);
    return {
      scheme,
      verify(payload, signatureB64) {
        const data = Buffer.from(canonical(payload), 'utf8');
        const sig = Buffer.from(signatureB64, 'base64');
        // Para ed25519 el algoritmo se pasa como null.
        return crypto.verify(null, data, publicKey, sig);
      },
    };
  }

  if (scheme === 'hmac') {
    const secret = config.hmacSecret;
    return {
      scheme,
      verify(payload, signatureB64) {
        const data = canonical(payload);
        const expected = crypto.createHmac('sha256', secret).update(data).digest();
        const got = Buffer.from(signatureB64, 'base64');
        if (expected.length !== got.length) return false;
        return crypto.timingSafeEqual(expected, got);
      },
    };
  }

  throw new Error(`SIGNATURE_SCHEME desconocido: ${scheme}`);
}

// Devuelve { ok: true } o { ok: false, reason: '...' }
function verifyCommand(verifier, message, maxAgeSeconds) {
  if (!message || typeof message !== 'object') return { ok: false, reason: 'mensaje inválido' };
  const { payload, signature } = message;
  if (!payload || !signature) return { ok: false, reason: 'falta payload o signature' };

  let valid = false;
  try {
    valid = verifier.verify(payload, signature);
  } catch (e) {
    return { ok: false, reason: 'error verificando firma: ' + e.message };
  }
  if (!valid) return { ok: false, reason: 'firma inválida' };

  // Anti-replay: el payload debe traer ts (epoch ms) reciente.
  const ts = Number(payload.ts);
  if (!Number.isFinite(ts)) return { ok: false, reason: 'payload sin ts' };
  const ageSec = Math.abs(Date.now() - ts) / 1000;
  if (ageSec > maxAgeSeconds) return { ok: false, reason: `comando expirado (${ageSec.toFixed(0)}s)` };

  return { ok: true };
}

module.exports = { canonical, buildVerifier, verifyCommand };
