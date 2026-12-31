# Agente Local OnneB (v1.10.0)

Agente en **Node.js (vanilla)** que se instala en la PC Windows del cliente para
**actualizar remotamente el ERP OnneB** y **ejecutar consultas SQL Server**, todo
controlado desde un servidor relay central al que el agente se conecta **de salida**
(no se necesita abrir puertos de entrada hacia el cliente).

```
PC del cliente (Windows)                      Lado de Alexis (relay)
┌───────────────────────────┐    WebSocket    ┌────────────────────────────┐
│  agent.js  (este proyecto) │ ───(wss://)───► │  server-example.js (relay) │
│  - controla OnneB-ERP      │ ◄───comandos─── │  - firma comandos (ed25519)│
│  - corre SQL (mssql)       │    firmados     │  - CLI por TOKEN/SUCURSAL  │
│  - self-update             │                 │  - HTTP de builds (sha256) │
│                            │ ◄═══HTTP(S)════ │    sirve zips grandes      │
└───────────────────────────┘   descarga zip  └────────────────────────────┘
```


## Novedades 1.10.0

Diagnóstico de solo lectura ampliado: I/O de disco por proceso y ocupación del disco físico, modelo de CPU y módulos de RAM, programas de inicio, tiempo de arranque (evento 100) e inicio rápido, y antivirus (Security Center / Defender) con revisión de exclusiones de carpetas del ERP y SQL. Si un chequeo falla, los demás siguen.

## ¿Qué hace?

- Se conecta de salida al servidor por **WebSocket** y se autentica con un **token de
  conexión** (`connToken`) por agente/sucursal.
- **Reconexión automática** con backoff.
- Solo ejecuta comandos **firmados** por Alexis (Ed25519 por defecto, o HMAC). Rechaza
  comandos sin firma, con firma inválida, expirados (anti-replay por tiempo) o con nonce repetido.
- Comandos soportados:
  - **`update`** — actualiza el ERP (ver más abajo las 3 fuentes de archivos).
  - **`self-update`** — el agente se actualiza a sí mismo y se reinicia.
  - **`runsql`** — ejecuta una consulta SQL Server (paquete `mssql`) usando `vpns.json`.
  - **`ping`** — salud (reporta la versión del agente).
- **Log** de todas las acciones en `logs/agent-YYYY-MM-DD.log`.
- Funciona igual aunque su carpeta tenga el **atributo oculto** de Windows: todas las
  rutas salen de la config (relativas al cwd del agente), no hay rutas fijas.

> El nombre del servicio del ERP es **configurable** (`SERVICE_NAME`), no está hardcodeado.
> Debe ser el `<id>` del servicio WinSW del ERP (ej. **`OnneB-ERP`**), no el del propio agente.

## Catálogo de clientes/sucursales: `clientes.json` (lado servidor)

El servidor ya no usa un mapa fijo de tokens: carga **`clientes.json`**, una lista de
sucursales. Cada entrada:

```json
[
  { "token": "ONNE", "sucursal": "DATACENTER", "ip": "10.147.17.130", "connToken": "<token-secreto-del-agente>" }
]
```

- **`token`** = nombre distintivo del **CLIENTE** (un cliente puede tener varias sucursales). Ej. `ONNE`.
- **`sucursal`** = nombre de la sede. Ej. `DATACENTER`.
- **`ip`** = IP del agente en la red ZeroTier.
- **`connToken`** = token secreto con el que ese agente se autentica (es el `CLIENT_TOKEN`
  del `.env` del agente).

El servidor acepta conexiones cuyo `connToken` esté en el catálogo y asocia cada socket a su
`{token, sucursal}`. `clientes.json` está en `.gitignore` (contiene secretos); use
`clientes.example.json` como plantilla.

## Comandos de la CLI del servidor

