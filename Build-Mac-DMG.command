#!/usr/bin/env bash
set -euo pipefail
trap 'echo ""; echo "Build stopped due to an error above."; read -r -p "Press Enter to close..."' ERR

cd "$(dirname "$0")"

echo "================================================================"
echo "  StudyStream — macOS .dmg Desktop Installer Builder"
echo "================================================================"
echo ""

# Ensure common macOS tool locations are on PATH
export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.volta/bin:$HOME/.local/bin:$PATH"
if [ -d "$HOME/.nvm/versions/node" ]; then
  LATEST_NVM="$(ls -1 "$HOME/.nvm/versions/node" 2>/dev/null | sort -V | tail -n 1 || true)"
  if [ -n "$LATEST_NVM" ] && [ -d "$HOME/.nvm/versions/node/$LATEST_NVM/bin" ]; then
    export PATH="$HOME/.nvm/versions/node/$LATEST_NVM/bin:$PATH"
  fi
fi

# Detect Apple Silicon vs Intel
RAW_ARCH="$(uname -m)"
if [ "$RAW_ARCH" = "arm64" ]; then
  NODE_ARCH="arm64"
else
  NODE_ARCH="x64"
fi

# Check if Node.js 22+ is already available
NEED_PORTABLE_NODE=1
if command -v node >/dev/null 2>&1; then
  NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)"
  if [ "${NODE_MAJOR:-0}" -ge 22 ]; then
    NEED_PORTABLE_NODE=0
    echo "Found system Node.js $(node -v) ($NODE_ARCH)"
  fi
fi

# Auto-download official portable Node.js 22 LTS if not installed (zero sudo / zero manual setup)
if [ "$NEED_PORTABLE_NODE" -eq 1 ]; then
  NODE_VER="v22.14.0"
  NODE_DIR="$(pwd)/.tools/node-${NODE_VER}-darwin-${NODE_ARCH}"
  if [ ! -x "$NODE_DIR/bin/node" ]; then
    echo "Node.js 22+ not found on this Mac — downloading portable Node.js ${NODE_VER} (${NODE_ARCH}) automatically..."
    mkdir -p "$(pwd)/.tools"
    TAR_URL="https://nodejs.org/dist/${NODE_VER}/node-${NODE_VER}-darwin-${NODE_ARCH}.tar.gz"
    TMP_TAR="$(pwd)/.tools/node.tar.gz"
    curl -fL --progress-bar "$TAR_URL" -o "$TMP_TAR"
    tar -xzf "$TMP_TAR" -C "$(pwd)/.tools"
    rm -f "$TMP_TAR"
  fi
  export PATH="$NODE_DIR/bin:$PATH"
  echo "Using portable Node.js $(node -v) ($NODE_ARCH)"
fi

# Ensure standalone yt-dlp is ready for the installed macOS desktop app
APP_BIN_DIR="$HOME/Library/Application Support/StudyStream/bin"
if ! command -v yt-dlp >/dev/null 2>&1 && [ ! -x "$APP_BIN_DIR/yt-dlp" ]; then
  echo "Downloading standalone yt-dlp for StudyStream desktop app..."
  mkdir -p "$APP_BIN_DIR"
  curl -fL --silent --show-error "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_macos" -o "$APP_BIN_DIR/yt-dlp" || true
  chmod +x "$APP_BIN_DIR/yt-dlp" 2>/dev/null || true
fi

echo ""
echo "[1/4] Installing StudyStream dependencies..."
npm install --legacy-peer-deps

echo ""
echo "[2/4] Installing Electron 35, electron-builder & static FFmpeg/FFprobe..."
npm install --no-save --legacy-peer-deps electron@^35.0.0 electron-builder@^26.0.0 ffmpeg-static@^5.3.0 ffprobe-static@^3.1.0

echo ""
echo "[3/4] Compiling frontend, backend & bundling native FFmpeg/FFprobe/yt-dlp..."
npm run build
npm run build:server
npm run build:bins

if [ ! -f "electron/main.cjs" ] || [ ! -f "dist-server/server.cjs" ]; then
  echo "Error: electron/main.cjs or dist-server/server.cjs is missing after build!"
  exit 1
fi

echo ""
echo "[4/4] Packaging self-contained macOS .dmg installer (${NODE_ARCH})..."
npx electron-builder --mac dir --config electron-builder.yml "--${NODE_ARCH}"

APP_PATH="$(find release -maxdepth 2 -name 'StudyStream.app' -type d 2>/dev/null | head -n 1 || true)"
if [ -z "$APP_PATH" ] || [ ! -d "$APP_PATH" ]; then
  echo "Error: StudyStream.app was not created inside release/."
  exit 1
fi

DMG_OUT="release/StudyStream-1.0.0-${NODE_ARCH}.dmg"
STAGE_DIR="$(mktemp -d /tmp/studystream-dmg.XXXXXX)"
trap 'rm -rf "$STAGE_DIR"' EXIT

echo "Preparing drag-and-drop installer image..."
ditto "$APP_PATH" "$STAGE_DIR/StudyStream.app"
ln -s /Applications "$STAGE_DIR/Applications"

rm -f "$DMG_OUT"
hdiutil create -volname "StudyStream" -srcfolder "$STAGE_DIR" -ov -format UDZO -imagekey zlib-level=1 "$DMG_OUT"
rm -rf "$STAGE_DIR"
trap - EXIT

if [ ! -f "$DMG_OUT" ]; then
  echo "Error: Failed to create $DMG_OUT"
  exit 1
fi

echo ""
echo "================================================================"
echo "  SUCCESS! Your standalone macOS installer is ready:"
echo "  $(pwd)/$DMG_OUT"
echo ""
echo "  Drag StudyStream into Applications to install it locally."
echo "================================================================"
open "$(pwd)/release"
open "$(pwd)/$DMG_OUT"
read -r -p "Press Enter to close..."
