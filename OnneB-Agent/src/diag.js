'use strict';
// ===========================================================================
// DIAGNÓSTICO DIARIO DEL AGENTE (v1.3.0)
// Escribe en <agente>/diagnostico/AAAA-MM-DD.log, en español sencillo:
//   [PC]      apagados, reinicios, pantallazos azules, hora de encendido
//   [ERP]     paradas / arranques / caídas del servicio del ERP; [ERP-WEB] chequeo web
//   [SQL]     paradas / arranques de SQL Server (solo estado, sin métricas)
//   [ARRANQUE] UEFI/Legacy, partición GPT/MBR del disco del sistema, Secure Boot (útil al formatear)
//   [DISCO]   salud del disco (BUENA / REGULAR / MALA) explicada
//   [RECURSOS] RAM / CPU / procesos que más consumen; [ALERTA] si pasan el umbral
//   [HARDWARE]/[IO]/[INICIO]/[ARRANQUE-TIEMPO]/[ANTIVIRUS] chequeos de solo lectura (v1.10.0)
//   [VPN]     ZeroTier y alcance al relay; [CONEXION] conexión WebSocket al relay
//   [RESUMEN] resumen del día
// Todo con timeouts y try/catch: un fallo de diagnóstico NUNCA tumba al agente.
// ===========================================================================
const net = require('net');
const { psJson, q, activePids } = require('./ps');
const extra = require('./diag-extra');
const L = require('./diaglog');
const svcs = require('./services');
const logger = require('./logger');

const num = (v, d) => { const n = parseFloat(v); return Number.isFinite(n) && n > 0 ? n : d; };
const CFG = {
  enabled: String(process.env.DIAG_ENABLED || 'true').toLowerCase() !== 'false',
  retentionDays: num(process.env.DIAG_RETENTION_DAYS, 60),
  serviceMin: num(process.env.DIAG_SERVICE_INTERVAL_MIN, 5),
  diskMin: num(process.env.DIAG_DISK_INTERVAL_MIN, 60),
  resourceMin: num(process.env.DIAG_RESOURCE_INTERVAL_MIN, 10),
  vpnMin: num(process.env.DIAG_VPN_INTERVAL_MIN, 5),
  alertPct: num(process.env.DIAG_ALERT_PCT, 90),
  ztService: process.env.ZEROTIER_SERVICE || 'ZeroTierOneService',
};

// Genérico vía .env (sirve para OnneB u otro proyecto, ej. SUPERMAS):
//   SERVICE_NAME      servicio de Windows de la app (por defecto el de config)
//   ERP_PROCESS_NAME  proceso a medir en RAM/CPU, sin .exe (por defecto OnneB-Server)
//   APP_LABEL         etiqueta de la app en la bitácora (por defecto ERP)
const RX_PROC = /^[A-Za-z0-9_.\-]{1,64}$/;
const PROC_NAME = (() => { const v = String(process.env.ERP_PROCESS_NAME || '').trim().replace(/\.exe$/i, ''); return RX_PROC.test(v) ? v : 'OnneB-Server'; })();
const APP = (() => { const v = String(process.env.APP_LABEL || '').trim(); return /^[A-Za-z0-9_\-]{1,20}$/.test(v) ? v : 'ERP'; })();
let ctx = { serviceName: (() => { try { return require('./config').config.serviceName; } catch (_) { return process.env.SERVICE_NAME || 'OnneB-ERP'; } })(), serverUrl: '', version: '?' };
let st = {};
const busy = {};
const fmtPct = (x) => `${Math.round(x)} %`;
const gb = (b) => (Number(b) / 1073741824);
const fmtGb = (b) => `${gb(b) >= 100 ? Math.round(gb(b)) : gb(b).toFixed(1)} GB`;

function save() { L.saveState(st); }
function w(cat, msg, opts) { return L.write(cat, msg, opts); }

async function guarded(name, fn) {
  if (busy[name]) return null;
  busy[name] = true;
  try { return await fn(); }
  catch (e) { try { w('DIAG', `No se pudo completar la revisión "${name}": ${e.message}`); } catch (_) {} return null; }
  finally { busy[name] = false; }
}

// ------------------------- estadísticas del día -------------------------
function stats() {
  const hoy = L.fechaLocal();
  if (!st.stats || st.stats.fecha !== hoy) {
    if (st.stats && st.stats.fecha && st.resumenEscrito !== st.stats.fecha) escribirResumen(st.stats, true);
    st.stats = { fecha: hoy, ram: null, cpu: null, disco: null, erpParadas: 0, reinicios: 0, inesperados: 0, vpnCaidas: 0, saludDisco: st.ultimaSaludDisco || null };
  }
  return st.stats;
}
function acum(key, v) {
  if (!Number.isFinite(v)) return;
  const s = stats();
  const a = s[key] || { min: v, max: v, sum: 0, n: 0 };
  a.min = Math.min(a.min, v); a.max = Math.max(a.max, v); a.sum += v; a.n++;
  s[key] = a;
}
function mmm(a) { return a && a.n ? `mín ${fmtPct(a.min)}, prom ${fmtPct(a.sum / a.n)}, máx ${fmtPct(a.max)} (${a.n} muestras)` : 'sin datos'; }

function escribirResumen(s, atrasado) {
  try {
    const up = st.bootIso ? L.duracion((Date.now() - Date.parse(st.bootIso)) / 1000) : '?';
    const txt =
      `Resumen del día ${s.fecha}${atrasado ? ' (escrito al iniciar el día siguiente)' : ''}\n` +
      `RAM usada: ${mmm(s.ram)}\n` +
      `CPU: ${mmm(s.cpu)}\n` +
      `Disco del sistema usado: ${mmm(s.disco)}\n` +
      `Salud del disco: ${s.saludDisco || 'sin revisar'}\n` +
      `Paradas del ${APP}: ${s.erpParadas} | Encendidos/reinicios de la PC: ${s.reinicios} (apagados inesperados: ${s.inesperados}) | Caídas de VPN: ${s.vpnCaidas}\n` +
      `PC encendida desde ${st.bootIso ? L.fechaHoraCorta(new Date(st.bootIso)) : '?'} (lleva ${up})`;
    const prom = (a) => (a && a.n ? { min: Math.round(a.min), prom: Math.round(a.sum / a.n), max: Math.round(a.max), n: a.n } : null);
    const data = { fecha: s.fecha, ram: prom(s.ram), cpu: prom(s.cpu), disco: prom(s.disco), saludDisco: s.saludDisco || null,
      erpParadas: s.erpParadas, reinicios: s.reinicios, inesperados: s.inesperados, vpnCaidas: s.vpnCaidas, bootIso: st.bootIso || null };
    if (atrasado) L.writeToDate(s.fecha, 'RESUMEN', txt, data); else w('RESUMEN', txt, { data });
    st.resumenEscrito = s.fecha;
    save();
  } catch (_) {}
}