| Comando | Qué hace |
|---|---|
| `list` | Lista agentes conectados y el catálogo (conectada/desconectada). |
| `ping <TOKEN> [SUCURSAL]` | Ping a todas las sucursales del cliente, o a una. |
| `update <TOKEN> [SUCURSAL] <archivo.zip>` | Actualiza el ERP vía **descarga HTTPS + sha256**. Sin SUCURSAL = **todas** las sucursales del token, en paralelo. |
| `self-update <TOKEN> [SUCURSAL] <agente.zip>` | **Auto-actualiza el agente** (descarga + sha256 + reinicio). |
| `update-share <TOKEN> <SUCURSAL> <\\IP\carpeta>` | Actualiza desde carpeta compartida **UNC** (compatibilidad). |
| `runsql <TOKEN> <SUCURSAL> "<query>"` | Ejecuta SQL en esa sucursal. |
| `status <TOKEN> [SUCURSAL]` | Estado del ERP (servicio + web) **y de SQL Server** (estado, inicio, tiempo en línea). |
| `restart <TOKEN> [SUCURSAL]` | Reinicia el servicio del ERP. |
| `firewall <TOKEN> [SUC] <puerto> [remote]` | Abre un puerto de entrada (por defecto solo desde 10.147.17.0/24). |
| `log <TOKEN> [SUC] [AAAA-MM-DD] [lineas]` | Trae la bitácora de diagnóstico del día (o las últimas N líneas). Se guarda en `diag-out/`. |
| `resumen <TOKEN> [SUC] [dias]` | Bloques RESUMEN + líneas ALERTA/MALA de los últimos N días. |
| `diag <TOKEN> [SUC]` | Diagnóstico inmediato: disco, RAM/CPU, I/O, hardware, antivirus, inicio y tiempo de arranque (v1.10.0). |
| `sql-start <TOKEN> [SUC] [servicio] [--force]` | Arranca SQL Server (detectado o indicado). Si está **Deshabilitado** no lo toca salvo `--force`. |
| `sql-restart <TOKEN> [SUC] [servicio]` | Reinicia SQL Server (y vuelve a levantar sus dependientes, ej. SQL Agent). |
| `quit` | Salir. |

- El **último argumento** de `update`/`self-update` debe terminar en `.zip`. Si pone una
  SUCURSAL, va **antes** del zip.
- Cada sucursal reporta **ok / fallo / desconectada**; una sucursal caída **no aborta** las demás.

## Flujo `update` (descarga HTTPS con hash)

Para builds grandes (200–500 MB) **no** se manda base64 por el socket. En su lugar:

1. El servidor deja el zip en `builds/`, calcula su **sha256** y levanta (o reutiliza) un
   **servidor HTTP** interno que sirve esa carpeta.
2. Envía al agente un comando firmado con `source = { type:'httpUrl', url, sha256, filename }`.
3. El agente **descarga** el zip a su `tmp/`, **verifica el sha256** y, si no coincide,
   **aborta sin tocar la instalación**.
4. Luego sigue el flujo normal: detener servicio → respaldar → aplicar → iniciar → verificar
   *Running*, con **rollback** automático si algo falla.

Fuentes soportadas por `update` (campo `source.type`):
- **`httpUrl`** — descarga + verificación sha256 (recomendado, builds grandes).
- **`sharedFolder`** — copia desde UNC `\\IP\carpeta` (compatibilidad).
- **`zipBase64`** — zip por el socket (solo archivos pequeños; en desuso para builds reales).

### Puertos

- **WebSocket (relay):** `8080` (`PORT`).
- **HTTP de builds:** `8081` (`BUILDS_PORT`).
- **Host de descarga:** `BUILDS_HOST` (por defecto `10.147.17.182`, la IP del box en ZeroTier).
- La URL de descarga lleva un token (`?t=...`, `BUILDS_TOKEN`) para no quedar abierta en la red.

## Flujo `self-update` (auto-actualización del agente)

1. El servidor sirve un zip con la **versión nueva del agente** (agent.js, src/, package.json,
   VERSION, ...) y manda `self-update` firmado con `source` http/sha256.
2. El agente **descarga + verifica sha256**, **respalda su propia carpeta** (sin
   node_modules/backups/logs/tmp) y **aplica** los archivos nuevos **sin pisar**:
   `.env`, `vpns.json`, `keys/`, `logs/`, `backups/`, `tmp/` (node_modules solo se reemplaza si
   viene en el zip).
3. Hace **`node --check agent.js`**: si el nuevo código no compila, **restaura el backup y NO
   reinicia** (el proceso sigue vivo con el código anterior ya cargado en memoria).
4. Si todo bien, escribe `last-selfupdate.json` (versión anterior/nueva + ruta del backup) y
   hace **`process.exit(0)`**; **WinSW** (con `onfailure=restart`) relanza el agente con el
   código nuevo. Tras reiniciar, el agente reporta su `version` en el `hello` y en `ping`.

**¿Por qué `process.exit(0)` y no `exe restart`?** Es más robusto y portable: no depende de la
ruta del `.exe` (la carpeta puede estar oculta) ni de permisos extra para auto-invocar el
wrapper. WinSW ya sabe relanzarlo.

