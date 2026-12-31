'use strict';
// ---------------------------------------------------------------------------
// v1.5.0 — Herramientas de soporte (comandos firmados).
// Cada chequeo devuelve { check, nivel:'verde'|'amarillo'|'rojo'|'gris', resumen, datos }.
// LECTURA: db-estado, db-tamanos, db-backups, db-bloqueos, checkdb, red, dns, puertos,
//          tcp-test, eventos, sql-errorlog, reinicio, hora, impresoras, procesos,
//          disco, erp-logs, endpoints, erp-version, servicio  (+ 'chequeo' = todos)
// ESCRITURA (el panel exige confirmación): sql-backup, sql-kill, sql-script
// ---------------------------------------------------------------------------
const fs = require('fs');
const path = require('path');
const net = require('net');
const { psJson, q } = require('./ps');
const { sql, filas } = require('./sqlps');
const services = require('./services');

const GB = 1024 ** 3;
const R = (check, nivel, resumen, datos) => ({ check, nivel, resumen, datos });
const peor = (ns) => ['rojo', 'amarillo', 'verde', 'gris'].find((n) => ns.includes(n)) || 'gris';
const nombreDb = (s) => { if (!/^[A-Za-z0-9_\-. ]{1,128}$/.test(String(s || ''))) throw new Error('Nombre de base de datos inválido.'); return String(s); };
const sqlFallo = (check, r) => R(check, 'rojo', 'No se pudo consultar SQL Server: ' + r.error + (r.intentos && r.intentos.length ? ' | intentos: ' + r.intentos.join(' || ') : ''), { intentos: r.intentos });

function erpPath() { return process.env.ERP_INSTALL_PATH || ''; }

// ---------------- Base de datos ----------------
async function dbEstado() {
  const r = await sql("SELECT name, state_desc, user_access_desc, recovery_model_desc, is_read_only FROM sys.databases ORDER BY database_id");
  if (!r.ok) return sqlFallo('db-estado', r);
  const f = filas(r);
  const malas = f.filter((d) => d.state_desc !== 'ONLINE' || d.user_access_desc !== 'MULTI_USER');
  return R('db-estado', malas.length ? 'rojo' : 'verde',
    malas.length ? 'Bases con problema: ' + malas.map((d) => `${d.name} ${d.state_desc}/${d.user_access_desc}`).join(', ') : `${f.length} bases ONLINE / MULTI_USER`,
    { bases: f, conexion: r.conexion });
}

async function dbTamanos() {
  const r = await sql(`SELECT CAST(SERVERPROPERTY('Edition') AS nvarchar(128)) AS edicion, CAST(SERVERPROPERTY('ProductVersion') AS nvarchar(64)) AS version;
SELECT DB_NAME(database_id) AS base, type_desc AS tipo, name AS logico, physical_name AS archivo, CAST(size AS bigint)*8192 AS bytes FROM sys.master_files ORDER BY database_id, type`);
  if (!r.ok) return sqlFallo('db-tamanos', r);
  const srv = filas(r, 0)[0] || {}; let f = filas(r, 1), fuente = 'sys.master_files';
  if (!f.length) { // sin permiso VIEW ANY DEFINITION: leer sys.database_files de cada base con acceso
    const r2 = await sql(`DECLARE @t TABLE (base sysname, tipo nvarchar(60), logico sysname, archivo nvarchar(260), bytes bigint);
DECLARE @n sysname, @q nvarchar(max);
DECLARE c CURSOR LOCAL FAST_FORWARD FOR SELECT name FROM sys.databases WHERE state = 0 AND HAS_DBACCESS(name) = 1;
OPEN c; FETCH NEXT FROM c INTO @n;
WHILE @@FETCH_STATUS = 0 BEGIN
  SET @q = N'SELECT ' + QUOTENAME(@n, '''') + N', type_desc, name, physical_name, CAST(size AS bigint)*8192 FROM ' + QUOTENAME(@n) + N'.sys.database_files';
  BEGIN TRY INSERT INTO @t EXEC (@q); END TRY BEGIN CATCH END CATCH;
  FETCH NEXT FROM c INTO @n;
END; CLOSE c; DEALLOCATE c;
SELECT * FROM @t ORDER BY base, tipo DESC`);
    if (r2.ok) { f = filas(r2, 0); fuente = 'sys.database_files'; }
  }
  const express = /express/i.test(srv.edicion || '');
  const porDb = {};
  for (const x of f) { const d = porDb[x.base] || (porDb[x.base] = { base: x.base, datos: 0, log: 0 }); if (x.tipo === 'ROWS') d.datos += Number(x.bytes); else d.log += Number(x.bytes); }
  const lista = Object.values(porDb).sort((a, b) => b.datos - a.datos);
  let nivel = 'verde'; const avisos = [];
  if (express) for (const d of lista) {
    if (d.datos >= 9.5 * GB) { nivel = 'rojo'; avisos.push(`${d.base} ${(d.datos / GB).toFixed(2)} GB (límite Express 10 GB)`); }
    else if (d.datos >= 8 * GB) { if (nivel !== 'rojo') nivel = 'amarillo'; avisos.push(`${d.base} ${(d.datos / GB).toFixed(2)} GB, cerca del límite Express 10 GB`); }
  }
  for (const d of lista) if (d.log >= 10 * GB || (d.log >= 2 * GB && d.log > 5 * d.datos)) {
    if (nivel === 'verde') nivel = 'amarillo';
    avisos.push(`${d.base}: log de transacciones ${(d.log / GB).toFixed(1)} GB vs ${(d.datos / GB).toFixed(1)} GB de datos (¿recuperación FULL sin respaldos de log?)`);
  }
  const top = lista[0];
  return R('db-tamanos', nivel, (avisos.length ? avisos.join('; ') + ' | ' : '') + `${srv.edicion || '?'}; mayor: ${top ? `${top.base} ${(top.datos / GB).toFixed(2)} GB datos + ${(top.log / GB).toFixed(2)} GB log` : '-'}`,
    { edicion: srv.edicion, version: srv.version, express, fuente, bases: lista, archivos: f });
}

