'use strict';

const fs = require('node:fs');
const https = require('node:https');
const path = require('node:path');
const { spawn } = require('node:child_process');

const VALID_REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const DEFAULT_GITHUB_REPO = 'VivaHollandia/StudioStreamAPK';
const MAX_REDIRECTS = 5;

function parseGitHubRepo(raw) {
  if (!raw || typeof raw !== 'string') return null;
  let cleaned = raw.trim();
  if (!cleaned) return null;
  if (/^https?:\/\//i.test(cleaned)) {
    try {
      const u = new URL(cleaned);
      const host = u.hostname.toLowerCase();
      if (host !== 'github.com' && host !== 'www.github.com') return null;
      const parts = u.pathname.replace(/^\/+|\/+$/g, '').split('/');
      if (parts.length < 2) return null;
      cleaned = `${parts[0]}/${parts[1].replace(/\.git$/i, '')}`;
    } catch {
      return null;
    }
  } else {
    cleaned = cleaned.replace(/^\/+|\/+$/g, '').replace(/\.git$/i, '');
  }
  return VALID_REPO_RE.test(cleaned) ? cleaned : null;
}

function normalizeVersion(raw) {
  if (!raw || typeof raw !== 'string') return '0.0.0';
  return raw.trim().replace(/^v/i, '') || '0.0.0';
}

function compareVersions(a, b) {
  const pa = normalizeVersion(a)
    .split(/[^0-9]+/)
    .filter(Boolean)
    .map((n) => Number.parseInt(n, 10) || 0);
  const pb = normalizeVersion(b)
    .split(/[^0-9]+/)
    .filter(Boolean)
    .map((n) => Number.parseInt(n, 10) || 0);
  const max = Math.max(pa.length, pb.length);
  for (let i = 0; i < max; i += 1) {
    const va = pa[i] ?? 0;
    const vb = pb[i] ?? 0;
    if (va !== vb) return va > vb ? 1 : -1;
  }
  return 0;
}

function isAllowedGitHubDownloadUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  try {
    const u = new URL(rawUrl.trim());
    if (u.protocol !== 'https:') return false;
    const host = u.hostname.toLowerCase();
    return (
      host === 'github.com' ||
      host.endsWith('.github.com') ||
      host === 'githubusercontent.com' ||
      host.endsWith('.githubusercontent.com')
    );
  } catch {
    return false;
  }
}

function sanitizeInstallerFilename(rawName, platform) {
  const fallback = platform === 'darwin' ? 'StudyStream-Update.dmg' : 'StudyStream-Setup.exe';
  if (!rawName || typeof rawName !== 'string') return fallback;
  const base = path.basename(rawName.trim()).replace(/[^A-Za-z0-9._-]/g, '_');
  if (!base || base === '.' || base === '..') return fallback;
  const lower = base.toLowerCase();
  if (platform === 'win32' && !lower.endsWith('.exe')) return `${base}.exe`;
  if (platform === 'darwin' && !lower.endsWith('.dmg') && !lower.endsWith('.zip')) {
    return `${base}.dmg`;
  }
  return base;
}

/**
 * Selects the best GitHub Release asset for the current desktop OS and CPU architecture.
 */
function pickDesktopReleaseAsset(assets, options = {}) {
  const platform = options.platform || process.platform;
  const arch = options.arch || process.arch;
  const isPortable = Boolean(options.isPortable);
  if (!Array.isArray(assets)) return null;

  const valid = assets.filter(
    (a) =>
      a &&
      typeof a.name === 'string' &&
      typeof a.browser_download_url === 'string' &&
      isAllowedGitHubDownloadUrl(a.browser_download_url)
  );

  if (platform === 'win32') {
    const exes = valid.filter((a) => a.name.toLowerCase().endsWith('.exe'));
    if (exes.length === 0) return null;
    if (isPortable) {
      return (
        exes.find((a) => /portable/i.test(a.name)) ||
        exes.find((a) => /setup/i.test(a.name)) ||
        exes[0]
      );
    }
    return (
      exes.find((a) => /setup/i.test(a.name)) ||
      exes.find((a) => !/portable/i.test(a.name)) ||
      exes[0]
    );
  }

  if (platform === 'darwin') {
    const dmgs = valid.filter((a) => a.name.toLowerCase().endsWith('.dmg'));
    const zips = valid.filter(
      (a) => a.name.toLowerCase().endsWith('.zip') && /mac|darwin|arm64|x64|universal/i.test(a.name)
    );
    const archRe = arch === 'arm64' ? /arm64|apple[-_]?silicon/i : /x64|intel|amd64/i;
    const otherArchRe = arch === 'arm64' ? /x64|intel|amd64/i : /arm64|apple[-_]?silicon/i;

    return (
      dmgs.find((a) => archRe.test(a.name)) ||
      dmgs.find((a) => /universal/i.test(a.name)) ||
      dmgs.find((a) => !otherArchRe.test(a.name)) ||
      zips.find((a) => archRe.test(a.name)) ||
      dmgs[0] ||
      zips[0] ||
      null
    );
  }

  // Linux fallback
  return (
    valid.find((a) => /\.(appimage|deb|rpm)$/i.test(a.name)) ||
    null
  );
}

