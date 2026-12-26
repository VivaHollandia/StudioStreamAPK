@echo off
setlocal enabledelayedexpansion
cd /d "%~dp0"

echo ================================================================
echo   StudyStream - Android .apk Native App Builder (Capacitor 7)
echo ================================================================
echo.

where node >nul 2>&1
if errorlevel 1 (
  echo ERROR: Node.js 22+ is required. Install it from https://nodejs.org
  pause
  exit /b 1
)

where java >nul 2>&1
if errorlevel 1 (
  echo ERROR: Java JDK 21 ^(or 17+^) is required to compile Android .apk files.
  echo Install Temurin JDK 21 from https://adoptium.net and re-run.
  pause
  exit /b 1
)

if "%ANDROID_HOME%"=="" (
  if exist "%LOCALAPPDATA%\Android\Sdk" set "ANDROID_HOME=%LOCALAPPDATA%\Android\Sdk"
)
if "%ANDROID_HOME%"=="" (
  echo ERROR: Android SDK not found.
  echo Install Android Studio from https://developer.android.com/studio once,
  echo or run the included GitHub Actions workflow (.github\workflows\build-mobile.yml).
  pause
  exit /b 1
)
set "ANDROID_SDK_ROOT=%ANDROID_HOME%"

echo [1/5] Installing StudyStream web dependencies...
call npm install --legacy-peer-deps
if errorlevel 1 (
  echo Failed to install dependencies.
  pause
  exit /b 1
)

echo.
echo [2/5] Installing Capacitor 7 Android tooling...
call npm install --no-save --legacy-peer-deps @capacitor/core@^7.0.0 @capacitor/cli@^7.0.0 @capacitor/android@^7.0.0
if errorlevel 1 (
  echo Failed to install Capacitor Android packages.
  pause
  exit /b 1
)

echo.
echo [3/5] Building StudyStream web bundle...
call npm run build
if errorlevel 1 (
  echo Frontend build failed.
  pause
  exit /b 1
)

echo.
echo [4/5] Syncing native Android project...
if not exist "android" (
  call npx cap add android
  if errorlevel 1 (
    echo Failed to create Android project.
    pause
    exit /b 1
  )
)

set "SDK_ESCAPED=%ANDROID_HOME:\=/%"
echo sdk.dir=%SDK_ESCAPED%> android\local.properties

call npx cap sync android
if errorlevel 1 (
  echo Failed to sync Android project.
  pause
  exit /b 1
)
call node scripts\setup-android-native.mjs
if errorlevel 1 (
  echo Failed to configure native on-phone Android downloader.
  pause
  exit /b 1
)

echo.
echo [5/5] Compiling Android APK with Gradle...
pushd android
call gradlew.bat assembleDebug
if errorlevel 1 (
  popd
  echo Gradle APK build failed.
  pause
  exit /b 1
)
popd

if not exist "release" mkdir "release"
copy /Y "android\app\build\outputs\apk\debug\app-debug.apk" "release\StudyStream-Android.apk" >nul

echo.
echo ================================================================
echo   SUCCESS! Your Android APK is ready at:
echo     release\StudyStream-Android.apk
echo   Copy it to your Android phone and tap to install.
echo ================================================================
explorer "%CD%\release"
pause