async function dbBackups() {
  const r = await sql(`SELECT d.name AS base, d.recovery_model_desc AS recuperacion,
 (SELECT MAX(b.backup_finish_date) FROM msdb.dbo.backupset b WHERE b.database_name=d.name AND b.type='D') AS ultimoCompleto,
 (SELECT MAX(b.backup_finish_date) FROM msdb.dbo.backupset b WHERE b.database_name=d.name AND b.type='I') AS ultimoDiferencial,
 (SELECT MAX(b.backup_finish_date) FROM msdb.dbo.backupset b WHERE b.database_name=d.name AND b.type='L') AS ultimoLog,
 DATEDIFF(MINUTE, (SELECT MAX(b.backup_finish_date) FROM msdb.dbo.backupset b WHERE b.database_name=d.name AND b.type IN ('D','I')), GETDATE()) AS minutosDesde
FROM sys.databases d WHERE d.database_id > 4 ORDER BY d.name`);
  if (!r.ok) return sqlFallo('db-backups', r);
  const f = filas(r);
  const sin = f.filter((d) => d.minutosDesde == null || d.minutosDesde > 24 * 60);
  return R('db-backups', !f.length ? 'gris' : sin.length ? (sin.some((d) => d.minutosDesde == null || d.minutosDesde > 7 * 24 * 60) ? 'rojo' : 'amarillo') : 'verde',
    sin.length ? 'Sin respaldo en 24 h: ' + sin.map((d) => `${d.base} (${d.ultimoCompleto ? 'último ' + d.ultimoCompleto.slice(0, 16).replace('T', ' ') : 'nunca'})`).join(', ') : `${f.length} base(s) con respaldo en las últimas 24 h`,
    { bases: f });
}

async function dbBloqueos() {
  const r = await sql(`SELECT r.session_id AS sesion, r.blocking_session_id AS bloqueadaPor, r.wait_type AS espera, r.wait_time/1000 AS segundosEsperando,
 DB_NAME(r.database_id) AS base, s.host_name AS host, s.program_name AS programa, s.login_name AS login, r.status AS estado,
 LEFT(t.text, 1000) AS consulta
FROM sys.dm_exec_requests r JOIN sys.dm_exec_sessions s ON s.session_id = r.session_id
OUTER APPLY sys.dm_exec_sql_text(r.sql_handle) t
WHERE r.blocking_session_id <> 0 OR r.session_id IN (SELECT blocking_session_id FROM sys.dm_exec_requests WHERE blocking_session_id <> 0);
SELECT s.session_id AS sesion, s.host_name AS host, s.program_name AS programa, s.login_name AS login, s.status AS estado, LEFT(t.text,1000) AS consulta
FROM sys.dm_exec_sessions s LEFT JOIN sys.dm_exec_connections c ON c.session_id = s.session_id OUTER APPLY sys.dm_exec_sql_text(c.most_recent_sql_handle) t
WHERE s.session_id IN (SELECT blocking_session_id FROM sys.dm_exec_requests WHERE blocking_session_id <> 0)`);
  if (!r.ok) return sqlFallo('db-bloqueos', r);
  const req = filas(r, 0), cabezas = filas(r, 1);
  const bloqueadas = req.filter((x) => x.bloqueadaPor);
  const maxSeg = bloqueadas.reduce((m, x) => Math.max(m, Number(x.segundosEsperando) || 0), 0);
  return R('db-bloqueos', !bloqueadas.length ? 'verde' : maxSeg > 60 ? 'rojo' : 'amarillo',
    bloqueadas.length ? `${bloqueadas.length} sesión(es) bloqueada(s); bloqueador(es): ${[...new Set(bloqueadas.map((x) => x.bloqueadaPor))].join(', ')}; espera máx ${maxSeg} s` : 'Sin bloqueos',
    { bloqueadas, bloqueadores: cabezas });
}

async function checkdb({ db } = {}) {
  let bases;
  if (db) bases = [nombreDb(db)];
  else { const r = await sql('SELECT name FROM sys.databases WHERE database_id > 4 AND state_desc = \'ONLINE\''); if (!r.ok) return sqlFallo('checkdb', r); bases = filas(r).map((x) => x.name); }
  const res = [];
  for (const b of bases) {
    const t0 = Date.now();
    const r = await sql(`DBCC CHECKDB ([${b.replace(/]/g, ']]')}]) WITH NO_INFOMSGS, ALL_ERRORMSGS`, { timeoutSec: 3 * 3600, info: true });
    const errores = (r.mensajes || []).filter((m) => m.cls > 10 || /error|consistency|coherencia/i.test(m.m));
    res.push({ base: b, ok: r.ok && !errores.length, segundos: Math.round((Date.now() - t0) / 1000), errores: errores.slice(0, 50).map((m) => `${m.n}: ${m.m}`), error: r.ok ? undefined : r.error });
  }
  const malas = res.filter((x) => !x.ok);
  return R('checkdb', malas.length ? 'rojo' : 'verde',
    malas.length ? 'CHECKDB con errores: ' + malas.map((x) => `${x.base} (${x.error || x.errores.length + ' errores'})`).join(', ') : `CHECKDB sin errores: ${res.map((x) => `${x.base} ${x.segundos} s`).join(', ')}`,
    { bases: res });
}

