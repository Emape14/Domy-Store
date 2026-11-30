@echo off
title Domy Store - Servidor local
py -m pip install flask
start "" /b cmd /c "timeout /t 3 >nul & start http://127.0.0.1:5000"
py app.py
pause
