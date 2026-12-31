# Desinstala el servicio del agente OnneB (ejecutar como Administrador).
# Permite ejecutar scripts locales en este usuario (si una GPO lo impide, se ignora y sigue).
try {
  Set-ExecutionPolicy RemoteSigned -Scope CurrentUser -Force -ErrorAction Stop
} catch {
  Write-Host "Aviso: no se pudo cambiar ExecutionPolicy ($($_.Exception.Message)). Se continua."
}

$dir  = Split-Path -Parent $MyInvocation.MyCommand.Path
$exe  = Join-Path $dir 'OnneB-Update-Agent.exe'
& $exe stop
& $exe uninstall
Write-Host 'Servicio OnneB-Update-Agent desinstalado.'