async function backupDir() {
  if (process.env.SQL_BACKUP_DIR) return process.env.SQL_BACKUP_DIR;
  const r = await sql("SELECT CAST(SERVERPROPERTY('InstanceDefaultBackupPath') AS nvarchar(400)) AS p");
  return (r.ok && filas(r)[0] && filas(r)[0].p) || null;
}

async function libre(dir) {
  const r = await psJson(`$d = (Get-Item -LiteralPath ${q(path.parse(dir).root || dir)}).PSDrive; @{ libre = [int64]$d.Free } | ConvertTo-Json -Compress`, 20000);
  if (r.ok && r.data && r.data.libre != null) return Number(r.data.libre);
  const r2 = await psJson(`$x = Get-CimInstance Win32_LogicalDisk -Filter ${q("DeviceID='" + dir.slice(0, 2) + "'")}; @{ libre = [int64]$x.FreeSpace } | ConvertTo-Json -Compress`, 20000);
  return r2.ok && r2.data ? Number(r2.data.libre) : null;
}

async function sqlBackup({ db, motivo } = {}) {
  const b = nombreDb(db);
  const dir = await backupDir();
  if (!dir) return { ok: false, error: 'No hay carpeta de respaldo (SQL_BACKUP_DIR en el .env del agente o la carpeta por defecto de SQL Server).' };
  const t = await sql(`SELECT SUM(CAST(size AS bigint))*8192 AS bytes FROM sys.master_files WHERE database_id = DB_ID(N'${b.replace(/'/g, "''")}') AND type = 0`);
  if (!t.ok) return { ok: false, error: t.error };
  const bytes = Number((filas(t)[0] || {}).bytes || 0);
  if (!bytes) return { ok: false, error: `No existe la base ${b}.` };
  const lib = await libre(dir);
  if (lib != null && lib < bytes * 1.2 + 2 * GB) return { ok: false, error: `Espacio insuficiente en ${dir}: libre ${(lib / GB).toFixed(1)} GB, se necesitan ~${((bytes * 1.2 + 2 * GB) / GB).toFixed(1)} GB.`, libreBytes: lib, baseBytes: bytes };
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '_').slice(0, 15);
  const archivo = path.win32.join(dir, `${b}_onneb_${motivo === 'pre-script' ? 'presc' : 'manual'}_${stamp}.bak`);
  const t0 = Date.now();
  const r = await sql(`BACKUP DATABASE [${b.replace(/]/g, ']]')}] TO DISK = N'${archivo.replace(/'/g, "''")}' WITH COPY_ONLY, INIT, CHECKSUM, STATS = 25`, { timeoutSec: 3 * 3600 });
  if (!r.ok) return { ok: false, error: r.error, archivo };
  return { ok: true, sqlbackup: true, base: b, archivo, segundos: Math.round((Date.now() - t0) / 1000), baseBytes: bytes, libreAntes: lib, mensajes: (r.mensajes || []).map((m) => m.m).slice(-5) };
}

async function sqlKill({ sesion } = {}) {
  const n = Number(sesion);
  if (!Number.isInteger(n) || n <= 50) return { ok: false, error: 'Sesión inválida (debe ser un número > 50; las ≤ 50 son del sistema).' };
  const info = await sql(`SELECT s.session_id, s.host_name, s.program_name, s.login_name, s.is_user_process FROM sys.dm_exec_sessions s WHERE s.session_id = ${n}`);
  const f = filas(info)[0];
  if (!info.ok) return { ok: false, error: info.error };
  if (!f) return { ok: false, error: `La sesión ${n} ya no existe.` };
  if (!f.is_user_process) return { ok: false, error: `La sesión ${n} no es de usuario.` };
  const r = await sql(`KILL ${n}`);
  return r.ok ? { ok: true, sqlkill: true, sesion: n, host: f.host_name, programa: f.program_name, login: f.login_name } : { ok: false, error: r.error };
}

// Script correctivo: modo 'prueba' (transacción + ROLLBACK, cuenta filas) o 'ejecutar'
// (respaldo automático de la base antes + COMMIT).
async function sqlScript({ db, sql: texto, modo, nombre } = {}) {
  const b = nombreDb(db);
  const s = String(texto || '');
  if (!s.trim()) return { ok: false, error: 'Script vacío.' };
  if (s.length > 100000) return { ok: false, error: 'Script demasiado largo.' };
  if (/^\s*GO\s*$/im.test(s)) return { ok: false, error: "El script no puede tener separadores 'GO' (se ejecuta como un solo lote dentro de una transacción)." };
  if (/\b(BACKUP|RESTORE|SHUTDOWN|DBCC|ALTER\s+DATABASE|DROP\s+DATABASE|CREATE\s+DATABASE|xp_cmdshell|COMMIT|ROLLBACK|BEGIN\s+TRAN)/i.test(s)) return { ok: false, error: 'El script contiene instrucciones no permitidas (BACKUP/RESTORE/DBCC/ALTER/DROP DATABASE/xp_cmdshell/COMMIT/ROLLBACK/BEGIN TRAN).' };
  if (modo !== 'prueba' && modo !== 'ejecutar') return { ok: false, error: "modo debe ser 'prueba' o 'ejecutar'." };
  let respaldo = null;
  if (modo === 'ejecutar') {
    respaldo = await sqlBackup({ db: b, motivo: 'pre-script' });
    if (!respaldo.ok) return { ok: false, error: 'No se ejecutó: falló el respaldo previo automático: ' + respaldo.error, respaldo };
  }
  const t0 = Date.now();
  const r = await sql(s, { db: b, modo, timeoutSec: 600 });
  return { ok: !!r.ok, sqlscript: true, nombre: nombre || null, base: b, modo, filas: r.ok ? r.filas : null, error: r.ok ? undefined : r.error,
    segundos: Math.round((Date.now() - t0) / 1000), respaldo: respaldo && { archivo: respaldo.archivo, segundos: respaldo.segundos }, mensajes: (r.mensajes || []).map((m) => m.m).slice(-10) };
}

