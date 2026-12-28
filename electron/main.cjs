'use strict';

const { app, BrowserWindow, dialog, ipcMain, session, shell } = require('electron');
const { fork, spawn } = require('node:child_process');
const crypto = require('node:crypto');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');
const fs = require('node:fs');
const {
  checkForDesktopGitHubUpdate,
  downloadFileWithProgress,
  isAllowedGitHubDownloadUrl,
  launchDownloadedDesktopInstaller,
  sanitizeInstallerFilename,
} = require('./desktop-updater.cjs');

let mainWindow = null;
let expressServer = null;
let serverProcess = null;
let resolverServer = null;
let resolverUrl = null;
let resolverToken = null;

const backendLogs = [];
function recordBackendLog(stream, chunk) {
  const text = String(chunk);
  if (stream === 'stderr') {
    process.stderr.write(`[StudyStream Server ERR] ${text}`);
  } else {
    process.stdout.write(`[StudyStream Server] ${text}`);
  }
  backendLogs.push(`[${stream}] ${text}`);
  if (backendLogs.length > 80) backendLogs.shift();
}

function isAllowedSnapchatPageUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return host === 'snapchat.com' || host === 'www.snapchat.com' || host === 'story.snapchat.com';
  } catch {
    return false;
  }
}

function isAllowedSnapchatMediaUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return (
      host === 'sc-cdn.net' ||
      host.endsWith('.sc-cdn.net') ||
      host === 'snapchat.com' ||
      host.endsWith('.snapchat.com')
    );
  } catch {
    return false;
  }
}

async function resolveSnapchatWithHiddenWindow(targetUrl) {
  if (!isAllowedSnapchatPageUrl(targetUrl)) {
    throw new Error('Only public https://www.snapchat.com links are allowed.');
  }

  const win = new BrowserWindow({
    show: false,
    width: 1024,
    height: 768,
    webPreferences: {
      partition: 'snapchat-resolver',
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });

  win.webContents.setAudioMuted(true);
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event, navUrl) => {
    if (!isAllowedSnapchatPageUrl(navUrl)) {
      event.preventDefault();
    }
  });
  win.webContents.session.on('will-download', (event) => {
    event.preventDefault();
  });

  const timeoutHandle = setTimeout(() => {
    if (!win.isDestroyed()) win.destroy();
  }, 14000);

  try {
    await win.loadURL(targetUrl);
    for (let attempt = 0; attempt < 10; attempt += 1) {
      if (win.isDestroyed()) break;
      const extracted = await win.webContents.executeJavaScript(`(() => {
        const getMeta = (key) => {
          const el = document.querySelector('meta[property="' + key + '"], meta[name="' + key + '"]');
          return el ? (el.getAttribute('content') || '') : '';
        };
        const videoEl = document.querySelector('video');
        const videoUrl =
          getMeta('og:video:secure_url') ||
          getMeta('og:video') ||
          (videoEl && (videoEl.currentSrc || videoEl.src)) ||
          '';
        const title = getMeta('og:title') || document.title || '';
        const thumbnail = getMeta('og:image') || (videoEl && videoEl.poster) || '';
        const description = getMeta('og:description') || getMeta('description') || '';
        const width = Number(getMeta('og:video:width') || 0) || undefined;
        const height = Number(getMeta('og:video:height') || 0) || undefined;
        return { videoUrl, title, thumbnail, description, width, height };
      })()`);
      if (extracted && extracted.videoUrl && isAllowedSnapchatMediaUrl(extracted.videoUrl)) {
        return extracted;
      }
      await new Promise((r) => setTimeout(r, 350));
    }
    throw new Error('Could not locate a public video stream on this Snapchat page.');
  } finally {
    clearTimeout(timeoutHandle);
    if (!win.isDestroyed()) win.destroy();
  }
}

