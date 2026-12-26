#!/usr/bin/env bash
set -euo pipefail

# StudyStream — macOS Standalone App Launcher / Installer
# Opens the installed StudyStream.app, or builds the standalone .dmg installer.
# Pass --dev-server if you explicitly want to run the local browser dev server.

cd "$(dirname "$0")"

if [ "${1:-}" != "--dev-server" ]; then
  if [ -d "/Applications/StudyStream.app" ]; then
    echo "Launching installed StudyStream.app..."
    open -a "/Applications/StudyStream.app"
    exit 0
  fi
  echo "StudyStream is not installed in /Applications yet."
  echo "Building the standalone macOS .dmg installer in release/..."
  echo ""
  exec bash ./Build-Mac-DMG.command
fi

echo "============================================================"
echo "  StudyStream — Starting Local Dev Server (macOS)"
echo "============================================================"

export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.volta/bin:$HOME/.local/bin:$PATH"
if [ -d "$HOME/.nvm/versions/node" ]; then
  LATEST_NVM="$(ls -1 "$HOME/.nvm/versions/node" 2>/dev/null | sort -V | tail -n 1 || true)"
  if [ -n "$LATEST_NVM" ] && [ -d "$HOME/.nvm/versions/node/$LATEST_NVM/bin" ]; then
    export PATH="$HOME/.nvm/versions/node/$LATEST_NVM/bin:$PATH"
  fi
fi

RAW_ARCH="$(uname -m)"
if [ "$RAW_ARCH" = "arm64" ]; then
  NODE_ARCH="arm64"
else
  NODE_ARCH="x64"
fi

NEED_PORTABLE_NODE=1
if command -v node >/dev/null 2>&1; then
  NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)"
  if [ "${NODE_MAJOR:-0}" -ge 22 ]; then
    NEED_PORTABLE_NODE=0
  fi
fi

if [ "$NEED_PORTABLE_NODE" -eq 1 ]; then
  NODE_VER="v22.14.0"
  NODE_DIR="$(pwd)/.tools/node-${NODE_VER}-darwin-${NODE_ARCH}"
  if [ ! -x "$NODE_DIR/bin/node" ]; then
    echo "Downloading portable Node.js ${NODE_VER} (${NODE_ARCH}) automatically..."
    mkdir -p "$(pwd)/.tools"
    TAR_URL="https://nodejs.org/dist/${NODE_VER}/node-${NODE_VER}-darwin-${NODE_ARCH}.tar.gz"
    TMP_TAR="$(pwd)/.tools/node.tar.gz"
    curl -fL --progress-bar "$TAR_URL" -o "$TMP_TAR"
    tar -xzf "$TMP_TAR" -C "$(pwd)/.tools"
    rm -f "$TMP_TAR"
  fi
  export PATH="$NODE_DIR/bin:$PATH"
fi

LOCAL_BIN="$(pwd)/.tools/bin"
BUNDLED_BIN="$(pwd)/build/bin"
mkdir -p "$LOCAL_BIN"
export PATH="$BUNDLED_BIN:$LOCAL_BIN:$PATH"

if [ ! -d "node_modules" ]; then
  echo "Installing StudyStream packages (first run only)..."
  npm install --legacy-peer-deps
fi

if ! command -v ffmpeg >/dev/null 2>&1 || ! command -v yt-dlp >/dev/null 2>&1; then
  echo "Preparing bundled FFmpeg, FFprobe, and yt-dlp..."
  npm install --no-save --legacy-peer-deps ffmpeg-static@^5.3.0 ffprobe-static@^3.1.0
  npm run build:bins
  export PATH="$BUNDLED_BIN:$LOCAL_BIN:$PATH"
fi

export PORT="${PORT:-3000}"
export YTDLP_COOKIES_FROM_BROWSER="${YTDLP_COOKIES_FROM_BROWSER:-auto}"

echo ""
echo "StudyStream is launching at http://localhost:${PORT} (Node $(node -v))"
echo "Automatic browser session detection: ${YTDLP_COOKIES_FROM_BROWSER}"
echo "Keep this window open while using StudyStream. Press Ctrl+C to stop."
echo ""

(
  sleep 2
  open "http://localhost:${PORT}/?autostart=1" >/dev/null 2>&1 || true
) &

npm run dev
