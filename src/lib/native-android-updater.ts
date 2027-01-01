export interface AppVersionInfo {
  packageName: string;
  versionName: string;
  versionCode: number;
}

export interface GitHubUpdateCheckResult {
  updateAvailable: boolean;
  currentVersion: string;
  currentVersionCode: number;
  latestVersion: string;
  tagName?: string;
  releaseName?: string;
  releaseNotes?: string;
  publishedAt?: string;
  releaseUrl?: string;
  apkUrl?: string;
  apkName?: string;
  apkSize?: number;
  assetUrl?: string;
  assetName?: string;
  assetSize?: number;
  platform?: string;
  arch?: string;
  noReleasesYet?: boolean;
  repoNotAccessible?: boolean;
}

export interface AndroidUpdateProgressEvent {
  status: 'downloading' | 'installing' | 'error';
  progress: number;
  downloadedBytes: number;
  totalBytes: number;
  message: string;
}

interface CapacitorListenerHandle {
  remove: () => Promise<void> | void;
}

interface StudyStreamUpdaterPluginInterface {
  getAppVersion: () => Promise<AppVersionInfo>;
  checkForUpdate: (options: { repo: string }) => Promise<GitHubUpdateCheckResult>;
  downloadAndInstallUpdate: (options: {
    apkUrl: string;
    fileName?: string;
  }) => Promise<{
    status: 'installing' | 'permission_required' | 'signature_mismatch';
    message?: string;
    fileName?: string;
    savedPath?: string;
    bytes?: number;
  }>;
  addListener?: (
    eventName: 'updateProgress',
    listenerFunc: (evt: AndroidUpdateProgressEvent) => void
  ) => Promise<CapacitorListenerHandle> | CapacitorListenerHandle;
}

interface CapacitorGlobal {
  isNativePlatform?: () => boolean;
  getPlatform?: () => string;
  Plugins?: {
    StudyStreamUpdater?: StudyStreamUpdaterPluginInterface;
  };
}

interface DesktopUpdaterBridge {
  isDesktop?: boolean;
  platform?: string;
  arch?: string;
  getAppVersion?: () => Promise<{
    versionName: string;
    platform: string;
    arch: string;
    isPortable?: boolean;
  }>;
  checkForDesktopUpdate?: (options: { repo: string }) => Promise<{
    updateAvailable: boolean;
    currentVersion: string;
    latestVersion: string;
    tagName?: string;
    releaseName?: string;
    releaseNotes?: string;
    publishedAt?: string;
    releaseUrl?: string;
    assetUrl?: string;
    assetName?: string;
    assetSize?: number;
    platform?: string;
    arch?: string;
    noReleasesYet?: boolean;
    repoNotAccessible?: boolean;
  }>;
  downloadAndInstallDesktopUpdate?: (options: {
    assetUrl: string;
    fileName?: string;
  }) => Promise<{
    status: 'installing' | 'opened_installer';
    message?: string;
    savedPath?: string;
    fileName?: string;
    bytes?: number;
  }>;
  onUpdateProgress?: (listener: (evt: AndroidUpdateProgressEvent) => void) => () => void;
}

const REPO_STORAGE_KEY = 'studystream_github_releases_repo';
const DEFAULT_GITHUB_REPO = 'VivaHollandia/StudioStreamAPK';
const FALLBACK_APP_VERSION = '1.1.5';
const VALID_REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

export function parseGitHubRepo(raw?: string | null): string | null {
  if (!raw || typeof raw !== 'string') return null;
  let cleaned = raw.trim();
  if (!cleaned) return null;
  if (/^https?:\/\//i.test(cleaned)) {
    try {
      const u = new URL(cleaned);
      if (u.hostname.toLowerCase() !== 'github.com' && u.hostname.toLowerCase() !== 'www.github.com') {
        return null;
      }
      const segments = u.pathname.replace(/^\/+|\/+$/g, '').split('/');
      if (segments.length < 2) return null;
      cleaned = `${segments[0]}/${segments[1].replace(/\.git$/i, '')}`;
    } catch {
      return null;
    }
  } else {
    cleaned = cleaned.replace(/^\/+|\/+$/g, '').replace(/\.git$/i, '');
  }
  return VALID_REPO_RE.test(cleaned) ? cleaned : null;
}

export function normalizeVersionString(raw?: string | null): string {
  if (!raw || typeof raw !== 'string') return '0.0.0';
  return raw.trim().replace(/^v/i, '') || '0.0.0';
}

