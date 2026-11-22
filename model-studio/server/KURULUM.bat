@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
title Model Studyo - AI kurulumu

echo ==========================================================
echo   Model Studyo - AI sunucusu kurulumu (Hunyuan3D-2mv)
echo   Ilk kurulum 15-30 dk surebilir (birkac GB indirilir).
echo ==========================================================
echo.

rem ---- 1) NVIDIA ekran karti ----
where nvidia-smi >nul 2>&1
if errorlevel 1 (
  echo [HATA] NVIDIA surucusu bulunamadi. https://www.nvidia.com/Download/index.aspx adresinden
  echo        guncel surucuyu kurup bu dosyayi tekrar calistirin.
  pause & exit /b 1
)
echo Ekran karti:
nvidia-smi --query-gpu=name,memory.total --format=csv,noheader
echo.

rem ---- 2) Git ve Python 3.11 ----
set NEED_RESTART=0
where git >nul 2>&1
if errorlevel 1 (
  echo Git kuruluyor...
  winget install -e --id Git.Git --accept-source-agreements --accept-package-agreements
  set NEED_RESTART=1
)
py -3.11 --version >nul 2>&1
if errorlevel 1 (
  echo Python 3.11 kuruluyor...
  winget install -e --id Python.Python.3.11 --accept-source-agreements --accept-package-agreements
  set NEED_RESTART=1
)
if "%NEED_RESTART%"=="1" (
  echo.
  echo Git/Python yeni kuruldu. Bu pencereyi kapatip KURULUM.bat dosyasini TEKRAR calistirin.
  pause & exit /b 0
)

rem ---- 3) Sanal ortam ----
if not exist venv (
  echo Python sanal ortami olusturuluyor...
  py -3.11 -m venv venv || (echo [HATA] venv olusturulamadi & pause & exit /b 1)
)
call venv\Scripts\activate.bat
python -m pip install -q --upgrade pip

rem ---- 4) PyTorch (CUDA) ----
echo PyTorch (CUDA) kuruluyor... (yaklasik 2.5 GB)
pip install torch torchvision --index-url https://download.pytorch.org/whl/cu124 || (echo [HATA] PyTorch kurulamadi & pause & exit /b 1)

rem ---- 5) Hunyuan3D-2 ----
if not exist Hunyuan3D-2 (
  git clone --depth 1 https://github.com/Tencent/Hunyuan3D-2 || (echo [HATA] Hunyuan3D-2 indirilemedi & pause & exit /b 1)
)
echo Hunyuan3D-2 gereksinimleri kuruluyor...
pip install -r Hunyuan3D-2\requirements.txt || (echo [HATA] gereksinimler kurulamadi & pause & exit /b 1)
pip install -e Hunyuan3D-2 || (echo [HATA] Hunyuan3D-2 kurulamadi & pause & exit /b 1)
pip install -r requirements.txt || (echo [HATA] sunucu gereksinimleri kurulamadi & pause & exit /b 1)

rem ---- 6) GPU kontrolu ----
python -c "import torch; assert torch.cuda.is_available(), 'CUDA yok'; print('GPU hazir:', torch.cuda.get_device_name(0))" || (echo [HATA] PyTorch ekran kartini goremiyor. NVIDIA surucusunu guncelleyin. & pause & exit /b 1)

echo.
echo ==========================================================
echo   Kurulum tamam! Simdi BASLAT.bat dosyasini calistirin.
echo   (Ilk baslatmada AI modeli ~5 GB indirilir.)
echo ==========================================================
pause
