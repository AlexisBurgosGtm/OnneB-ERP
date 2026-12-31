/**
 * Empaqueta instalación cliente (Windows x64).
 * Uso: npm run dist:client
 *
 * Lee metadatos de package.json → distClient (o defaults).
 * Desarrollo diario (npm start) no se altera.
 */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'dist-client');
const STAGING_PUBLIC = path.join(OUT, '_staging_public');
const pkgJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const cfg = pkgJson.distClient || {};

const PRODUCT = String(cfg.product || pkgJson.name || 'ERP').trim();
const EXE_NAME = String(cfg.exe || 'ERP-Server.exe').trim();
const SERVICE_ID = String(cfg.serviceId || 'ERP-Service').trim();
const SERVICE_NAME = String(cfg.serviceName || PRODUCT).trim();
const DEFAULT_PORT = String(cfg.port || '6500').trim();

function log(msg) {
  console.log(`[dist:client] ${msg}`);
}

function rmDir(dir) {
  if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function copyDir(src, dest) {
  ensureDir(dest);
  for (const ent of fs.readdirSync(src, { withFileTypes: true })) {
    const from = path.join(src, ent.name);
    const to = path.join(dest, ent.name);
    if (ent.isDirectory()) copyDir(from, to);
    else fs.copyFileSync(from, to);
  }
}

/**
 * En Windows, `rename` de una carpeta entera suele fallar con EPERM si hay un proceso
 * sirviendo `public/`, el IDE tiene archivos abiertos o antivirus bloquea.
 * Intenta rename; si falla, copia y borra el origen.
 */
function sleepSyncMs(ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    /* espera breve entre reintentos (Windows / carpetas bloqueadas) */
  }
}

function moveDirWithFallback(src, dest, label = '') {
  rmDir(dest);
  const transient = new Set(['EPERM', 'EBUSY', 'EACCES', 'UNKNOWN']);
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      fs.renameSync(src, dest);
      return;
    } catch (err) {
      if (!transient.has(err.code) && err.code !== 'EXDEV') throw err;
      if (attempt < 2) {
        log(`rename ${label} intento ${attempt + 1}/3 (${err.code}) — reintentando…`);
        sleepSyncMs(500);
        continue;
      }
    }
  }
  log(
    `rename ${label} no disponible (${label || 'carpeta'}); usando copia + borrado (más lento). Cierre el servidor (npm start) si falla al borrar.`
  );
  copyDir(src, dest);
  rmDir(src);
}

function shouldMinifyJs(filePath) {
  const norm = filePath.replace(/\\/g, '/');
  if (!norm.endsWith('.js')) return false;
  if (norm.includes('/vendor/')) return false;
  return true;
}

async function minifyPublic() {
  const terser = require('terser');
  const srcPublic = path.join(ROOT, 'public');
  rmDir(STAGING_PUBLIC);
  copyDir(srcPublic, STAGING_PUBLIC);

  const files = [];
  const walk = (d) => {
    for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, ent.name);
      if (ent.isDirectory()) walk(full);
      else if (shouldMinifyJs(full)) files.push(full);
    }
  };
  walk(STAGING_PUBLIC);

  let count = 0;
  for (const full of files) {
    const code = fs.readFileSync(full, 'utf8');
    try {
      const result = await terser.minify(code, {
        compress: true,
        mangle: true,
        format: { comments: false },
      });
      if (result.code) {
        fs.writeFileSync(full, result.code, 'utf8');
        count += 1;
      }
    } catch (err) {
      console.warn(`[dist:client] minify skip ${path.relative(STAGING_PUBLIC, full)}: ${err.message}`);
    }
  }
  log(`JS minificados: ${count}`);
}