**Anti-bucle / rollback manual:** si una versión nueva fallara, el backup queda en `backups/`
y `last-selfupdate.json` indica cuál restaurar. Para revertir: detenga el agente
(`.\OnneB-Update-Agent.exe stop`), copie el contenido del `backupPath` sobre `C:\OnneB-Agent`
y arránquelo (`.\OnneB-Update-Agent.exe start`).

## Requisitos

- Node.js 18 o superior.
- Windows 10/11 con permisos de **Administrador** (para `Stop-Service`/`Start-Service`).
- El ERP OnneB instalado y registrado como servicio (WinSW).

## 1) Instalar dependencias

```bash
npm install
```

## 2) Configurar

```bash
copy .env.example .env
copy vpns.example.json vpns.json          # (agente, para runsql)
copy clientes.example.json clientes.json  # (servidor)
```

En **`.env`** (agente) ajuste: `SERVER_URL`, `CLIENT_TOKEN` (= `connToken` del catálogo),
`ERP_INSTALL_PATH`, `SERVICE_NAME` (= id WinSW del ERP, ej. `OnneB-ERP`), `PUBLIC_KEY_PATH`.

En **`clientes.json`** (servidor) registre cada sucursal `{ token, sucursal, ip, connToken }`.

## 3) Generar el par de claves de firma (Ed25519)

```bash
node tools/genkeys.js
```

- `keys/alexis_private.pem` — **SOLO** para el servidor (firma). **No compartir.**
- `keys/alexis_public.pem` — se copia a la PC del cliente; `PUBLIC_KEY_PATH` apunta a ella.

## 4) Probar en el servidor

```bash
npm run server        # node server-example.js
```

Ejemplos:

```
list
ping   ONNE
ping   ONNE DATACENTER
update ONNE DATACENTER build-nuevo.zip
update ONNE build-nuevo.zip                 # todas las sucursales de ONNE
self-update ONNE DATACENTER onneb-agent-pc130.zip
runsql ONNE DATACENTER "SELECT TOP 5 * FROM Clientes"
quit
```

(Deje los zips en `builds/` o pase una ruta; el servidor copia a `builds/` y calcula el sha256.)

## 5) Instalar el agente como servicio de Windows (WinSW)

Como Administrador, en la carpeta del agente:

```powershell
powershell -ExecutionPolicy Bypass -File .\install-agent-service.ps1
```

Para quitarlo: `.\uninstall-agent-service.ps1`. (Mínimo sin servicio: `node agent.js`.)

## Notas de seguridad

- **Transporte cifrado**: use `wss://` (TLS) en producción. `ws://` solo para pruebas; hoy el
  tráfico va cifrado por ZeroTier.
- **Token por sucursal** (`connToken`): identifica cada agente. Use tokens largos y aleatorios;
  se pueden revocar quitándolos de `clientes.json`.
- **Firma de comandos**: el agente **solo** ejecuta comandos firmados con la clave privada de
  Alexis. Al cliente va **solo** la pública.
- **Anti-replay**: cada comando trae `ts` y `nonce`; se rechazan comandos viejos o repetidos.
- **Descargas verificadas**: todo zip (update y self-update) se valida por **sha256** antes de
  aplicarse; si no coincide, no se toca nada.
- **Rollback**: `update` respalda antes de copiar y revierte si el servicio no queda arriba;
  `self-update` respalda y hace `node --check` antes de reiniciar.
- **Nunca** versione secretos: `.env`, `vpns.json`, `clientes.json`, `keys/`, `*.pem` y
  `builds/` están en `.gitignore`.

## Estructura

```
onneb-update-agent/
├─ agent.js                 # proceso principal del agente
├─ server-example.js        # relay + CLI (lado de Alexis)
├─ VERSION                  # versión del agente (la reporta en hello/ping)
├─ package.json
├─ .env.example
├─ vpns.example.json
├─ clientes.example.json    # plantilla del catálogo (servidor)
├─ .gitignore
├─ install-agent-service.ps1
├─ uninstall-agent-service.ps1
├─ builds/                  # zips servidos por HTTP (no se versiona)
├─ tools/
│  └─ genkeys.js            # genera par de claves Ed25519
└─ src/
   ├─ config.js             # carga/valida configuración
   ├─ logger.js             # log a consola + archivo
   ├─ signature.js          # verificación de firma + anti-replay
   ├─ winservice.js         # Stop/Start-Service vía PowerShell
   ├─ fileops.js            # copia (con exclusiones), respaldo, unzip
   ├─ download.js           # descarga HTTP(S) + verificación sha256
   ├─ update.js             # flujo de actualización del ERP + rollback
   ├─ selfupdate.js         # auto-actualización del agente + rollback
   ├─ version.js            # lee la versión del agente
   └─ sql.js                # consultas SQL Server (mssql)
```