// ---------------- Red ----------------
async function red() {
  const r = await psJson(`
$gw = @(Get-NetRoute -DestinationPrefix '0.0.0.0/0' -ErrorAction SilentlyContinue | Sort-Object RouteMetric | Select-Object -ExpandProperty NextHop -Unique | Where-Object { $_ -ne '0.0.0.0' })
$dns = @(Get-DnsClientServerAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue | ForEach-Object { $_.ServerAddresses } | Select-Object -Unique)
$objs = @()
foreach ($g in $gw) { $objs += @{ tipo='gateway'; ip=$g } }
foreach ($d in $dns) { $objs += @{ tipo='dns'; ip=$d } }
$objs += @{ tipo='internet'; ip='8.8.8.8' }; $objs += @{ tipo='internet'; ip='1.1.1.1' }
$res = @()
foreach ($o in $objs) {
  $p = New-Object System.Net.NetworkInformation.Ping; $ok=0; $t=@()
  for ($i=0; $i -lt 3; $i++) { try { $x = $p.Send($o.ip, 1500); if ($x.Status -eq 'Success') { $ok++; $t += $x.RoundtripTime } } catch {} }
  $res += @{ tipo=$o.tipo; ip=$o.ip; recibidos=$ok; enviados=3; msProm=$(if ($t.Count) { [math]::Round(($t | Measure-Object -Average).Average,1) } else { $null }); msMax=$(if ($t.Count) { ($t | Measure-Object -Maximum).Maximum } else { $null }) }
}
@{ destinos=$res } | ConvertTo-Json -Depth 4 -Compress`, 60000);
  if (!r.ok) return R('red', 'gris', 'No se pudo medir: ' + r.error);
  const d = [].concat(r.data.destinos || []);
  const caidos = d.filter((x) => !x.recibidos), lentos = d.filter((x) => x.recibidos && (x.msProm > 150 || x.recibidos < x.enviados));
  const inet = d.filter((x) => x.tipo === 'internet');
  const nivel = inet.length && inet.every((x) => !x.recibidos) ? 'rojo' : (caidos.length || lentos.length) ? 'amarillo' : 'verde';
  return R('red', nivel, d.map((x) => `${x.tipo} ${x.ip}: ${x.recibidos ? x.msProm + ' ms' + (x.recibidos < 3 ? ` (${3 - x.recibidos}/3 perdidos)` : '') : 'SIN RESPUESTA'}`).join('; '), { destinos: d });
}

async function dns({ nombre } = {}) {
  const n = nombre && /^[A-Za-z0-9.-]{1,253}$/.test(nombre) ? nombre : 'www.google.com';
  const r = await psJson(`$sw=[Diagnostics.Stopwatch]::StartNew(); try { $a = @(Resolve-DnsName -Name ${q(n)} -Type A -DnsOnly -QuickTimeout -ErrorAction Stop | Where-Object { $_.IPAddress } | Select-Object -ExpandProperty IPAddress); @{ ok=$true; ips=$a; ms=$sw.ElapsedMilliseconds } | ConvertTo-Json -Compress } catch { @{ ok=$false; error=$_.Exception.Message; ms=$sw.ElapsedMilliseconds } | ConvertTo-Json -Compress }`, 30000);
  if (!r.ok) return R('dns', 'gris', 'No se pudo probar: ' + r.error);
  return R('dns', r.data.ok ? (r.data.ms > 1000 ? 'amarillo' : 'verde') : 'rojo', r.data.ok ? `${n} -> ${[].concat(r.data.ips).join(', ')} (${r.data.ms} ms)` : `${n}: NO resuelve (${r.data.error})`, Object.assign({ nombre: n }, r.data));
}

function puertoErp() { try { const u = new URL(services.healthUrl()); return Number(u.port) || (u.protocol === 'https:' ? 443 : 80); } catch (_) { return 6500; } }

