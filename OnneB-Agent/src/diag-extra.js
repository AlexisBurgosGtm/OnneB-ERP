'use strict';
// Chequeos de diagnóstico de solo lectura (v1.10.0). Cada función atrapa
// sus propios errores y nunca interrumpe el resto del diagnóstico.
const { psJson, q, activePids } = require('./ps');

const RUTAS_ERP = ['C:\\ONNEB-PLUS', 'C:\\DB-ONNE'];

function rutasInteres() {
  const set = new Set(RUTAS_ERP);
  const erp = String(process.env.ERP_INSTALL_PATH || '').trim();
  if (erp) set.add(erp);
  const sql = String(process.env.SQL_DATA_PATH || '').trim();
  if (sql) set.add(sql);
  return [...set];
}

function fmtMB(n) {
  if (!Number.isFinite(n)) return '—';
  if (n < 1024) return `${Math.round(n)} B/s`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB/s`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB/s`;
}

function fmtGb(n) {
  if (!Number.isFinite(n)) return '—';
  return `${Number(n).toFixed(Number(n) >= 10 ? 0 : 1)} GB`;
}

function cubreRuta(exclusiones, destino) {
  const t = String(destino || '').replace(/[\\/]+$/, '').toLowerCase();
  if (!t) return false;
  return (exclusiones || []).some((p) => {
    const e = String(p || '').replace(/[\\/]+$/, '').toLowerCase();
    return e && (t === e || t.startsWith(e + '\\') || e.startsWith(t + '\\'));
  });
}

function estadoAv(n) {
  const s = Number(n) >>> 0;
  const mid = (s >> 12) & 0xf;
  const sig = (s >> 4) & 0xf;
  let estado = 'desconocido';
  if (mid === 0) estado = 'inactivo';
  else if (mid === 1) estado = 'activo';
  else if (mid === 2) estado = 'en pausa';
  const firmas = sig === 0 ? 'al día' : (sig === 1 ? 'desactualizadas' : 'estado de firmas desconocido');
  return { estado, firmas, raw: s };
}

async function hardware() {
  const r = await psJson(`
$cpu = @(Get-CimInstance Win32_Processor | ForEach-Object {
  [ordered]@{
    nombre = ([string]$_.Name).Trim()
    nucleos = [int]$_.NumberOfCores
    hilos = [int]$_.NumberOfLogicalProcessors
    mhzMax = [int]$_.MaxClockSpeed
    mhzActual = [int]$_.CurrentClockSpeed
  }
})
$ram = @(Get-CimInstance Win32_PhysicalMemory | ForEach-Object {
  [ordered]@{
    fabricante = [string]$_.Manufacturer
    capacidadGB = [math]::Round(([double]$_.Capacity)/1GB, 1)
    mhz = [int]$(if ($_.ConfiguredClockSpeed) { $_.ConfiguredClockSpeed } else { $_.Speed })
    banco = [string]$_.BankLabel
    slot = [string]$_.DeviceLocator
  }
})
$os = Get-CimInstance Win32_OperatingSystem
[ordered]@{
  cpu = $cpu
  ramModulos = $ram
  ramTotalGB = [math]::Round(([double]$os.TotalVisibleMemorySize)/1MB, 1)
} | ConvertTo-Json -Depth 6 -Compress
`.trim(), 30000);
  if (!r.ok) return { ok: false, error: r.error, texto: `[HARDWARE] No se pudo leer CPU/RAM: ${r.error}\n` };
  const d = r.data || {};
  const cpus = Array.isArray(d.cpu) ? d.cpu : (d.cpu ? [d.cpu] : []);
  const mods = Array.isArray(d.ramModulos) ? d.ramModulos : [];
  const cpuTxt = cpus.length
    ? cpus.map((c) => `${c.nombre || 'CPU'} — ${c.nucleos || '?'} núcleos / ${c.hilos || '?'} hilos, máx. ${c.mhzMax ? (c.mhzMax / 1000).toFixed(2) + ' GHz' : '?'}`).join('; ')
    : 'CPU no identificada';
  const ramTxt = mods.length
    ? `${fmtGb(d.ramTotalGB)} total (${mods.map((m) => `${fmtGb(m.capacidadGB)}${m.mhz ? ' @ ' + m.mhz + ' MHz' : ''}`).join(', ')})`
    : `${fmtGb(d.ramTotalGB)} total`;
  return {
    ok: true,
    cpu: cpus,
    ramModulos: mods,
    ramTotalGB: d.ramTotalGB,
    texto: `[HARDWARE] ${cpuTxt}. RAM ${ramTxt}.\n`,
  };
}