/** Prefijo PowerShell: RemoteSigned en el usuario actual (suele no pedir administrador). */
const PS1_POLICY_PREAMBLE = `
# Politica de ejecucion de scripts (usuario actual).
try {
  $pol = Get-ExecutionPolicy -Scope CurrentUser -ErrorAction SilentlyContinue
  if ($pol -in @('Undefined', 'Restricted', 'AllSigned')) {
    Set-ExecutionPolicy -ExecutionPolicy RemoteSigned -Scope CurrentUser -Force -ErrorAction Stop
    Write-Host 'ExecutionPolicy: RemoteSigned (CurrentUser).'
  }
} catch {
  Write-Warning "No se pudo cambiar ExecutionPolicy: $($_.Exception.Message)"
  Write-Warning 'Use el archivo .cmd del mismo nombre o: powershell -ExecutionPolicy Bypass -File .\\script.ps1'
}
`.trim();

function ps1WithPolicy(body) {
  return `${PS1_POLICY_PREAMBLE}\n\n${String(body).trim()}\n`;
}

function writePs1CmdLauncher(ps1FileName) {
  const base = ps1FileName.replace(/\.ps1$/i, '');
  const lines = [
    '@echo off',
    'setlocal',
    'cd /d "%~dp0"',
    `echo Ejecutando ${ps1FileName} ...`,
    `powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0${ps1FileName}" %*`,
    'set ERR=%ERRORLEVEL%',
    'if not "%ERR%"=="0" (',
    '  echo Finalizo con error %ERR%.',
    '  pause',
    ')',
    'exit /b %ERR%',
    '',
  ];
  fs.writeFileSync(path.join(OUT, `${base}.cmd`), `${lines.join('\r\n')}\r\n`, 'utf8');
}

