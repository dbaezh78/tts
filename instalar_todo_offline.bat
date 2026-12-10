@echo off
chcp 65001 >nul
setlocal EnableDelayedExpansion
cd /d "%~dp0"

echo ============================================================================
echo   NOIZ AI STUDIO V3 PRO (dbaeztts) — INSTALADOR 100%% OFFLINE WINDOWS 11
echo ============================================================================
echo.
echo Este instalador configurara UNA SOLA VEZ:
echo   1. Python 3.11 + FFmpeg (si faltan, los instala automaticamente)
echo   2. Entorno virtual aislado en .\motor_local\venv
echo   3. PyTorch (GPU NVIDIA CUDA o CPU optimizado) + FastAPI + F5-TTS
echo   4. Modelos locales en .\modelos_locales\ (F5-TTS Espanol + Vocos + Piper)
echo.

REM ============================================================================
REM 1. DETECTAR O INSTALAR PYTHON 3.11 / 3.10
REM ============================================================================
set "PY_CMD="

py -3.11 --version >nul 2>&1
if %errorlevel%==0 (
    set "PY_CMD=py -3.11"
    goto :PYTHON_READY
)

py -3.10 --version >nul 2>&1
if %errorlevel%==0 (
    set "PY_CMD=py -3.10"
    goto :PYTHON_READY
)

if exist "%LocalAppData%\Programs\Python\Python311\python.exe" (
    set "PY_CMD=%LocalAppData%\Programs\Python\Python311\python.exe"
    goto :PYTHON_READY
)

echo [1/5] Python 3.11 no encontrado. Instalando Python 3.11 automaticamente via winget...
winget --version >nul 2>&1
if %errorlevel%==0 (
    winget install -e --id Python.Python.3.11 --accept-package-agreements --accept-source-agreements
) else (
    echo [!] winget no esta disponible. Descargando instalador oficial de Python 3.11.9...
    powershell -Command "Invoke-WebRequest -Uri 'https://www.python.org/ftp/python/3.11.9/python-3.11.9-amd64.exe' -OutFile '%TEMP%\python311_setup.exe'"
    "%TEMP%\python311_setup.exe" /quiet InstallAllUsers=0 PrependPath=1 Include_test=0
)

if exist "%LocalAppData%\Programs\Python\Python311\python.exe" (
    set "PY_CMD=%LocalAppData%\Programs\Python\Python311\python.exe"
    goto :PYTHON_READY
)
py -3.11 --version >nul 2>&1
if %errorlevel%==0 (
    set "PY_CMD=py -3.11"
    goto :PYTHON_READY
)

echo [ERROR] No se pudo localizar Python 3.11 tras la instalacion.
echo Cierra esta ventana, abrela de nuevo o instala Python 3.11 manualmente desde python.org.
pause
exit /b 1

:PYTHON_READY
echo [OK] Python detectado: %PY_CMD%
%PY_CMD% --version

REM ============================================================================
REM 2. DETECTAR O INSTALAR FFMPEG
REM ============================================================================
ffmpeg -version >nul 2>&1
if %errorlevel%==0 (
    echo [OK] FFmpeg ya esta instalado.
) else (
    echo [2/5] FFmpeg no encontrado. Instalando Gyan.FFmpeg via winget...
    winget --version >nul 2>&1
    if %errorlevel%==0 (
        winget install -e --id Gyan.FFmpeg --accept-package-agreements --accept-source-agreements
    ) else (
        echo [AVISO] Instala FFmpeg manualmente si deseas convertir archivos .mp3/.m4a en el servidor local.
    )
)

REM ============================================================================
REM 3. CREAR ENTORNO VIRTUAL AISLADO (./motor_local/venv)
REM ============================================================================
echo.
echo [3/5] Creando entorno virtual aislado en .\motor_local\venv ...
if not exist "motor_local\venv\Scripts\python.exe" (
    %PY_CMD% -m venv motor_local\venv
)
set "VENV_PY=%~dp0motor_local\venv\Scripts\python.exe"
set "VENV_PIP=%~dp0motor_local\venv\Scripts\pip.exe"

if not exist "%VENV_PY%" (
    echo [ERROR] No se pudo crear .\motor_local\venv.
    pause
    exit /b 1
)

"%VENV_PY%" -m pip install --upgrade pip wheel setuptools

REM ============================================================================
REM 4. INSTALAR PYTORCH (GPU CUDA O CPU) + DEPENDENCIAS + F5-TTS
REM ============================================================================
echo.
echo [4/5] Detectando GPU NVIDIA CUDA...
nvidia-smi >nul 2>&1
if %errorlevel%==0 (
    echo [GPU] Tarjeta NVIDIA detectada! Instalando PyTorch con soporte CUDA 12.1...
    "%VENV_PIP%" install torch torchaudio --index-url https://download.pytorch.org/whl/cu121
) else (
    echo [CPU] No se detecto GPU NVIDIA. Instalando PyTorch optimizado para CPU...
    "%VENV_PIP%" install torch torchaudio --index-url https://download.pytorch.org/whl/cpu
)

echo.
echo Instalando FastAPI, Uvicorn, SoundFile, SciPy y utilidades...
"%VENV_PIP%" install -r motor_local\requirements.txt

echo.
echo Instalando F5-TTS (Motor Neuronal Zero-Shot Voice Cloning 100%% Local)...
"%VENV_PIP%" install f5-tts

REM ============================================================================
REM 5. DESCARGAR MODELOS LOCALES EN ./modelos_locales/
REM ============================================================================
echo.
echo [5/5] Descargando modelos neuronales en .\modelos_locales\ (F5-TTS Espanol + Vocos + Piper ONNX)...
"%VENV_PY%" motor_local\descargar_modelos.py

echo.
echo ============================================================================
echo   INSTALACION 100%% COMPLETADA
echo ============================================================================
echo   A partir de ahora puedes ejecutar:  iniciar_estudio_offline.bat
echo   Funciona 100%% en tu PC sin depender de internet ni APIs externas.
echo ============================================================================
echo.
pause
