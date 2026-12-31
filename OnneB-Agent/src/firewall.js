'use strict';
// ---------------------------------------------------------------------------
// Reglas de Firewall de Windows (entrada) vía PowerShell / NetSecurity.
// Entradas validadas estrictamente: nada del usuario llega sin filtrar a PS.
//   op 'add'    -> crea/reemplaza regla (idempotente por DisplayName)
//   op 'remove' -> elimina la regla por DisplayName
//   op 'list'   -> reglas OnneB* y/o las que abren el puerto indicado
// ---------------------------------------------------------------------------
const { runPowerShell } = require('./winservice');
const logger = require('./logger');

function validar(p) {
  const op = String(p.op || p.fwAction || 'add').toLowerCase();
  if (!['add', 'remove', 'list'].includes(op)) throw new Error(`op inválida: ${op}`);
  let port = null;
  if (p.port !== undefined && p.port !== null && p.port !== '') {
    port = Number(p.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`puerto inválido: ${p.port}`);
  }
  if (op !== 'list' && port === null && !p.name) throw new Error('falta el puerto');
  const protocol = String(p.protocol || 'TCP').toUpperCase();
  if (!['TCP', 'UDP'].includes(protocol)) throw new Error(`protocolo inválido: ${p.protocol}`);
  let remote = String(p.remote || '10.147.17.0/24').trim();
  let remotes;
  if (/^any$/i.test(remote)) remotes = ['Any'];
  else {
    remotes = remote.split(',').map((s) => s.trim()).filter(Boolean);
    if (!remotes.length || remotes.length > 20) throw new Error('remote inválido');
    for (const r of remotes) {
      if (!/^[0-9A-Fa-f:.\/\-]{1,64}$/.test(r) || !/[0-9]/.test(r)) throw new Error(`remote inválido: ${r}`);
    }
  }
  // Nombre por defecto: <SERVICE_NAME>-<puerto> (con SERVICE_NAME=OnneB-ERP queda igual que antes: OnneB-ERP-6500).
  const svcBase = /^[A-Za-z0-9_.\-]{1,50}$/.test(String(process.env.SERVICE_NAME || '')) ? process.env.SERVICE_NAME : 'OnneB-ERP';
  const name = String(p.name || (port ? `${svcBase}-${port}` : '')).trim();
  if (name && !/^[A-Za-z0-9 _.\-]{1,64}$/.test(name)) throw new Error(`nombre inválido: ${name}`);
  return { op, port, protocol, remotes, name };
}

const PS_SELECT =
  `function Fmt($rules) { @($rules | ForEach-Object { ` +
  `$pf = $_ | Get-NetFirewallPortFilter; $af = $_ | Get-NetFirewallAddressFilter; ` +
  `[pscustomobject]@{ name=$_.DisplayName; enabled=[string]$_.Enabled; direction=[string]$_.Direction; ` +
  `action=[string]$_.Action; profile=[string]$_.Profile; protocol=[string]$pf.Protocol; ` +
  `localPort=(@($pf.LocalPort) -join ','); remote=(@($af.RemoteAddress) -join ',') } }) }; `;

async function firewall(params) {
  const v = validar(params || {});
  const q = (s) => `'${String(s).replace(/'/g, "''")}'`; // ya validado; doble seguro
  const remArr = '@(' + v.remotes.map(q).join(',') + ')';
  let body;
  if (v.op === 'add') {
    body =
      `$old = Get-NetFirewallRule -DisplayName ${q(v.name)} -ErrorAction SilentlyContinue; ` +
      `$replaced = [bool]$old; if ($old) { $old | Remove-NetFirewallRule -ErrorAction Stop }; ` +
      `New-NetFirewallRule -DisplayName ${q(v.name)} -Description 'OnneB agent' -Direction Inbound -Action Allow ` +
      `-Protocol ${v.protocol} -LocalPort ${v.port} -RemoteAddress ${remArr} -Profile Any -Enabled True -ErrorAction Stop | Out-Null; ` +
      `$r = Get-NetFirewallRule -DisplayName ${q(v.name)} -ErrorAction Stop; ` +
      `@{ ok=$true; op='add'; replaced=$replaced; rules=(Fmt $r) } | ConvertTo-Json -Depth 4 -Compress`;
  } else if (v.op === 'remove') {
    body =
      `$old = Get-NetFirewallRule -DisplayName ${q(v.name)} -ErrorAction SilentlyContinue; ` +
      `$n = @($old).Count; if ($old) { $old | Remove-NetFirewallRule -ErrorAction Stop }; ` +
      `@{ ok=$true; op='remove'; removed=$n; name=${q(v.name)} } | ConvertTo-Json -Compress`;
  } else {
    body =
      `$r = @(Get-NetFirewallRule -DisplayName 'OnneB*' -ErrorAction SilentlyContinue); ` +
      (v.port ? `$r += @(Get-NetFirewallPortFilter -Protocol ${v.protocol} -ErrorAction SilentlyContinue | Where-Object { @($_.LocalPort) -contains '${v.port}' } | Get-NetFirewallRule -ErrorAction SilentlyContinue | Where-Object { $_.Direction -eq 'Inbound' }); ` : '') +
      `$r = @($r | Sort-Object Name -Unique); ` +
      `@{ ok=$true; op='list'; rules=(Fmt $r) } | ConvertTo-Json -Depth 4 -Compress`;
  }
  const script = `$ErrorActionPreference='Stop'; ${PS_SELECT} try { ${body} } catch { @{ ok=$false; error=$_.Exception.Message } | ConvertTo-Json -Compress }`;
  logger.info(`[firewall] op=${v.op} name=${v.name} port=${v.port} proto=${v.protocol} remote=${v.remotes.join(',')}`);
  const r = await runPowerShell(script);
  let out;
  try { out = JSON.parse(r.stdout.split(/\r?\n/).filter(Boolean).pop()); }
  catch { out = { ok: false, error: r.stderr || r.stdout || `powershell code ${r.code}` }; }
  if (out.rules && !Array.isArray(out.rules)) out.rules = [out.rules];
  return Object.assign({ firewall: true }, out);
}

module.exports = { firewall, validar };