## Bitácora de diagnóstico (v1.3.0)

El agente escribe un archivo por día en `diagnostico/AAAA-MM-DD.log` (carpeta del agente),
con líneas `HH:mm:ss [CATEGORIA] mensaje` en español sencillo. Se borran solos los de más de
`DIAG_RETENTION_DAYS` (60) días. Todo corre con timeouts y no puede tumbar al agente.

| Categoría | Qué registra | Frecuencia |
|---|---|---|
| `[PC]` | Encendido / uptime, quién apagó o reinició (1074), apagado inesperado (6008), Kernel-Power 41, pantalla azul (1001), arranque/apagado (6005/6006) | cada 5 min (desde la última revisión, marcador en `diagnostico/state.json`) |
| `[ERP]` / `[ERP-WEB]` | Paradas, arranques y caídas del servicio del ERP (7034/7036/7031 + sondeo); cuando la web deja / vuelve a responder | cada 5 min, solo cambios |
| `[SQL]` | Paradas / arranques de SQL Server (solo estado, sin métricas) | cada 5 min, solo cambios |
| `[DISCO]` | **Salud del disco: BUENA / REGULAR / MALA** con explicación: modelo y tipo (SSD/HDD), estado de Windows, SMART (predicción de falla), temperatura, desgaste, errores, horas encendido, eventos disk/Ntfs/volmgr de 7 días, espacio por unidad, diagnóstico y recomendación | al arrancar y cada 60 min |
| `[RECURSOS]` / `[ALERTA]` | RAM %, total GB, CPU %, proceso con más CPU y con más RAM, memoria de OnneB-Server; ALERTA si RAM o CPU > 90 % | cada 10 min |
| `[VPN]` / `[CONEXION]` | Alcance TCP al relay de `SERVER_URL` + servicio ZeroTier ("VPN caída" / "VPN restablecida tras X min"); desconexiones/reconexiones del WebSocket | cada 5 min, solo cambios |
| `[RESUMEN]` | Mín/prom/máx de RAM, CPU y disco; salud del disco; paradas del ERP, reinicios de la PC, caídas de VPN; uptime | 23:55 (o al empezar el día siguiente si estaba apagada) |

Reglas de salud del disco: **MALA** si SMART predice falla, Windows lo marca Unhealthy, hay
sectores dañados (disk 7) o 5+ errores 51/153/11/55 en 7 días. **REGULAR** si hay advertencia,
algunos errores, temperatura > 55 °C, desgaste > 80 % o una unidad > 90 % llena. Si no,
**BUENA**. Si el equipo no entrega SMART (NVMe/RAID/VM) se indica en el texto.

Comandos remotos del agente: `diag-log {fecha, lineas}` (máx. 200 KB), `diag-resumen {dias}`,
`diag-now`, `sql-start {servicio, force}`, `sql-restart {servicio}`. Variables opcionales:
ver el bloque *DIAGNÓSTICO Y SQL* de `.env.example`.

**Cambios 1.3.1:** lectura de eventos robusta e independiente del idioma (Get-WinEvent →
ToXml, respaldo con `wevtutil /f:xml`; "no hay eventos" no es error, los demás errores se
anotan como `[DIAG]`), se agregan Kernel-General 12/13, línea `[DIAG]` al arrancar con el
conteo de eventos leídos por ID, marcador que cubre el tiempo con el agente apagado (primera
vez: 24 h). En RAM/CPU se excluyen el propio PowerShell de medición, el node del agente y los
PowerShell lanzados por el agente (además de Idle/_Total).

**Cambios 1.3.2 (agente genérico vía .env):** sirve para OnneB u otro proyecto (ej. SUPERMAS)
que corra como servicio WinSW. Variables opcionales: `ERP_PROCESS_NAME` (proceso medido en
`[RECURSOS]`, sin .exe; por defecto `OnneB-Server`), `APP_LABEL` (etiqueta en la bitácora en
lugar de `ERP`; por defecto `ERP`). El servicio vigilado sale de `SERVICE_NAME` y la regla de
firewall por defecto se llama `<SERVICE_NAME>-<puerto>`. Valores inválidos vuelven al valor por defecto.

