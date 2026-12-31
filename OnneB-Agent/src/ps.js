'use strict';
// ---------------------------------------------------------------------------
// Ejecutor de PowerShell robusto para diagnósticos (v1.3.0):
// - -EncodedCommand (UTF-16LE base64): sin problemas de comillas.
// - Salida UTF-8 (acentos correctos en mensajes de Windows en español).
// - Timeout duro: si PowerShell se cuelga, se mata y se devuelve error.
// - Nunca lanza excepción: siempre resuelve { ok, data|error }.
// ---------------------------------------------------------------------------
const { execFile } = require('child_process');

// PIDs de los PowerShell que el agente tiene corriendo (para excluirlos de "más CPU/RAM").
const activos = new Set();
function activePids() { return [...activos]; }

const PRE = "$ProgressPreference='SilentlyContinue'; $ErrorActionPreference='Stop'; " +
  "[Console]::OutputEncoding=[Text.Encoding]::UTF8; ";

function runPs(script, timeoutMs = 30000) {
  return new Promise((resolve) => {
    let enc;
    try { enc = Buffer.from(PRE + script, 'utf16le').toString('base64'); }
    catch (e) { return resolve({ ok: false, code: -1, stdout: '', stderr: e.message }); }
    try {
      let child = null;
      child = execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', enc],
        { windowsHide: true, timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8' },
        (err, stdout, stderr) => {
          if (child && child.pid) activos.delete(child.pid);
          const timedOut = !!(err && err.killed);
          resolve({
            ok: !err, code: err ? (err.code ?? -1) : 0, timedOut,
            stdout: String(stdout || '').trim(), stderr: String(stderr || (err && err.message) || '').trim(),
          });
        });
      if (child && child.pid) activos.add(child.pid);
    } catch (e) {
      resolve({ ok: false, code: -1, stdout: '', stderr: e.message });
    }
  });
}

// Ejecuta un script que imprime JSON (última línea no vacía) y lo parsea.
async function psJson(script, timeoutMs = 30000) {
  const r = await runPs(script, timeoutMs);
  if (r.timedOut) return { ok: false, error: `PowerShell no respondió en ${Math.round(timeoutMs / 1000)} s` };
  const lines = r.stdout.split(/\r?\n/).filter((l) => l.trim());
  // Buscar desde el final la primera línea que parezca JSON.
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i].trim();
    if (l.startsWith('{') || l.startsWith('[')) {
      try { return { ok: true, data: JSON.parse(l) }; } catch (_) { /* sigue */ }
    }
  }
  return { ok: false, error: (r.stderr || r.stdout || `código ${r.code}`).slice(0, 500) };
}

// Comilla simple segura para PowerShell (los valores ya vienen validados).
function q(s) { return `'${String(s).replace(/'/g, "''")}'`; }

module.exports = { runPs, psJson, q, activePids };
