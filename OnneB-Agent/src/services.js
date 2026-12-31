'use strict';
// ---------------------------------------------------------------------------
// Servicios de Windows: ERP + SQL Server (v1.3.0).
// - Detecta SQL Server (MSSQLSERVER / MSSQL$INSTANCIA, y SQLSERVERAGENT /
//   SQLAgent$INSTANCIA informativo) o usa SQL_SERVICES del .env.
// - Detalle de estado, tipo de inicio, PID y tiempo en línea.
// - sql-start / sql-restart con validación estricta de nombres.
// - Chequeo HTTP del ERP (ERP_HEALTH_URL, por defecto http://localhost:6500).
// ---------------------------------------------------------------------------
const { psJson, q } = require('./ps');
const logger = require('./logger');

const RX_SQL_ENGINE = /^(MSSQLSERVER|MSSQL\$[A-Za-z0-9_]{1,32})$/i;
const RX_SQL_AGENT = /^(SQLSERVERAGENT|SQLAgent\$[A-Za-z0-9_]{1,32})$/i;
const RX_SVC_NAME = /^[A-Za-z0-9_$.\-]{1,64}$/;

function sqlServicesFromEnv() {
  const raw = String(process.env.SQL_SERVICES || '').trim();
  if (!raw) return null;
  return raw.split(',').map((s) => s.trim()).filter((s) => RX_SVC_NAME.test(s));
}

// Devuelve detalle de servicios: los nombres exactos `names` + (si autoSql) los SQL detectados.
// [{ name, displayName, state, startMode, pid, uptimeSec, kind }]
async function getServices({ names = [], autoSql = true } = {}) {
  const exact = names.filter((n) => RX_SVC_NAME.test(n));
  const envSql = sqlServicesFromEnv();
  const extra = envSql || [];
  const all = [...new Set([...exact, ...extra])];
  const filt = [];
  for (const n of all) filt.push(`Name='${n.replace(/'/g, '')}'`);
  if (autoSql && !envSql) filt.push(`Name LIKE 'MSSQL%'`, `Name LIKE 'SQLAgent%'`, `Name='SQLSERVERAGENT'`);
  if (!filt.length) return { ok: true, services: [] };
  const script =
    `$f = ${q(filt.join(' OR '))}; ` +
    `$out = @(Get-CimInstance Win32_Service -Filter $f | ForEach-Object { ` +
    `$up = $null; if ($_.ProcessId -gt 0) { try { $p = Get-Process -Id $_.ProcessId -ErrorAction Stop; $up = [int]((Get-Date) - $p.StartTime).TotalSeconds } catch {} }; ` +
    `[pscustomobject]@{ name=$_.Name; displayName=$_.DisplayName; state=[string]$_.State; startMode=[string]$_.StartMode; pid=[int]$_.ProcessId; uptimeSec=$up } }); ` +
    `@{ services=$out } | ConvertTo-Json -Depth 4 -Compress`;
  const r = await psJson(script, 30000);
  if (!r.ok) return { ok: false, error: r.error, services: [] };
  let svcs = (r.data && r.data.services) || [];
  if (!Array.isArray(svcs)) svcs = [svcs];
  svcs = svcs.filter((s) => {
    if (all.some((n) => n.toLowerCase() === String(s.name).toLowerCase())) return true;
    return RX_SQL_ENGINE.test(s.name) || RX_SQL_AGENT.test(s.name);
  });
  for (const s of svcs) {
    s.kind = RX_SQL_AGENT.test(s.name) ? 'sql-agent'
      : (RX_SQL_ENGINE.test(s.name) || (envSql && envSql.some((n) => n.toLowerCase() === s.name.toLowerCase()))) ? 'sql'
        : 'otro';
  }
  return { ok: true, services: svcs };
}

async function getSqlServices() {
  const r = await getServices({ autoSql: true });
  return { ok: r.ok, error: r.error, services: r.services.filter((s) => s.kind === 'sql' || s.kind === 'sql-agent') };
}

function checkHttp(url, timeoutMs = 5000) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    let mod;
    try { mod = url.startsWith('https') ? require('https') : require('http'); } catch (e) { return resolve({ ok: false, error: e.message }); }
    try {
      const req = mod.get(url, { timeout: timeoutMs }, (res) => {
        res.resume();
        resolve({ ok: res.statusCode < 500, code: res.statusCode, ms: Date.now() - t0 });
      });
      req.on('timeout', () => { req.destroy(); resolve({ ok: false, error: 'timeout', ms: Date.now() - t0 }); });
      req.on('error', (e) => resolve({ ok: false, error: e.code || e.message, ms: Date.now() - t0 }));
    } catch (e) { resolve({ ok: false, error: e.message }); }
  });
}