function writeInstallFiles() {
  ensureDir(path.join(OUT, 'Fotos_productos'));
  ensureDir(path.join(OUT, 'EMPLEADOS'));
  ensureDir(path.join(OUT, 'data'));
  ensureDir(path.join(OUT, 'data', 'whatsapp-auth'));
  ensureDir(path.join(OUT, 'DOCUMENTOS'));
  ensureDir(path.join(OUT, 'Consultorio_documentos'));

  const formatosSrc = path.join(ROOT, 'FORMATOS');
  const formatosOut = path.join(OUT, 'FORMATOS');
  if (fs.existsSync(formatosSrc)) {
    copyDir(formatosSrc, formatosOut);
    log('FORMATOS/ copiado junto al .exe (plantillas receta Word)');
  } else {
    ensureDir(formatosOut);
    fs.writeFileSync(
      path.join(formatosOut, 'LEAME.txt'),
      'Plantillas Word para recetas del consultorio.\n' +
        'Coloque {EMPNIT}-{CODEMPLEADO}.docx o PLANTILLA-RECETA.docx aquí.\n' +
        'Conserve esta carpeta al actualizar el .exe.\n',
      'utf8'
    );
  }

  fs.writeFileSync(
    path.join(OUT, 'data', 'whatsapp-auth', 'LEAME.txt'),
    'Sesión WhatsApp (Baileys).\nConserve esta carpeta al actualizar el .exe.\nNo borrar si ya vinculó el teléfono.\n',
    'utf8'
  );
  fs.writeFileSync(
    path.join(OUT, 'DOCUMENTOS', 'LEAME.txt'),
    'PDFs e imágenes temporales para envío por WhatsApp.\n',
    'utf8'
  );

  fs.writeFileSync(
    path.join(OUT, 'Fotos_productos', 'LEAME.txt'),
    'Fotos de productos (modo LOCAL).\nConserve esta carpeta al actualizar el .exe.\n',
    'utf8'
  );
  fs.writeFileSync(
    path.join(OUT, 'EMPLEADOS', 'LEAME.txt'),
    'Fotos de empleados (modo LOCAL).\nConserve esta carpeta al actualizar el .exe.\n',
    'utf8'
  );
  fs.writeFileSync(
    path.join(OUT, 'Consultorio_documentos', 'LEAME.txt'),
    'Documentos y archivos del consultorio (pacientes, adjuntos).\n' +
      'Modo NUBE: sincroniza con WebDAV /Consultorio_documentos.\n' +
      'Conserve esta carpeta al actualizar el .exe.\n',
    'utf8'
  );

  const envExampleSrc = path.join(ROOT, '.env.example');
  if (fs.existsSync(envExampleSrc)) {
    let envText = fs.readFileSync(envExampleSrc, 'utf8');
    if (!/^PORT=/m.test(envText)) envText = `PORT=${DEFAULT_PORT}\n${envText}`;
    else envText = envText.replace(/^PORT=.*$/m, `PORT=${DEFAULT_PORT}`);
    fs.writeFileSync(path.join(OUT, '.env.example'), envText, 'utf8');
  }

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<service>
  <id>${SERVICE_ID}</id>
  <name>${SERVICE_NAME}</name>
  <description>${SERVICE_NAME} — servicio local HTTP</description>
  <executable>%BASE%\\${EXE_NAME}</executable>
  <workingdirectory>%BASE%</workingdirectory>
  <log mode="roll-by-size">
    <sizeThreshold>10240</sizeThreshold>
    <keepFiles>4</keepFiles>
  </log>
  <onfailure action="restart" delay="5 sec"/>
</service>
`;
  fs.writeFileSync(path.join(OUT, `${SERVICE_ID}.xml`), xml, 'utf8');

  fs.writeFileSync(
    path.join(OUT, 'install-service.ps1'),
    ps1WithPolicy(`# Ejecutar como Administrador en esta carpeta (dist-client).
# Recomendado: install-service.cmd (evita bloqueo de scripts en PowerShell).
# 1) Descargar WinSW-x64.exe: https://github.com/winsw/winsw/releases
# 2) Renombrarlo a ${SERVICE_ID}.exe (junto a este script y al XML).
# 3) Tener .env en esta misma carpeta (copiar desde .env.example).

$ErrorActionPreference = 'Stop'
$Root = $PSScriptRoot
if (-not (Test-Path (Join-Path $Root '.env'))) {
  Write-Error 'Falta .env junto al .exe. Copie .env.example a .env y complete DB_*.'
}
$Wrapper = Join-Path $Root '${SERVICE_ID}.exe'
if (-not (Test-Path $Wrapper)) {
  Write-Error "Falta ${SERVICE_ID}.exe (WinSW renombrado) en $Root"
}
& $Wrapper install
& $Wrapper start
Write-Host 'Servicio instalado y arrancado. Abra http://localhost:${DEFAULT_PORT}'`),
    'utf8'
  );
  writePs1CmdLauncher('install-service.ps1');

  fs.writeFileSync(
    path.join(OUT, 'uninstall-service.ps1'),
    ps1WithPolicy(`$ErrorActionPreference = 'Stop'
$Wrapper = Join-Path $PSScriptRoot '${SERVICE_ID}.exe'
if (Test-Path $Wrapper) { & $Wrapper stop; & $Wrapper uninstall }
Write-Host 'Servicio desinstalado.'`),
    'utf8'
  );
  writePs1CmdLauncher('uninstall-service.ps1');

  fs.writeFileSync(
    path.join(OUT, 'open-firewall-port.ps1'),
    ps1WithPolicy(`# Permite conexiones entrantes TCP al puerto del ERP (LAN, ZeroTier, etc.).
# Ejecutar como Administrador en esta carpeta (dist-client).
# Recomendado: open-firewall-port.cmd

$ErrorActionPreference = 'Stop'
$Root = $PSScriptRoot
$Port = ${DEFAULT_PORT}

$envPath = Join-Path $Root '.env'
if (Test-Path $envPath) {
  $portLine = Get-Content $envPath -Encoding UTF8 | Where-Object { $_ -match '^\\s*PORT\\s*=' } | Select-Object -First 1
  if ($portLine -match 'PORT\\s*=\\s*(\\d+)') {
    $Port = [int]$Matches[1]
  }
}

if ($Port -lt 1 -or $Port -gt 65535) {
  Write-Error "Puerto invalido: $Port (revise PORT en .env)"
}

$RuleName = '${SERVICE_NAME} — TCP ' + $Port
$existing = Get-NetFirewallRule -DisplayName $RuleName -ErrorAction SilentlyContinue
if ($existing) {
  Write-Host "Ya existe la regla: $RuleName"
} else {
  New-NetFirewallRule \`
    -DisplayName $RuleName \`
    -Direction Inbound \`
    -Protocol TCP \`
    -LocalPort $Port \`
    -Action Allow \`
    -Profile Domain, Private, Public | Out-Null
  Write-Host "Regla creada: TCP entrante puerto $Port (Domain, Private, Public)"
}

Write-Host "Pruebe en esta PC: http://localhost:$Port"
Write-Host "Desde otra PC (VPN/LAN): http://<IP-de-esta-maquina>:$Port"`),
    'utf8'
  );
  writePs1CmdLauncher('open-firewall-port.ps1');

  fs.writeFileSync(
    path.join(OUT, 'README-INSTALACION.txt'),
    `${PRODUCT} — instalación local
===============================

DÓNDE VA EL ARCHIVO .env
------------------------
En la MISMA carpeta que ${EXE_NAME} (esta carpeta de instalación).

  ...\\${PRODUCT}\\
    ${EXE_NAME}
    .env                  ← AQUÍ (copie desde .env.example)
    ${SERVICE_ID}.xml
    ${SERVICE_ID}.exe     ← WinSW renombrado (opcional, para servicio)
    install-service.cmd / open-firewall-port.cmd ← recomendados si PowerShell bloquea .ps1
    open-firewall-port.ps1 ← liberar puerto TCP en Windows (acceso remoto)
    Fotos_productos\\      ← fotos productos (no borrar al actualizar)
    EMPLEADOS\\            ← fotos empleados (no borrar)
    data\\                 ← license.json, whatsapp-auth\\
    DOCUMENTOS\\           ← adjuntos WhatsApp (temporal)
    FORMATOS\\             ← plantillas Word recetas médicas (.docx)
    Consultorio_documentos\\  ← adjuntos consultorio / WebDAV local

WhatsApp (Baileys)
------------------
Tras vincular en Configuraciones → WhatsApp, conserve data\\whatsapp-auth\\
al reemplazar solo el .exe. Si falla, ejecute el .exe desde consola con
DEBUG_WHATSAPP=1 en .env y revise el mensaje [WhatsApp].

Reportes programados (WhatsApp)
-------------------------------
El .exe envía solos si hay sesión en data\\whatsapp-auth y SQL en .env.
Los PDF se generan en DOCUMENTOS\\ (la cuenta del servicio debe poder escribir ahí).
Para ver detalle: DEBUG_WHATSAPP=1 o WHATSAPP_SCHEDULER=1 en .env (log [WhatsApp prog]).

Pasos
-----
1. Copiar .env.example → .env y editar DB_*, TOKEN, PORT=${DEFAULT_PORT}
2. (Opcional) data\\license.json del generador de licencias
3. Probar: ejecutar ${EXE_NAME} → http://localhost:${DEFAULT_PORT}
4. Servicio Windows: clic derecho → Ejecutar como administrador en install-service.cmd
   (o install-service.ps1; el script intenta RemoteSigned para el usuario actual)

Acceso remoto (ZeroTier, otra sucursal, etc.)
------------------------------------------------
Si desde otra PC hace ping a la IP pero NO abre http://IP:PUERTO, casi siempre
falta una regla en el Firewall de Windows de ESTA máquina.

1. Confirme que aquí funciona: http://localhost:PUERTO (mismo PORT del .env)
2. Ejecute como Administrador: open-firewall-port.cmd
   (o en PowerShell: .\\open-firewall-port.ps1)

   El script lee PORT del .env (si no hay .env, usa ${DEFAULT_PORT}) y crea la
   regla entrante TCP. Vuelva a probar desde la otra PC: http://IP:PUERTO

3. Compruebe el puerto en escucha (PowerShell):

     Get-NetTCPConnection -LocalPort PUERTO -State Listen

Actualizar
----------
Reemplazar solo ${EXE_NAME}. Conservar .env, Fotos_productos, EMPLEADOS, FORMATOS, Consultorio_documentos y data.

Compilar (npm run dist:client)
-------------------------------
Advertencias típicas de pkg en Windows (xdg-open, sharp, bytecode): no impiden usar el .exe.
Si el .exe no arranca, revise .env y el log del servicio (WinSW) o ejecute ${EXE_NAME} en consola.
`,
    'utf8'
  );
}

