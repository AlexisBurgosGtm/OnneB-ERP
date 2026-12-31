'use strict';
// Una sola sesión autenticada. Las pruebas del principal son HTTP SIN token/upgrade.
const WebSocket = require('ws');
const http = require('http');
const https = require('https');
function probeRelay(url, timeout = 5000) {
  return new Promise((resolve) => {
    let u; try { u = new URL(url); u.protocol = u.protocol === 'wss:' ? 'https:' : 'http:'; } catch (_) { return resolve(false); }
    const req = (u.protocol === 'https:' ? https : http).request(u, { method: 'HEAD', timeout }, (res) => { res.resume(); resolve(res.statusCode === 426); });
    req.on('timeout', () => req.destroy()); req.on('error', () => resolve(false)); req.end();
  });
}
class RelayConnection {
  constructor(opts) {
    this.o = opts; this.urls = opts.urls; this.ws = null; this.index = 0;
    this.delay = opts.minMs || 2000; this.stopped = true; this.busy = 0; this.primaryGood = 0;
    this.probe = opts.probe || probeRelay;
  }
  start() { if (!this.stopped) return; this.stopped = false; this.connect(0); }
  send(obj, socket = this.ws) { if (socket && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(obj)); }
  connect(index) {
    if (this.stopped) return;
    this.index = index; this.primaryGood = 0;
    const url = this.urls[index]; this.o.log.info(`[relay] Conectando a ${url}`);
    let socket;
    try { socket = new WebSocket(url, { headers: this.o.headers, handshakeTimeout: this.o.handshakeMs || 10000 }); }
    catch (e) { this.o.log.error('[relay] ' + e.message); this.reconnect((index + 1) % this.urls.length); return; }
    this.ws = socket;
    let alive = true, probeBusy = false;
    socket.on('pong', () => { alive = true; });
    socket.on('open', () => {
      if (this.stopped) return socket.terminate();
      this.delay = this.o.minMs || 2000;
      this.o.onOpen(socket, url);
    });
    socket.on('message', (data) => {
      if (this.stopped || socket !== this.ws) return;
      this.busy++;
      Promise.resolve().then(() => this.o.onMessage(data, socket)).catch((e) => this.o.log.error('[relay] mensaje: ' + e.message)).finally(() => { this.busy--; });
    });
    const hb = setInterval(() => {
      if (socket.readyState !== WebSocket.OPEN) return;
      if (!alive) { this.o.log.warn('[relay] Sin pong; cambiando de servidor'); return socket.terminate(); }
      alive = false; try { socket.ping(); } catch (_) { socket.terminate(); }
    }, this.o.heartbeatMs || 30000);
    const checkPrimary = index > 0 ? setInterval(async () => {
      if (probeBusy || this.stopped || socket !== this.ws || socket.readyState !== WebSocket.OPEN) return;
      probeBusy = true;
      let ok = false; try { ok = await this.probe(this.urls[0]); } catch (_) {}
      probeBusy = false;
      if (this.stopped || socket !== this.ws || socket.readyState !== WebSocket.OPEN) return;
      this.primaryGood = ok ? this.primaryGood + 1 : 0;
      if (this.primaryGood >= 2 && this.busy === 0) {
        this.o.log.info('[relay] Principal disponible; cerrando respaldo antes de regresar');
        socket.returnToPrimary = true;
        socket.close(1000, 'retorno-principal');
        const kill = setTimeout(() => { if (socket.readyState !== WebSocket.CLOSED) socket.terminate(); }, 2000); kill.unref();
      }
    }, this.o.probeMs || 60000) : null;
    socket.on('error', (e) => this.o.log.warn('[relay] ' + e.message));
    socket.on('close', (code) => {
      clearInterval(hb); clearInterval(checkPrimary);
      if (socket !== this.ws) return;
      this.ws = null;
      if (this.o.onClose) this.o.onClose(code);
      if (!this.stopped) this.reconnect(socket.returnToPrimary ? 0 : (index + 1) % this.urls.length);
    });
  }
  reconnect(index) {
    clearTimeout(this.timer);
    const wait = this.delay;
    this.delay = Math.min(this.delay * 2, this.o.maxMs || 30000);
    this.o.log.warn(`[relay] Reintento en ${wait} ms`);
    this.timer = setTimeout(() => this.connect(index), wait);
  }
  stop() { this.stopped = true; clearTimeout(this.timer); if (this.ws) this.ws.terminate(); }
}
module.exports = { RelayConnection, probeRelay };
