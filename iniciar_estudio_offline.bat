@echo off
chcp 65001 >nul
setlocal EnableDelayedExpansion
cd /d "%~dp0"

echo ============================================================================
echo   NOIZ AI STUDIO V3 PRO (dbaeztts) — MODO 100%% LOCAL / OFFLINE
echo ============================================================================
echo.

set "VENV_PY=%~dp0motor_local\venv\Scripts\python.exe"
set "SYS_PY="

if exist "%VENV_PY%" (
    set "RUN_PY=%VENV_PY%"
) else (
    echo [AVISO] No se encontro .\motor_local\venv. Usando Python del sistema para el servidor web.
    echo         Para activar Clonacion Zero-Shot F5-TTS local, ejecuta primero: instalar_todo_offline.bat
    py -3.11 --version >nul 2>&1 && set "RUN_PY=py -3.11"
    if not defined RUN_PY (
        py --version >nul 2>&1 && set "RUN_PY=py"
    )
    if not defined RUN_PY (
        set "RUN_PY=python"
    )
)

REM 1. Arrancar Servidor Local de Clonacion Zero-Shot (FastAPI en http://127.0.0.1:7860)
if exist "%VENV_PY%" (
    echo [1/3] Iniciando Motor Local Zero-Shot en http://127.0.0.1:7860 ...
    start "Noiz AI — Motor Local Zero-Shot (7860)" /min cmd /k ""%VENV_PY%" "%~dp0motor_local\server_local.py""
) else (
    echo [1/3] Omitiendo motor Python 7860 (ejecuta instalar_todo_offline.bat para instalar F5-TTS local).
)

REM 2. Arrancar Servidor Web Local Estatico en http://127.0.0.1:8080
echo [2/3] Iniciando Servidor Web Local en http://127.0.0.1:8080 ...
start "Noiz AI — Estudio Web Local (8080)" /min cmd /k "%RUN_PY% "%~dp0motor_local\serve_web.py""

REM 3. Esperar 3 segundos y abrir Google Chrome automaticamente
echo [3/3] Abriendo Noiz AI Studio V3 Pro en http://127.0.0.1:8080 ...
timeout /t 3 /nobreak >nul

set "CHROME_EXE="
if exist "%ProgramFiles%\Google\Chrome\Application\chrome.exe" set "CHROME_EXE=%ProgramFiles%\Google\Chrome\Application\chrome.exe"
if not defined CHROME_EXE if exist "%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe" set "CHROME_EXE=%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe"
if not defined CHROME_EXE if exist "%LocalAppData%\Google\Chrome\Application\chrome.exe" set "CHROME_EXE=%LocalAppData%\Google\Chrome\Application\chrome.exe"

if defined CHROME_EXE (
    start "" "%CHROME_EXE%" "http://127.0.0.1:8080/"
) else (
    start "" "http://127.0.0.1:8080/"
)

echo.
echo   ✓ Estudio Local disponible en:  http://127.0.0.1:8080/
echo   ✓ Motor Zero-Shot local API:    http://127.0.0.1:7860/health
echo   (Puedes minimizar las ventanas del servidor; cierralas cuando termines.)
echo.
timeout /t 4 >nul