function fetchJson(url, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = https.get(
      url,
      {
        headers: {
          'User-Agent': 'StudyStream-Desktop-Updater',
          Accept: 'application/vnd.github+json',
          ...headers,
        },
      },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          body += chunk;
          if (body.length > 2 * 1024 * 1024) {
            req.destroy(new Error('GitHub API response too large'));
          }
        });
        res.on('end', () => {
          let json = null;
          try {
            json = body ? JSON.parse(body) : null;
          } catch {
            json = null;
          }
          resolve({ status: res.statusCode || 0, json });
        });
      }
    );
    req.setTimeout(15000, () => req.destroy(new Error('GitHub API request timed out')));
    req.on('error', reject);
  });
}

function fetchText(url, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = https.get(
      url,
      {
        headers: {
          'User-Agent': 'StudyStream-Desktop-Updater',
          Accept: 'text/html,application/xhtml+xml',
          ...headers,
        },
      },
      (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          text += chunk;
          if (text.length > 2 * 1024 * 1024) {
            req.destroy(new Error('GitHub response too large'));
          }
        });
        res.on('end', () => {
          resolve({
            status: res.statusCode || 0,
            location: String(res.headers.location || ''),
            text,
          });
        });
      }
    );
    req.setTimeout(15000, () => req.destroy(new Error('GitHub request timed out')));
    req.on('error', reject);
  });
}