async function puertos() {
  const pe = puertoErp();
  const r = await psJson(`
$tcp = @(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object { $_.LocalPort -in @(${pe},1433) } | ForEach-Object { @{ puerto=$_.LocalPort; ip=$_.LocalAddress; pid=$_.OwningProcess; proceso=(Get-Process -Id $_.OwningProcess -ErrorAction SilentlyContinue).ProcessName } })
$udp = @(Get-NetUDPEndpoint -LocalPort 1434 -ErrorAction SilentlyContinue | ForEach-Object { @{ puerto=1434; ip=$_.LocalAddress; pid=$_.OwningProcess; proceso=(Get-Process -Id $_.OwningProcess -ErrorAction SilentlyContinue).ProcessName } })
$fw = @()
$pf = Get-NetFirewallPortFilter -ErrorAction SilentlyContinue | Where-Object { ($_.Protocol -eq 'TCP' -and ($_.LocalPort -contains '${pe}' -or $_.LocalPort -contains '1433')) -or ($_.Protocol -eq 'UDP' -and $_.LocalPort -contains '1434') }
foreach ($f in $pf) { $rl = $f | Get-NetFirewallRule -ErrorAction SilentlyContinue; if ($rl -and $rl.Direction -eq 'Inbound') { $fw += @{ nombre=$rl.DisplayName; habilitada=[string]$rl.Enabled; accion=[string]$rl.Action; protocolo=$f.Protocol; puertos=($f.LocalPort -join ','); perfil=[string]$rl.Profile } } }
$sqlTcp = $null
try { $k = Get-ChildItem 'HKLM:\\SOFTWARE\\Microsoft\\Microsoft SQL Server' -ErrorAction Stop | Where-Object { $_.PSChildName -like 'MSSQL*.*' }; $sqlTcp = @(foreach ($i in $k) { $t = Get-ItemProperty (Join-Path $i.PSPath 'MSSQLServer\\SuperSocketNetLib\\Tcp') -ErrorAction SilentlyContinue; $a = Get-ItemProperty (Join-Path $i.PSPath 'MSSQLServer\\SuperSocketNetLib\\Tcp\\IPAll') -ErrorAction SilentlyContinue; @{ instancia=$i.PSChildName; tcpHabilitado=$t.Enabled; puertoFijo=$a.TcpPort; puertoDinamico=$a.TcpDynamicPorts } }) } catch {}
@{ tcp=$tcp; udp=$udp; firewall=$fw; sqlTcp=$sqlTcp } | ConvertTo-Json -Depth 4 -Compress`, 90000);
  if (!r.ok) return R('puertos', 'gris', 'No se pudo revisar: ' + r.error);
  const d = r.data, tcp = [].concat(d.tcp || []), udp = [].concat(d.udp || []), fw = [].concat(d.firewall || []);
  const esc = (p) => tcp.some((x) => x.puerto === p);
  const fwOk = (p, proto) => fw.some((x) => x.protocolo === proto && String(x.puertos).split(',').includes(String(p)) && x.habilitada === 'True' && x.accion === 'Allow');
  const partes = [`ERP ${pe}: ${esc(pe) ? 'escuchando' : 'NO escucha'}${fwOk(pe, 'TCP') ? ', firewall OK' : ', sin regla de firewall'}`,
    `SQL 1433/TCP: ${esc(1433) ? 'escuchando' : 'no escucha (¿puerto dinámico?)'}${fwOk(1433, 'TCP') ? ', firewall OK' : ''}`,
    `SQL Browser 1434/UDP: ${udp.length ? 'escuchando' : 'no'}${fwOk(1434, 'UDP') ? ', firewall OK' : ''}`];
  return R('puertos', !esc(pe) ? 'rojo' : !fwOk(pe, 'TCP') ? 'amarillo' : 'verde', partes.join('; '), Object.assign({ puertoErp: pe }, d));
}

function tcpTest({ host, puerto } = {}) {
  const p = Number(puerto);
  if (!/^[A-Za-z0-9.\-]{1,253}$/.test(String(host || '')) || !Number.isInteger(p) || p < 1 || p > 65535) return Promise.resolve(R('tcp-test', 'gris', 'Parámetros inválidos (host y puerto).'));
  return new Promise((resolve) => {
    const t0 = Date.now(); const s = net.connect({ host, port: p });
    const fin = (ok, e) => { s.destroy(); resolve(R('tcp-test', ok ? 'verde' : 'rojo', `${host}:${p} ${ok ? `conecta (${Date.now() - t0} ms)` : `NO conecta (${e})`}`, { host, puerto: p, ok, ms: Date.now() - t0, error: e })); };
    s.setTimeout(5000, () => fin(false, 'timeout 5 s')); s.on('connect', () => fin(true)); s.on('error', (e) => fin(false, e.code || e.message));
  });
}

// ---------------- Sistema ----------------
async function eventos({ horas } = {}) {
  const h = Math.min(Math.max(Number(horas) || 24, 1), 168);
  const r = await psJson(`$d=(Get-Date).AddHours(-${h}); $e=@(); foreach ($l in 'Application','System') { try { $e += Get-WinEvent -FilterHashtable @{LogName=$l; Level=1,2; StartTime=$d} -MaxEvents 25 -ErrorAction Stop | ForEach-Object { @{ log=$l; fecha=$_.TimeCreated.ToString('o'); nivel=$_.LevelDisplayName; origen=$_.ProviderName; id=$_.Id; mensaje=($_.Message -split [char]10)[0].Trim() } } } catch {} }; @{ eventos=($e | Sort-Object { $_.fecha } -Descending | Select-Object -First 40) } | ConvertTo-Json -Depth 4 -Compress`, 90000);
  if (!r.ok) return R('eventos', 'gris', 'No se pudo leer el visor de eventos: ' + r.error);
  const ev = [].concat(r.data.eventos || []);
  const crit = ev.filter((x) => /cr[ií]tic/i.test(x.nivel || '') || x.id === 41);
  return R('eventos', crit.length ? 'rojo' : ev.length > 20 ? 'amarillo' : 'verde', `${ev.length} error(es)/crítico(s) en ${h} h${crit.length ? `, ${crit.length} crítico(s)` : ''}${ev[0] ? `; último: ${ev[0].origen} ${ev[0].id}` : ''}`, { horas: h, eventos: ev });
}

async function sqlErrorlog() {
  const r = await psJson(`$f = @(Get-ChildItem 'C:\\Program Files\\Microsoft SQL Server\\MSSQL*\\MSSQL\\Log\\ERRORLOG' -ErrorAction SilentlyContinue)
$out=@(); foreach ($x in $f) { $l = Get-Content -LiteralPath $x.FullName -Tail 2000 -ErrorAction SilentlyContinue; $m = @($l | ForEach-Object { [string]$_ } | Where-Object { $_ -match 'Error:|error|failed|Severity: (1[6-9]|2[0-5])|falló|corrupt|insufficient|deadlock' } | Select-Object -Last 30); $out += @{ archivo=$x.FullName; lineas=$m } }
@{ logs=$out } | ConvertTo-Json -Depth 4 -Compress`, 60000);
  if (!r.ok) return R('sql-errorlog', 'gris', 'No se pudo leer el ERRORLOG: ' + r.error);
  const logs = [].concat(r.data.logs || []);
  const lineas = logs.flatMap((x) => [].concat(x.lineas || []));
  const graves = lineas.filter((l) => /Severity: (1[7-9]|2[0-5])|corrupt|insufficient|823|824|825/i.test(l));
  return R('sql-errorlog', !logs.length ? 'gris' : graves.length ? 'rojo' : lineas.length ? 'amarillo' : 'verde', !logs.length ? 'No se encontró el ERRORLOG de SQL Server' : `${lineas.length} línea(s) de error recientes${graves.length ? `, ${graves.length} grave(s)` : ''}`, { logs });
}