function startMediaResolverServer() {
  if (resolverServer && resolverUrl) return Promise.resolve();
  resolverToken = crypto.randomBytes(32).toString('hex');
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      res.setHeader('Content-Type', 'application/json');
      const authHeader = String(req.headers.authorization || '');
      const expected = `Bearer ${resolverToken}`;
      const providedBuf = Buffer.from(authHeader);
      const expectedBuf = Buffer.from(expected);
      if (
        providedBuf.length !== expectedBuf.length ||
        !crypto.timingSafeEqual(providedBuf, expectedBuf)
      ) {
        res.writeHead(401);
        res.end(JSON.stringify({ error: 'Unauthorized' }));
        return;
      }

      if (req.method !== 'POST' || req.url !== '/resolve-snapchat') {
        res.writeHead(404);
        res.end(JSON.stringify({ error: 'Not found' }));
        return;
      }

      let rawBody = '';
      req.on('data', (chunk) => {
        rawBody += chunk;
        if (rawBody.length > 8192) req.destroy();
      });
      req.on('end', async () => {
        try {
          const parsed = JSON.parse(rawBody || '{}');
          const result = await resolveSnapchatWithHiddenWindow(String(parsed.url || ''));
          res.writeHead(200);
          res.end(JSON.stringify(result));
        } catch (err) {
          res.writeHead(422);
          res.end(JSON.stringify({ error: err instanceof Error ? err.message : 'Resolve failed' }));
        }
      });
    });

    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (addr && typeof addr === 'object') {
        resolverUrl = `http://127.0.0.1:${addr.port}/resolve-snapchat`;
      }
      resolverServer = server;
      resolve();
    });
  });
}

function stopMediaResolverServer() {
  if (resolverServer) {
    try {
      resolverServer.close();
    } catch {
      // ignore
    }
    resolverServer = null;
    resolverUrl = null;
  }
}

function findAvailablePort(preferred = 3000) {
  return new Promise((resolve) => {
    const tester = net.createServer();
    tester.once('error', () => {
      const fallback = net.createServer();
      fallback.listen(0, '127.0.0.1', () => {
        const addr = fallback.address();
        const port = typeof addr === 'object' && addr ? addr.port : 3456;
        fallback.close(() => resolve(port));
      });
    });
    tester.once('listening', () => {
      tester.close(() => resolve(preferred));
    });
    tester.listen(preferred, '127.0.0.1');
  });
}

function waitForHealth(port, timeoutMs = 8000) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    let settled = false;
    let pollTimer = null;

    const cleanup = () => {
      settled = true;
      if (pollTimer) clearTimeout(pollTimer);
    };

    const check = () => {
      if (settled) return;
      const req = http.get(`http://127.0.0.1:${port}/api/health`, (res) => {
        res.resume();
        if (res.statusCode && res.statusCode >= 200 && res.statusCode < 400) {
          cleanup();
          resolve();
          return;
        }
        scheduleRetry();
      });
      req.on('error', () => {
        req.destroy();
        scheduleRetry();
      });
      req.setTimeout(600, () => {
        req.destroy();
        scheduleRetry();
      });
    };

    const scheduleRetry = () => {
      if (settled) return;
      if (Date.now() - started > timeoutMs) {
        cleanup();
        const recent = backendLogs.slice(-20).join('').trim();
        reject(
          new Error(
            `StudyStream local backend did not respond on port ${port} within ${Math.round(timeoutMs / 1000)}s.\n\n${recent ? `Output:\n${recent}` : 'No console output received from backend process.'}`
          )
        );
        return;
      }
      pollTimer = setTimeout(check, 100);
    };

    check();
  });
}

function clearMacQuarantine(filePath) {
  if (process.platform !== 'darwin') return;
  try {
    // Non-blocking fire-and-forget so macOS quarantine cleanup never delays app startup
    const child = spawn('xattr', ['-d', 'com.apple.quarantine', filePath], {
      stdio: 'ignore',
      detached: false,
    });
    child.on('error', () => {});
  } catch {
    // Attribute not present or read-only bundle
  }
}