function swapPublicForPkg() {
  const live = path.join(ROOT, 'public');
  const backup = path.join(OUT, '_public_backup');
  moveDirWithFallback(live, backup, 'public → backup');
  moveDirWithFallback(STAGING_PUBLIC, live, 'staging → public');
  return () => {
    rmDir(live);
    moveDirWithFallback(backup, live, 'backup → public');
  };
}

function runPkg() {
  const exeOut = path.join(OUT, EXE_NAME);
  const args = [
    'server.js',
    '--targets',
    'node22-win-x64',
    '--output',
    exeOut,
    '--compress',
    'GZip',
    '--fallback-to-source',
  ];
  log(`pkg → ${exeOut}`);

  const pkgCli = path.join(ROOT, 'node_modules', '@yao-pkg', 'pkg', 'lib-es5', 'bin.js');
  const pkgCliAlt = path.join(ROOT, 'node_modules', '@yao-pkg', 'pkg', 'lib', 'bin.js');
  const cli = fs.existsSync(pkgCli) ? pkgCli : pkgCliAlt;

  let r;
  if (fs.existsSync(cli)) {
    r = spawnSync(process.execPath, [cli, ...args], { cwd: ROOT, stdio: 'inherit' });
  } else {
    r = spawnSync(process.execPath, [require.resolve('@yao-pkg/pkg/lib-es5/bin.js'), ...args], {
      cwd: ROOT,
      stdio: 'inherit',
    });
  }
  if (!r || r.status !== 0) throw new Error(`pkg falló (${r && r.status})`);
  log(
    'Si pkg mostró advertencias (xdg-open, sharp, bytecode open/brotli): en Windows cliente suelen ser inofensivas.'
  );
}

