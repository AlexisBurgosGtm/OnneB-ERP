@echo off
setlocal
title Desinstalar agente OnneB
cd /d "%~dp0"

net session >nul 2>&1
if %errorlevel% neq 0 (
  echo.
  echo  Debe ejecutarse como ADMINISTRADOR.
  echo  Clic derecho en DESINSTALAR.bat y elija "Ejecutar como administrador".
  echo.
  pause
  exit /b 1
)

powershell -NoProfile -Command "Set-ExecutionPolicy RemoteSigned -Scope CurrentUser -Force"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0uninstall-agent-service.ps1"
echo.
pause