function ensureNodeRuntimeShim(userBin) {
  fs.mkdirSync(userBin, { recursive: true });
  const isWin = process.platform === 'win32';
  const shimPath = path.join(userBin, isWin ? 'node.cmd' : 'node');
  try {
    if (isWin) {
      const escaped = process.execPath.replace(/"/g, '""');
      fs.writeFileSync(
        shimPath,
        `@echo off\r\nset ELECTRON_RUN_AS_NODE=1\r\n"${escaped}" %*\r\n`,
        'utf8'
      );
    } else {
      const escaped = process.execPath.replace(/'/g, "'\\''");
      fs.writeFileSync(
        shimPath,
        `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec '${escaped}' "$@"\n`,
        { encoding: 'utf8', mode: 0o755 }
      );
      fs.chmodSync(shimPath, 0o755);
    }
    return shimPath;
  } catch {
    return null;
  }
}

function resolveDesktopBinary(baseName, resourcesBin, userBin) {
  const isWin = process.platform === 'win32';
  const exeName = isWin ? `${baseName}.exe` : baseName;
  const candidates = [
    path.join(resourcesBin, exeName),
    path.join(userBin, exeName),
  ];
  if (process.platform === 'darwin') {
    candidates.push(`/opt/homebrew/bin/${exeName}`, `/usr/local/bin/${exeName}`);
  }
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      if (!isWin) {
        try {
          fs.chmodSync(candidate, 0o755);
        } catch {
          // Read-only bundle location is already executable
        }
        clearMacQuarantine(candidate);
      }
      return candidate;
    }
  }
  return null;
}

function buildDesktopPathEnv(resourcesBin, userBin) {
  const existing = process.env.PATH || '';
  if (process.platform === 'darwin') {
    const extra = [resourcesBin, userBin, '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin'];
    return [...extra, existing].filter(Boolean).join(':');
  }
  const sep = process.platform === 'win32' ? ';' : ':';
  return [resourcesBin, userBin, existing].filter(Boolean).join(sep);
}

async function startBackendServer(port) {
  const appPath = app.getAppPath();
  const resPath = process.resourcesPath || path.dirname(appPath);
  const unpackedBase = appPath.endsWith('app.asar')
    ? `${appPath}.unpacked`
    : appPath;

  const candidateServerEntries = [
    path.join(unpackedBase, 'dist-server', 'server.cjs'),
    path.join(resPath, 'app.asar.unpacked', 'dist-server', 'server.cjs'),
    path.join(resPath, 'app', 'dist-server', 'server.cjs'),
    path.join(appPath, 'dist-server', 'server.cjs'),
    path.join(__dirname, '..', 'dist-server', 'server.cjs'),
  ];
  const serverEntry = candidateServerEntries.find((p) => p && fs.existsSync(p));
  if (!serverEntry) {
    throw new Error(
      `StudyStream server bundle not found. Looked in:\n${candidateServerEntries.filter(Boolean).join('\n')}\nRun "npm run build:server" first.`
    );
  }

  const candidateDistDirs = [
    path.join(unpackedBase, 'dist'),
    path.join(resPath, 'app.asar.unpacked', 'dist'),
    path.join(resPath, 'app', 'dist'),
    path.join(appPath, 'dist'),
    path.join(__dirname, '..', 'dist'),
  ];
  const distDir =
    candidateDistDirs.find((d) => d && fs.existsSync(path.join(d, 'index.html'))) ||
    candidateDistDirs[0];

  const dataDir = path.join(app.getPath('userData'), 'data');
  const userBin = path.join(app.getPath('userData'), 'bin');
  const resourcesBin = path.join(process.resourcesPath || appPath, 'bin');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(userBin, { recursive: true });

  const nodeShimPath = ensureNodeRuntimeShim(userBin);
  const ffmpegPath = resolveDesktopBinary('ffmpeg', resourcesBin, userBin);
  const ffprobePath = resolveDesktopBinary('ffprobe', resourcesBin, userBin);
  const ytDlpPath = resolveDesktopBinary('yt-dlp', resourcesBin, userBin);

  // Set environment variables in Electron's Main process
  process.env.NODE_ENV = 'production';
  process.env.STUDYSTREAM_DESKTOP = '1';
  process.env.HOST = '127.0.0.1';
  process.env.PORT = String(port);
  process.env.DATA_DIR = dataDir;
  process.env.STATIC_DIST_DIR = distDir;
  process.env.YTDLP_COOKIES_FROM_BROWSER = process.env.YTDLP_COOKIES_FROM_BROWSER || 'auto';
  process.env.PATH = buildDesktopPathEnv(resourcesBin, userBin);
  if (ffmpegPath) process.env.FFMPEG_PATH = ffmpegPath;
  if (ffprobePath) process.env.FFPROBE_PATH = ffprobePath;
  if (ytDlpPath) process.env.YTDLP_PATH = ytDlpPath;
  if (nodeShimPath) process.env.NODE_RUNTIME_PATH = nodeShimPath;
  if (resolverUrl && resolverToken) {
    process.env.STUDYSTREAM_BROWSER_RESOLVER_URL = resolverUrl;
    process.env.STUDYSTREAM_BROWSER_RESOLVER_TOKEN = resolverToken;
  }

  backendLogs.length = 0;

  try {
    // Run Express backend directly inside Electron's Main process (Node 22 engine)
    // Instant boot, zero subprocess spawning, and bypasses macOS app sandbox restrictions
    const mod = require(serverEntry);
    if (mod && mod.startPromise) {
      expressServer = await mod.startPromise;
    }
    recordBackendLog('stdout', `StudyStream local backend started on port ${port}\n`);
  } catch (err) {
    const errorMsg = `StudyStream backend in-process load error: ${err.message}\n${err.stack || ''}`;
    console.error(errorMsg);
    recordBackendLog('stderr', errorMsg);
    throw new Error(errorMsg);
  }
}

