'use strict';
// ---------------------------------------------------------------------------
// v1.5.0 — SQL Server vía PowerShell + System.Data.SqlClient (sin dependencias).
// Credenciales (nunca se devuelven ni se registran):
//   1) .env del agente: SQL_SERVER, SQL_USER, SQL_PASSWORD, SQL_DATABASE (opcionales)
//   2) .env del ERP (ERP_INSTALL_PATH\.env), solo lectura: claves tipo DB_HOST/DB_USER/DB_PASSWORD...
//   3) Autenticación de Windows (cuenta del servicio del agente).
// El texto de la consulta y la cadena de conexión viajan por variables de entorno
// del proceso hijo (no en la línea de comandos).
// ---------------------------------------------------------------------------
const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');

let cache = null; // { cs, origen, servidor }

function leerEnvErp() {
  const ip = process.env.ERP_INSTALL_PATH || '';
  const f = path.join(ip, '.env');
  const out = {};
  try {
    for (const l of fs.readFileSync(f, 'utf8').split(/\r?\n/)) {
      const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_.]*)\s*=\s*(.*)\s*$/.exec(l);
      if (m) out[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
    }
  } catch (_) { return null; }
  return out;
}

function buscar(env, rx) { const k = Object.keys(env).find((x) => rx.test(x)); return k ? { k, v: env[k] } : null; }

async function instanciaDetectada() {
  try {
    const { getSqlServices } = require('./services');
    const r = await getSqlServices();
    const lista = (r && r.services) || [];
    const m = lista.find((s) => /^MSSQL\$/i.test(s.name)) || lista.find((s) => /^MSSQLSERVER$/i.test(s.name));
    if (m && /^MSSQL\$/i.test(m.name)) return '.\\' + m.name.slice(6);
    if (m) return '.';
  } catch (_) {}
  return '.\\SQLEXPRESS';
}

const esc = (v) => String(v).replace(/;/g, '');

// Variantes de una instancia local: '.\\INST' -> memoria compartida, named pipe, TCP local.
function variantes(srv) {
  const m = /^(\.|\(local\)|localhost|127\.0\.0\.1)(?:\\(.+))?$/i.exec(srv);
  if (!m) return [srv];
  const inst = m[2];
  return inst ? [srv, `lpc:.\\${inst}`, `np:\\\\.\\pipe\\MSSQL$${inst}\\sql\\query`, `tcp:127.0.0.1\\${inst}`]
    : [srv, 'lpc:.', 'np:\\\\.\\pipe\\sql\\query', 'tcp:127.0.0.1,1433'];
}

async function candidatos() {
  const c = [];
  const def = await instanciaDetectada();
  if (process.env.SQL_USER) {
    c.push({ origen: 'agente-.env (SQL_USER)', servidor: process.env.SQL_SERVER || def,
      cs: `Server=${esc(process.env.SQL_SERVER || def)};User ID=${esc(process.env.SQL_USER)};Password=${esc(process.env.SQL_PASSWORD || '')};` });
  }
  const e = leerEnvErp();
  if (e) {
    const u = buscar(e, /^(DB_?USER(NAME)?|SQL_?USER(NAME)?|DATABASE_?USER(NAME)?|MSSQL_?USER)$/i);
    const p = buscar(e, /^(DB_?PASS(WORD)?|SQL_?PASS(WORD)?|DATABASE_?PASS(WORD)?|MSSQL_?PASS(WORD)?)$/i);
    const h = buscar(e, /^(DB_?HOST|DB_?SERVER|SQL_?SERVER|SQL_?HOST|DATABASE_?HOST|MSSQL_?HOST|MSSQL_?SERVER)$/i);
    const inst = buscar(e, /^(DB_?INSTANCE|SQL_?INSTANCE|MSSQL_?INSTANCE)$/i);
    const port = buscar(e, /^(DB_?PORT|SQL_?PORT|MSSQL_?PORT)$/i);
    if (u && p) {
      let srv = h ? h.v.replace(/\\\\/g, '\\') : def;
      if (/^(localhost|127\.0\.0\.1)$/i.test(srv)) srv = '.';
      if (inst && inst.v && !srv.includes('\\')) srv += '\\' + inst.v;
      if (port && port.v && /^\d+$/.test(port.v) && !srv.includes('\\') && srv !== '.') srv += ',' + port.v;
      if (srv === '.' && !inst && def !== '.') srv = def;
      c.push({ origen: `ERP-.env (${[h && h.k, u.k, p.k, inst && inst.k, port && port.k].filter(Boolean).join(', ')})`, servidor: srv,
        cs: `Server=${esc(srv)};User ID=${esc(u.v)};Password=${esc(p.v)};` });
      if (srv !== def) c.push({ origen: `ERP-.env (${u.k}, ${p.k}) en instancia local`, servidor: def, cs: `Server=${esc(def)};User ID=${esc(u.v)};Password=${esc(p.v)};` });
    }
  }
  c.push({ origen: 'Windows (cuenta del servicio)', servidor: def, cs: `Server=${esc(def)};Integrated Security=SSPI;` });
  const out = [];
  for (const x of c) for (const v of variantes(x.servidor)) out.push(Object.assign({}, x, { servidor: v, cs: x.cs.replace(/^Server=[^;]*;/, `Server=${esc(v)};`) }));
  return out;
}

