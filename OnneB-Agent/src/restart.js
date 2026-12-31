'use strict';
// ---------------------------------------------------------------------------
// Reinicio fiable del servicio del agente tras self-update (v1.2.5+).
//
// Problema anterior: un PowerShell hijo del servicio hacía Restart-Service, pero
// al detenerse el servicio WinSW mata el árbol de procesos (incluido ese hijo),
// así que el servicio quedaba DETENIDO.
//
// Ahora: se crea una tarea programada de un solo uso que corre como SYSTEM
// (Programador de tareas, fuera del árbol del servicio) y se ejecuta YA con
// schtasks /Run. La tarea hace Restart-Service (con reintentos de Start-Service),
// escribe su propio log y se borra sola. El agente sigue vivo hasta que el
// servicio lo detiene. Respaldo: si schtasks falla -> process.exit(1) para que
// WinSW (<onfailure action="restart">) lo relance. Si a los 120 s nadie nos
// detuvo, también process.exit(1).
// ---------------------------------------------------------------------------
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const logger = require('./logger');
const { AGENT_ROOT } = require('./version');

const TASK = 'OnneB-Agent-Restart';

function run(file, args, timeoutMs = 20000) {
  return new Promise((resolve) => {
    execFile(file, args, { windowsHide: true, timeout: timeoutMs }, (err, stdout, stderr) => {
      resolve({ ok: !err, code: err ? (err.code ?? -1) : 0, out: String(stdout || '').trim(), err: String(stderr || (err && err.message) || '').trim() });
    });
  });
}

function hhmm(d) {
  return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
}

function scriptDir() {
  const cands = [path.join(AGENT_ROOT, 'tmp'), path.join(process.env.ProgramData || 'C:\\ProgramData', 'OnneB-Agent')];
  for (const d of cands) {
    if (/\s/.test(d)) continue; // /TR no tolera bien rutas con espacios
    try { fs.mkdirSync(d, { recursive: true }); return d; } catch (_) {}
  }
  return null;
}

function buildPs1(svc, logFile) {
  const q = (s) => `'${String(s).replace(/'/g, "''")}'`;
  return [
    `$ErrorActionPreference = 'Continue'`,
    `$svc = ${q(svc)}; $log = ${q(logFile)}; $task = ${q(TASK)}`,
    `function L($m) { try { Add-Content -Path $log -Value ("{0:yyyy-MM-dd HH:mm:ss} [restart-task] {1}" -f (Get-Date), $m) } catch {} }`,
    `L "tarea iniciada como $([Environment]::UserName); esperando 5 s"`,
    `Start-Sleep -Seconds 5`,
    `try { Restart-Service -Name $svc -Force -ErrorAction Stop; L 'Restart-Service OK' } catch { L ("Restart-Service fallo: " + $_.Exception.Message) }`,
    `for ($i = 0; $i -lt 12; $i++) {`,
    `  $s = (Get-Service -Name $svc -ErrorAction SilentlyContinue).Status`,
    `  if ($s -eq 'Running') { break }`,
    `  if ($s -eq 'Stopped') { try { Start-Service -Name $svc -ErrorAction Stop; L 'Start-Service OK' } catch { L ("Start-Service fallo: " + $_.Exception.Message) } }`,
    `  Start-Sleep -Seconds 5`,
    `}`,
    `L ("estado final: " + (Get-Service -Name $svc -ErrorAction SilentlyContinue).Status)`,
    `schtasks.exe /Delete /F /TN $task | Out-Null`,
    `L 'tarea eliminada'`,
    '',
  ].join('\r\n');
}

async function restartSelf(logDir) {
  const svc = process.env.AGENT_SERVICE_NAME || 'OnneB-Update-Agent';
  const fallback = (why) => {
    logger.error(`[restart] ${why} -> respaldo: process.exit(1) para que WinSW (onfailure) relance.`);
    setTimeout(() => process.exit(1), 1500);
  };
  try {
    if (process.platform !== 'win32') return fallback('no es Windows');
    if (!/^[A-Za-z0-9_.\-]{1,80}$/.test(svc)) return fallback(`nombre de servicio inválido: ${svc}`);
    const dir = scriptDir();
    if (!dir) return fallback('sin carpeta válida para el script de reinicio');
    const ps1 = path.join(dir, 'restart-agent.ps1');
    const logFile = path.join(logDir || path.join(AGENT_ROOT, 'logs'), 'restart-task.log');
    fs.writeFileSync(ps1, buildPs1(svc, logFile));
    logger.info(`[restart] 1/3 script escrito: ${ps1} (log de la tarea: ${logFile})`);

    const st = hhmm(new Date(Date.now() + 60000));
    const tr = `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File ${ps1}`;
    const c = await run('schtasks.exe', ['/Create', '/F', '/RU', 'SYSTEM', '/RL', 'HIGHEST', '/SC', 'ONCE', '/ST', st, '/TN', TASK, '/TR', tr]);
    logger.info(`[restart] 2/3 schtasks /Create (ST ${st}) code=${c.code} ${c.out} ${c.err}`.trim());
    if (!c.ok) return fallback('schtasks /Create falló');

    const r = await run('schtasks.exe', ['/Run', '/TN', TASK]);
    logger.info(`[restart] 3/3 schtasks /Run code=${r.code} ${r.out} ${r.err}`.trim());
    if (!r.ok) return fallback('schtasks /Run falló');

    logger.warn(`[restart] Tarea '${TASK}' lanzada como SYSTEM; el servicio '${svc}' se reiniciará en ~5 s. Esperando a ser detenido...`);
    setTimeout(() => fallback('pasaron 120 s y el servicio no nos detuvo'), 120000).unref();
  } catch (e) {
    fallback('excepción: ' + e.message);
  }
}

module.exports = { restartSelf, buildPs1, TASK };