function stopBackendServer() {
  if (expressServer) {
    try {
      expressServer.close();
    } catch {
      // ignore
    }
    expressServer = null;
  }
  if (serverProcess && !serverProcess.killed) {
    try {
      serverProcess.kill('SIGTERM');
    } catch {
      // ignore
    }
    serverProcess = null;
  }
}

async function createMainWindow() {
  // Open the window immediately so the app feels instant (<0.5s) while the local backend boots
  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 1024,
    minHeight: 680,
    title: 'StudyStream',
    backgroundColor: '#0f172a',
    show: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http://') || url.startsWith('https://')) {
      shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  const splashHtml = `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;height:100%;background:#0f172a;color:#e2e8f0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;display:flex;align-items:center;justify-content:center}div{text-align:center}.dot{width:28px;height:28px;margin:0 auto 14px;border:3px solid rgba(59,130,246,.25);border-top-color:#3b82f6;border-radius:50%;animation:s .7s linear infinite}@keyframes s{to{transform:rotate(360deg)}}h1{font-size:17px;font-weight:600;margin:0;letter-spacing:-.01em}p{font-size:12px;color:#94a3b8;margin:6px 0 0}</style></head><body><div><div class="dot"></div><h1>StudyStream</h1><p>Starting workspace…</p></div></body></html>`;
  void mainWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(splashHtml)}`);

  const [, port] = await Promise.all([
    startMediaResolverServer(),
    findAvailablePort(3000),
    new Promise((r) => setTimeout(r, 20)),
  ]);
  await startBackendServer(port);
  if (!expressServer) {
    await waitForHealth(port);
  }

  if (mainWindow && !mainWindow.isDestroyed()) {
    await mainWindow.loadURL(`http://127.0.0.1:${port}/?autostart=1`);
  }
}

app.on('before-quit', () => {
  app.isQuitting = true;
  stopBackendServer();
  stopMediaResolverServer();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    void createMainWindow();
  }
});

