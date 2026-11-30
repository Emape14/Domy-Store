@echo off
title Domy Store - Servidor local
cd /d "%~dp0"
py -m pip install flask
if errorlevel 1 (
  echo No se pudo instalar Flask. Revisa la instalacion de Python y tu conexion.
  pause
  exit /b 1
)
start "" /b cmd /c "timeout /t 2 >nul & start http://127.0.0.1:5000"
py app.py
pause