// ------------------------- 1) eventos del sistema -------------------------
const PROC_AMIGABLE = [
  [/winlogon\.exe/i, 'el usuario desde el menú Inicio o Ctrl+Alt+Supr'],
  [/explorer\.exe/i, 'el usuario desde el menú Inicio'],
  [/shutdown\.exe/i, 'el comando "shutdown"'],
  [/TrustedInstaller|wuauclt|MoUsoCoreWorker|UsoClient|svchost\.exe \(.*\)|WindowsUpdate/i, 'Windows Update / servicios de Windows'],
  [/RuntimeBroker\.exe/i, 'el usuario (RuntimeBroker, menú Inicio)'],
];
function quienApago(proc) {
  for (const [rx, t] of PROC_AMIGABLE) if (rx.test(proc)) return `${t} [${proc}]`;
  return proc;
}

function traducirEvento(e, dispMap) {
  const p = e.props || [];
  const hora = new Date(e.t);
  const hh = `${L.fechaHoraCorta(hora)}`;
  switch (e.id) {
    case 1074: {
      const tipo = String(p[4] || '').toLowerCase();
      const accion = /reinic|restart/.test(tipo) ? 'REINICIAR' : /apag|power off|shut/.test(tipo) ? 'APAGAR' : (p[4] || 'apagar/reiniciar');
      let s = `${hh}: ${quienApago(p[0] || '?')} pidió ${accion} el equipo`;
      if (p[6]) s += ` (usuario ${p[6]})`;
      if (p[2]) s += `. Motivo: ${p[2]}`;
      if (p[5]) s += `. Comentario: ${p[5]}`;
      return { cat: 'PC', msg: s + '.' };
    }
    case 6008:
      return { cat: 'PC', msg: `${hh}: el apagado anterior (${p[1] || ''} ${p[0] || ''}) fue INESPERADO: corte de luz, se presionó el botón de encendido o el equipo se colgó.`, inesperado: true };
    case 41: {
      const iBc = (e.names || []).indexOf('BugcheckCode');
      const bc = parseInt(iBc >= 0 ? p[iBc] : p[0], 10);
      return { cat: 'PC', msg: `${hh}: Windows arrancó sin haberse apagado correctamente (Kernel-Power 41)${bc ? `; además hubo un error grave de sistema (código ${bc}, pantalla azul)` : ': típico de corte de luz, equipo colgado o botón de encendido sostenido'}.`, inesperado: true };
    }
    case 1001:
      return { cat: 'PC', msg: `${hh}: el equipo tuvo una PANTALLA AZUL (error ${p[0] || '?'}) y se reinició.`, inesperado: true };
    case 12:
      return { cat: 'PC', msg: `${hh}: Windows INICIÓ (arranque del sistema operativo).` };
    case 13:
      return { cat: 'PC', msg: `${hh}: Windows se está APAGANDO (cierre del sistema operativo).` };
    case 6005:
      return { cat: 'PC', msg: `${hh}: el equipo ENCENDIÓ (arrancó el registro de eventos de Windows).`, arranque: true };
    case 6006:
      return { cat: 'PC', msg: `${hh}: el equipo se APAGÓ correctamente (se detuvo el registro de eventos).` };
    case 7034: case 7031: case 7036: {
      let svc = null;
      if (e.bin) svc = String(e.bin).split('/')[0];
      const byDisp = dispMap[p[0]];
      if (byDisp) svc = byDisp;
      const esErp = String(svc || '').toLowerCase() === ctx.serviceName.toLowerCase();
      const cat = esErp ? APP : 'SQL';
      const nombre = `${p[0] || svc}${svc && svc !== p[0] ? ` (${svc})` : ''}`;
      if (e.id === 7034) return { cat, msg: `${hh}: el servicio ${nombre} se CAYÓ (terminó inesperadamente; ya van ${p[1] || '?'} veces).`, parada: esErp };
      if (e.id === 7031) return { cat, msg: `${hh}: el servicio ${nombre} terminó inesperadamente; Windows aplicará la recuperación configurada.`, parada: esErp };
      const code = e.bin && String(e.bin).split('/')[1];
      const estTxt = String(p[1] || '').toLowerCase();
      const corriendo = code === '4' || (!code && /ejecu|running/.test(estTxt));
      const detenido = code === '1' || (!code && /deten|stopped/.test(estTxt));
      if (corriendo) return { cat, msg: `${hh}: el servicio ${nombre} ARRANCÓ (Windows).` };
      if (detenido) return { cat, msg: `${hh}: el servicio ${nombre} se DETUVO (Windows).`, parada: esErp };
      return { cat, msg: `${hh}: el servicio ${nombre} cambió a "${p[1] || code}".` };
    }
    default:
      return { cat: 'PC', msg: `${hh}: evento ${e.id} de ${e.prov}.` };
  }
}