async function main() {
  log(`Producto: ${PRODUCT}`);
  try {
    require('./bump-build').runBump();
  } catch (err) {
    console.warn('[dist:client] build counter:', err.message);
  }
  ensureDir(OUT);
  for (const name of fs.readdirSync(OUT)) {
    if (name === '_public_backup') continue;
    const p = path.join(OUT, name);
    try {
      fs.rmSync(p, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }

  await minifyPublic();
  writeInstallFiles();
  const restore = swapPublicForPkg();
  try {
    runPkg();
  } finally {
    restore();
    rmDir(STAGING_PUBLIC);
  }

  const buildMetaSrc = path.join(ROOT, 'public', 'build-meta.json');
  if (fs.existsSync(buildMetaSrc)) {
    fs.copyFileSync(buildMetaSrc, path.join(OUT, 'build-meta.json'));
    log('build-meta.json copiado junto al .exe');
  }
  const buildCounterSrc = path.join(ROOT, 'build-counter.json');
  if (fs.existsSync(buildCounterSrc)) {
    fs.copyFileSync(buildCounterSrc, path.join(OUT, 'build-counter.json'));
    log('build-counter.json copiado junto al .exe');
  }

  log(`Listo: ${OUT}`);
  log(`Cliente: copie .env junto a ${EXE_NAME}`);
}

main().catch((err) => {
  console.error('[dist:client]', err);
  process.exit(1);
});
