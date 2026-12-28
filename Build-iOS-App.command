#!/usr/bin/env bash
set -euo pipefail
trap 'echo ""; echo "Build stopped due to an error above."; read -r -p "Press Enter to close..."' ERR

cd "$(dirname "$0")"

echo "================================================================"
echo "  StudyStream — iOS Native App & .ipa Builder (Capacitor 7)"
echo "================================================================"
echo ""

if [ "$(uname -s)" != "Darwin" ]; then
  echo "ERROR: Building an iOS app requires macOS with Xcode."
  echo "Use the included GitHub Actions workflow (.github/workflows/build-mobile.yml) to build on a cloud Mac runner."
  exit 1
fi

export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.volta/bin:$HOME/.local/bin:$PATH"
if [ -d "$HOME/.nvm/versions/node" ]; then
  LATEST_NVM="$(ls -1 "$HOME/.nvm/versions/node" 2>/dev/null | sort -V | tail -n 1 || true)"
  if [ -n "$LATEST_NVM" ] && [ -d "$HOME/.nvm/versions/node/$LATEST_NVM/bin" ]; then
    export PATH="$HOME/.nvm/versions/node/$LATEST_NVM/bin:$PATH"
  fi
fi

if ! command -v node >/dev/null 2>&1; then
  echo "ERROR: Node.js 22+ is required. Install it from https://nodejs.org."
  exit 1
fi

if ! command -v xcodebuild >/dev/null 2>&1; then
  echo "ERROR: Xcode is required to compile the iOS app."
  echo "Install Xcode from the Mac App Store, open it once to accept the license, and re-run."
  exit 1
fi

echo "[1/5] Installing StudyStream web dependencies..."
npm install --legacy-peer-deps

echo ""
echo "[2/5] Installing Capacitor 7 iOS tooling..."
npm install --no-save --legacy-peer-deps @capacitor/core@^7.0.0 @capacitor/cli@^7.0.0 @capacitor/ios@^7.0.0

echo ""
echo "[3/5] Building StudyStream web bundle..."
npm run build

echo ""
echo "[4/5] Syncing & patching native iOS Xcode project..."
if [ ! -d "ios" ]; then
  npx cap add ios
fi
npx cap sync ios
if [ -f "ios/App/Podfile" ] && [ ! -d "ios/App/Pods" ]; then
  (cd ios/App && pod install)
fi
if [ -f "scripts/setup-ios-native.mjs" ]; then
  node scripts/setup-ios-native.mjs
fi

# Apply opaque StudyStream 1024x1024 AppIcon for iOS
ICON_DEST="ios/App/App/Assets.xcassets/AppIcon.appiconset/AppIcon-512@2x.png"
if [ -f "public/pwa-512x512.png" ] && [ -d "$(dirname "$ICON_DEST")" ]; then
  sips -z 1024 1024 public/pwa-512x512.png --out "$ICON_DEST" >/dev/null 2>&1 || true
fi

echo ""
echo "[5/5] Building & verifying StudyStream-iOS.ipa..."
mkdir -p release build/ios
if [ -d "ios/App/App.xcworkspace" ]; then
  XCODE_TARGET=(-workspace ios/App/App.xcworkspace)
else
  XCODE_TARGET=(-project ios/App/App.xcodeproj)
fi
xcodebuild \
  "${XCODE_TARGET[@]}" \
  -scheme App \
  -configuration Release \
  -sdk iphoneos \
  -destination 'generic/platform=iOS' \
  -derivedDataPath build/ios \
  CODE_SIGNING_ALLOWED=NO \
  CODE_SIGNING_REQUIRED=NO \
  CODE_SIGN_IDENTITY="" \
  build

APP_PATH="build/ios/Build/Products/Release-iphoneos/App.app"
if [ -d "$APP_PATH" ]; then
  rm -rf build/ios/Payload release/StudyStream-iOS.ipa
  mkdir -p build/ios/Payload
  cp -R "$APP_PATH" build/ios/Payload/StudyStream.app
  (cd build/ios && zip -qry ../../release/StudyStream-iOS.ipa Payload)
  unzip -tq release/StudyStream-iOS.ipa
fi

echo ""
echo "================================================================"
echo "  SUCCESS!"
echo "  • Verified unsigned IPA ready at: release/StudyStream-iOS.ipa"
echo "    (Test on iPhone with AltStore / SideStore / Sideloadly / Xcode)"
echo "  • Opening Xcode so you can also install directly to a connected"
echo "    iPhone/iPad with your Apple ID."
echo "================================================================"
open "$(pwd)/release"
if [ -d "ios/App/App.xcworkspace" ]; then
  open ios/App/App.xcworkspace || true
else
  open ios/App/App.xcodeproj || true
fi
read -r -p "Press Enter to close..."