// Script de lectura de eventos del registro System (independiente del idioma):
// - Get-WinEvent -FilterHashtable ... -ErrorAction SilentlyContinue; "no hay eventos" NO es error.
// - Cada evento se convierte con ToXml(): campos planos (Data/param), hora ISO UTC, RecordId.
// - Si Get-WinEvent falla de verdad, respaldo con wevtutil qe /f:xml.
// Devuelve { now, metodo, raw{id:n}, events[], errs[], boot, disp[] }.
const EV_IDS = [12, 13, 1074, 6005, 6006, 6008, 41, 1001, 7034, 7036, 7031];
function scriptEventos(desdeIso, nombres) {
  return `
$now = (Get-Date).ToUniversalTime()
$since = [datetime]::Parse(${q(desdeIso)}, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::RoundtripKind).ToUniversalTime()
$names = @(${nombres.map(q).join(',')})
$disp = @(foreach ($n in $names) { try { $s = Get-Service -Name $n -ErrorAction Stop; [pscustomobject]@{ n = [string]$s.Name; d = [string]$s.DisplayName } } catch {} })
$dn = @($disp | ForEach-Object { $_.d })
$ids = @(${EV_IDS.join(',')})
$prov = @{ '12'='Microsoft-Windows-Kernel-General'; '13'='Microsoft-Windows-Kernel-General'; '1074'='User32'; '6005'='EventLog'; '6006'='EventLog'; '6008'='EventLog'; '41'='Microsoft-Windows-Kernel-Power'; '1001'='BugCheck|Microsoft-Windows-WER-SystemErrorReporting'; '7034'='Service Control Manager'; '7036'='Service Control Manager'; '7031'='Service Control Manager' }
$raw = @{}; $errs = New-Object System.Collections.Generic.List[string]; $xmls = New-Object System.Collections.Generic.List[string]
$metodo = 'Get-WinEvent'; $nev = 0
function Keep($k, $p, $p0) {
  if (-not $prov.ContainsKey($k)) { return $false }
  if ($p -notmatch ('^(' + $prov[$k] + ')$')) { return $false }
  if (('7034','7036','7031') -contains $k -and ($dn -notcontains $p0)) { return $false }
  return $true
}
try {
  $gwe = $null
  $ev = @(Get-WinEvent -FilterHashtable @{ LogName = 'System'; Id = $ids; StartTime = $since.ToLocalTime() } -MaxEvents 5000 -ErrorAction SilentlyContinue -ErrorVariable gwe)
  foreach ($x in @($gwe)) { if ($x -and ([string]$x.FullyQualifiedErrorId) -notmatch 'NoMatchingEventsFound') { $errs.Add('Get-WinEvent: ' + $x.Exception.Message) } }
  foreach ($e in $ev) {
    $nev++
    $k = [string]$e.Id; $raw[$k] = 1 + [int]$raw[$k]
    $p0 = ''; try { $p0 = [string]$e.Properties[0].Value } catch {}
    if (-not (Keep $k ([string]$e.ProviderName) $p0)) { continue }
    try { $xmls.Add($e.ToXml()) } catch { $errs.Add('ToXml: ' + $_.Exception.Message) }
  }
} catch { if (([string]$_.FullyQualifiedErrorId) -notmatch 'NoMatchingEventsFound') { $errs.Add('Get-WinEvent: ' + $_.Exception.Message) } }
if ($errs.Count -gt 0 -and $nev -eq 0) {
  $metodo = 'wevtutil'
  try {
    $qx = '*[System[(' + (($ids | ForEach-Object { "EventID=$_" }) -join ' or ') + ") and TimeCreated[@SystemTime>='" + $since.ToString('yyyy-MM-ddTHH:mm:ss.fffZ', [Globalization.CultureInfo]::InvariantCulture) + "']]]"
    $o = & wevtutil.exe qe System "/q:$qx" /f:xml /c:5000 2>&1
    if ($LASTEXITCODE -ne 0) { $errs.Add('wevtutil: ' + (($o | ForEach-Object { [string]$_ }) -join ' ')) }
    else {
      $doc = [xml]('<E>' + (($o | ForEach-Object { [string]$_ }) -join '') + '</E>')
      foreach ($node in @($doc.DocumentElement.ChildNodes)) {
        if ($node.LocalName -ne 'Event') { continue }
        $sys = $node.System; $id = $sys.EventID; if ($id -is [Xml.XmlElement]) { $id = $id.InnerText }
        $k = [string]$id; $raw[$k] = 1 + [int]$raw[$k]
        $p0 = ''; $d0 = @($node.EventData.Data)[0]; if ($d0 -is [Xml.XmlElement]) { $p0 = $d0.InnerText } elseif ($d0) { $p0 = [string]$d0 }
        if (-not (Keep $k ([string]$sys.Provider.Name) $p0)) { continue }
        $xmls.Add($node.OuterXml)
      }
    }
  } catch { $errs.Add('wevtutil: ' + $_.Exception.Message) }
}
$out = foreach ($s in $xmls) {
  try {
    $x = [xml]$s; $sys = $x.Event.System
    $id = $sys.EventID; if ($id -is [Xml.XmlElement]) { $id = $id.InnerText }
    $data = @(); $dnames = @()
    foreach ($d in @($x.Event.EventData.Data)) { if ($d -is [Xml.XmlElement]) { $data += [string]$d.InnerText; $dnames += [string]$d.GetAttribute('Name') } elseif ($null -ne $d) { $data += [string]$d; $dnames += '' } }
    $bin = $null; $h = [string]$x.Event.EventData.Binary
    if ($h -and ($h.Length % 2) -eq 0) { try { $b = New-Object byte[] ($h.Length / 2); for ($i = 0; $i -lt $b.Length; $i++) { $b[$i] = [Convert]::ToByte($h.Substring($i * 2, 2), 16) }; $bin = [Text.Encoding]::Unicode.GetString($b).Trim([char]0) } catch {} }
    $t = ([datetime]::Parse([string]$sys.TimeCreated.SystemTime, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::RoundtripKind)).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ss.fffZ', [Globalization.CultureInfo]::InvariantCulture)
    [pscustomobject]@{ id = [int]$id; prov = [string]$sys.Provider.Name; t = $t; rid = [long]$sys.EventRecordID; props = $data; names = $dnames; bin = $bin }
  } catch { $errs.Add('XML: ' + $_.Exception.Message) }
}
$boot = $null; try { $boot = (Get-CimInstance Win32_OperatingSystem -ErrorAction Stop).LastBootUpTime.ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ss.fffZ', [Globalization.CultureInfo]::InvariantCulture) } catch { $errs.Add('hora de encendido: ' + $_.Exception.Message) }
@{ now = $now.ToString('yyyy-MM-ddTHH:mm:ss.fffZ', [Globalization.CultureInfo]::InvariantCulture); metodo = $metodo; raw = $raw; events = @($out); errs = @($errs); boot = $boot; disp = @($disp) } | ConvertTo-Json -Depth 5 -Compress
`;
}

const ID_TXT = { 12: 'inicio de Windows', 13: 'apagado de Windows', 1074: 'apagado/reinicio pedido', 6005: 'arranque', 6006: 'apagado limpio', 6008: 'apagado inesperado', 41: 'Kernel-Power', 1001: 'pantalla azul', 7034: 'caída de servicio', 7036: 'cambio de estado de servicio', 7031: 'servicio terminó inesperadamente' };

async function revisarEventos(primeraVez) {
  const nombres = [ctx.serviceName, ...((st.sqlNombres) || [])];
  // Marcador propio de v1.3.1 (ignora el de 1.3.0). Primera vez: 24 h atrás.
  const bm = st.evBookmark || null;
  const desdeIso = bm ? new Date(Date.parse(bm.t) - 1000).toISOString() : new Date(Date.now() - 24 * 3600 * 1000).toISOString();
  const r = await psJson(scriptEventos(desdeIso, nombres), 90000);
  if (!r.ok) { w('DIAG', `ERROR leyendo el registro de eventos de Windows: ${r.error}`); return; }
  const d = r.data || {};
  const errs = [].concat(d.errs || []).filter(Boolean);
  const dispMap = {};
  for (const x of [].concat(d.disp || [])) if (x && x.d) dispMap[x.d] = x.n;

  let evs = [].concat(d.events || []).filter(Boolean);
  const lastT = bm ? Date.parse(bm.t) : 0;
  const lastIds = new Set((bm && bm.ids) || []);
  evs = evs.filter((e) => { const t = Date.parse(e.t); return Number.isFinite(t) && t >= lastT && !lastIds.has(e.rid); });
  evs.sort((a, b) => Date.parse(a.t) - Date.parse(b.t) || a.rid - b.rid);

  if (primeraVez) {
    const raw = d.raw || {};
    const cuenta = EV_IDS.map((id) => `${id} ${ID_TXT[id]}: ${raw[id] || 0}`).join(', ');
    w('DIAG', `Lectura de eventos de Windows (${d.metodo || '?'}) desde ${L.fechaHoraCorta(new Date(desdeIso))}${bm ? ' (desde la última revisión)' : ' (primera revisión: últimas 24 h)'}: ` +
      `${cuenta}. Servicios vigilados: ${Object.keys(dispMap).map((k) => `${dispMap[k]} = "${k}"`).join(', ') || 'ninguno resuelto'}. ` +
      `Eventos nuevos a registrar: ${evs.length}.${errs.length ? '' : ' Sin errores.'}`);
  }
  const errTxt = errs.join(' | ').slice(0, 600);
  if (errs.length && (primeraVez || st.evUltimoError !== errTxt)) w('DIAG', `ERROR en la lectura de eventos: ${errTxt}`);
  st.evUltimoError = errs.length ? errTxt : null;

  // Hora de encendido / tiempo en línea.
  if (d.boot) {
    const bootPrev = st.bootIso;
    st.bootIso = d.boot;
    const up = L.duracion((Date.now() - Date.parse(d.boot)) / 1000);
    if (primeraVez) w('PC', `Encendida desde ${L.fechaHoraCorta(new Date(d.boot))} (lleva ${up} sin reiniciarse).`);
    if (bootPrev && Math.abs(Date.parse(bootPrev) - Date.parse(d.boot)) > 120000) {
      w('PC', `La PC se reinició desde la última revisión: antes encendida desde ${L.fechaHoraCorta(new Date(bootPrev))}, ahora desde ${L.fechaHoraCorta(new Date(d.boot))}.`);
    }
  }

  const hoy = L.fechaLocal();
  for (const e of evs) {
    try {
      const t = traducirEvento(e, dispMap);
      w(t.cat, t.msg);
      if (L.fechaLocal(new Date(e.t)) === hoy) {
        const s = stats();
        if (t.arranque) s.reinicios++;
        if (t.inesperado && e.id !== 1001) s.inesperados++;
        if (t.parada) s.erpParadas++;
      }
    } catch (_) {}
  }

  // Avanzar el marcador solo si la lectura fue buena (o trajo eventos).
  const nowT = Date.parse(d.now) || Date.now();
  if (!errs.length || evs.length) {
    const maxT = evs.length ? Math.max(...evs.map((e) => Date.parse(e.t))) : 0;
    const nuevoT = errs.length ? maxT : Math.max(maxT, nowT - 30000, lastT);
    const solapados = [];
    // ids de eventos (ya registrados) con hora >= nuevo marcador, para no repetirlos
    for (const e of [].concat(d.events || [])) if (e && Date.parse(e.t) >= nuevoT) solapados.push(e.rid);
    st.evBookmark = { t: new Date(nuevoT).toISOString(), ids: [...new Set(solapados)] };
  }
  delete st.eventosDesde; delete st.eventosIds;
  save();
}