function healthUrl() { return process.env.ERP_HEALTH_URL || 'http://localhost:6500'; }

// Elige servicios SQL objetivo: el indicado (validado) o los motores detectados.
async function sqlTargets(servicio) {
  if (servicio) {
    if (!RX_SVC_NAME.test(servicio)) throw new Error(`nombre de servicio inválido: ${servicio}`);
    const envSql = sqlServicesFromEnv() || [];
    if (!RX_SQL_ENGINE.test(servicio) && !RX_SQL_AGENT.test(servicio) && !envSql.some((n) => n.toLowerCase() === servicio.toLowerCase())) {
      throw new Error(`'${servicio}' no parece un servicio de SQL Server (use MSSQLSERVER, MSSQL$INSTANCIA, SQLSERVERAGENT, SQLAgent$INSTANCIA o defínalo en SQL_SERVICES)`);
    }
    return [servicio];
  }
  const r = await getSqlServices();
  if (!r.ok) throw new Error('no se pudieron listar los servicios SQL: ' + r.error);
  const eng = r.services.filter((s) => s.kind === 'sql').map((s) => s.name);
  if (!eng.length) throw new Error('no se encontró ningún servicio de SQL Server en esta PC');
  return eng;
}

// op: 'start' | 'restart'
async function sqlControl(op, { servicio, force } = {}) {
  const targets = await sqlTargets(servicio);
  const results = [];
  for (const name of targets) {
    logger.info(`[sql] ${op} de '${name}' (force=${!!force})`);
    const script =
      `$n = ${q(name)}; $force = ${force ? '$true' : '$false'}; $op = ${q(op)}; $msg = @(); ` +
      `$w = Get-CimInstance Win32_Service -Filter ("Name='" + $n + "'"); ` +
      `if (-not $w) { @{ name=$n; ok=$false; error='servicio no encontrado' } | ConvertTo-Json -Compress; return } ` +
      `$antes = [string]$w.State; $modo = [string]$w.StartMode; ` +
      `if ($modo -eq 'Disabled') { if (-not $force) { @{ name=$n; ok=$false; disabled=$true; antes=$antes; startMode=$modo; error='el servicio está DESHABILITADO; no se cambió (use force para habilitarlo en Manual y arrancarlo)' } | ConvertTo-Json -Compress; return } ` +
      `Set-Service -Name $n -StartupType Manual; $msg += 'tipo de inicio cambiado de Disabled a Manual (force)' } ` +
      `$deps = @(); ` +
      `try { ` +
      `if ($op -eq 'restart') { $deps = @(Get-Service -Name $n -DependentServices | Where-Object { $_.Status -eq 'Running' } | ForEach-Object { $_.Name }); Restart-Service -Name $n -Force -ErrorAction Stop } ` +
      `else { if ($antes -ne 'Running') { Start-Service -Name $n -ErrorAction Stop } else { $msg += 'ya estaba en ejecución' } } ` +
      `} catch { $msg += ('error: ' + $_.Exception.Message) } ` +
      `$t0 = Get-Date; while (((Get-Date) - $t0).TotalSeconds -lt 60) { if ((Get-Service -Name $n).Status -eq 'Running') { break }; Start-Sleep -Seconds 2 } ` +
      `foreach ($d in $deps) { try { if ((Get-Service -Name $d).Status -ne 'Running') { Start-Service -Name $d -ErrorAction Stop; $msg += ('dependiente reiniciado: ' + $d) } } catch { $msg += ('no se pudo iniciar dependiente ' + $d + ': ' + $_.Exception.Message) } } ` +
      `$w2 = Get-CimInstance Win32_Service -Filter ("Name='" + $n + "'"); ` +
      `@{ name=$n; ok=([string]$w2.State -eq 'Running'); antes=$antes; despues=[string]$w2.State; startMode=[string]$w2.StartMode; pid=[int]$w2.ProcessId; ` +
      `segundos=[int]((Get-Date) - $t0).TotalSeconds; notas=$msg } | ConvertTo-Json -Compress`;
    const r = await psJson(script, 120000);
    results.push(r.ok ? r.data : { name, ok: false, error: r.error });
  }
  return { sql: true, op, ok: results.every((x) => x.ok), servicios: results };
}

module.exports = { getServices, getSqlServices, checkHttp, healthUrl, sqlControl, RX_SQL_ENGINE, RX_SQL_AGENT, RX_SVC_NAME };