async function ioDisco() {
  const pids = activePids().filter((n) => Number.isFinite(n)).join(',');
  const r = await psJson(`
$ex = @(${pids || ''})
function Sample-Io {
  $proc = @(Get-CimInstance Win32_PerfFormattedData_PerfProc_Process -ErrorAction SilentlyContinue |
    Where-Object { $_.Name -notin @('_Total','Idle') -and $ex -notcontains $_.IDProcess } |
    ForEach-Object {
      $tot = [double]$_.IOReadBytesPersec + [double]$_.IOWriteBytesPersec
      [ordered]@{
        nombre = [string]$_.Name
        pid = [int]$_.IDProcess
        leidos = [double]$_.IOReadBytesPersec
        escritos = [double]$_.IOWriteBytesPersec
        total = $tot
      }
    })
  $disk = @(Get-CimInstance Win32_PerfFormattedData_PerfDisk_PhysicalDisk -ErrorAction SilentlyContinue |
    ForEach-Object {
      [ordered]@{
        nombre = [string]$_.Name
        ocupadoPct = [math]::Round([double]$_.PercentDiskTime, 1)
        cola = [math]::Round([double]$_.CurrentDiskQueueLength, 2)
      }
    })
  [ordered]@{ proc = $proc; disk = $disk }
}
$s1 = Sample-Io
Start-Sleep -Seconds 4
$s2 = Sample-Io
$byPid = @{}
foreach ($p in @($s1.proc) + @($s2.proc)) {
  if (-not $p) { continue }
  $k = [string]$p.pid
  if (-not $byPid.ContainsKey($k)) { $byPid[$k] = @{ nombre=$p.nombre; pid=$p.pid; leidos=0; escritos=0; total=0; n=0 } }
  $byPid[$k].leidos += $p.leidos
  $byPid[$k].escritos += $p.escritos
  $byPid[$k].total += $p.total
  $byPid[$k].n++
}
$top = @($byPid.Values | ForEach-Object {
  $div = [math]::Max(1, $_.n)
  [ordered]@{
    nombre = $_.nombre
    pid = $_.pid
    leidos = [math]::Round($_.leidos / $div, 0)
    escritos = [math]::Round($_.escritos / $div, 0)
    total = [math]::Round($_.total / $div, 0)
  }
} | Sort-Object total -Descending | Select-Object -First 10)
$byDisk = @{}
foreach ($d in @($s1.disk) + @($s2.disk)) {
  if (-not $d) { continue }
  $k = [string]$d.nombre
  if (-not $byDisk.ContainsKey($k)) { $byDisk[$k] = @{ nombre=$d.nombre; ocupadoPct=0; cola=0; n=0 } }
  $byDisk[$k].ocupadoPct += $d.ocupadoPct
  $byDisk[$k].cola += $d.cola
  $byDisk[$k].n++
}
$disks = @($byDisk.Values | ForEach-Object {
  $div = [math]::Max(1, $_.n)
  [ordered]@{
    nombre = $_.nombre
    ocupadoPct = [math]::Round($_.ocupadoPct / $div, 1)
    cola = [math]::Round($_.cola / $div, 2)
  }
} | Sort-Object ocupadoPct -Descending)
[ordered]@{ top = $top; discos = $disks } | ConvertTo-Json -Depth 6 -Compress
`.trim(), 45000);
  if (!r.ok) return { ok: false, error: r.error, texto: `[IO] No se pudo medir I/O de disco: ${r.error}\n` };
  const d = r.data || {};
  const top = Array.isArray(d.top) ? d.top : [];
  const discos = Array.isArray(d.discos) ? d.discos : [];
  const total = discos.find((x) => String(x.nombre) === '_Total') || discos[0];
  const discosTxt = discos.length
    ? discos.map((x) => `${x.nombre}: ${x.ocupadoPct}% ocupado, cola ${x.cola}`).join('; ')
    : 'sin datos de disco físico';
  const topTxt = top.length
    ? top.slice(0, 10).map((p, i) => `${i + 1}. ${p.nombre} (PID ${p.pid}) ${fmtMB(p.total)} (R ${fmtMB(p.leidos)} / W ${fmtMB(p.escritos)})`).join('; ')
    : 'sin procesos con I/O';
  return {
    ok: true,
    top,
    discos,
    ocupadoPct: total ? total.ocupadoPct : null,
    cola: total ? total.cola : null,
    texto: `[IO] ${discosTxt}. Más I/O (promedio ~4 s): ${topTxt}.\n`,
  };
}