async function reinicio() {
  const r = await psJson(`$p=@()
if (Test-Path 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Component Based Servicing\\RebootPending') { $p += 'CBS' }
if (Test-Path 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\WindowsUpdate\\Auto Update\\RebootRequired') { $p += 'WindowsUpdate' }
try { if ((Get-ItemProperty 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Session Manager' -Name PendingFileRenameOperations -ErrorAction Stop).PendingFileRenameOperations) { $p += 'PendingFileRename' } } catch {}
$hf = Get-HotFix -ErrorAction SilentlyContinue | Where-Object { $_.InstalledOn } | Sort-Object InstalledOn -Descending | Select-Object -First 1
$os = Get-CimInstance Win32_OperatingSystem
$wu = Get-Service wuauserv -ErrorAction SilentlyContinue
@{ pendiente=$p; ultimoParche=$(if ($hf) { @{ id=$hf.HotFixID; fecha=$hf.InstalledOn.ToString('yyyy-MM-dd') } } else { $null }); arranque=$os.LastBootUpTime.ToString('o'); so=$os.Caption + ' ' + $os.Version; wuauserv=$(if ($wu) { [string]$wu.Status + '/' + [string]$wu.StartType } else { 'no existe' }) } | ConvertTo-Json -Depth 4 -Compress`, 60000);
  if (!r.ok) return R('reinicio', 'gris', 'No se pudo revisar: ' + r.error);
  const d = r.data, p = [].concat(d.pendiente || []);
  const dias = d.ultimoParche ? Math.round((Date.now() - Date.parse(d.ultimoParche.fecha)) / 86400000) : null;
  return R('reinicio', p.length ? 'amarillo' : (dias != null && dias > 90) ? 'amarillo' : 'verde', `${p.length ? 'Reinicio PENDIENTE (' + p.join(', ') + ')' : 'Sin reinicio pendiente'}; último parche ${d.ultimoParche ? d.ultimoParche.id + ' ' + d.ultimoParche.fecha : '?'}; encendida desde ${String(d.arranque).slice(0, 16).replace('T', ' ')}; Windows Update ${d.wuauserv}`, d);
}

async function hora({ relayTs } = {}) {
  const r = await psJson(`$tz=Get-TimeZone; $w=(w32tm /query /status 2>$null) -join ' | '; @{ zona=$tz.Id; nombre=$tz.DisplayName; utcOffsetMin=[int]$tz.BaseUtcOffset.TotalMinutes; local=(Get-Date).ToString('o'); w32tm=$w } | ConvertTo-Json -Compress`, 30000);
  const deriva = relayTs ? Math.round((Date.now() - Number(relayTs)) / 1000) : null;
  const d = Object.assign({ derivaSeg: deriva, agenteUtc: new Date().toISOString() }, r.ok ? r.data : { error: r.error });
  const abs = Math.abs(deriva || 0);
  return R('hora', abs > 300 ? 'rojo' : abs > 60 ? 'amarillo' : 'verde', `${d.local ? d.local.slice(0, 19).replace('T', ' ') : '?'} ${d.zona || ''}; diferencia con el relay: ${deriva == null ? '?' : deriva + ' s'} (incluye la latencia)`, d);
}

async function impresoras() {
  const r = await psJson(`$j = @(Get-CimInstance Win32_PrintJob -ErrorAction SilentlyContinue)
$p = @(Get-CimInstance Win32_Printer -ErrorAction SilentlyContinue | ForEach-Object { $n=$_.Name; @{ nombre=$n; predeterminada=$_.Default; desconectada=$_.WorkOffline; estado=[int]$_.PrinterStatus; error=[int]$_.DetectedErrorState; puerto=$_.PortName; trabajos=@($j | Where-Object { $_.Name -like ($n + ',*') }).Count } })
@{ impresoras=$p } | ConvertTo-Json -Depth 4 -Compress`, 60000);
  if (!r.ok) return R('impresoras', 'gris', 'No se pudo revisar: ' + r.error);
  const p = [].concat(r.data.impresoras || []).filter((x) => !/^(Microsoft (Print to PDF|XPS)|Fax|OneNote|Enviar a OneNote)/i.test(x.nombre));
  const est = { 1: 'otro', 2: 'desconocido', 3: 'lista', 4: 'imprimiendo', 5: 'calentando', 6: 'detenida', 7: 'fuera de línea' };
  const mal = p.filter((x) => x.desconectada || x.estado === 7 || x.estado === 6 || x.trabajos > 5);
  return R('impresoras', mal.length ? 'amarillo' : 'verde', p.length ? p.map((x) => `${x.nombre}${x.predeterminada ? ' (pred.)' : ''}: ${x.desconectada ? 'FUERA DE LÍNEA' : est[x.estado] || x.estado}, ${x.trabajos} en cola`).join('; ') : 'Sin impresoras físicas', { impresoras: p });
}