async function fetchReleaseViaWebFallback(parsedRepo, fetchTextImpl = fetchText) {
  const latestRedirect = await fetchTextImpl(`https://github.com/${parsedRepo}/releases/latest`);
  if (latestRedirect.status === 404) {
    return null;
  }
  const locMatch = String(latestRedirect.location || '').match(/\/releases\/tag\/([^/?#]+)/i);
  if (!locMatch) {
    return null;
  }
  const tagName = decodeURIComponent(locMatch[1]).trim();
  if (!tagName) return null;

  const assetsPage = await fetchTextImpl(
    `https://github.com/${parsedRepo}/releases/expanded_assets/${encodeURIComponent(tagName)}`
  );
  if (assetsPage.status < 200 || assetsPage.status >= 300) {
    return null;
  }

  const assetMap = new Map();
  const escapedRepo = parsedRepo.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const hrefRe = new RegExp(`/${escapedRepo}/releases/download/[^"'\\s<>]+`, 'gi');
  const matches = String(assetsPage.text || '').match(hrefRe) || [];
  for (const relPath of matches) {
    const fullUrl = `https://github.com${relPath}`;
    if (!isAllowedGitHubDownloadUrl(fullUrl)) continue;
    const rawName = relPath.split('/').pop() || '';
    const name = decodeURIComponent(rawName);
    if (name && !assetMap.has(name)) {
      assetMap.set(name, { name, browser_download_url: fullUrl, size: 0 });
    }
  }

  return {
    tag_name: tagName,
    name: `StudyStream ${tagName}`,
    body: '',
    published_at: '',
    html_url: `https://github.com/${parsedRepo}/releases/tag/${encodeURIComponent(tagName)}`,
    assets: Array.from(assetMap.values()),
  };
}

async function checkForDesktopGitHubUpdate({
  repo,
  currentVersion,
  platform = process.platform,
  arch = process.arch,
  isPortable = false,
  fetchJsonImpl = fetchJson,
  fetchTextImpl = fetchText,
}) {
  const parsedRepo = parseGitHubRepo(repo || DEFAULT_GITHUB_REPO);
  if (!parsedRepo) {
    throw new Error('Enter your GitHub repository as owner/repo.');
  }

  const normalizedCurrent = normalizeVersion(currentVersion || '1.0.0');
  const latestRes = await fetchJsonImpl(`https://api.github.com/repos/${parsedRepo}/releases/latest`);

  let releaseData = null;
  if (latestRes.status === 404) {
    const repoProbe = await fetchJsonImpl(`https://api.github.com/repos/${parsedRepo}`);
    if (repoProbe.status === 404 || repoProbe.status === 403 || repoProbe.status === 401) {
      return {
        updateAvailable: false,
        currentVersion: normalizedCurrent,
        latestVersion: normalizedCurrent,
        platform,
        arch,
        repoNotAccessible: true,
      };
    }
    const listRes = await fetchJsonImpl(
      `https://api.github.com/repos/${parsedRepo}/releases?per_page=10`
    );
    if (listRes.status >= 200 && listRes.status < 300 && Array.isArray(listRes.json)) {
      const published = listRes.json.filter((item) => item && !item.draft);
      // Prefer the newest release that actually has a desktop installer for this OS
      releaseData =
        published.find((item) =>
          Boolean(pickDesktopReleaseAsset(item.assets, { platform, arch, isPortable }))
        ) ||
        published[0] ||
        null;
    }
    if (!releaseData) {
      return {
        updateAvailable: false,
        currentVersion: normalizedCurrent,
        latestVersion: normalizedCurrent,
        platform,
        arch,
        noReleasesYet: true,
      };
    }
  } else if (latestRes.status === 403 || latestRes.status === 429) {
    // GitHub unauthenticated REST API rate limit (60 req/hr per IP): fall back to github.com web redirect + expanded_assets
    try {
      releaseData = await fetchReleaseViaWebFallback(parsedRepo, fetchTextImpl);
    } catch {
      releaseData = null;
    }
    if (!releaseData) {
      throw new Error(
        'GitHub API rate limit reached (HTTP 403). Please wait a few minutes and try again, or open github.com/' +
          parsedRepo +
          '/releases.'
      );
    }
  } else if (latestRes.status < 200 || latestRes.status >= 300) {
    throw new Error(`GitHub Releases returned HTTP ${latestRes.status}`);
  } else {
    releaseData = latestRes.json;
    // If latest release only contains Android APK (or iOS IPA), scan recent releases for a desktop installer
    if (
      releaseData &&
      !pickDesktopReleaseAsset(releaseData.assets, { platform, arch, isPortable })
    ) {
      const listRes = await fetchJsonImpl(
        `https://api.github.com/repos/${parsedRepo}/releases?per_page=10`
      );
      if (listRes.status >= 200 && listRes.status < 300 && Array.isArray(listRes.json)) {
        const withDesktop = listRes.json.find(
          (item) =>
            item &&
            !item.draft &&
            Boolean(pickDesktopReleaseAsset(item.assets, { platform, arch, isPortable }))
        );
        if (withDesktop) {
          releaseData = withDesktop;
        }
      }
    }
  }

  const tagName = String(releaseData?.tag_name || '').trim();
  const latestVersion = normalizeVersion(tagName || normalizedCurrent);
  const asset = pickDesktopReleaseAsset(releaseData?.assets || [], {
    platform,
    arch,
    isPortable,
  });

  return {
    updateAvailable:
      compareVersions(latestVersion, normalizedCurrent) > 0 && Boolean(asset?.browser_download_url),
    currentVersion: normalizedCurrent,
    latestVersion,
    tagName,
    releaseName: String(releaseData?.name || tagName || ''),
    releaseNotes: String(releaseData?.body || ''),
    publishedAt: String(releaseData?.published_at || ''),
    releaseUrl: String(releaseData?.html_url || ''),
    assetUrl: asset?.browser_download_url || '',
    assetName: asset?.name || '',
    assetSize: Number(asset?.size || 0),
    platform,
    arch,
  };
}

function downloadFileWithProgress(url, destPath, onProgress, redirectCount = 0) {
  return new Promise((resolve, reject) => {
    if (!isAllowedGitHubDownloadUrl(url)) {
      reject(new Error('Blocked unsafe update download URL.'));
      return;
    }
    if (redirectCount > MAX_REDIRECTS) {
      reject(new Error('Too many redirects while downloading update.'));
      return;
    }

    const req = https.get(
      url,
      {
        headers: {
          'User-Agent': 'StudyStream-Desktop-Updater',
          Accept: 'application/octet-stream',
        },
      },
      (res) => {
        const status = res.statusCode || 0;
        if (status >= 300 && status < 400 && res.headers.location) {
          res.resume();
          const nextUrl = new URL(res.headers.location, url).toString();
          downloadFileWithProgress(nextUrl, destPath, onProgress, redirectCount + 1)
            .then(resolve)
            .catch(reject);
          return;
        }
        if (status < 200 || status >= 300) {
          res.resume();
          reject(new Error(`Update download failed (HTTP ${status})`));
          return;
        }

        const totalBytes = Number.parseInt(String(res.headers['content-length'] || '0'), 10) || 0;
        let downloadedBytes = 0;
        let lastPct = -1;

        fs.mkdirSync(path.dirname(destPath), { recursive: true });
        const partPath = `${destPath}.part`;
        const writer = fs.createWriteStream(partPath);

        res.on('data', (chunk) => {
          downloadedBytes += chunk.length;
          if (typeof onProgress === 'function') {
            const pct =
              totalBytes > 0
                ? Math.min(99, Math.max(1, Math.round((downloadedBytes / totalBytes) * 100)))
                : 50;
            if (pct !== lastPct) {
              lastPct = pct;
              onProgress({
                status: 'downloading',
                progress: pct,
                downloadedBytes,
                totalBytes,
                message: 'Downloading StudyStream desktop update...',
              });
            }
          }
        });

        writer.on('finish', () => {
          try {
            if (fs.existsSync(destPath)) fs.unlinkSync(destPath);
            fs.renameSync(partPath, destPath);
            resolve({ destPath, bytes: downloadedBytes });
          } catch (err) {
            reject(err);
          }
        });

        const fail = (err) => {
          writer.destroy();
          try {
            if (fs.existsSync(partPath)) fs.unlinkSync(partPath);
          } catch {
            // ignore cleanup error
          }
          reject(err);
        };

        writer.on('error', fail);
        res.on('error', fail);
        res.pipe(writer);
      }
    );

    req.setTimeout(60000, () => req.destroy(new Error('Update download timed out')));
    req.on('error', reject);
  });
}

async function launchDownloadedDesktopInstaller({
  destPath,
  platform = process.platform,
  isPortable = false,
  shell,
  onBeforeQuit,
}) {
  if (platform === 'win32') {
    if (isPortable && shell?.showItemInFolder) {
      shell.showItemInFolder(destPath);
    }
    // Launch downloaded Windows installer detached, then quit current app so NSIS replaces files cleanly
    const child = spawn(destPath, [], {
      detached: true,
      stdio: 'ignore',
      shell: false,
      windowsHide: false,
    });
    child.unref();
    if (typeof onBeforeQuit === 'function') {
      setTimeout(() => onBeforeQuit(), 700);
    }
    return {
      status: 'installing',
      savedPath: destPath,
      message: isPortable
        ? 'Launching updated StudyStream portable build...'
        : 'Launching Windows Setup installer — StudyStream will close so the update can finish.',
    };
  }

  if (platform === 'darwin') {
    // Strip quarantine flag on the downloaded .dmg/.zip if present so Finder mounts it cleanly
    try {
      const xattrChild = spawn('xattr', ['-d', 'com.apple.quarantine', destPath], {
        stdio: 'ignore',
        shell: false,
      });
      xattrChild.on('error', () => {});
    } catch {
      // ignore
    }
    const openErr = shell?.openPath ? await shell.openPath(destPath) : '';
    if (openErr && shell?.showItemInFolder) {
      shell.showItemInFolder(destPath);
    }
    return {
      status: 'opened_installer',
      savedPath: destPath,
      message:
        'Opened the new StudyStream macOS installer (.dmg). Drag StudyStream into Applications to replace the old version, then relaunch.',
    };
  }

  if (shell?.showItemInFolder) {
    shell.showItemInFolder(destPath);
  }
  return {
    status: 'opened_installer',
    savedPath: destPath,
    message: `Downloaded update to ${destPath}.`,
  };
}

module.exports = {
  DEFAULT_GITHUB_REPO,
  parseGitHubRepo,
  normalizeVersion,
  compareVersions,
  isAllowedGitHubDownloadUrl,
  sanitizeInstallerFilename,
  pickDesktopReleaseAsset,
  fetchReleaseViaWebFallback,
  checkForDesktopGitHubUpdate,
  downloadFileWithProgress,
  launchDownloadedDesktopInstaller,
};