const PS_SQL = `
$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[Text.Encoding]::UTF8
$msgs = New-Object System.Collections.ArrayList
$cs = $env:ONNEB_SQLCS + 'Application Name=OnneB-Agent;TrustServerCertificate=True;Connect Timeout=6;'
if ($env:ONNEB_SQLDB) { $cs += 'Database=' + $env:ONNEB_SQLDB + ';' }
$c = New-Object System.Data.SqlClient.SqlConnection $cs
$c.FireInfoMessageEventOnUserErrors = ($env:ONNEB_SQLINFO -eq '1')
$c.add_InfoMessage({ param($s,$e) foreach ($er in $e.Errors) { [void]$msgs.Add(@{ n=$er.Number; cls=[int]$er.Class; m=$er.Message }) } })
$fase='open'
try {
  $c.Open(); $fase='query'
  $cmd = $c.CreateCommand(); $cmd.CommandTimeout = [int]$env:ONNEB_SQLTO; $cmd.CommandText = $env:ONNEB_SQLQ
  $modo = $env:ONNEB_SQLMODO
  if ($modo -eq 'prueba' -or $modo -eq 'ejecutar') {
    $c.FireInfoMessageEventOnUserErrors = $false
    $t = $c.BeginTransaction(); $cmd.Transaction = $t
    try { $n = $cmd.ExecuteNonQuery() } catch { try { $t.Rollback() } catch {}; throw }
    if ($modo -eq 'ejecutar') { $t.Commit() } else { $t.Rollback() }
    @{ ok=$true; filas=$n; modo=$modo; mensajes=$msgs } | ConvertTo-Json -Depth 4 -Compress
  } else {
    $da = New-Object System.Data.SqlClient.SqlDataAdapter $cmd
    $ds = New-Object System.Data.DataSet; [void]$da.Fill($ds)
    $tablas = New-Object System.Collections.ArrayList
    foreach ($tb in $ds.Tables) {
      $rows = New-Object System.Collections.ArrayList
      foreach ($r in $tb.Rows) { $h=[ordered]@{}; foreach ($col in $tb.Columns) { $v=$r[$col]; if ($v -is [DBNull]) { $v=$null } elseif ($v -is [datetime]) { $v=$v.ToString('o') } elseif ($v -is [byte[]]) { $v=[BitConverter]::ToString($v) }; $h[$col.ColumnName]=$v }; [void]$rows.Add($h) }
      [void]$tablas.Add(@{ filas=$rows })
    }
    @{ ok=$true; tablas=$tablas; mensajes=$msgs } | ConvertTo-Json -Depth 6 -Compress
  }
} catch {
  $ex=$_.Exception; $sq=$null; $e2=$ex; while ($e2) { if ($e2 -is [System.Data.SqlClient.SqlException]) { $sq=$e2; break }; $e2=$e2.InnerException }
  if (-not $sq) { while ($ex.InnerException) { $ex=$ex.InnerException } } else { $ex=$sq }
  @{ ok=$false; fase=$fase; error=($ex.Message -replace '\\s+',' '); numero=$(if ($sq) { $sq.Number } else { 0 }); mensajes=$msgs } | ConvertTo-Json -Depth 4 -Compress
} finally { $c.Close() }
`;

function ejecutarPs(cs, query, { db, timeoutSec = 60, modo, info } = {}) {
  return new Promise((resolve) => {
    const enc = Buffer.from(PS_SQL, 'utf16le').toString('base64');
    const env = Object.assign({}, process.env, { ONNEB_SQLCS: cs, ONNEB_SQLQ: query, ONNEB_SQLDB: db || '', ONNEB_SQLTO: String(timeoutSec), ONNEB_SQLMODO: modo || '', ONNEB_SQLINFO: info ? '1' : '' });
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', enc],
      { windowsHide: true, timeout: (timeoutSec + 30) * 1000, maxBuffer: 32 * 1024 * 1024, encoding: 'utf8', env },
      (err, stdout, stderr) => {
        const l = String(stdout || '').split(/\r?\n/).map((x) => x.trim()).filter((x) => x.startsWith('{')).pop();
        if (l) { try { return resolve(JSON.parse(l)); } catch (_) {} }
        resolve({ ok: false, error: err && err.killed ? `SQL no respondió en ${timeoutSec + 30} s` : String(stderr || (err && err.message) || 'sin salida').slice(0, 500) });
      });
  });
}

const LOGIN_FAIL = new Set([18456, 4060, 18452, 18470, 18486, 18487, 18488]);

// Devuelve { ok, tablas|filas, mensajes, conexion:{origen, servidor} } o { ok:false, error, intentos }
async function sql(query, opts = {}) {
  const lista = cache ? [cache] : await candidatos();
  const intentos = [];
  for (const c of lista) {
    const r = await ejecutarPs(c.cs, query, opts);
    if (r.ok || !(r.fase === 'open' || LOGIN_FAIL.has(Number(r.numero)) || /login failed|error de inicio de sesión|no se pudo abrir|cannot open database|network-related|relacionado con la red/i.test(r.error || ''))) {
      if (r.ok) { cache = c; if (intentos.length) r.intentosPrevios = intentos; }
      r.conexion = { origen: c.origen, servidor: c.servidor };
      if (!r.ok) r.intentos = intentos.concat([`${c.origen} @ ${c.servidor}: ${r.error}`]);
      return r;
    }
    intentos.push(`${c.origen} @ ${c.servidor}: ${String(r.error || '').slice(0, 220)}`);
    if (cache) { cache = null; return sql(query, opts); }
  }
  return { ok: false, error: 'No se pudo conectar a SQL Server con ninguna credencial.', intentos };
}

const filas = (r, i = 0) => (r && r.tablas && r.tablas[i] && r.tablas[i].filas) || [];

module.exports = { sql, filas, leerEnvErp };