// ------------------------- 2) servicios (ERP + SQL) -------------------------
const ESTADO = { running: 'en ejecución', stopped: 'detenido', 'start pending': 'iniciando', 'stop pending': 'deteniéndose', paused: 'en pausa' };
const est = (s) => ESTADO[String(s || '').toLowerCase()] || String(s || 'desconocido');

async function revisarServicios() {
  const r = await svcs.getServices({ names: [ctx.serviceName], autoSql: true });
  if (!r.ok) { w('DIAG', `No se pudo consultar los servicios: ${r.error}`); return; }
  st.svc = st.svc || {};
  const vistos = new Set();
  const sqlNombres = [];
  for (const s of r.services) {
    const esErp = s.name.toLowerCase() === ctx.serviceName.toLowerCase();
    if (!esErp) sqlNombres.push(s.name);
    vistos.add(s.name);
    const prev = st.svc[s.name];
    const cat = esErp ? APP : 'SQL';
    if (!prev) {
      w(cat, `Servicio ${s.name} (${s.displayName}): ${est(s.state)}, inicio ${s.startMode}${s.uptimeSec != null ? `, en línea hace ${L.duracion(s.uptimeSec)}` : ''}.`);
    } else if (prev.state !== s.state) {
      const desde = prev.since ? ` (estuvo ${est(prev.state)} ${L.duracion((Date.now() - prev.since) / 1000)})` : '';
      w(cat, `El servicio ${s.name} pasó de "${est(prev.state)}" a "${est(s.state)}"${desde}.`);
    } else if (prev.pid && s.pid && prev.pid !== s.pid && String(s.state).toLowerCase() === 'running') {
      w(cat, `El servicio ${s.name} se reinició entre revisiones (PID ${prev.pid} → ${s.pid}).`);
    }
    st.svc[s.name] = { state: s.state, pid: s.pid, since: (!prev || prev.state !== s.state) ? Date.now() : prev.since };
  }
  for (const n of Object.keys(st.svc)) {
    if (!vistos.has(n)) { w(n.toLowerCase() === ctx.serviceName.toLowerCase() ? APP : 'SQL', `El servicio ${n} ya no aparece en Windows (¿desinstalado?).`); delete st.svc[n]; }
  }
  if (!r.services.some((s) => s.name.toLowerCase() === ctx.serviceName.toLowerCase()) && !st.erpNoExisteAvisado) {
    w(APP, `No se encontró el servicio ${ctx.serviceName} en esta PC (revise SERVICE_NAME).`);
    st.erpNoExisteAvisado = true;
  }
  st.sqlNombres = sqlNombres;

  // Chequeo web del ERP (solo transiciones).
  const url = svcs.healthUrl();
  const h = await svcs.checkHttp(url, 5000);
  const prevOk = st.webOk;
  if (prevOk === undefined) {
    w(`${APP}-WEB`, h.ok ? `La web del ${APP} responde (${url}, HTTP ${h.code}, ${h.ms} ms).` : `La web del ${APP} NO responde (${url}: ${h.error || 'HTTP ' + h.code}).`);
    st.webDesde = Date.now();
  } else if (prevOk !== h.ok) {
    const dur = st.webDesde ? L.duracion((Date.now() - st.webDesde) / 1000) : '?';
    w(`${APP}-WEB`, h.ok ? `La web del ${APP} volvió a responder (HTTP ${h.code}) tras ${dur} sin responder.` : `La web del ${APP} dejó de responder (${url}: ${h.error || 'HTTP ' + h.code}).`);
    st.webDesde = Date.now();
  }
  st.webOk = h.ok;
  save();
}

// ------------------------- 3) salud del disco -------------------------
const EVT_DISCO = {
  'disk-7': 'sectores dañados (bloques defectuosos) en el disco',
  'disk-11': 'errores de la controladora al leer/escribir',
  'disk-51': 'errores al leer/escribir durante la paginación',
  'disk-153': 'lecturas/escrituras que tuvieron que reintentarse (el disco tardó en responder)',
  'ntfs-55': 'daños en la estructura del sistema de archivos',
  'ntfs-98': 'un volumen necesita revisión (chkdsk)',
  'ntfs-137': 'errores en el registro de transacciones de NTFS',
  'volmgr-161': 'no se pudo crear el archivo de volcado de memoria',
};
const SALUD_TXT = { healthy: 'saludable', warning: 'con ADVERTENCIA', unhealthy: 'NO saludable', unknown: 'desconocido' };