async function procesos() {
  const r = await psJson(`$n=(Get-CimInstance Win32_ComputerSystem).NumberOfLogicalProcessors; $mem=(Get-CimInstance Win32_OperatingSystem)
$p = @(Get-CimInstance Win32_PerfFormattedData_PerfProc_Process -ErrorAction SilentlyContinue | Where-Object { $_.Name -notin '_Total','Idle' } | ForEach-Object { @{ nombre=$_.Name; pid=[int]$_.IDProcess; cpu=[math]::Round($_.PercentProcessorTime / $n,1); ramMB=[math]::Round($_.WorkingSetPrivate/1MB,0) } })
@{ cpu=@($p | Sort-Object { $_.cpu } -Descending | Select-Object -First 8); ram=@($p | Sort-Object { $_.ramMB } -Descending | Select-Object -First 8); ramLibreMB=[math]::Round($mem.FreePhysicalMemory/1KB,0); ramTotalMB=[math]::Round($mem.TotalVisibleMemorySize/1KB,0) } | ConvertTo-Json -Depth 4 -Compress`, 60000);
  if (!r.ok) return R('procesos', 'gris', 'No se pudo revisar: ' + r.error);
  const d = r.data, cpu = [].concat(d.cpu || []), ram = [].concat(d.ram || []);
  const usoRam = d.ramTotalMB ? 100 - (d.ramLibreMB * 100) / d.ramTotalMB : 0;
  const cpuTot = cpu.reduce((s, x) => s + x.cpu, 0);
  return R('procesos', usoRam > 95 || cpuTot > 95 ? 'rojo' : usoRam > 85 || cpuTot > 80 ? 'amarillo' : 'verde',
    `RAM ${Math.round(usoRam)}% usada (${d.ramLibreMB} MB libres); más CPU: ${cpu.slice(0, 3).map((x) => `${x.nombre} ${x.cpu}%`).join(', ')}; más RAM: ${ram.slice(0, 3).map((x) => `${x.nombre} ${x.ramMB} MB`).join(', ')}`, d);
}

async function disco() {
  const r = await psJson(`@{ discos=@(Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' | ForEach-Object { @{ unidad=$_.DeviceID; totalGB=[math]::Round($_.Size/1GB,1); libreGB=[math]::Round($_.FreeSpace/1GB,1) } }) } | ConvertTo-Json -Depth 3 -Compress`, 30000);
  if (!r.ok) return R('disco', 'gris', 'No se pudo revisar: ' + r.error);
  const d = [].concat(r.data.discos || []).map((x) => Object.assign(x, { librePct: x.totalGB ? Math.round((x.libreGB * 100) / x.totalGB) : null }));
  const nivel = d.some((x) => x.librePct < 10 || x.libreGB < 5) ? 'rojo' : d.some((x) => x.librePct < 20 || x.libreGB < 15) ? 'amarillo' : 'verde';
  return R('disco', nivel, d.map((x) => `${x.unidad} ${x.libreGB} GB libres de ${x.totalGB} (${x.librePct}%)`).join('; '), { discos: d });
}

// ---------------- ERP ----------------
function erpLogs({ archivo, lineas } = {}) {
  const dir = process.env.ERP_LOG_DIR || (fs.existsSync(path.join(erpPath(), 'logs')) ? path.join(erpPath(), 'logs') : erpPath());
  let lista = [];
  try { lista = fs.readdirSync(dir).filter((f) => /\.(log|txt|out|err)$/i.test(f)).map((f) => ({ nombre: f, st: fs.statSync(path.join(dir, f)) })).sort((a, b) => b.st.mtimeMs - a.st.mtimeMs); }
  catch (e) { return R('erp-logs', 'gris', `No se pudo leer la carpeta de logs ${dir}: ${e.code || e.message}`); }
  const disp = lista.slice(0, 20).map((x) => ({ nombre: x.nombre, bytes: x.st.size, modificado: x.st.mtime.toISOString() }));
  const elegido = archivo ? lista.find((x) => x.nombre === archivo) : lista[0];
  if (!elegido) return R('erp-logs', 'gris', archivo ? `No existe ${archivo}` : `Sin archivos de log en ${dir}`, { dir, disponibles: disp });
  const n = Math.min(Math.max(Number(lineas) || 200, 10), 2000);
  const f = path.join(dir, elegido.nombre), tam = elegido.st.size, leer = Math.min(tam, 512 * 1024);
  const fd = fs.openSync(f, 'r'); const buf = Buffer.alloc(leer); fs.readSync(fd, buf, 0, leer, tam - leer); fs.closeSync(fd);
  let txt = buf.toString(buf[0] === 0xff && buf[1] === 0xfe ? 'utf16le' : 'utf8');
  const ls = txt.split(/\r?\n/); const ult = ls.slice(-n);
  const errores = ult.filter((l) => /error|exception|fatal|excepci/i.test(l)).length;
  return R('erp-logs', errores > 20 ? 'amarillo' : 'verde', `${elegido.nombre}: ${ult.length} líneas, ${errores} con error/excepción`, { dir, archivo: elegido.nombre, disponibles: disp, texto: ult.join('\n') });
}

async function endpoints() {
  const base = services.healthUrl().replace(/\/+$/, '');
  const lista = String(process.env.ERP_ENDPOINTS || '/').split(',').map((x) => x.trim()).filter(Boolean).slice(0, 20);
  const res = [];
  for (const e of lista) { const url = /^https?:/i.test(e) ? e : base + (e.startsWith('/') ? e : '/' + e); res.push(Object.assign({ endpoint: e, url }, await services.checkHttp(url, 8000))); }
  const mal = res.filter((x) => !x.ok), lentos = res.filter((x) => x.ok && x.ms > 3000);
  return R('endpoints', mal.length ? 'rojo' : lentos.length ? 'amarillo' : 'verde', res.map((x) => `${x.endpoint}: ${x.ok ? `${x.code} (${x.ms} ms)` : `FALLA ${x.code || x.error}`}`).join('; '), { endpoints: res });
}

