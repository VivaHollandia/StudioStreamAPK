export type OnPhoneDownloadMode = 'video' | 'audio';
export type OnPhoneVideoQuality = '1080p' | '720p' | '480p' | '360p';
export type OnPhoneAudioCodec = 'mp3' | 'm4a';

export interface OnPhoneDownloadRequest {
  url: string;
  mode: OnPhoneDownloadMode;
  quality?: OnPhoneVideoQuality;
  audioCodec?: OnPhoneAudioCodec;
  allowPlaylist?: boolean;
}

export interface OnPhoneDownloadProgressEvent {
  processId: string;
  status: 'initializing' | 'downloading' | 'saving' | 'completed' | 'error' | 'cancelled';
  progress?: number;
  etaSeconds?: number;
  line?: string;
  outputFolder?: string;
  files?: string[];
  error?: string;
}

export interface OnPhoneDownloadResult {
  processId: string;
  files: string[];
  fileCount: number;
  outputFolder: string;
}

interface CapacitorPluginListenerHandle {
  remove: () => Promise<void> | void;
}

interface StudyStreamDownloaderPluginBridge {
  getCapabilities?: () => Promise<{
    available: boolean;
    platform: string;
    outputFolder: string;
    busy: boolean;
    activeProcessId?: string;
  }>;
  getSharedUrl?: () => Promise<{ url: string }>;
  download: (options: OnPhoneDownloadRequest) => Promise<OnPhoneDownloadResult>;
  cancelDownload: (options?: { processId?: string }) => Promise<{ cancelled: boolean; processId: string }>;
  addListener?: (
    eventName: 'downloadProgress' | 'sharedUrl',
    listenerFunc: (data: Record<string, unknown>) => void
  ) => Promise<CapacitorPluginListenerHandle> | CapacitorPluginListenerHandle;
}

interface CapacitorWindow extends Window {
  Capacitor?: {
    isNativePlatform?: () => boolean;
    getPlatform?: () => string;
    Plugins?: {
      StudyStreamDownloader?: StudyStreamDownloaderPluginBridge;
    };
  };
}

function getNativePlugin(): StudyStreamDownloaderPluginBridge | null {
  if (typeof window === 'undefined') return null;
  const cap = (window as CapacitorWindow).Capacitor;
  const plugin = cap?.Plugins?.StudyStreamDownloader;
  if (!plugin || typeof plugin.download !== 'function') return null;
  if (typeof cap?.getPlatform === 'function' && cap.getPlatform() !== 'android') {
    return null;
  }
  return plugin;
}

/**
 * Returns true when running inside the native StudyStream Android APK that embeds
 * `StudyStreamDownloaderPlugin` (youtubedl-android + FFmpeg on-phone downloader).
 */
export function isNativeAndroidDownloaderAvailable(): boolean {
  return getNativePlugin() !== null;
}

/**
 * Extracts the first valid http:// or https:// URL from plain text shared by Android apps
 * (for example, YouTube's Share menu sends "Video Title https://youtu.be/...").
 */
export function extractFirstMediaUrl(rawText: string): string | null {
  const trimmed = rawText.trim();
  if (!trimmed) return null;
  const match = trimmed.match(/https?:\/\/[^\s"'<>]+/i);
  if (!match?.[0]) return null;
  const cleaned = match[0].replace(/[.,)\]]+$/, '');
  try {
    const parsed = new URL(cleaned);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

export async function consumePendingSharedUrl(): Promise<string | null> {
  const plugin = getNativePlugin();
  if (!plugin?.getSharedUrl) return null;
  try {
    const res = await plugin.getSharedUrl();
    return res?.url ? extractFirstMediaUrl(res.url) : null;
  } catch {
    return null;
  }
}

export function subscribeSharedUrl(onUrl: (url: string) => void): () => void {
  const plugin = getNativePlugin();
  if (!plugin?.addListener) return () => {};
  let disposed = false;
  let handle: CapacitorPluginListenerHandle | null = null;

  Promise.resolve(
    plugin.addListener('sharedUrl', (data) => {
      if (disposed) return;
      const extracted = typeof data?.url === 'string' ? extractFirstMediaUrl(data.url) : null;
      if (extracted) onUrl(extracted);
    })
  )
    .then((h) => {
      if (disposed) {
        void h?.remove?.();
      } else {
        handle = h;
      }
    })
    .catch(() => {});

  return () => {
    disposed = true;
    void handle?.remove?.();
  };
}

export function subscribeOnPhoneDownloadProgress(
  onProgress: (event: OnPhoneDownloadProgressEvent) => void
): () => void {
  const plugin = getNativePlugin();
  if (!plugin?.addListener) return () => {};
  let disposed = false;
  let handle: CapacitorPluginListenerHandle | null = null;

  Promise.resolve(
    plugin.addListener('downloadProgress', (data) => {
      if (disposed) return;
      const status = String(data?.status || 'downloading') as OnPhoneDownloadProgressEvent['status'];
      onProgress({
        processId: String(data?.processId || ''),
        status,
        progress: typeof data?.progress === 'number' ? data.progress : undefined,
        etaSeconds: typeof data?.etaSeconds === 'number' ? data.etaSeconds : undefined,
        line: typeof data?.line === 'string' ? data.line : undefined,
        outputFolder: typeof data?.outputFolder === 'string' ? data.outputFolder : 'Download/StudyStream',
        files: Array.isArray(data?.files) ? data.files.map(String) : undefined,
        error: typeof data?.error === 'string' ? data.error : undefined,
      });
    })
  )
    .then((h) => {
      if (disposed) {
        void h?.remove?.();
      } else {
        handle = h;
      }
    })
    .catch(() => {});

  return () => {
    disposed = true;
    void handle?.remove?.();
  };
}

export async function startOnPhoneDownload(
  req: OnPhoneDownloadRequest
): Promise<OnPhoneDownloadResult> {
  const plugin = getNativePlugin();
  if (!plugin) {
    throw new Error('On-phone downloader is only available inside the StudyStream Android APK.');
  }
  const cleanUrl = extractFirstMediaUrl(req.url);
  if (!cleanUrl) {
    throw new Error('Please paste a valid YouTube or video URL starting with https://');
  }
  return plugin.download({
    url: cleanUrl,
    mode: req.mode,
    quality: req.quality || '720p',
    audioCodec: req.audioCodec || 'mp3',
    allowPlaylist: Boolean(req.allowPlaylist),
  });
}

export async function cancelOnPhoneDownload(processId?: string): Promise<boolean> {
  const plugin = getNativePlugin();
  if (!plugin?.cancelDownload) return false;
  try {
    const res = await plugin.cancelDownload(processId ? { processId } : {});
    return Boolean(res?.cancelled);
  } catch {
    return false;
  }
}