async function saludDisco() {
  const script =
    `$r = @{ discos=@(); predict=$null; predictError=$null; eventos=@(); volumenes=@(); pdError=$null }; ` +
    `try { $r.discos = @(Get-PhysicalDisk -ErrorAction Stop | ForEach-Object { $d = $_; $rc = $null; ` +
    `try { $rc = $d | Get-StorageReliabilityCounter -ErrorAction Stop } catch {} ; ` +
    `[pscustomobject]@{ id=[string]$d.DeviceId; modelo=[string]$d.FriendlyName; media=[string]$d.MediaType; bus=[string]$d.BusType; salud=[string]$d.HealthStatus; ` +
    `operativo=(@($d.OperationalStatus) | ForEach-Object { [string]$_ }) -join ', '; tam=[double]$d.Size; ` +
    `temp=$(if ($rc) { $rc.Temperature } else { $null }); tempMax=$(if ($rc) { $rc.TemperatureMax } else { $null }); desgaste=$(if ($rc) { $rc.Wear } else { $null }); ` +
    `errLect=$(if ($rc) { $rc.ReadErrorsTotal } else { $null }); errLectNC=$(if ($rc) { $rc.ReadErrorsUncorrected } else { $null }); ` +
    `errEscr=$(if ($rc) { $rc.WriteErrorsTotal } else { $null }); errEscrNC=$(if ($rc) { $rc.WriteErrorsUncorrected } else { $null }); horas=$(if ($rc) { $rc.PowerOnHours } else { $null }); rc=[bool]$rc } }) } catch { $r.pdError = $_.Exception.Message } ` +
    `try { $r.predict = @(Get-CimInstance -Namespace root\\wmi -ClassName MSStorageDriver_FailurePredictStatus -ErrorAction Stop | ForEach-Object { [pscustomobject]@{ inst=[string]$_.InstanceName; falla=[bool]$_.PredictFailure; razon=[int]$_.Reason } }) } catch { $r.predictError = $_.Exception.Message } ` +
    `try { $since = (Get-Date).AddDays(-7); $r.eventos = @(Get-WinEvent -FilterHashtable @{ LogName='System'; Id=7,11,51,153,55,98,137,161; StartTime=$since } -MaxEvents 2000 -ErrorAction Stop | ` +
    `Where-Object { $_.ProviderName -match '^(disk|Ntfs|Microsoft-Windows-Ntfs|volmgr)$' -and $_.Level -le 3 } | ForEach-Object { [pscustomobject]@{ id=$_.Id; prov=[string]$_.ProviderName; t=$_.TimeCreated.ToUniversalTime().ToString('o') } }) } catch {} ` +
    `try { $r.volumenes = @(Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' | ForEach-Object { [pscustomobject]@{ letra=[string]$_.DeviceID; nombre=[string]$_.VolumeName; tam=[double]$_.Size; libre=[double]$_.FreeSpace } }) } catch {} ` +
    `$r | ConvertTo-Json -Depth 5 -Compress`;
  const r = await psJson(script, 90000);
  if (!r.ok) {
    const t = w('DISCO', `Salud del disco: NO SE PUDO REVISAR\nNo se pudieron leer los datos del disco: ${r.error}`, { nivel: 'aviso', data: { salud: null, error: r.error } });
    return { nivel: null, texto: t };
  }
  const d = r.data || {};
  const discos = [].concat(d.discos || []).filter(Boolean);
  const predict = d.predict ? [].concat(d.predict).filter(Boolean) : null;
  const eventos = [].concat(d.eventos || []).filter(Boolean);
  const vols = [].concat(d.volumenes || []).filter(Boolean);

  let nivel = 0; // 0 BUENA, 1 REGULAR, 2 MALA
  const motivos = [];
  const sube = (n, m) => { nivel = Math.max(nivel, n); motivos.push(m); };
  const lineas = [];

  // Discos físicos.
  if (!discos.length) lineas.push(`No se pudo listar los discos físicos${d.pdError ? ` (${d.pdError})` : ''}.`);
  let smartNoDisp = true;
  discos.forEach((k) => {
    const media = /ssd/i.test(k.media) ? 'SSD' : /hdd/i.test(k.media) ? 'HDD (disco mecánico)' : (k.media && k.media !== 'Unspecified' ? k.media : 'tipo no informado');
    const salud = String(k.salud || 'Unknown').toLowerCase();
    let l = `Disco ${k.id}: ${k.modelo || '?'} — ${media}${k.bus ? ', ' + k.bus : ''}, ${fmtGb(k.tam)}. Estado de Windows: ${SALUD_TXT[salud] || k.salud}, operativo: ${k.operativo || '?'}.`;
    if (salud === 'unhealthy') sube(2, `Windows marca el disco ${k.id} como NO saludable`);
    else if (salud === 'warning') sube(1, `Windows marca el disco ${k.id} con advertencia`);
    if (k.operativo && !/^ok$/i.test(k.operativo)) {
      if (/predict|fail|fallo/i.test(k.operativo)) sube(2, `el disco ${k.id} reporta "${k.operativo}"`);
      else sube(1, `el disco ${k.id} reporta estado operativo "${k.operativo}"`);
    }
    if (k.rc) {
      smartNoDisp = false;
      const det = [];
      k._rc = { tempC: Number(k.temp) > 0 ? Number(k.temp) : null, desgastePct: (k.desgaste != null && k.desgaste !== '') ? Number(k.desgaste) : null,
        horas: Number(k.horas) > 0 ? Number(k.horas) : null, erroresNoCorregidos: (Number(k.errLectNC) || 0) + (Number(k.errEscrNC) || 0) };
      if (Number(k.temp) > 0) { det.push(`temperatura ${k.temp} °C${Number(k.tempMax) > 0 ? ` (máx. registrada ${k.tempMax} °C)` : ''}`); if (k.temp > 55) sube(1, `el disco ${k.id} está caliente (${k.temp} °C)`); }
      if (k.desgaste != null && k.desgaste !== '') { det.push(`desgaste ${k.desgaste} %`); if (k.desgaste > 80) sube(1, `el disco ${k.id} tiene ${k.desgaste} % de desgaste`); }
      if (Number(k.horas) > 0) det.push(`${Number(k.horas).toLocaleString('es-GT')} horas encendido (~${(k.horas / 8760).toFixed(1)} años)`);
      const nc = (Number(k.errLectNC) || 0) + (Number(k.errEscrNC) || 0);
      const tot = (Number(k.errLect) || 0) + (Number(k.errEscr) || 0);
      if (nc > 0) { det.push(`${nc} errores de lectura/escritura NO corregidos`); sube(nc >= 10 ? 2 : 1, `el disco ${k.id} tiene ${nc} errores no corregidos`); }
      else if (tot > 0) det.push(`${tot} errores de lectura/escritura corregidos por el propio disco`);
      else if (k.errLect != null || k.errEscr != null) det.push('sin errores de lectura/escritura');
      l += det.length ? ` Contadores: ${det.join(', ')}.` : ' El disco no entrega contadores de temperatura/desgaste.';
    }
    lineas.push(l);
  });

  // Predicción de falla (SMART).
  if (predict && predict.length) {
    smartNoDisp = false;
    const malos = predict.filter((p) => p.falla);
    if (malos.length) { lineas.push(`Predicción de falla (SMART): ¡ALERTA! ${malos.length} disco(s) anuncian falla próxima.`); sube(2, 'SMART anuncia una falla próxima del disco'); }
    else lineas.push(`Predicción de falla (SMART): sin alerta (${predict.length} disco(s) revisados).`);
  } else {
    lineas.push('Predicción de falla (SMART): no disponible en este equipo (común en discos NVMe, controladoras RAID o máquinas virtuales).');
  }
  if (smartNoDisp && !(predict && predict.length)) lineas.push('Nota: este equipo no entrega datos SMART; el diagnóstico se basa en el estado de Windows y en los eventos del sistema.');

  // Eventos de disco.
  const ahora = Date.now();
  const grupos = {};
  for (const e of eventos) {
    const prov = /ntfs/i.test(e.prov) ? 'ntfs' : String(e.prov).toLowerCase();
    const k = `${prov}-${e.id}`;
    const g = grupos[k] || (grupos[k] = { n7: 0, n24: 0, ult: 0 });
    const t = Date.parse(e.t);
    g.n7++; if (ahora - t < 86400000) g.n24++; g.ult = Math.max(g.ult, t);
  }
  const claves = Object.keys(grupos);
  if (!claves.length) lineas.push('Eventos de error de disco en Windows: ninguno en los últimos 7 días.');
  else {
    const partes = claves.map((k) => `${grupos[k].n7} × ${EVT_DISCO[k] || k} [${k}] (${grupos[k].n24} en las últimas 24 h; último ${L.fechaHoraCorta(new Date(grupos[k].ult))})`);
    lineas.push(`Eventos de error de disco en los últimos 7 días: ${partes.join('; ')}.`);
    const n = (k) => (grupos[k] ? grupos[k].n7 : 0);
    if (n('disk-7') > 0) sube(2, 'Windows reporta sectores dañados (evento disk 7)');
    const graves = n('disk-51') + n('disk-153') + n('disk-11') + n('ntfs-55');
    if (graves >= 5) sube(2, `hubo ${graves} errores de lectura/escritura o de sistema de archivos en 7 días`);
    else if (graves > 0) sube(1, `hubo ${graves} error(es) de disco en 7 días`);
    if (n('ntfs-98') + n('ntfs-137') + n('volmgr-161') > 0) sube(1, 'hay avisos del sistema de archivos/volúmenes');
  }

  // Volúmenes.
  let usoSistema = null;
  if (vols.length) {
    const vs = vols.filter((v) => v.tam > 0).map((v) => {
      const pct = (1 - v.libre / v.tam) * 100;
      v._d = { letra: v.letra, nombre: v.nombre || '', usadoPct: Math.round(pct), libreGB: +gb(v.libre).toFixed(1), totalGB: +gb(v.tam).toFixed(1) };
      if (/^c:$/i.test(v.letra)) usoSistema = pct;
      if (pct > 90) sube(1, `la unidad ${v.letra} está casi llena (${Math.round(pct)} %)`);
      return `${v.letra}${v.nombre ? ' (' + v.nombre + ')' : ''} ${Math.round(pct)} % usado (${fmtGb(v.libre)} libres de ${fmtGb(v.tam)})`;
    });
    lineas.push(`Espacio: ${vs.join('; ')}.`);
  }

  const NIV = ['BUENA', 'REGULAR', 'MALA'][nivel];
  let diag, rec;
  if (nivel === 2) {
    diag = `El disco muestra señales serias de falla: ${motivos.join('; ')}.`;
    rec = 'Recomendación: respaldar la base de datos YA y planear el cambio del disco lo antes posible.';
  } else if (nivel === 1) {
    diag = `El disco funciona, pero hay puntos a vigilar: ${motivos.join('; ')}.`;
    rec = motivos.some((m) => /llena/.test(m)) && motivos.length === 1
      ? 'Recomendación: liberar espacio (respaldos viejos, temporales) y vigilar el crecimiento.'
      : 'Recomendación: asegurar respaldos recientes de la base de datos y revisar de nuevo en unos días.';
  } else {
    diag = 'El disco está en buen estado: Windows lo reporta saludable y no hay errores recientes.';
    rec = 'Recomendación: nada urgente; mantener los respaldos al día.';
  }
  const dataDisco = {
    salud: NIV,
    discos: discos.map((k) => Object.assign({ id: k.id, modelo: k.modelo, media: /ssd/i.test(k.media) ? 'SSD' : /hdd/i.test(k.media) ? 'HDD' : (k.media || ''), bus: k.bus,
      tamGB: +gb(k.tam).toFixed(1), salud: k.salud, operativo: k.operativo }, k._rc || {})),
    volumenes: vols.filter((v) => v._d).map((v) => v._d),
    smart: predict && predict.length ? (predict.some((p) => p.falla) ? 'falla' : 'ok') : 'no-disponible',
    eventos: Object.keys(grupos).map((k) => ({ tipo: k, desc: EVT_DISCO[k] || k, n7d: grupos[k].n7, n24h: grupos[k].n24, ultimo: new Date(grupos[k].ult).toISOString() })),
    motivos, diagnostico: diag, recomendacion: rec,
  };
  const texto = w('DISCO', `Salud del disco: ${NIV}\n${lineas.join('\n')}\nDiagnóstico: ${diag}\n${rec}`,
    { nivel: nivel === 2 ? 'error' : nivel === 1 ? 'aviso' : 'info', data: dataDisco });
  if (nivel === 2) w('ALERTA', `Salud del disco MALA: ${motivos.join('; ')}.`);
  const prev = st.ultimaSaludDisco;
  st.ultimaSaludDisco = NIV;
  const s = stats();
  if (!s.saludDisco || ['BUENA', 'REGULAR', 'MALA'].indexOf(NIV) > ['BUENA', 'REGULAR', 'MALA'].indexOf(s.saludDisco)) s.saludDisco = NIV;
  if (prev && prev !== NIV) w('DISCO', `La salud del disco cambió de ${prev} a ${NIV}.`);
  if (usoSistema != null) st.usoDiscoSistema = usoSistema;
  save();
  return { nivel: NIV, texto };
}