export function compareVersions(a: string, b: string): number {
  const pa = normalizeVersionString(a)
    .split(/[^0-9]+/)
    .filter(Boolean)
    .map((n) => Number.parseInt(n, 10) || 0);
  const pb = normalizeVersionString(b)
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

export function isAllowedGitHubApkUrl(rawUrl?: string | null): boolean {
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

export function getBuiltAppVersion(): string {
  const envVer =
    typeof import.meta !== 'undefined' && import.meta.env?.VITE_APP_VERSION
      ? String(import.meta.env.VITE_APP_VERSION).trim()
      : '';
  return normalizeVersionString(envVer || FALLBACK_APP_VERSION);
}

export function getDefaultGitHubRepo(): string {
  const envRepo =
    typeof import.meta !== 'undefined' && import.meta.env?.VITE_GITHUB_REPO
      ? parseGitHubRepo(String(import.meta.env.VITE_GITHUB_REPO))
      : null;
  return envRepo || DEFAULT_GITHUB_REPO;
}

export function getConfiguredUpdateRepo(): string {
  if (typeof window !== 'undefined') {
    try {
      const saved = parseGitHubRepo(window.localStorage.getItem(REPO_STORAGE_KEY));
      if (saved) return saved;
    } catch {
      // Ignore storage access restrictions
    }
  }
  return getDefaultGitHubRepo();
}

export function setConfiguredUpdateRepo(rawRepo: string): string | null {
  const normalized = parseGitHubRepo(rawRepo);
  if (typeof window !== 'undefined') {
    try {
      if (!rawRepo.trim()) {
        window.localStorage.removeItem(REPO_STORAGE_KEY);
      } else if (normalized) {
        window.localStorage.setItem(REPO_STORAGE_KEY, normalized);
      }
    } catch {
      // Ignore storage restrictions
    }
  }
  return normalized;
}

function getUpdaterPlugin(): StudyStreamUpdaterPluginInterface | null {
  if (typeof window === 'undefined') return null;
  const cap = (window as Window & { Capacitor?: CapacitorGlobal }).Capacitor;
  if (!cap?.Plugins?.StudyStreamUpdater) return null;
  const platform = cap.getPlatform?.();
  if (platform && platform !== 'android') return null;
  if (typeof cap.isNativePlatform === 'function' && !cap.isNativePlatform()) return null;
  return cap.Plugins.StudyStreamUpdater;
}

function getDesktopUpdaterBridge(): DesktopUpdaterBridge | null {
  if (typeof window === 'undefined') return null;
  const bridge = (window as Window & { studystreamDesktop?: DesktopUpdaterBridge })
    .studystreamDesktop;
  if (
    !bridge?.isDesktop ||
    typeof bridge.checkForDesktopUpdate !== 'function' ||
    typeof bridge.downloadAndInstallDesktopUpdate !== 'function'
  ) {
    return null;
  }
  return bridge;
}

export function isNativeAndroidUpdaterAvailable(): boolean {
  return getUpdaterPlugin() !== null;
}

export function isDesktopUpdaterAvailable(): boolean {
  return getDesktopUpdaterBridge() !== null;
}

export function getDesktopUpdaterPlatform(): string | null {
  const bridge = getDesktopUpdaterBridge();
  return bridge?.platform || null;
}

export function isNativeAppUpdaterAvailable(): boolean {
  return isNativeAndroidUpdaterAvailable() || isDesktopUpdaterAvailable();
}

export async function getInstalledAppVersion(): Promise<AppVersionInfo> {
  const plugin = getUpdaterPlugin();
  if (plugin) {
    try {
      return await plugin.getAppVersion();
    } catch {
      // Fall back to build-time version
    }
  }
  const desktop = getDesktopUpdaterBridge();
  if (desktop?.getAppVersion) {
    try {
      const info = await desktop.getAppVersion();
      return {
        packageName: 'app.studystream.desktop',
        versionName: normalizeVersionString(info.versionName || getBuiltAppVersion()),
        versionCode: 0,
      };
    } catch {
      // Fall back to build-time version
    }
  }
  return {
    packageName: 'com.studystream.app',
    versionName: getBuiltAppVersion(),
    versionCode: 10100,
  };
}

export async function checkForGitHubReleaseUpdate(
  repoOverride?: string
): Promise<GitHubUpdateCheckResult> {
  const repo = parseGitHubRepo(repoOverride ?? getConfiguredUpdateRepo());
  if (!repo) {
    throw new Error('Set your GitHub repository (owner/repo) first to check GitHub Releases.');
  }

  const plugin = getUpdaterPlugin();
  if (plugin) {
    return plugin.checkForUpdate({ repo });
  }

  const desktop = getDesktopUpdaterBridge();
  if (desktop?.checkForDesktopUpdate) {
    const res = await desktop.checkForDesktopUpdate({ repo });
    return {
      updateAvailable: Boolean(res.updateAvailable),
      currentVersion: res.currentVersion,
      currentVersionCode: 0,
      latestVersion: res.latestVersion,
      tagName: res.tagName,
      releaseName: res.releaseName,
      releaseNotes: res.releaseNotes,
      publishedAt: res.publishedAt,
      releaseUrl: res.releaseUrl,
      apkUrl: res.assetUrl || '',
      apkName: res.assetName || '',
      apkSize: res.assetSize || 0,
      assetUrl: res.assetUrl || '',
      assetName: res.assetName || '',
      assetSize: res.assetSize || 0,
      platform: res.platform || desktop.platform,
      arch: res.arch || desktop.arch,
      noReleasesYet: res.noReleasesYet,
      repoNotAccessible: res.repoNotAccessible,
    };
  }

  // Web / Desktop preview fallback using public GitHub Releases API
  const currentVersion = getBuiltAppVersion();
  const headers = { Accept: 'application/vnd.github+json' };
  const res = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, { headers });
  type GitHubReleasePayload = {
    tag_name?: string;
    name?: string;
    body?: string;
    published_at?: string;
    html_url?: string;
    draft?: boolean;
    assets?: Array<{ name?: string; browser_download_url?: string; size?: number }>;
  };

  let data: GitHubReleasePayload | null = null;
  if (res.status === 404) {
    const repoRes = await fetch(`https://api.github.com/repos/${repo}`, { headers });
    if (repoRes.status === 404 || repoRes.status === 403 || repoRes.status === 401) {
      return {
        updateAvailable: false,
        currentVersion,
        currentVersionCode: 10100,
        latestVersion: currentVersion,
        releaseNotes: '',
        repoNotAccessible: true,
      };
    }
    const listRes = await fetch(`https://api.github.com/repos/${repo}/releases?per_page=5`, {
      headers,
    });
    if (listRes.ok) {
      const list = (await listRes.json()) as GitHubReleasePayload[];
      data = Array.isArray(list) ? list.find((item) => item && !item.draft) ?? null : null;
    }
    if (!data) {
      return {
        updateAvailable: false,
        currentVersion,
        currentVersionCode: 10100,
        latestVersion: currentVersion,
        releaseNotes: '',
        noReleasesYet: true,
      };
    }
  } else if (!res.ok) {
    throw new Error(`GitHub Releases returned HTTP ${res.status}`);
  } else {
    data = (await res.json()) as GitHubReleasePayload;
  }

  const tagName = String(data.tag_name || '').trim();
  const latestVersion = normalizeVersionString(tagName || currentVersion);
  const apkAsset = (data.assets || []).find(
    (a) =>
      typeof a.name === 'string' &&
      a.name.toLowerCase().endsWith('.apk') &&
      isAllowedGitHubApkUrl(a.browser_download_url)
  );

  return {
    updateAvailable: compareVersions(latestVersion, currentVersion) > 0 && Boolean(apkAsset?.browser_download_url),
    currentVersion,
    currentVersionCode: 10100,
    latestVersion,
    tagName,
    releaseName: data.name || tagName,
    releaseNotes: data.body || '',
    publishedAt: data.published_at || '',
    releaseUrl: data.html_url || '',
    apkUrl: apkAsset?.browser_download_url || '',
    apkName: apkAsset?.name || '',
    apkSize: apkAsset?.size || 0,
  };
}

export async function downloadAndInstallAndroidUpdate(
  apkUrl: string,
  fileName?: string
): Promise<{
  status:
    | 'installing'
    | 'opened_installer'
    | 'permission_required'
    | 'signature_mismatch'
    | 'browser_download';
  message?: string;
  savedPath?: string;
}> {
  if (!isAllowedGitHubApkUrl(apkUrl)) {
    throw new Error('Blocked unsafe APK download URL.');
  }
  const plugin = getUpdaterPlugin();
  if (plugin) {
    const res = await plugin.downloadAndInstallUpdate({ apkUrl, fileName });
    return { status: res.status, message: res.message, savedPath: res.savedPath };
  }
  const desktop = getDesktopUpdaterBridge();
  if (desktop?.downloadAndInstallDesktopUpdate) {
    const res = await desktop.downloadAndInstallDesktopUpdate({
      assetUrl: apkUrl,
      fileName,
    });
    return { status: res.status, message: res.message, savedPath: res.savedPath };
  }
  // Browser fallback: trigger a standard download anchor
  if (typeof document !== 'undefined') {
    const link = document.createElement('a');
    link.href = apkUrl;
    link.download = fileName || 'StudyStream-Android-OnPhone.apk';
    link.rel = 'noopener noreferrer';
    document.body.appendChild(link);
    link.click();
    link.remove();
  }
  return { status: 'browser_download' };
}

export const downloadAndInstallAppUpdate = downloadAndInstallAndroidUpdate;

export function subscribeUpdateProgress(
  onProgress: (evt: AndroidUpdateProgressEvent) => void
): () => void {
  const desktop = getDesktopUpdaterBridge();
  if (desktop?.onUpdateProgress) {
    return desktop.onUpdateProgress(onProgress);
  }

  const plugin = getUpdaterPlugin();
  if (!plugin?.addListener) return () => {};

  let active = true;
  let handle: CapacitorListenerHandle | null = null;
  const maybePromise = plugin.addListener('updateProgress', (evt) => {
    if (!active || !evt) return;
    onProgress(evt);
  });

  Promise.resolve(maybePromise)
    .then((resolved) => {
      if (!active) {
        void resolved?.remove?.();
      } else {
        handle = resolved;
      }
    })
    .catch(() => {});

  return () => {
    active = false;
    void handle?.remove?.();
  };
}
