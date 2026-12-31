const os = require('os');

const DEFAULT_PORT = Number(process.env.PORT) || 6500;

function isLoopbackHost(hostOrOrigin) {
  const s = String(hostOrOrigin || '').trim();
  if (!s) return false;
  try {
    const withProto = /^https?:\/\//i.test(s) ? s : `http://${s}`;
    const u = new URL(withProto);
    return /^(localhost|127\.0\.0\.1|\[::1\])$/i.test(u.hostname);
  } catch {
    return /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?\/?$/i.test(s);
  }
}

function isLoopbackOrigin(origin) {
  return isLoopbackHost(origin);
}

function isPrivateIpv4(addr) {
  const a = String(addr || '').trim();
  if (a.startsWith('192.168.')) return true;
  if (a.startsWith('10.')) return true;
  const m = /^172\.(\d+)\./.exec(a);
  if (m) {
    const second = parseInt(m[1], 10);
    return second >= 16 && second <= 31;
  }
  return false;
}

function shouldSkipInterfaceName(name) {
  return /virtual|vmware|hyper-v|vethernet|loopback|docker|wsl|npcap|bluetooth|tailscale|zerotier|hamachi|tap-/i.test(
    String(name || '')
  );
}

function listLanIpv4Addresses() {
  const nets = os.networkInterfaces();
  const out = [];
  for (const [name, entries] of Object.entries(nets)) {
    if (shouldSkipInterfaceName(name)) continue;
    for (const net of entries || []) {
      const family = net.family;
      if (family !== 'IPv4' && family !== 4) continue;
      if (net.internal) continue;
      const address = String(net.address || '').trim();
      if (!address) continue;
      out.push({ address, name });
    }
  }
  return out;
}

function pickPreferredLanAddress(candidates) {
  if (!candidates?.length) return null;
  const priv = candidates.filter((c) => isPrivateIpv4(c.address));
  const list = priv.length ? priv : candidates;
  const score = (a) => {
    if (a.address.startsWith('192.168.')) return 0;
    if (a.address.startsWith('10.')) return 1;
    if (isPrivateIpv4(a.address)) return 2;
    return 3;
  };
  list.sort((a, b) => score(a) - score(b) || a.address.localeCompare(b.address));
  return list[0].address;
}

function parsePortFromHost(hostHeader, fallbackPort = DEFAULT_PORT) {
  const host = String(hostHeader || '').trim();
  if (!host) return fallbackPort;
  try {
    const u = new URL(`http://${host.replace(/^\[/, '').replace(/\]$/, '')}`);
    const p = parseInt(u.port, 10);
    return Number.isFinite(p) && p > 0 ? p : fallbackPort;
  } catch {
    const m = /:(\d+)$/.exec(host);
    if (m) {
      const p = parseInt(m[1], 10);
      if (Number.isFinite(p) && p > 0) return p;
    }
    return fallbackPort;
  }
}

/**
 * Origen público para enlaces QR (teléfono debe alcanzar esta URL).
 */
function resolvePublicOrigin(req, clientOrigin = '') {
  const envPublic = String(
    process.env.MOBILE_CAPTURE_PUBLIC_ORIGIN || process.env.PUBLIC_ORIGIN || ''
  ).trim();
  if (envPublic && /^https?:\/\//i.test(envPublic)) {
    return { origin: envPublic.replace(/\/+$/, ''), source: 'env' };
  }

  const fromBody = String(clientOrigin || req.body?.origin || '').trim();
  if (fromBody && /^https?:\/\//i.test(fromBody) && !isLoopbackOrigin(fromBody)) {
    return { origin: fromBody.replace(/\/+$/, ''), source: 'client' };
  }

  const host = req.get('host');
  const proto = req.get('x-forwarded-proto') || req.protocol || 'http';
  const fromHost = host ? `${proto}://${host}`.replace(/\/+$/, '') : '';
  if (fromHost && !isLoopbackOrigin(fromHost)) {
    return { origin: fromHost, source: 'host-header' };
  }

  const port = parsePortFromHost(host, DEFAULT_PORT);
  const lanIp = pickPreferredLanAddress(listLanIpv4Addresses());
  if (lanIp) {
    return { origin: `${proto}://${lanIp}:${port}`, source: 'lan-ip' };
  }

  if (fromBody && /^https?:\/\//i.test(fromBody)) {
    return { origin: fromBody.replace(/\/+$/, ''), source: 'client-loopback' };
  }
  if (fromHost) {
    return { origin: fromHost, source: 'host-loopback' };
  }
  return { origin: `http://localhost:${port}`, source: 'fallback-loopback' };
}

function listSuggestedOrigins(req) {
  const host = req.get('host');
  const proto = req.get('x-forwarded-proto') || req.protocol || 'http';
  const port = parsePortFromHost(host, DEFAULT_PORT);
  const addrs = listLanIpv4Addresses();
  const picked = pickPreferredLanAddress(addrs);
  const origins = addrs.map((a) => `${proto}://${a.address}:${port}`);
  const unique = [...new Set(origins)];
  return {
    port,
    preferred: picked ? `${proto}://${picked}:${port}` : null,
    origins: unique,
  };
}

module.exports = {
  resolvePublicOrigin,
  listSuggestedOrigins,
  isLoopbackOrigin,
  listLanIpv4Addresses,
  pickPreferredLanAddress,
};