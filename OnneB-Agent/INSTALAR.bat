@echo off
setlocal
title Instalar agente OnneB
cd /d "%~dp0"

rem --- Requiere administrador ---
net session >nul 2>&1
if %errorlevel% neq 0 (
  echo.
  echo  Este instalador debe ejecutarse como ADMINISTRADOR.
  echo  Cierre esta ventana, haga clic derecho en INSTALAR.bat
  echo  y elija "Ejecutar como administrador".
  echo.
  pause
  exit /b 1
)

echo Ajustando politica de ejecucion de PowerShell (CurrentUser = RemoteSigned)...
powershell -NoProfile -Command "Set-ExecutionPolicy RemoteSigned -Scope CurrentUser -Force"

echo Instalando el servicio OnneB-Update-Agent...
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0install-agent-service.ps1"
if %errorlevel% neq 0 (
  echo.
  echo  *** La instalacion termino con errores. Revise el mensaje de arriba. ***
) else (
  echo.
  echo  Instalacion terminada.
)
echo.
pause
