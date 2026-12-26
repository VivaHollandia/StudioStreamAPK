#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

echo "================================================================"
echo "  StudyStream — Create macOS .dmg Installer from Existing App"
echo "================================================================"
echo ""

APP_PATH="$(find release -maxdepth 2 -name 'StudyStream.app' -type d 2>/dev/null | head -n 1 || true)"
if [ -z "$APP_PATH" ] || [ ! -d "$APP_PATH" ]; then
  echo "No existing StudyStream.app found in release/ yet."
  echo "Building StudyStream macOS app and .dmg installer automatically..."
  echo ""
  exec bash ./Build-Mac-DMG.command
fi

ARCH="arm64"
if [[ "$APP_PATH" == *"x64"* ]] || [[ "$(uname -m)" != "arm64" ]]; then
  ARCH="x64"
fi

DMG_PATH="release/StudyStream-1.0.0-${ARCH}.dmg"
STAGE_DIR="$(mktemp -d /tmp/studystream-dmg.XXXXXX)"
trap 'rm -rf "$STAGE_DIR"' EXIT

echo "Found application bundle: $APP_PATH"
echo "Creating drag-and-drop disk image: $DMG_PATH..."
cp -R "$APP_PATH" "$STAGE_DIR/StudyStream.app"
ln -s /Applications "$STAGE_DIR/Applications"

rm -f "$DMG_PATH"
hdiutil create -volname "StudyStream" -srcfolder "$STAGE_DIR" -ov -format UDZO "$DMG_PATH"
rm -rf "$STAGE_DIR"
trap - EXIT

echo ""
echo "================================================================"
echo "  SUCCESS! Your standalone macOS installer is ready:"
echo "  $(pwd)/$DMG_PATH"
echo "================================================================"
open "$(pwd)/release"
open "$(pwd)/$DMG_PATH"
read -r -p "Press Enter to close..."