async function programasInicio() {
  const r = await psJson(`
$items = New-Object System.Collections.Generic.List[object]
function Estado-Approved($hive, $sub, $name) {
  try {
    $p = Join-Path $hive $sub
    $v = (Get-ItemProperty -LiteralPath $p -ErrorAction Stop).$name
    if ($null -eq $v) { return $null }
    $b = [byte[]]$v
    if ($b.Length -lt 1) { return $null }
    if ($b[0] -eq 2 -or $b[0] -eq 6) { return $true }
    if ($b[0] -eq 3 -or $b[0] -eq 7) { return $false }
    return $null
  } catch { return $null }
}
try {
  Get-CimInstance Win32_StartupCommand -ErrorAction SilentlyContinue | ForEach-Object {
    $items.Add([ordered]@{
      fuente = 'WMI'
      nombre = [string]$_.Name
      comando = [string]$_.Command
      ubicacion = [string]$_.Location
      usuario = [string]$_.User
      habilitado = $null
    })
  }
} catch {}
$runs = @(
  @{ hive='HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion'; key='Run'; approved='Explorer\\StartupApproved\\Run'; ambito='HKLM' },
  @{ hive='HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion'; key='RunOnce'; approved='Explorer\\StartupApproved\\Run'; ambito='HKLM' },
  @{ hive='HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion'; key='Run'; approved=$null; ambito='HKLM-WOW64' },
  @{ hive='HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion'; key='Run'; approved='Explorer\\StartupApproved\\Run'; ambito='HKCU' },
  @{ hive='HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion'; key='RunOnce'; approved='Explorer\\StartupApproved\\Run'; ambito='HKCU' }
)
foreach ($r in $runs) {
  $path = Join-Path $r.hive $r.key
  if (-not (Test-Path -LiteralPath $path)) { continue }
  try {
    $props = Get-ItemProperty -LiteralPath $path -ErrorAction Stop
    $props.PSObject.Properties | Where-Object { $_.Name -notmatch '^PS' } | ForEach-Object {
      $hab = $null
      if ($r.approved) { $hab = Estado-Approved $r.hive $r.approved $_.Name }
      $items.Add([ordered]@{
        fuente = $r.ambito
        nombre = [string]$_.Name
        comando = [string]$_.Value
        ubicacion = $path
        usuario = $r.ambito
        habilitado = $hab
      })
    }
  } catch {}
}
$folders = @(
  "$env:ProgramData\\Microsoft\\Windows\\Start Menu\\Programs\\Startup",
  [Environment]::GetFolderPath('Startup')
) | Where-Object { $_ } | Select-Object -Unique
foreach ($f in $folders) {
  if (-not (Test-Path -LiteralPath $f)) { continue }
  Get-ChildItem -LiteralPath $f -Force -ErrorAction SilentlyContinue | Where-Object { $_.Name -ne 'desktop.ini' } | ForEach-Object {
    $items.Add([ordered]@{
      fuente = 'CarpetaInicio'
      nombre = $_.Name
      comando = $_.FullName
      ubicacion = $f
      usuario = $(if ($f -like "$env:ProgramData*") { 'Todos' } else { 'Usuario' })
      habilitado = $true
    })
  }
}
# Deduplicar por nombre+comando
$seen = @{}
$uniq = @()
foreach ($it in $items) {
  $k = (($it.nombre + '|' + $it.comando).ToLower())
  if ($seen.ContainsKey($k)) { continue }
  $seen[$k] = $true
  $uniq += $it
}
[ordered]@{ items = $uniq; total = $uniq.Count } | ConvertTo-Json -Depth 6 -Compress
`.trim(), 45000);
  if (!r.ok) return { ok: false, error: r.error, texto: `[INICIO] No se pudo listar programas de inicio: ${r.error}\n` };
  const items = Array.isArray(r.data && r.data.items) ? r.data.items : [];
  const hab = items.filter((i) => i.habilitado === true || i.habilitado === null || typeof i.habilitado === 'undefined').length;
  const des = items.filter((i) => i.habilitado === false).length;
  const nombres = items.slice(0, 25).map((i) => {
    const st = i.habilitado === false ? ' [deshabilitado]' : '';
    return `${i.nombre}${st}`;
  }).join('; ');
  const mas = items.length > 25 ? ` (+${items.length - 25} más)` : '';
  return {
    ok: true,
    items,
    total: items.length,
    habilitados: hab,
    deshabilitados: des,
    texto: `[INICIO] ${items.length} programa(s) de inicio (${des} deshabilitado(s)). ${nombres}${mas}.\n`,
  };
}