function erpBuild() {
  try { return JSON.parse(fs.readFileSync(path.join(erpPath(), 'build-meta.json'), 'utf8')); } catch (_) { return null; }
}
function erpVersion() {
  const m = erpBuild();
  return R('erp-version', m ? 'verde' : 'gris', m ? Object.entries(m).filter(([, v]) => typeof v !== 'object').slice(0, 6).map(([k, v]) => `${k}: ${v}`).join(', ') : 'Sin build-meta.json en la instalación', { meta: m });
}

async function servicio(erpStatus) {
  const st = await erpStatus();
  const sv = st.servicioInfo || {};
  return R('servicio', st.enLinea ? 'verde' : 'rojo', `${st.servicio}: ${sv.found ? sv.state : 'NO encontrado'}; web ${st.http && st.http.ok ? `OK (${st.http.code}, ${st.http.ms} ms)` : 'NO responde'}; SQL: ${(st.sql || []).filter((x) => x.kind === 'sql').map((x) => `${x.name} ${x.state}`).join(', ') || 'no detectado'}`, st);
}


// Diagnóstico de la conexión SQL: qué credencial se usa (sin valores), login efectivo y bases accesibles.
async function sqlConexion() {
  const { leerEnvErp } = require('./sqlps');
  const env = leerEnvErp();
  const r = await sql(`SELECT SUSER_SNAME() AS login, IS_SRVROLEMEMBER('sysadmin') AS sysadmin, HAS_PERMS_BY_NAME(NULL, NULL, 'VIEW SERVER STATE') AS viewServerState;
SELECT name AS base, HAS_DBACCESS(name) AS acceso FROM sys.databases ORDER BY name`);
  const clavesEnv = env ? Object.keys(env) : null;
  if (!r.ok) return R('sql-conexion', 'rojo', 'Sin conexión: ' + r.error, { clavesEnvErp: clavesEnv, intentos: r.intentos });
  const u = filas(r, 0)[0] || {}, b = filas(r, 1);
  const sin = b.filter((x) => !x.acceso).map((x) => x.base);
  return R('sql-conexion', sin.length ? 'amarillo' : 'verde', `${r.conexion.origen} @ ${r.conexion.servidor}; login ${u.login}${u.sysadmin ? ' (sysadmin)' : ''}; sin acceso a: ${sin.join(', ') || 'ninguna'}`,
    { conexion: r.conexion, intentosPrevios: r.intentosPrevios || [], login: u.login, sysadmin: !!u.sysadmin, viewServerState: !!u.viewServerState, bases: b, clavesEnvErp: clavesEnv, envErp: path.join(erpPath(), '.env') });
}

const LECTURA = { 'sql-conexion': sqlConexion, 'db-estado': dbEstado, 'db-tamanos': dbTamanos, 'db-backups': dbBackups, 'db-bloqueos': dbBloqueos, checkdb, red, dns, puertos, 'tcp-test': tcpTest,
  eventos, 'sql-errorlog': sqlErrorlog, reinicio, hora, impresoras, procesos, disco, 'erp-logs': erpLogs, endpoints, 'erp-version': erpVersion };
const CHEQUEO = ['servicio', 'disco', 'db-estado', 'db-tamanos', 'db-backups', 'db-bloqueos', 'red', 'dns', 'puertos', 'eventos', 'sql-errorlog', 'reinicio', 'hora', 'impresoras', 'procesos', 'endpoints', 'erp-version', 'erp-logs'];

async function correr(nombre, params, erpStatus) {
  const t0 = Date.now();
  try {
    const r = nombre === 'servicio' ? await servicio(erpStatus) : await LECTURA[nombre](params || {});
    if (nombre === 'erp-logs' && r.datos) { r.datos = Object.assign({}, r.datos); if (params && params.enChequeo) delete r.datos.texto; }
    return Object.assign(r, { ms: Date.now() - t0 });
  } catch (e) { return R(nombre, 'gris', 'Error: ' + e.message, { ms: Date.now() - t0 }); }
}

// Acción firmada 'soporte': p = { check, params }
async function soporte(p, erpStatus) {
  const check = String(p.check || '');
  const params = Object.assign({}, p.params || {}, { relayTs: p.ts });
  if (check === 'chequeo' || check === 'alertas') {
    const lista = check === 'alertas' ? ['servicio', 'disco', 'db-estado', 'db-backups'] : CHEQUEO;
    const res = [];
    for (let i = 0; i < lista.length; i += 3) res.push(...await Promise.all(lista.slice(i, i + 3).map((c) => correr(c, Object.assign({ enChequeo: true }, params), erpStatus))));
    return { ok: true, soporte: check, nivel: peor(res.map((x) => x.nivel)), checks: res };
  }
  if (check === 'servicio' || LECTURA[check]) { const r = await correr(check, params, erpStatus); return { ok: true, soporte: check, nivel: r.nivel, checks: [r] }; }
  if (check === 'sql-backup') return Object.assign({ soporte: check }, await sqlBackup(params));
  if (check === 'sql-kill') return Object.assign({ soporte: check }, await sqlKill(params));
  if (check === 'sql-script') return Object.assign({ soporte: check }, await sqlScript(params));
  return { ok: false, error: `chequeo desconocido: ${check}` };
}

module.exports = { soporte, erpBuild, CHEQUEO, LECTURA: Object.keys(LECTURA).concat(['servicio']) };