// ------------------------- 4) RAM / CPU -------------------------
async function recursos() {
  // Excluir del "más CPU/RAM": este PowerShell ($PID), el node del agente y otros PowerShell lanzados por el agente.
  const excl = [process.pid, ...activePids()].filter((x) => Number.isInteger(x) && x > 0);
  const script =
    `$ex = @(${excl.join(',') || '-1'}) + @($PID); ` +
    `$n = [Environment]::ProcessorCount; $a = @{}; ` +
    `foreach ($p in Get-Process) { try { $a[$p.Id] = $p.TotalProcessorTime.TotalMilliseconds } catch {} } ` +
    `$sw = [Diagnostics.Stopwatch]::StartNew(); ` +
    `$l1 = (Get-CimInstance Win32_Processor | Measure-Object LoadPercentage -Average).Average; ` +
    `Start-Sleep -Seconds 2; ` +
    `$l2 = (Get-CimInstance Win32_Processor | Measure-Object LoadPercentage -Average).Average; ` +
    `$ms = $sw.Elapsed.TotalMilliseconds; $ps = @(Get-Process); ` +
    `$cand = @($ps | Where-Object { $_.Id -ne 0 -and ($ex -notcontains $_.Id) -and $_.ProcessName -ne 'Idle' -and $_.ProcessName -ne '_Total' }); ` +
    `$best = $null; $bp = -1; foreach ($p in $cand) { try { if ($a.ContainsKey($p.Id)) { $pc = ($p.TotalProcessorTime.TotalMilliseconds - $a[$p.Id]) / $ms / $n * 100; if ($pc -gt $bp) { $bp = $pc; $best = $p } } } catch {} } ` +
    `$top = $cand | Sort-Object WorkingSet64 -Descending | Select-Object -First 1; ` +
    `$on = @($ps | Where-Object { $_.ProcessName -eq ${q(PROC_NAME)} }); ` +
    `$os = Get-CimInstance Win32_OperatingSystem; ` +
    `$c = Get-CimInstance Win32_LogicalDisk -Filter ("DeviceID='" + $env:SystemDrive + "'"); ` +
    `@{ totalKb=[double]$os.TotalVisibleMemorySize; libreKb=[double]$os.FreePhysicalMemory; cpu=(($l1 + $l2) / 2); ` +
    `topCpu=$(if ($best) { @{ n=$best.ProcessName; pid=$best.Id; pct=[math]::Round($bp, 1) } } else { $null }); ` +
    `topRam=$(if ($top) { @{ n=$top.ProcessName; pid=$top.Id; mb=[math]::Round($top.WorkingSet64 / 1MB) } } else { $null }); ` +
    `onneb=@{ n=$on.Count; mb=[math]::Round((($on | Measure-Object WorkingSet64 -Sum).Sum) / 1MB); pids=(@($on | ForEach-Object { $_.Id }) -join ',') }; ` +
    `disco=$(if ($c -and $c.Size) { (1 - $c.FreeSpace / $c.Size) * 100 } else { $null }) } | ConvertTo-Json -Depth 4 -Compress`;
  const r = await psJson(script, 45000);
  if (!r.ok) { const t = w('RECURSOS', `No se pudo medir RAM/CPU: ${r.error}`); return { texto: t }; }
  const d = r.data;
  const ramPct = d.totalKb ? (1 - d.libreKb / d.totalKb) * 100 : NaN;
  const totGb = d.totalKb / 1048576;
  const cpu = Number(d.cpu);
  let msg = `RAM ${fmtPct(ramPct)} usada de ${totGb.toFixed(1)} GB | CPU ${fmtPct(cpu)}`;
  if (d.topCpu) msg += ` | más CPU: ${d.topCpu.n} (PID ${d.topCpu.pid}, ${d.topCpu.pct} %)`;
  if (d.topRam) msg += ` | más RAM: ${d.topRam.n} (PID ${d.topRam.pid}, ${d.topRam.mb} MB)`;
  msg += d.onneb && d.onneb.n ? ` | ${PROC_NAME}: ${d.onneb.mb} MB (PID ${d.onneb.pids})` : ` | ${PROC_NAME}: no está corriendo`;
  const dataRec = {
    ramPct: Math.round(ramPct * 10) / 10, ramTotalGB: Math.round(totGb * 10) / 10, cpuPct: Math.round(cpu * 10) / 10,
    topCpu: d.topCpu ? { name: d.topCpu.n, pid: d.topCpu.pid, pct: d.topCpu.pct } : null,
    topRam: d.topRam ? { name: d.topRam.n, pid: d.topRam.pid, mb: d.topRam.mb } : null,
    app: { name: PROC_NAME, corriendo: !!(d.onneb && d.onneb.n), mb: d.onneb ? d.onneb.mb : 0, pids: d.onneb ? d.onneb.pids : '' },
    appMB: d.onneb ? d.onneb.mb : 0,
    discoSistemaPct: Number.isFinite(Number(d.disco)) ? Math.round(Number(d.disco)) : null,
  };
  let texto = w('RECURSOS', msg, { nivel: (ramPct > CFG.alertPct || cpu > CFG.alertPct) ? 'aviso' : 'info', data: dataRec });
  if (ramPct > CFG.alertPct) texto += w('ALERTA', `RAM al ${fmtPct(ramPct)} (umbral ${CFG.alertPct} %). Mayor consumo: ${d.topRam ? d.topRam.n + ' ' + d.topRam.mb + ' MB' : '?'}.`);
  if (cpu > CFG.alertPct) texto += w('ALERTA', `CPU al ${fmtPct(cpu)} (umbral ${CFG.alertPct} %). Mayor consumo: ${d.topCpu ? d.topCpu.n + ' ' + d.topCpu.pct + ' %' : '?'}.`);
  acum('ram', ramPct); acum('cpu', cpu); acum('disco', Number(d.disco));
  save();
  return { texto };
}