## Página web de diagnóstico (v1.4.0)

El agente sirve una página web local (Node `http`, sin dependencias ni CDN) para ver la
bitácora de diagnóstico: `http://<IP-del-equipo>:3800/` desde la red local o la VPN.

- **Acceso con PIN** (sin usuario): pantalla con un campo de PIN y botón *Entrar*. Vale el PIN
  del cliente (`WEB_PASS` del `.env`, opcional) y el **PIN maestro de soporte**, que funciona en
  todos los clientes (en el código solo se guarda su hash scrypt; se compara con
  `timingSafeEqual`). Si `WEB_PASS` está vacío solo funciona el PIN maestro. Al entrar con el
  maestro la página muestra *super usuario*.
- Sesión con cookie `HttpOnly` (token aleatorio en memoria, vence a las 12 h; se pierde si el
  agente se reinicia). Todas las rutas `/api/*` responden 401 sin sesión. Botón *Salir*.
- 5 PIN incorrectos desde una IP = bloqueo de 5 min (HTTP 429). Ingresos y fallos quedan en la
  bitácora como `[AGENTE]`.
- Solo acepta conexiones permitidas por `WEB_ALLOW` (por defecto loopback + redes privadas
  10/8, 172.16/12, 192.168/16; IPv4 mapeado en IPv6 incluido). Escucha en 0.0.0.0 y crea la
  regla de firewall `<SERVICE_NAME>-WEB-<puerto>` (TCP, solo desde redes privadas).
- Si el puerto está ocupado se anota un `[DIAG]` de error y el agente sigue funcionando.

Contenido: encabezado (cliente, equipo, versión, encendido, estado de la app y de SQL), tarjetas
de salud del disco (BUENA/REGULAR/MALA con diagnóstico y recomendación), RAM y CPU, gráfica de
RAM %/CPU % del día elegido, tabla de eventos con rango de fechas, filtros por categoría (Disco,
RAM/CPU, Apagados/PC, App/ERP, SQL, VPN/Conexión, Alertas, Agente/Resumen), nivel y texto, más
recientes primero y paginada; actualización automática cada 60 s y botón *Diagnosticar ahora*.
Tema claro/oscuro.

Datos: además del `.log`, cada línea se guarda en `diagnostico/AAAA-MM-DD.jsonl`
(`{ts, cat, nivel: info|aviso|error, msg, data}`; `[RECURSOS]` y `[DISCO]` traen datos
estructurados). Misma retención que el `.log`. Los días anteriores a 1.4.0 se muestran leyendo el `.log`.

API (requiere sesión salvo login): `POST /api/login {pin}`, `POST /api/logout`, `GET /api/sesion`,
`GET /api/info`, `GET /api/dias`, `GET /api/eventos?desde&hasta&cat&nivel&q&limit&offset`,
`GET /api/recursos?fecha`, `POST /api/diag-now`.

Variables opcionales (ver `.env.example`): `WEB_ENABLED` (true), `WEB_PORT` (3800),
`WEB_PASS` (PIN del cliente), `WEB_ALLOW` (`loopback,private`). La auto-actualización copia
`public/` y nunca toca `.env` ni `diagnostico/`.

## Novedades 1.5.0 (update incremental del ERP)
- `update` copia **solo** los archivos del zip (recursivo) y **nunca borra** nada que no venga en el zip.
- Carpetas **solo-agregar** (`ERP_ADD_ONLY_DIRS`, opcional en el .env del agente, default `DATA,Fotos_productos,EMPLEADOS`, coma-separadas, sin distinguir mayúsculas, relativas a `ERP_INSTALL_PATH`): ahí solo se agregan archivos nuevos; los existentes no se tocan (se registran en el log como omitidos).
- Ningún `.env` del zip se copia (a cualquier nivel; `.env.example` sí).
- Respaldo para rollback: **solo** los archivos que se van a sobrescribir + `manifest.json` con los archivos/carpetas nuevos. El rollback restaura esos archivos y borra solo los nuevos; nunca vacía la instalación.
- Nuevos comandos firmados: `envmerge <TOKEN> [SUC] CLAVE=valor [...]` (o `<archivo.env.add>`) agrega al `.env` del ERP solo las claves que falten (respaldo previo, nunca cambia valores existentes); `erp-ls <TOKEN> [SUC]` lista carpetas/tamaños de `ERP_INSTALL_PATH` (solo lectura; botón "Carpetas ERP" en el panel).