app.whenReady().then(async () => {
  ipcMain.handle('studystream:open-media-folder', async () => {
    const mediaDir = path.join(app.getPath('userData'), 'data', 'media');
    fs.mkdirSync(mediaDir, { recursive: true });
    await shell.openPath(mediaDir);
    return mediaDir;
  });

  ipcMain.handle('studystream:get-app-version', async () => ({
    versionName: app.getVersion(),
    platform: process.platform,
    arch: process.arch,
    isPortable: Boolean(process.env.PORTABLE_EXECUTABLE_FILE),
  }));

  ipcMain.handle('studystream:check-desktop-update', async (_event, options) => {
    const repo = options && typeof options.repo === 'string' ? options.repo : '';
    return checkForDesktopGitHubUpdate({
      repo,
      currentVersion: app.getVersion(),
      platform: process.platform,
      arch: process.arch,
      isPortable: Boolean(process.env.PORTABLE_EXECUTABLE_FILE),
    });
  });

  let activeDesktopUpdatePromise = null;
  ipcMain.handle('studystream:download-install-desktop-update', async (_event, options) => {
    if (activeDesktopUpdatePromise) {
      return activeDesktopUpdatePromise;
    }
    const assetUrl = options && typeof options.assetUrl === 'string' ? options.assetUrl.trim() : '';
    if (!isAllowedGitHubDownloadUrl(assetUrl)) {
      throw new Error('Blocked unsafe desktop update URL.');
    }
    const isPortable = Boolean(process.env.PORTABLE_EXECUTABLE_FILE);
    const safeName = sanitizeInstallerFilename(options?.fileName, process.platform);
    const targetDir =
      process.platform === 'darwin' || isPortable
        ? app.getPath('downloads')
        : path.join(app.getPath('temp'), 'StudyStream-Updates');
    const destPath = path.join(targetDir, safeName);

    const emitProgress = (evt) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('studystream:update-progress', evt);
        if (evt.status === 'downloading' && typeof evt.progress === 'number') {
          mainWindow.setProgressBar(Math.min(0.99, Math.max(0.02, evt.progress / 100)));
        } else {
          mainWindow.setProgressBar(-1);
        }
      }
    };

    activeDesktopUpdatePromise = (async () => {
      try {
        emitProgress({
          status: 'downloading',
          progress: 2,
          downloadedBytes: 0,
          totalBytes: 0,
          message: `Downloading ${safeName}...`,
        });

        const downloaded = await downloadFileWithProgress(assetUrl, destPath, emitProgress);

        emitProgress({
          status: 'installing',
          progress: 100,
          downloadedBytes: downloaded.bytes,
          totalBytes: downloaded.bytes,
          message:
            process.platform === 'win32'
              ? 'Launching Windows installer...'
              : 'Opening macOS installer...',
        });

        const launchResult = await launchDownloadedDesktopInstaller({
          destPath: downloaded.destPath,
          platform: process.platform,
          isPortable,
          shell,
          onBeforeQuit: () => {
            app.quit();
          },
        });

        return {
          ...launchResult,
          fileName: safeName,
          bytes: downloaded.bytes,
        };
      } catch (err) {
        emitProgress({
          status: 'error',
          progress: 0,
          downloadedBytes: 0,
          totalBytes: 0,
          message: err instanceof Error ? err.message : 'Desktop update download failed.',
        });
        throw err;
      } finally {
        activeDesktopUpdatePromise = null;
      }
    })();

    return activeDesktopUpdatePromise;
  });

  session.defaultSession.on('will-download', (_event, item) => {
    item.on('updated', (_e, state) => {
      if (state === 'progressing' && !item.isPaused() && mainWindow) {
        const total = item.getTotalBytes();
        if (total > 0) {
          mainWindow.setProgressBar(Math.min(0.99, item.getReceivedBytes() / total));
        }
      }
    });
    item.once('done', () => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.setProgressBar(-1);
      }
    });
  });

  try {
    await createMainWindow();
  } catch (err) {
    dialog.showErrorBox(
      'StudyStream Startup Error',
      err instanceof Error ? err.message : String(err)
    );
    stopBackendServer();
    app.quit();
  }
});
