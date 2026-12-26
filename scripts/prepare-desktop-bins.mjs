import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const isWin = process.platform === 'win32';
const isMac = process.platform === 'darwin';
const outDir = path.resolve(process.cwd(), 'build', 'bin');

fs.mkdirSync(outDir, { recursive: true });

function copyExecutable(srcPath, destName) {
  if (!srcPath || !fs.existsSync(srcPath)) {
    throw new Error(`Missing source binary for ${destName}: ${srcPath || '(empty)'}`);
  }
  const destPath = path.join(outDir, destName);
  fs.copyFileSync(srcPath, destPath);
  if (!isWin) {
    fs.chmodSync(destPath, 0o755);
  }
  if (isMac) {
    try {
      execFileSync('xattr', ['-d', 'com.apple.quarantine', destPath], { stdio: 'ignore' });
    } catch {
      // Attribute may not exist
    }
  }
  const sizeMb = (fs.statSync(destPath).size / (1024 * 1024)).toFixed(1);
  console.log(`Bundled ${destName} (${sizeMb} MB) -> ${destPath}`);
  return destPath;
}

async function downloadFile(url, destPath) {
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok) {
    throw new Error(`Failed to download ${url}: HTTP ${res.status}`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length < 100_000) {
    throw new Error(`Downloaded binary from ${url} is unexpectedly small (${buf.length} bytes)`);
  }
  fs.writeFileSync(destPath, buf);
  if (!isWin) {
    fs.chmodSync(destPath, 0o755);
  }
  if (isMac) {
    try {
      execFileSync('xattr', ['-d', 'com.apple.quarantine', destPath], { stdio: 'ignore' });
    } catch {
      // Attribute may not exist
    }
  }
  const sizeMb = (buf.length / (1024 * 1024)).toFixed(1);
  console.log(`Downloaded ${path.basename(destPath)} (${sizeMb} MB) -> ${destPath}`);
}

async function main() {
  // 1. Copy static ffmpeg binary
  const ffmpegStaticPath = require('ffmpeg-static');
  copyExecutable(ffmpegStaticPath, isWin ? 'ffmpeg.exe' : 'ffmpeg');

  // 2. Copy static ffprobe binary
  const ffprobeStatic = require('ffprobe-static');
  copyExecutable(ffprobeStatic?.path, isWin ? 'ffprobe.exe' : 'ffprobe');

  // 3. Bundle official standalone yt-dlp binary for the target OS
  const ytDlpName = isWin ? 'yt-dlp.exe' : 'yt-dlp';
  const ytDlpDest = path.join(outDir, ytDlpName);
  const ytDlpUrl = isWin
    ? 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe'
    : isMac
      ? 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_macos'
      : 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux';

  if (fs.existsSync(ytDlpDest) && fs.statSync(ytDlpDest).size > 1_000_000) {
    if (!isWin) fs.chmodSync(ytDlpDest, 0o755);
    console.log(`Using cached ${ytDlpName} -> ${ytDlpDest}`);
  } else {
    console.log(`Downloading official standalone ${ytDlpName}...`);
    await downloadFile(ytDlpUrl, ytDlpDest);
  }

  // 4. Ensure application icon is in place for electron-builder
  const iconSrc = path.resolve(process.cwd(), 'public', 'pwa-512x512.png');
  const iconDest = path.resolve(process.cwd(), 'build', 'icon.png');
  if (fs.existsSync(iconSrc)) {
    fs.copyFileSync(iconSrc, iconDest);
    console.log(`Copied desktop icon -> ${iconDest}`);
  }

  console.log('All native desktop binaries prepared in build/bin/');
}

main().catch((err) => {
  console.error('Failed to prepare desktop binaries:', err);
  process.exit(1);
});
