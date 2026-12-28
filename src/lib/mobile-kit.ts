export interface CapacitorConfigObject {
  appId: string;
  appName: string;
  webDir: string;
  server?: {
    url: string;
    cleartext: boolean;
  };
  android: {
    allowMixedContent: boolean;
    adjustMarginsForEdgeToEdge: 'auto' | 'force' | 'disable';
  };
  ios: {
    contentInset: 'automatic' | 'never';
    scrollEnabled?: boolean;
    preferredContentMode?: 'recommended' | 'mobile' | 'desktop';
  };
}

/**
 * Validates a reverse-domain native bundle identifier (e.g. "com.studystream.app").
 */
export function isSafeAppId(appId: string): boolean {
  return /^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z][a-zA-Z0-9_]*){1,6}$/.test(appId.trim());
}

/**
 * Returns true if the URL or hostname points to the local loopback interface,
 * which cannot be reached from a separate Android or iOS device.
 */
export function isLoopbackHostname(urlOrHost: string): boolean {
  const trimmed = urlOrHost.trim();
  if (!trimmed) return false;
  try {
    const parsed = trimmed.includes('://') ? new URL(trimmed) : new URL(`http://${trimmed}`);
    const host = parsed.hostname.toLowerCase();
    return (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '0.0.0.0' ||
      host === '[::1]' ||
      host === '::1' ||
      host.endsWith('.localhost')
    );
  } catch {
    return false;
  }
}

/**
 * Validates and normalizes an optional StudyStream server URL to embed inside
 * capacitor.config.json for native Android (.apk) and iOS (.ipa) builds.
 * Accepts only http: and https: URLs without whitespace, control chars, or hashes.
 */
export function normalizeMobileServerUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/[\u0000-\u001f\u007f\s]/.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    parsed.hash = '';
    const str = parsed.toString();
    return str.endsWith('/') ? str.slice(0, -1) : str;
  } catch {
    return null;
  }
}

/**
 * Builds a clean, safe Capacitor configuration object for Android APK and iOS app builds.
 */
export function buildCapacitorConfig(options?: {
  serverUrl?: string;
  appId?: string;
  appName?: string;
}): CapacitorConfigObject {
  const appId = options?.appId && isSafeAppId(options.appId) ? options.appId.trim() : 'com.studystream.app';
  const appName = (options?.appName || 'StudyStream').replace(/[\r\n\0]/g, '').trim() || 'StudyStream';
  const normalizedUrl = options?.serverUrl ? normalizeMobileServerUrl(options.serverUrl) : null;

  const config: CapacitorConfigObject = {
    appId,
    appName,
    webDir: 'dist',
    android: {
      allowMixedContent: false,
      adjustMarginsForEdgeToEdge: 'force',
    },
    ios: {
      contentInset: 'never',
      scrollEnabled: true,
      preferredContentMode: 'mobile',
    },
  };

  if (normalizedUrl) {
    const isHttp = normalizedUrl.startsWith('http://');
    config.server = {
      url: normalizedUrl,
      cleartext: isHttp,
    };
    if (isHttp) {
      config.android.allowMixedContent = true;
    }
  }

  return config;
}

/**
 * Builds the safe download URL for StudyStream-Mobile-Kit.zip with optional pre-configured server URL.
 */
export function buildMobileBundleDownloadUrl(serverUrl?: string): string {
  const normalized = serverUrl ? normalizeMobileServerUrl(serverUrl) : null;
  if (!normalized || isLoopbackHostname(normalized)) {
    return '/api/mobile/bundle';
  }
  return `/api/mobile/bundle?serverUrl=${encodeURIComponent(normalized)}`;
}

/**
 * Returns true if the URL points to an AI Studio interactive preview host
 * (ais-dev-*.run.app / ais-pre-*.run.app), which redirects unauthenticated
 * native APK requests through the applet-auth cookie-check bridge instead of returning JSON.
 */
export function isAiStudioPreviewUrl(raw: string): boolean {
  const normalized = normalizeMobileServerUrl(raw);
  if (!normalized) return false;
  try {
    const host = new URL(normalized).hostname.toLowerCase();
    return /^ais-(?:dev|pre)-/.test(host) && host.endsWith('.run.app');
  } catch {
    return false;
  }
}

/**
 * Joins an API/media path with an optional backend server base URL.
 * Keeps relative paths untouched when baseUrl is empty (web & Electron desktop).
 */
export function resolveApiUrlWithBase(pathOrUrl: string, baseUrl?: string | null): string {
  if (/^https?:\/\//i.test(pathOrUrl)) {
    return pathOrUrl;
  }
  const normalizedBase = baseUrl ? normalizeMobileServerUrl(baseUrl) : null;
  if (!normalizedBase) {
    return pathOrUrl;
  }
  const normalizedPath = pathOrUrl.startsWith('/') ? pathOrUrl : `/${pathOrUrl}`;
  return `${normalizedBase}${normalizedPath}`;
}
