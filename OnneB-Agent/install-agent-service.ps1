# Instala el AGENTE LOCAL OnneB como servicio de Windows usando WinSW.
# Ejecutar en PowerShell como Administrador, desde la carpeta del agente:
#   powershell -ExecutionPolicy Bypass -File .\install-agent-service.ps1
#   (o mas facil: clic derecho en INSTALAR.bat > Ejecutar como administrador)
# Permite ejecutar scripts locales en este usuario (si una GPO lo impide, se ignora y sigue).
try {
  Set-ExecutionPolicy RemoteSigned -Scope CurrentUser -Force -ErrorAction Stop
} catch {
  Write-Host "Aviso: no se pudo cambiar ExecutionPolicy ($($_.Exception.Message)). Se continua."
}

$ErrorActionPreference = 'Stop'
$dir  = Split-Path -Parent $MyInvocation.MyCommand.Path
$name = 'OnneB-Update-Agent'
$exe  = Join-Path $dir "$name.exe"
$xml  = Join-Path $dir "$name.xml"

if (-not ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  throw 'Abra PowerShell como Administrador.'
}
if (-not (Test-Path $exe)) { throw "No se encontro $exe" }
if (-not (Test-Path (Join-Path $PSScriptRoot ".env"))) { throw "Falta el archivo .env del cliente en $PSScriptRoot (copie el .env del cliente o renombre .env.example)" }

# Detecta la ruta real de node.exe y la escribe en el XML
$node = (Get-Command node.exe -ErrorAction SilentlyContinue).Source
if (-not $node) { $node = 'C:\Program Files\nodejs\node.exe' }
if (-not (Test-Path $node)) { throw 'No se encontro node.exe. Instale Node.js 18 o superior.' }
$content = Get-Content $xml -Raw
$content = $content -replace '<executable>.*?</executable>', "<executable>$node</executable>"
Set-Content -Path $xml -Value $content -Encoding UTF8
Write-Host "Node: $node"

New-Item -ItemType Directory -Force -Path (Join-Path $dir 'logs') | Out-Null

# Si ya existe, lo detiene y desinstala antes
if (Get-Service -Name $name -ErrorAction SilentlyContinue) {
  Write-Host 'El servicio ya existe; reinstalando...'
  & $exe stop      | Out-Null
  & $exe uninstall | Out-Null
  Start-Sleep -Seconds 2
}

& $exe install
& $exe start
Start-Sleep -Seconds 3

# v1.5.8: inicio automático retrasado + reinicios ante fallas (el último se repite)
Write-Host 'Configurando recuperación del servicio...'
& sc.exe config $name start= delayed-auto | Out-Null
& sc.exe failure $name reset= 3600 actions= restart/10000/restart/30000/restart/60000 | Out-Null
& sc.exe failureflag $name 1 | Out-Null
Get-Service -Name $name | Format-Table Name, Status, StartType -AutoSize