async function tiempoArranque() {
  const r = await psJson(`
$os = Get-CimInstance Win32_OperatingSystem
$last = $null
try { $last = ([DateTime]$os.LastBootUpTime).ToString('o') } catch { $last = [string]$os.LastBootUpTime }
$upSec = $null
try { $upSec = [int]((Get-Date) - [DateTime]$os.LastBootUpTime).TotalSeconds } catch {}
$hiber = $null
try {
  $v = (Get-ItemProperty -LiteralPath 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Power' -Name HiberbootEnabled -ErrorAction Stop).HiberbootEnabled
  $hiber = [int]$v
} catch {}
$bootMs = $null
$bootError = $null
try {
  $ev = Get-WinEvent -FilterHashtable @{ LogName='Microsoft-Windows-Diagnostics-Performance/Operational'; Id=100 } -MaxEvents 1 -ErrorAction Stop
  $xml = [xml]$ev.ToXml()
  $ns = New-Object System.Xml.XmlNamespaceManager($xml.NameTable)
  $ns.AddNamespace('e', 'http://schemas.microsoft.com/win/2004/08/events/event')
  $node = $xml.SelectSingleNode('//e:EventData/e:Data[@Name="BootTime"]', $ns)
  if ($node) { $bootMs = [int64]$node.InnerText }
  if (-not $bootMs -and $ev.Properties.Count -gt 0) {
    try { $bootMs = [int64]$ev.Properties[0].Value } catch {}
  }
} catch {
  $bootError = $_.Exception.Message
}
[ordered]@{
  lastBoot = $last
  uptimeSec = $upSec
  bootMs = $bootMs
  bootError = $bootError
  hiberboot = $hiber
} | ConvertTo-Json -Depth 4 -Compress
`.trim(), 45000);
  if (!r.ok) return { ok: false, error: r.error, texto: `[ARRANQUE-TIEMPO] No se pudo leer el tiempo de arranque: ${r.error}\n` };
  const d = r.data || {};
  const parts = [];
  if (d.lastBoot) parts.push(`último encendido: ${d.lastBoot}`);
  if (Number.isFinite(d.uptimeSec)) {
    const h = Math.floor(d.uptimeSec / 3600);
    const m = Math.floor((d.uptimeSec % 3600) / 60);
    parts.push(`encendida hace ${h} h ${m} min`);
  }
  if (Number.isFinite(d.bootMs) && d.bootMs > 0) {
    const s = d.bootMs / 1000;
    parts.push(`tiempo de arranque: ${s >= 60 ? (s / 60).toFixed(1) + ' min' : Math.round(s) + ' s'} (evento 100)`);
  } else if (d.bootError) {
    parts.push(`tiempo de arranque no disponible (${String(d.bootError).slice(0, 180)})`);
  } else {
    parts.push('tiempo de arranque no disponible (bitácora Diagnostics-Performance vacía o deshabilitada)');
  }
  if (d.hiberboot === 1) parts.push('inicio rápido: activo');
  else if (d.hiberboot === 0) parts.push('inicio rápido: desactivado');
  else parts.push('inicio rápido: no se pudo leer');
  return {
    ok: true,
    lastBoot: d.lastBoot,
    uptimeSec: d.uptimeSec,
    bootMs: d.bootMs,
    bootError: d.bootError || null,
    inicioRapido: d.hiberboot === 1 ? true : (d.hiberboot === 0 ? false : null),
    texto: `[ARRANQUE-TIEMPO] ${parts.join('. ')}.\n`,
  };
}