// ------------------------- 5) VPN / conexión -------------------------
function relayHost() {
  try { const u = new URL(ctx.serverUrl); return { host: u.hostname, port: parseInt(u.port, 10) || (u.protocol === 'wss:' ? 443 : 80) }; } catch (_) { return null; }
}
function tcpProbe(host, port, ms = 5000) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const s = net.connect({ host, port });
    const fin = (ok, err) => { try { s.destroy(); } catch (_) {} resolve({ ok, ms: Date.now() - t0, error: err }); };
    s.setTimeout(ms, () => fin(false, 'timeout'));
    s.once('connect', () => fin(true));
    s.once('error', (e) => fin(false, e.code || e.message));
  });
}

async function revisarVpn() {
  const rh = relayHost();
  if (!rh) return;
  const p = await tcpProbe(rh.host, rh.port);
  let zt = null;
  if (!p.ok || st.vpnOk === undefined) {
    const r = await svcs.getServices({ names: [CFG.ztService], autoSql: false });
    const s = r.ok && r.services.find((x) => x.name.toLowerCase() === CFG.ztService.toLowerCase());
    zt = s ? est(s.state) : (r.ok ? 'no instalado' : 'no se pudo consultar');
  }
  if (st.vpnOk === undefined) {
    w('VPN', p.ok ? `VPN OK: se alcanza el relay ${rh.host}:${rh.port} (${p.ms} ms). Servicio ZeroTier: ${zt}.` : `VPN sin alcance al relay ${rh.host}:${rh.port} (${p.error}). Servicio ZeroTier: ${zt}.`);
    st.vpnDesde = Date.now();
  } else if (st.vpnOk && !p.ok) {
    w('VPN', `VPN caída: no se alcanza el relay ${rh.host}:${rh.port} (${p.error}). Servicio ZeroTier: ${zt}.`);
    st.vpnDesde = Date.now();
    stats().vpnCaidas++;
  } else if (!st.vpnOk && p.ok) {
    w('VPN', `VPN restablecida tras ${L.duracion((Date.now() - (st.vpnDesde || Date.now())) / 1000)} (relay a ${p.ms} ms).`);
    st.vpnDesde = Date.now();
  }
  st.vpnOk = p.ok;
  save();
}

let wsUp = false, wsDownSince = null;
function onWsOpen() {
  try {
    if (wsDownSince) w('CONEXION', `Conexión con el relay restablecida tras ${L.duracion((Date.now() - wsDownSince) / 1000)}.`);
    else if (!wsUp) w('CONEXION', 'Conectado al relay.');
    wsUp = true; wsDownSince = null;
  } catch (_) {}
}
function onWsClose(code) {
  try {
    if (wsUp) { w('CONEXION', `Se perdió la conexión con el relay (código ${code}). Reintentando...`); wsDownSince = Date.now(); }
    wsUp = false;
  } catch (_) {}
}

// ------------------------- planificador -------------------------
const jobs = [];
function job(name, everyMin, firstDelaySec, fn) { jobs.push({ name, every: everyMin * 60000, next: Date.now() + firstDelaySec * 1000, fn }); }

