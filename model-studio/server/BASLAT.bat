@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
title Model Studyo - AI sunucusu

if not exist venv\Scripts\activate.bat (
  echo Once KURULUM.bat dosyasini calistirin.
  pause & exit /b 1
)
call venv\Scripts\activate.bat

echo ==========================================================
echo   Model Studyo AI sunucusu baslatiliyor...
echo.
echo   Bu PC'de:      http://localhost:8000
echo   Telefonda (ayni Wi-Fi), asagidaki IPv4 adresiyle:
echo                  http://IPv4-ADRESI:8000
ipconfig | findstr /i "IPv4"
echo.
echo   Windows Guvenlik Duvari sorarsa "Erisime izin ver" deyin.
echo   Kapatmak icin bu pencereyi kapatin.
echo ==========================================================

rem model hazir olunca tarayiciyi ac
start "" cmd /c "timeout /t 25 >nul & start http://localhost:8000"
python app.py --port 8000 %*
pause
