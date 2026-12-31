'use strict';
// ---------------------------------------------------------------------------
// Descarga de archivos por HTTP/HTTPS con verificación de SHA-256.
// Solo usa módulos NATIVOS de Node (http, https, crypto, fs). Pensado para
// bajar zips grandes (200-500 MB) de build o del propio agente, en vez de
// mandarlos en base64 por el socket WebSocket.
//
// - Sigue redirecciones (301/302/307/308).
// - Calcula el sha256 mientras escribe a disco (stream, sin cargar todo en RAM).
// - Si el hash no coincide, borra el archivo y lanza error (no se aplica nada).
// - Reporta progreso al log cada ~10%.
// ---------------------------------------------------------------------------
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const http = require('http');
const https = require('https');
const { URL } = require('url');
const logger = require('./logger');

// Descarga `url` a `destPath`. Opciones:
//   expectedSha256 : hash hex esperado; si no coincide, aborta.
//   maxRedirects   : saltos de redirección permitidos (def. 5).
// Devuelve { path, sha256, bytes }.
function downloadFile(url, destPath, options = {}) {
  const expected = (options.expectedSha256 || '').toLowerCase();
  const maxRedirects = options.maxRedirects == null ? 5 : options.maxRedirects;

  return new Promise((resolve, reject) => {
    fs.mkdirSync(path.dirname(destPath), { recursive: true });

    function doRequest(currentUrl, redirectsLeft) {
      let u;
      try { u = new URL(currentUrl); } catch (e) {
        return reject(new Error(`URL inválida: ${currentUrl}`));
      }
      const lib = u.protocol === 'https:' ? https : http;
      const req = lib.get(u, (res) => {
        // Redirecciones.
        if ([301, 302, 303, 307, 308].includes(res.statusCode)) {
          res.resume(); // descartar cuerpo
          if (redirectsLeft <= 0) return reject(new Error('Demasiadas redirecciones.'));
          const next = new URL(res.headers.location, u).toString();
          logger.info(`Descarga redirigida a: ${next}`);
          return doRequest(next, redirectsLeft - 1);
        }
        if (res.statusCode !== 200) {
          res.resume();
          return reject(new Error(`HTTP ${res.statusCode} al descargar ${currentUrl}`));
        }

        const total = parseInt(res.headers['content-length'] || '0', 10);
        const hash = crypto.createHash('sha256');
        const out = fs.createWriteStream(destPath);
        let received = 0;
        let nextMark = 10;

        res.on('data', (chunk) => {
          received += chunk.length;
          hash.update(chunk);
          if (total > 0) {
            const pct = Math.floor((received / total) * 100);
            if (pct >= nextMark) {
              logger.info(`Descargando... ${pct}% (${received}/${total} bytes)`);
              nextMark = Math.min(100, Math.floor(pct / 10) * 10 + 10);
            }
          }
        });

        res.on('error', (e) => {
          out.destroy();
          reject(new Error('Error de red durante la descarga: ' + e.message));
        });

        res.pipe(out);

        out.on('error', (e) => reject(new Error('Error escribiendo el archivo: ' + e.message)));
        out.on('finish', () => {
          const digest = hash.digest('hex');
          logger.info(`Descarga completa: ${received} bytes. sha256=${digest}`);
          if (expected && digest !== expected) {
            // Hash inválido: NO dejamos el archivo para no aplicar basura.
            try { fs.unlinkSync(destPath); } catch (_) {}
            return reject(new Error(
              `sha256 no coincide. Esperado ${expected}, obtenido ${digest}. Descarga descartada.`
            ));
          }
          resolve({ path: destPath, sha256: digest, bytes: received });
        });
      });

      req.on('error', (e) => reject(new Error('No se pudo conectar para descargar: ' + e.message)));
      // Timeout de inactividad (no de duración total): 60s sin datos.
      req.setTimeout(60000, () => {
        req.destroy(new Error('Timeout de descarga (60s sin datos).'));
      });
    }

    doRequest(url, maxRedirects);
  });
}

// sha256 de un archivo local (hex). Útil del lado servidor para comparar.
function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const s = fs.createReadStream(filePath);
    s.on('error', reject);
    s.on('data', (d) => hash.update(d));
    s.on('end', () => resolve(hash.digest('hex')));
  });
}

module.exports = { downloadFile, sha256File };
