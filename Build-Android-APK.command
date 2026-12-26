#!/usr/bin/env bash
set -euo pipefail
trap 'echo ""; echo "Build stopped due to an error above."; read -r -p "Press Enter to close..."' ERR

cd "$(dirname "$0")"

echo "================================================================"
echo "  StudyStream — Android .apk Native App Builder (Capacitor 7)"
echo "================================================================"
echo ""

export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.volta/bin:$HOME/.local/bin:$PATH"
if [ -d "$HOME/.nvm/versions/node" ]; then
  LATEST_NVM="$(ls -1 "$HOME/.nvm/versions/node" 2>/dev/null | sort -V | tail -n 1 || true)"
  if [ -n "$LATEST_NVM" ] && [ -d "$HOME/.nvm/versions/node/$LATEST_NVM/bin" ]; then
    export PATH="$HOME/.nvm/versions/node/$LATEST_NVM/bin:$PATH"
  fi
fi

# Verify Node.js 22+
if ! command -v node >/dev/null 2>&1; then
  echo "ERROR: Node.js 22+ is required. Install it from https://nodejs.org and re-run."
  exit 1
fi
NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)"
if [ "${NODE_MAJOR:-0}" -lt 22 ]; then
  echo "ERROR: Found Node.js $(node -v). Please install Node.js 22+ from https://nodejs.org."
  exit 1
fi

# Verify Java 21 (or 17+)
if ! command -v java >/dev/null 2>&1; then
  echo "ERROR: Java JDK 21 (or 17+) is required to compile Android .apk files."
  echo "Install Temurin JDK 21 from https://adoptium.net (or: brew install --cask temurin@21)."
  exit 1
fi

# Locate Android SDK automatically if ANDROID_HOME is not set
if [ -z "${ANDROID_HOME:-}" ] && [ -z "${ANDROID_SDK_ROOT:-}" ]; then
  for candidate in \
    "$HOME/Library/Android/sdk" \
    "$HOME/Android/Sdk" \
    "/opt/homebrew/share/android-commandlinetools" \
    "/usr/lib/android-sdk"; do
    if [ -d "$candidate" ]; then
      export ANDROID_HOME="$candidate"
      export ANDROID_SDK_ROOT="$candidate"
      break
    fi
  done
fi

if [ -z "${ANDROID_HOME:-}" ] || [ ! -d "$ANDROID_HOME" ]; then
  echo "ERROR: Android SDK not found."
  echo "Install Android Studio (https://developer.android.com/studio) once so it installs the SDK,"
  echo "or use the included GitHub Actions workflow (.github/workflows/build-mobile.yml) for zero-setup APK builds."
  exit 1
fi

echo "Node.js: $(node -v)"
echo "Java:    $(java -version 2>&1 | head -n 1)"
echo "SDK:     $ANDROID_HOME"
echo ""

echo "[1/5] Installing StudyStream web dependencies..."
npm install --legacy-peer-deps

echo ""
echo "[2/5] Installing Capacitor 7 Android tooling..."
npm install --no-save --legacy-peer-deps @capacitor/core@^7.0.0 @capacitor/cli@^7.0.0 @capacitor/android@^7.0.0

echo ""
echo "[3/5] Building StudyStream web bundle..."
npm run build

echo ""
echo "[4/5] Syncing native Android project..."
if [ ! -d "android" ]; then
  npx cap add android
fi

# Ensure Android local.properties points to the detected SDK
printf "sdk.dir=%s\n" "$ANDROID_HOME" > android/local.properties

# Apply StudyStream app icon into Android mipmap launcher folders when python3/sips is available
if [ -f "public/pwa-512x512.png" ]; then
  RES_DIR="android/app/src/main/res"
  if command -v sips >/dev/null 2>&1; then
    for pair in "mipmap-mdpi:48" "mipmap-hdpi:72" "mipmap-xhdpi:96" "mipmap-xxhdpi:144" "mipmap-xxxhdpi:192"; do
      folder="${pair%%:*}"
      sz="${pair##*:}"
      mkdir -p "$RES_DIR/$folder"
      sips -z "$sz" "$sz" public/pwa-512x512.png --out "$RES_DIR/$folder/ic_launcher.png" >/dev/null 2>&1 || true
      sips -z "$sz" "$sz" public/pwa-512x512.png --out "$RES_DIR/$folder/ic_launcher_round.png" >/dev/null 2>&1 || true
      sips -z "$sz" "$sz" public/pwa-maskable-512x512.png --out "$RES_DIR/$folder/ic_launcher_foreground.png" >/dev/null 2>&1 || true
    done
  fi
fi

npx cap sync android
node scripts/setup-android-native.mjs

echo ""
echo "[5/5] Compiling Android APK with Gradle..."
(
  cd android
  chmod +x ./gradlew
  ./gradlew assembleDebug
)

mkdir -p release
APK_SRC="android/app/build/outputs/apk/debug/app-debug.apk"
APK_DST="release/StudyStream-Android.apk"
if [ ! -f "$APK_SRC" ]; then
  echo "ERROR: Expected APK not found at $APK_SRC"
  exit 1
fi
cp "$APK_SRC" "$APK_DST"

echo ""
echo "================================================================"
echo "  SUCCESS! Your Android APK is ready at:"
echo "    $APK_DST"
echo "  Transfer it to your Android phone and tap to install."
echo "================================================================"
if command -v open >/dev/null 2>&1; then
  open "$(pwd)/release"
fi
read -r -p "Press Enter to close..."