async function antivirus() {
  const rutas = rutasInteres();
  const rutasPs = rutas.map((p) => q(p)).join(',');
  const r = await psJson(`
$avs = @()
$avErr = $null
try {
  $avs = @(Get-CimInstance -Namespace root/SecurityCenter2 -ClassName AntiVirusProduct -ErrorAction Stop | ForEach-Object {
    [ordered]@{
      nombre = [string]$_.displayName
      estado = [int]$_.productState
      ruta = [string]$_.pathToSignedProductExe
    }
  })
} catch { $avErr = $_.Exception.Message }
$def = $null
$defErr = $null
try {
  $s = Get-MpComputerStatus -ErrorAction Stop
  $quick = $null; $full = $null
  try { if ($s.QuickScanEndTime) { $quick = ([DateTime]$s.QuickScanEndTime).ToString('o') } } catch {}
  try { if ($s.FullScanEndTime) { $full = ([DateTime]$s.FullScanEndTime).ToString('o') } } catch {}
  $def = [ordered]@{
    antivirusEnabled = [bool]$s.AntivirusEnabled
    realtime = [bool]$s.RealTimeProtectionEnabled
    lastQuick = $quick
    lastFull = $full
    amEngine = [string]$s.AMEngineVersion
    avSig = [string]$s.AntivirusSignatureVersion
  }
} catch { $defErr = $_.Exception.Message }
$excl = $null
$exclErr = $null
try {
  $p = Get-MpPreference -ErrorAction Stop
  $excl = [ordered]@{
    paths = @($p.ExclusionPath)
    procesos = @($p.ExclusionProcess)
    extensiones = @($p.ExclusionExtension)
  }
} catch { $exclErr = $_.Exception.Message }
$sqlDirs = @()
try {
  $sqlDirs = @(Get-ChildItem -LiteralPath 'C:\\Program Files\\Microsoft SQL Server' -Directory -ErrorAction SilentlyContinue |
    ForEach-Object { Get-ChildItem -LiteralPath $_.FullName -Directory -Filter 'MSSQL*' -ErrorAction SilentlyContinue } |
    ForEach-Object { Join-Path $_.FullName 'MSSQL\\DATA' } |
    Where-Object { Test-Path -LiteralPath $_ })
} catch {}
$interes = @(${rutasPs})
[ordered]@{
  productos = $avs
  avError = $avErr
  defender = $def
  defenderError = $defErr
  exclusiones = $excl
  exclusionesError = $exclErr
  sqlDirs = $sqlDirs
  rutasInteres = $interes
} | ConvertTo-Json -Depth 6 -Compress
`.trim(), 45000);
  if (!r.ok) return { ok: false, error: r.error, texto: `[ANTIVIRUS] No se pudo consultar el antivirus: ${r.error}\n` };
  const d = r.data || {};
  const productos = (Array.isArray(d.productos) ? d.productos : []).map((p) => ({ ...p, ...estadoAv(p.estado) }));
  const sqlDirs = Array.isArray(d.sqlDirs) ? d.sqlDirs : [];
  const rutasChk = [...new Set([...(d.rutasInteres || rutas), ...sqlDirs])];
  const partes = [];
  if (productos.length) {
    partes.push(productos.map((p) => `${p.nombre} (${p.estado}, firmas ${p.firmas})`).join('; '));
  } else if (d.avError) {
    partes.push(`Security Center no disponible: ${String(d.avError).slice(0, 160)}`);
  } else {
    partes.push('ningún producto de antivirus reportado por Security Center');
  }
  if (d.defender) {
    const df = d.defender;
    const scans = [];
    if (df.lastQuick) scans.push(`último análisis rápido: ${df.lastQuick}`);
    if (df.lastFull) scans.push(`último análisis completo: ${df.lastFull}`);
    partes.push(`Defender: tiempo real ${df.realtime ? 'sí' : 'no'}, antivirus ${df.antivirusEnabled ? 'activo' : 'inactivo'}${scans.length ? ' (' + scans.join('; ') + ')' : ''}`);
  } else if (d.defenderError) {
    partes.push(`Defender no se pudo consultar: ${String(d.defenderError).slice(0, 160)}`);
  }
  let exclusiones = null;
  let cubiertas = [];
  let faltantes = [];
  if (d.exclusiones) {
    exclusiones = {
      paths: Array.isArray(d.exclusiones.paths) ? d.exclusiones.paths.filter(Boolean) : [],
      procesos: Array.isArray(d.exclusiones.procesos) ? d.exclusiones.procesos.filter(Boolean) : [],
      extensiones: Array.isArray(d.exclusiones.extensiones) ? d.exclusiones.extensiones.filter(Boolean) : [],
    };
    cubiertas = rutasChk.filter((p) => cubreRuta(exclusiones.paths, p));
    faltantes = rutasChk.filter((p) => !cubreRuta(exclusiones.paths, p));
    const n = exclusiones.paths.length;
    partes.push(`exclusiones de ruta: ${n}${n ? ' (' + exclusiones.paths.slice(0, 12).join('; ') + (n > 12 ? '…' : '') + ')' : ''}`);
    if (faltantes.length) partes.push(`NO están excluidas: ${faltantes.join('; ')}`);
    else if (rutasChk.length) partes.push(`carpetas ERP/SQL revisadas sí están en exclusiones: ${cubiertas.join('; ')}`);
  } else {
    const motivo = d.exclusionesError ? String(d.exclusionesError).slice(0, 220) : 'sin permiso o política de administrador';
    partes.push(`no se pudieron leer las exclusiones de Defender (${motivo})`);
  }
  return {
    ok: true,
    productos,
    defender: d.defender || null,
    defenderError: d.defenderError || null,
    exclusiones,
    exclusionesError: d.exclusionesError || null,
    rutasRevisadas: rutasChk,
    cubiertas,
    faltantes,
    texto: `[ANTIVIRUS] ${partes.join('. ')}.\n`,
  };
}

async function todos() {
  const out = { hardware: null, io: null, inicio: null, arranqueTiempo: null, antivirus: null };
  const textos = [];
  const pasos = [
    ['hardware', hardware],
    ['io', ioDisco],
    ['inicio', programasInicio],
    ['arranqueTiempo', tiempoArranque],
    ['antivirus', antivirus],
  ];
  for (const [k, fn] of pasos) {
    try {
      out[k] = await fn();
    } catch (e) {
      out[k] = { ok: false, error: e.message, texto: `[${k.toUpperCase()}] Falló: ${e.message}\n` };
    }
    if (out[k] && out[k].texto) textos.push(out[k].texto);
  }
  return { datos: out, texto: textos.join('') };
}

module.exports = { hardware, ioDisco, programasInicio, tiempoArranque, antivirus, todos, cubreRuta, estadoAv, rutasInteres };
