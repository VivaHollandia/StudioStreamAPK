@echo off
setlocal enabledelayedexpansion
cd /d "%~dp0"

echo ============================================================
echo   StudyStream - Starting Local Desktop Mode (Windows)
echo ============================================================

set "NEED_NODE=1"
where node >nul 2>&1
if not errorlevel 1 (
  for /f "delims=" %%v in ('node -p "process.versions.node.split('.')[0]" 2^>nul') do (
    if %%v GEQ 22 set "NEED_NODE=0"
  )
)

if "%NEED_NODE%"=="1" (
  set "NODE_DIR=%CD%\.tools\node-v22.14.0-win-x64"
  if not exist "!NODE_DIR!\node.exe" (
    echo Downloading portable Node.js v22.14.0 automatically...
    if not exist "%CD%\.tools" mkdir "%CD%\.tools"
    curl.exe -fL "https://nodejs.org/dist/v22.14.0/node-v22.14.0-win-x64.zip" -o "%CD%\.tools\node.zip"
    if errorlevel 1 (
      echo Failed to download portable Node.js. Opening https://nodejs.org ...
      start "" "https://nodejs.org/"
      pause
      exit /b 1
    )
    tar.exe -xf "%CD%\.tools\node.zip" -C "%CD%\.tools"
    del /q "%CD%\.tools\node.zip" >nul 2>&1
  )
  set "PATH=!NODE_DIR!;!PATH!"
)

where ffmpeg >nul 2>nul
if errorlevel 1 (
  echo Installing FFmpeg via winget...
  winget install -e --id Gyan.FFmpeg --accept-source-agreements --accept-package-agreements
)

where yt-dlp >nul 2>nul
if errorlevel 1 (
  echo Installing yt-dlp via winget...
  winget install -e --id yt-dlp.yt-dlp --accept-source-agreements --accept-package-agreements
)

if not exist "node_modules" (
  echo Installing StudyStream packages (first run only)...
  call npm install --legacy-peer-deps
)

if "%PORT%"=="" set PORT=3000
if "%YTDLP_COOKIES_FROM_BROWSER%"=="" set YTDLP_COOKIES_FROM_BROWSER=auto

echo.
echo StudyStream is launching at http://localhost:%PORT%
echo Automatic browser session detection: %YTDLP_COOKIES_FROM_BROWSER%
echo Keep this window open while using StudyStream.
echo.

start "" cmd /c "timeout /t 2 /nobreak >nul && start http://localhost:%PORT%/?autostart=1"
call npm run dev
pause
