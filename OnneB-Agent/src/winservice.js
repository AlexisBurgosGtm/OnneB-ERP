'use strict';
// ---------------------------------------------------------------------------
// Helpers para controlar el servicio de Windows vía PowerShell.
// El nombre del servicio viene de config (NO hardcodeado).
// ---------------------------------------------------------------------------
const { spawn } = require('child_process');
const logger = require('./logger');

// Ejecuta un script de PowerShell y resuelve con { code, stdout, stderr }.
function runPowerShell(script) {
  return new Promise((resolve) => {
    const ps = spawn('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script,
    ]);
    let stdout = '';
    let stderr = '';
    ps.stdout.on('data', (d) => (stdout += d.toString()));
    ps.stderr.on('data', (d) => (stderr += d.toString()));
    ps.on('error', (e) => resolve({ code: -1, stdout, stderr: String(e.message) }));
    ps.on('close', (code) => resolve({ code, stdout: stdout.trim(), stderr: stderr.trim() }));
  });
}

async function stopService(name) {
  logger.info(`Deteniendo servicio '${name}'...`);
  const r = await runPowerShell(
    `Stop-Service -Name '${name}' -Force -ErrorAction Stop; ` +
    `(Get-Service -Name '${name}').Status`
  );
  if (r.code !== 0) throw new Error(`No se pudo detener el servicio: ${r.stderr || r.stdout}`);
  logger.info(`Servicio detenido (estado: ${r.stdout}).`);
  return r;
}

async function startService(name) {
  logger.info(`Iniciando servicio '${name}'...`);
  const r = await runPowerShell(
    `Start-Service -Name '${name}' -ErrorAction Stop; ` +
    `(Get-Service -Name '${name}').Status`
  );
  if (r.code !== 0) throw new Error(`No se pudo iniciar el servicio: ${r.stderr || r.stdout}`);
  logger.info(`Servicio iniciado (estado: ${r.stdout}).`);
  return r;
}

// Devuelve el estado textual del servicio: Running, Stopped, etc. o 'NotFound'.
async function getStatus(name) {
  const r = await runPowerShell(
    `try { (Get-Service -Name '${name}' -ErrorAction Stop).Status } catch { 'NotFound' }`
  );
  return r.stdout || 'Unknown';
}

async function restartService(name) {
  logger.info(`Reiniciando servicio '${name}'...`);
  const r = await runPowerShell(
    `Restart-Service -Name '${name}' -Force -ErrorAction Stop; ` +
    `Start-Sleep -Seconds 2; (Get-Service -Name '${name}').Status`
  );
  if (r.code !== 0) throw new Error(`No se pudo reiniciar el servicio: ${r.stderr || r.stdout}`);
  logger.info(`Servicio reiniciado (estado: ${r.stdout}).`);
  return r;
}

async function isRunning(name) {
  const s = await getStatus(name);
  return s.toLowerCase() === 'running';
}

// Detalle del servicio: estado, tipo de inicio, PID y tiempo en línea.
async function getDetails(name) {
  const script =
    `$ErrorActionPreference='Stop'; try { ` +
    `$s = Get-CimInstance Win32_Service -Filter "Name='${name}'"; ` +
    `if (-not $s) { '{"found":false}' } else { ` +
    `$up = $null; if ($s.ProcessId -gt 0) { try { $p = Get-Process -Id $s.ProcessId; $up = [int]((Get-Date) - $p.StartTime).TotalSeconds } catch {} }; ` +
    `@{found=$true; state=$s.State; startMode=$s.StartMode; pid=$s.ProcessId; uptimeSec=$up} | ConvertTo-Json -Compress } ` +
    `} catch { @{found=$false; error=$_.Exception.Message} | ConvertTo-Json -Compress }`;
  const r = await runPowerShell(script);
  try { return JSON.parse(r.stdout); } catch { return { found: false, error: r.stderr || r.stdout || 'sin salida' }; }
}

async function setStartMode(name, mode) {
  // mode: Automatic | Manual | Disabled (PowerShell StartupType)
  const allowed = { Automatic: 'Automatic', Manual: 'Manual', Disabled: 'Disabled', AutomaticDelayedStart: 'Automatic' };
  const m = allowed[mode] || mode;
  if (!['Automatic', 'Manual', 'Disabled'].includes(m)) throw new Error('startMode inválido: ' + mode);
  logger.info(`Cambiando inicio de '${name}' a ${m}...`);
  const r = await runPowerShell(
    `Set-Service -Name '${name}' -StartupType ${m} -ErrorAction Stop; ` +
    `(Get-CimInstance Win32_Service -Filter "Name='${name}'").StartMode`
  );
  if (r.code !== 0) throw new Error(`No se pudo cambiar el inicio del servicio: ${r.stderr || r.stdout}`);
  logger.info(`Inicio de '${name}' = ${r.stdout || m}.`);
  return r;
}

module.exports = { runPowerShell, stopService, startService, restartService, getStatus, isRunning, getDetails, setStartMode };
