/**
 * Cliente mínimo para chat completions de xAI (Grok).
 */
const DEFAULT_URL = (process.env.IA_GROK_API_URL || 'https://api.x.ai/v1/chat/completions').trim();
const DEFAULT_MODEL = (process.env.IA_GROK_MODEL || 'grok-3').trim();
const DEFAULT_TIMEOUT_MS = Math.min(Math.max(parseInt(process.env.IA_GROK_TIMEOUT_MS, 10) || 120000, 30000), 300000);

async function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** xAI puede devolver `content` como string o como array de partes { type, text }. */
function extractMessageText(content) {
  if (content == null) return '';
  if (typeof content === 'string') return content.trim();
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part.text === 'string') return part.text;
        if (String(part?.type || '') === 'text' && part.text != null) return String(part.text);
        return '';
      })
      .filter(Boolean)
      .join('\n')
      .trim();
  }
  return String(content).trim();
}

function buildUserMessageContent(user, images) {
  const text = String(user || '');
  const list = Array.isArray(images) ? images.filter((img) => img?.base64) : [];
  if (!list.length) return text;
  const parts = [{ type: 'text', text }];
  for (const img of list.slice(0, 3)) {
    const mime = String(img.mime || 'image/jpeg').trim() || 'image/jpeg';
    parts.push({
      type: 'image_url',
      image_url: {
        url: `data:${mime};base64,${String(img.base64).replace(/\s/g, '')}`,
        detail: 'high',
      },
    });
  }
  return parts;
}

async function chatWithGrok({
  apiKey,
  system,
  user,
  images,
  temperature = 0.35,
  maxTokens = 4096,
  model,
  retryOnBusy = 0,
} = {}) {
  const key = String(apiKey || '').trim();
  if (!key) {
    const err = new Error('APIKEY de IA no configurada (TOKENS.APIKEY o IA_APIKEY en servidor)');
    err.statusCode = 503;
    throw err;
  }
  let lastErr;
  const attempts = Math.max(1, 1 + (Number(retryOnBusy) || 0));
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (attempt > 0) {
      await sleep(2500 * attempt);
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), DEFAULT_TIMEOUT_MS);
    try {
      const res = await fetch(DEFAULT_URL, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: model || DEFAULT_MODEL,
        messages: [
          { role: 'system', content: String(system || '') },
          { role: 'user', content: buildUserMessageContent(user, images) },
        ],
        temperature,
        max_tokens: maxTokens,
      }),
    });
    const text = await res.text();
    let data;
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      data = { raw: text };
    }
      if (!res.ok) {
        const detail = data?.error?.message || data?.error || text?.slice(0, 400) || res.statusText;
        const err = new Error(`Grok API: ${detail}`);
        err.statusCode = res.status === 429 ? 429 : res.status >= 500 ? 502 : 400;
        const busy =
          res.status === 429 ||
          /busy|overloaded|rate limit|capacity/i.test(String(detail));
        if (busy && attempt < attempts - 1) {
          lastErr = err;
          clearTimeout(timer);
          continue;
        }
        throw err;
      }
      const content = extractMessageText(data?.choices?.[0]?.message?.content);
      if (!content) {
        const err = new Error('Grok API no devolvió contenido');
        err.statusCode = 502;
        throw err;
      }
      clearTimeout(timer);
      return {
        content,
        model: data?.model || model || DEFAULT_MODEL,
        usage: data?.usage || null,
      };
    } catch (err) {
      clearTimeout(timer);
      if (err.name === 'AbortError') {
        const e = new Error('Tiempo de espera agotado al consultar Grok');
        e.statusCode = 504;
        lastErr = e;
        if (attempt < attempts - 1) continue;
        throw e;
      }
      const raw = String(err?.message || '');
      if (raw === 'fetch failed' || /ECONNREFUSED|ENOTFOUND|ETIMEDOUT|certificate/i.test(raw)) {
        const e = new Error(
          'No se pudo contactar el servicio de IA (Grok). Revise internet, firewall/proxy o la APIKEY en TOKENS.'
        );
        e.statusCode = 502;
        throw e;
      }
      const busy = err.statusCode === 429 || /busy|overloaded|rate limit/i.test(raw);
      lastErr = err;
      if (busy && attempt < attempts - 1) continue;
      throw err;
    }
  }
  throw lastErr || new Error('Grok API no respondió');
}

module.exports = { chatWithGrok, DEFAULT_MODEL, extractMessageText };