async function tick() {
  const now = Date.now();
  for (const j of jobs) {
    if (now >= j.next) { j.next = now + j.every; guarded(j.name, j.fn); }
  }
  try {
    stats(); // rota el día (escribe RESUMEN atrasado si hace falta)
    const d = new Date();
    if (d.getHours() === 23 && d.getMinutes() >= 55 && st.resumenEscrito !== L.fechaLocal()) escribirResumen(stats(), false);
    if (st.purgaFecha !== L.fechaLocal()) {
      const n = L.purge(CFG.retentionDays);
      if (n) w('DIAG', `Se borraron ${n} bitácoras de más de ${CFG.retentionDays} días.`);
      st.purgaFecha = L.fechaLocal(); save();
    }
  } catch (_) {}
}

function start(c) {
  ctx = Object.assign(ctx, c || {});
  if (!CFG.enabled) { logger.info('[diag] Diagnóstico desactivado (DIAG_ENABLED=false).'); return; }
  try {
    st = L.loadState();
    w('AGENTE', `Agente OnneB v${ctx.version} iniciado. Diagnóstico: servicios/eventos cada ${CFG.serviceMin} min, disco cada ${CFG.diskMin} min, RAM/CPU cada ${CFG.resourceMin} min, VPN cada ${CFG.vpnMin} min.`);
    let primera = true;
    job('servicios y eventos', CFG.serviceMin, 8, async () => {
      await revisarServicios();
      await revisarEventos(primera);
      primera = false;
    });
    job('vpn', CFG.vpnMin, 15, revisarVpn);
    job('disco', CFG.diskMin, 40, saludDisco);
    job('recursos', CFG.resourceMin, 70, recursos);
    setInterval(() => { tick().catch(() => {}); }, 15000);
    setTimeout(() => { tick().catch(() => {}); }, 2000);
    logger.info(`[diag] Diagnóstico activo en ${L.DIR}`);
  } catch (e) {
    logger.error('[diag] No se pudo iniciar el diagnóstico: ' + e.message);
  }
}

// Modo de arranque (UEFI/Legacy), estilo de partición del disco del sistema (GPT/MBR)
// y Secure Boot. Solo lectura; sirve al formatear. Se incluye en diag-now.
async function modoArranque() {
  const script =
    `$r = @{ modo = $null; particion = $null; secureBoot = $null; fuenteModo = $null }; ` +
    `try { $fw = [string]$env:firmware_type; if ($fw -match '^(?i:UEFI)$') { $r.modo = 'UEFI'; $r.fuenteModo = 'firmware_type' } elseif ($fw -match '^(?i:Legacy)$') { $r.modo = 'Legacy'; $r.fuenteModo = 'firmware_type' } } catch {} ` +
    `if (-not $r.modo) { try { $v = Get-ItemProperty -Path 'HKLM:\\SYSTEM\\CurrentControlSet\\Control' -Name PEFirmwareType -ErrorAction Stop; if ([int]$v.PEFirmwareType -eq 2) { $r.modo = 'UEFI'; $r.fuenteModo = 'registro' } elseif ([int]$v.PEFirmwareType -eq 1) { $r.modo = 'Legacy'; $r.fuenteModo = 'registro' } } catch {} } ` +
    `if (-not $r.modo) { try { $bcd = (& bcdedit /enum '{current}' 2>$null | Out-String); if ($bcd -match 'winload\\.efi') { $r.modo = 'UEFI'; $r.fuenteModo = 'bcdedit' } elseif ($bcd -match 'winload\\.exe') { $r.modo = 'Legacy'; $r.fuenteModo = 'bcdedit' } } catch {} } ` +
    `try { $letra = ([string]$env:SystemDrive).TrimEnd(':'); $d = Get-Partition -DriveLetter $letra -ErrorAction Stop | Get-Disk -ErrorAction Stop; $st = [string]$d.PartitionStyle; if ($st -match 'GPT') { $r.particion = 'GPT' } elseif ($st -match 'MBR') { $r.particion = 'MBR' } elseif ($st) { $r.particion = $st } } catch { ` +
    `try { $boot = [string]$env:SystemDrive; $ld = Get-CimInstance Win32_LogicalDisk -Filter ("DeviceID='" + $boot + "'"); $part = @(Get-CimAssociatedInstance -InputObject $ld -ResultClassName Win32_DiskPartition -ErrorAction Stop) | Select-Object -First 1; if ($part -and ([string]$part.Type -like 'GPT*')) { $r.particion = 'GPT' } elseif ($part) { $r.particion = 'MBR' } } catch {} } ` +
    `try { $sb = Confirm-SecureBootUEFI; $r.secureBoot = $(if ($sb) { 'activo' } else { 'inactivo' }) } catch { ` +
    `try { $v = Get-ItemProperty -Path 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\SecureBoot\\State' -Name UEFISecureBootEnabled -ErrorAction Stop; $r.secureBoot = $(if ([int]$v.UEFISecureBootEnabled -eq 1) { 'activo' } else { 'inactivo' }) } catch { $r.secureBoot = 'no soportado' } } ` +
    `$r | ConvertTo-Json -Compress`;
  const r = await psJson(script, 30000);
  const na = 'no se pudo leer';
  let modo = na, particion = na, secureBoot = na;
  if (r.ok && r.data) {
    const d = r.data;
    if (d.modo) modo = String(d.modo);
    if (d.particion) particion = String(d.particion);
    if (d.secureBoot) secureBoot = String(d.secureBoot);
  } else if (!r.ok) {
    logger.info('[diag] No se pudo leer el modo de arranque: ' + (r.error || 'sin detalle'));
  }
  const msg = `Arranque: ${modo} · partición ${particion} · Secure Boot ${secureBoot}\n` +
    `Modo de arranque: ${modo}\n` +
    `Estilo de partición del disco del sistema: ${particion}\n` +
    `Secure Boot: ${secureBoot}`;
  const texto = w('ARRANQUE', msg, {
    nivel: 'info',
    data: {
      modo: modo === na ? null : modo,
      particion: particion === na ? null : particion,
      secureBoot: secureBoot === na ? null : secureBoot,
    },
  });
  return { texto, modo, particion, secureBoot };
}

// Diagnóstico inmediato (comando diag-now): arranque + disco + recursos + chequeos 1.10.
async function ahora() {
  const partes = [];
  const c = await guarded('arranque', modoArranque);
  partes.push(c && c.texto ? c.texto : '(la revisión del modo de arranque ya estaba en curso; intente en unos segundos)\n');
  const a = await guarded('disco', saludDisco);
  partes.push(a && a.texto ? a.texto : '(la revisión de disco ya estaba en curso; intente en unos segundos)\n');
  const b = await guarded('recursos', recursos);
  partes.push(b && b.texto ? b.texto : '(la medición de RAM/CPU ya estaba en curso)\n');
  let rendimiento = null;
  const x = await guarded('extra-110', () => extra.todos());
  if (x && x.texto) partes.push(x.texto);
  else if (!x) partes.push('(los chequeos extra de diagnóstico ya estaban en curso)\n');
  if (x && x.datos) rendimiento = x.datos;
  return { fecha: L.fechaLocal(), texto: partes.join(''), rendimiento };
}

module.exports = { estado: () => st, PROC_NAME, APP, start, ahora, modoArranque, onWsOpen, onWsClose, CFG, scriptEventos, _revisarEventos: (pv) => { st = L.loadState(); return revisarEventos(pv); }, _traducir: (e, m) => traducirEvento(e, m || {}) };
