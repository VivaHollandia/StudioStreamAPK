@echo off
setlocal enabledelayedexpansion
cd /d "%~dp0"

echo ================================================================
echo   StudyStream - Windows .exe Desktop Installer Builder
echo ================================================================
echo.

set "NEED_NODE=1"
where node >nul 2>&1
if not errorlevel 1 (
  for /f "delims=" %%v in ('node -p "process.versions.node.split('.')[0]" 2^>nul') do (
    if %%v GEQ 22 set "NEED_NODE=0"
  )
)

if "%NEED_NODE%"=="1" (
  set "NODE_VER=v22.14.0"
  set "NODE_DIR=%CD%\.tools\node-v22.14.0-win-x64"
  if not exist "!NODE_DIR!\node.exe" (
    echo Node.js 22+ not found - downloading portable Node.js !NODE_VER! automatically...
    if not exist "%CD%\.tools" mkdir "%CD%\.tools"
    curl.exe -fL "https://nodejs.org/dist/v22.14.0/node-v22.14.0-win-x64.zip" -o "%CD%\.tools\node.zip"
    if errorlevel 1 (
      echo Failed to download portable Node.js. Please install Node.js 22+ from https://nodejs.org
      pause
      exit /b 1
    )
    tar.exe -xf "%CD%\.tools\node.zip" -C "%CD%\.tools"
    del /q "%CD%\.tools\node.zip" >nul 2>&1
  )
  set "PATH=!NODE_DIR!;!PATH!"
)

echo Using Node.js:
call node -v

echo.
echo [1/4] Installing project dependencies...
call npm install --legacy-peer-deps
if errorlevel 1 (
  echo Failed to install dependencies.
  pause
  exit /b 1
)

echo.
echo [2/4] Installing Electron 35, electron-builder and static FFmpeg/FFprobe...
call npm install --no-save --legacy-peer-deps electron@^35.0.0 electron-builder@^26.0.0 ffmpeg-static@^5.3.0 ffprobe-static@^3.1.0
if errorlevel 1 (
  echo Failed to install Electron build tools.
  pause
  exit /b 1
)

echo.
echo [3/4] Compiling frontend, backend and bundling native FFmpeg/FFprobe/yt-dlp...
call npm run build
if errorlevel 1 (
  echo Frontend build failed.
  pause
  exit /b 1
)
call npm run build:server
if errorlevel 1 (
  echo Server bundle build failed.
  pause
  exit /b 1
)
call npm run build:bins
if errorlevel 1 (
  echo Failed to bundle native FFmpeg/FFprobe/yt-dlp binaries.
  pause
  exit /b 1
)

if not exist "electron\main.cjs" (
  echo Error: electron\main.cjs is missing!
  pause
  exit /b 1
)

echo.
echo [4/4] Packaging Windows Setup .exe and Portable .exe...
set CSC_IDENTITY_AUTO_DISCOVERY=false
call npx electron-builder --win nsis portable --config electron-builder.yml
if errorlevel 1 (
  echo electron-builder packaging failed.
  pause
  exit /b 1
)

echo.
echo ================================================================
echo   SUCCESS! Your Windows .exe installers are in the release\ folder.
echo ================================================================
explorer "%CD%\release"
pause