### Soporte (1.5.0)
- Acción firmada `soporte` con `check`: chequeo, db-estado, db-tamanos, db-backups, db-bloqueos, checkdb, red, dns, puertos, tcp-test, eventos, sql-errorlog, reinicio, hora, impresoras, procesos, disco, erp-logs, endpoints, erp-version, servicio (lectura) y sql-backup, sql-kill, sql-script (escritura, solo desde el panel con confirmación + auditoría).
- CLI: `soporte <TOKEN> [SUC] <chequeo> [clave=valor]`. Panel: botón **Soporte** (Chequeo completo con semáforo), scripts correctivos (prueba con ROLLBACK → ejecutar con respaldo previo), **Auditoría**, columna **Alertas** (apagadas por defecto; destino en `alertas.json` → `destinos.webhook` o `destinos.email.{smtpUrl,from,to,user,pass}`).

## v1.8.0 — Explorador de archivos (solo lectura)

- Nuevas acciones firmadas (ed25519 + nonce + expiración, igual que las demás):
  - `fs-drives`: unidades locales con espacio total/libre (no lista unidades de red).
  - `fs-ls` `{ ruta, offset, limit (máx. 1000), filtro }`: carpetas primero, luego archivos; nombre, tipo, tamaño y fecha.
  - `fs-get` `{ ruta, offset, length (máx. 8 MB), transferId }`: lee el archivo por trozos en base64 con `chunkSha256`; el último trozo trae el `sha256` del archivo completo. Límite por archivo `FS_GET_MAX_MB` (500 MB por defecto).
- **Solo lectura**: no hay ninguna acción para escribir, borrar, mover ni renombrar en la PC del cliente.
- **Sin historial**: el agente solo registra `Comando aceptado: action='fs-…'`, sin rutas ni nombres. No se guarda nada en disco.
- Rutas: solo unidades locales (`C:\...`). Se rechazan UNC, `\\?\`, `\\.\`, `..`, flujos alternos (`archivo:flujo`), comodines y nombres reservados (CON, NUL, COM1…). Si un enlace apunta a una ruta de red, se rechaza.
- `ERP_INSTALL_PATH` por defecto ahora es `C:\ONNEB-PLUS` (plantilla y valor de respaldo si falta en el `.env`). La carpeta del agente sigue en `C:\OnneB-Agent`.
- El self-update conserva `.env`, `vpns.json`, `keys/`, `logs/`, `backups/`, etc. (sin cambios en el mecanismo).

## v1.8.1 — ID de AnyDesk

- `anydeskId` en el hello, en `ping` y en `status` (y un mensaje `agent-info` si el ID se lee después del hello).
- Se toma SOLO la línea `ad.anynet.id=` de `C:\ProgramData\AnyDesk\system.conf`, luego de `system.conf`/`service.conf` de instalaciones portables (%APPDATA% y perfiles), y como respaldo `AnyDesk.exe --get-id` (Program Files (x86) / Program Files, máx. 5 s). Caché de 10 min. Sin AnyDesk: `null`.
- Nunca se leen ni envían contraseñas ni otros datos de AnyDesk.


## v1.9.0 / 1.9.1 — Editar el .env del ERP (envset / envrestore / envkeys)

- `envset <TOKEN> [SUC] CLAVE=valor [...]` (o `<archivo.env.set>` con líneas CLAVE=valor): reemplaza el valor de
  las claves existentes **en su misma línea** y agrega al final las que falten. Respaldo previo
  `ERP_INSTALL_PATH\.env.bak-AAAAMMDD-HHMMSS`, escritura atómica, verificación al releer y rollback si falla.
  Conserva el resto de líneas, orden, comentarios, BOM y finales de línea. **Nunca devuelve valores**.
- `envrestore <TOKEN> [SUC] [.env.bak-...]`: vuelve al respaldo indicado (o al más reciente), respaldando antes el actual.
- `envkeys <TOKEN> [SUC]`: lista solo los nombres de claves y los respaldos disponibles.
- Solo toca `ERP_INSTALL_PATH\.env`: rechaza la carpeta del agente y `C:\APP-ADMIN2`.
- Con relays sin el comando nuevo: `soporte <TOKEN> [SUC] envset mapa=<base64 de JSON {"CLAVE":"valor"}>`,
  `soporte <TOKEN> [SUC] envrestore [archivo=.env.bak-...]`, `soporte <TOKEN> [SUC] envkeys`.
- No reinicia el ERP: para aplicar, `restart <TOKEN> [SUC]`.
