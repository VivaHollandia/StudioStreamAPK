import { getApiBaseUrl, resolveApiUrl } from './api';

export interface DownloadProgress {
  phase: 'preparing' | 'downloading' | 'saving';
  loadedBytes: number;
  totalBytes: number;
  percent: number;
}

export interface RangeChunk {
  start: number;
  end: number;
}

/**
 * 15 MiB chunk size stays safely below the server's 16 MiB range cap and Cloud Run's
 * 32 MiB HTTP/1.1 proxy response limit while reducing round-trips for multi-GB ZIPs.
 */
export const DEFAULT_DOWNLOAD_CHUNK_BYTES = 15 * 1024 * 1024;

/**
 * Splits a file of `totalBytes` into inclusive HTTP Range byte intervals [start, end].
 */
export function computeRangeChunks(
  totalBytes: number,
  chunkSizeBytes = DEFAULT_DOWNLOAD_CHUNK_BYTES
): RangeChunk[] {
  if (totalBytes <= 0 || chunkSizeBytes <= 0) return [];
  const chunks: RangeChunk[] = [];
  for (let start = 0; start < totalBytes; start += chunkSizeBytes) {
    const end = Math.min(start + chunkSizeBytes - 1, totalBytes - 1);
    chunks.push({ start, end });
  }
  return chunks;
}

interface DesktopBridgeWindow extends Window {
  studystreamDesktop?: {
    isDesktop?: boolean;
    platform?: string;
  };
}

/**
 * Returns true when running on a top-level local desktop/localhost window where there is
 * no 32 MiB Cloud Run proxy limit and native browser disk streaming can write directly to disk
 * without holding gigabytes of Blob chunks in RAM.
 */
export function shouldUseDirectStreamingDownload(options?: {
  isDesktop?: boolean;
  hostname?: string;
  inIframe?: boolean;
}): boolean {
  const hasWindow = typeof window !== 'undefined';
  const isDesktop =
    options?.isDesktop ??
    Boolean(hasWindow && (window as DesktopBridgeWindow).studystreamDesktop?.isDesktop);
  const inIframe =
    options?.inIframe ??
    (hasWindow ? (() => {
      try {
        return window.self !== window.top;
      } catch {
        return true;
      }
    })() : false);
  if (inIframe) return false;

  const hostname = (
    options?.hostname ?? (hasWindow ? window.location.hostname : '')
  ).toLowerCase();
  return (
    isDesktop ||
    hostname === 'localhost' ||
    hostname === '127.0.0.1' ||
    hostname === '[::1]'
  );
}

export function extractFilenameFromDisposition(
  headerValue: string | null,
  fallback: string
): string {
  if (!headerValue) return fallback;
  const utf8Match = headerValue.match(/filename\*=UTF-8''([^;\n]+)/i);
  if (utf8Match?.[1]) {
    try {
      return decodeURIComponent(utf8Match[1].trim());
    } catch {
      // fall through
    }
  }
  const asciiMatch = headerValue.match(/filename="?([^";\n]+)"?/i);
  if (asciiMatch?.[1]) {
    return asciiMatch[1].trim();
  }
  return fallback;
}

function triggerBlobDownload(blob: Blob, filename: string): void {
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = objectUrl;
  link.download = filename || 'download';
  link.rel = 'noopener';
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  // Keep URL alive long enough for large browser disk saves to start
  window.setTimeout(() => {
    URL.revokeObjectURL(objectUrl);
  }, 60_000);
}

function ensureAttachmentQuery(url: string): string {
  if (url.startsWith('/api/files/') && !/[?&]download=1(?:&|$)/.test(url)) {
    return `${url}${url.includes('?') ? '&' : '?'}download=1`;
  }
  return url;
}

function triggerDirectUrlDownload(url: string, filename: string): void {
  const link = document.createElement('a');
  link.href = ensureAttachmentQuery(url);
  link.download = filename || 'download';
  link.rel = 'noopener';
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

async function fetchRangeChunkWithRetry(
  url: string,
  chunk: RangeChunk,
  maxRetries = 4
): Promise<Blob> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    try {
      const res = await fetch(resolveApiUrl(url), {
        headers: {
          Range: `bytes=${chunk.start}-${chunk.end}`,
        },
        credentials: getApiBaseUrl() ? 'omit' : 'same-origin',
        cache: 'no-store',
      });
      if (!res.ok && res.status !== 206) {
        let detail = `Download chunk failed (${res.status})`;
        try {
          const errJson = (await res.json()) as { error?: string };
          if (errJson?.error) detail = errJson.error;
        } catch {
          // ignore non-JSON body
        }
        const err = Object.assign(new Error(detail), {
          status: res.status,
          retryAfterSec: Number(res.headers.get('retry-after') || '0') || 0,
        });
        throw err;
      }
      return await res.blob();
    } catch (err) {
      lastError = err;
      if (attempt < maxRetries) {
        const status = (err as { status?: number })?.status;
        const retryAfterSec = (err as { retryAfterSec?: number })?.retryAfterSec || 0;
        const delayMs =
          status === 429
            ? Math.min(10_000, Math.max(1_500, retryAfterSec * 1_000 || 1_500 * (attempt + 1)))
            : 400 * (attempt + 1);
        await new Promise((r) => setTimeout(r, delayMs));
      }
    }
  }
  throw lastError instanceof Error ? lastError : new Error('Network error while downloading chunk.');
}

async function downloadByRangeChunks(
  url: string,
  options: {
    filename: string;
    totalBytes: number;
    mimeType: string;
    onProgress?: (progress: DownloadProgress) => void;
  }
): Promise<{ filename: string; sizeBytes: number }> {
  const chunks = computeRangeChunks(options.totalBytes, DEFAULT_DOWNLOAD_CHUNK_BYTES);
  const parts: Blob[] = [];
  let loadedBytes = 0;

  options.onProgress?.({
    phase: 'downloading',
    loadedBytes: 0,
    totalBytes: options.totalBytes,
    percent: 1,
  });

  for (const chunk of chunks) {
    const partBlob = await fetchRangeChunkWithRetry(url, chunk);
    parts.push(partBlob);
    loadedBytes += partBlob.size;
    const percent = Math.min(99, Math.max(1, Math.round((loadedBytes / options.totalBytes) * 100)));
    options.onProgress?.({
      phase: 'downloading',
      loadedBytes,
      totalBytes: options.totalBytes,
      percent,
    });
  }

  options.onProgress?.({
    phase: 'saving',
    loadedBytes: options.totalBytes,
    totalBytes: options.totalBytes,
    percent: 100,
  });

  const combined = new Blob(parts, { type: options.mimeType });
  triggerBlobDownload(combined, options.filename);
  return { filename: options.filename, sizeBytes: combined.size };
}

/**
 * Safely downloads any single file URL via fetch + Blob (or direct streaming to disk on local
 * desktop/localhost for multi-megabyte files, and 15 MiB HTTP Range chunks in cloud iframe previews).
 */
export async function downloadFileSafely(
  url: string,
  fallbackFilename: string,
  onProgress?: (progress: DownloadProgress) => void
): Promise<{ filename: string; sizeBytes: number }> {
  onProgress?.({
    phase: 'preparing',
    loadedBytes: 0,
    totalBytes: 0,
    percent: 0,
  });

  // Probe headers via HEAD so we know exact size & whether Range requests are supported
  let totalBytes = 0;
  let supportsRanges = false;
  let contentType = 'application/octet-stream';
  let resolvedFilename = fallbackFilename;

  const resolvedUrl = resolveApiUrl(url);
  try {
    const headRes = await fetch(resolvedUrl, {
      method: 'HEAD',
      credentials: getApiBaseUrl() ? 'omit' : 'same-origin',
      cache: 'no-store',
    });
    if (!headRes.ok) {
      throw new Error(`File is unavailable (${headRes.status}).`);
    }
    totalBytes = Number(headRes.headers.get('content-length') || '0');
    supportsRanges = (headRes.headers.get('accept-ranges') || '').toLowerCase().includes('bytes');
    contentType = headRes.headers.get('content-type') || contentType;
    resolvedFilename = extractFilenameFromDisposition(
      headRes.headers.get('content-disposition'),
      fallbackFilename
    );
  } catch (err) {
    // If HEAD fails with 404/400, re-throw cleanly so the user sees a toast instead of blank page
    if (err instanceof Error && err.message.includes('unavailable')) {
      throw err;
    }
  }

  if (totalBytes > DEFAULT_DOWNLOAD_CHUNK_BYTES) {
    if (shouldUseDirectStreamingDownload()) {
      onProgress?.({
        phase: 'saving',
        loadedBytes: totalBytes,
        totalBytes,
        percent: 100,
      });
      triggerDirectUrlDownload(url, resolvedFilename);
      return { filename: resolvedFilename, sizeBytes: totalBytes };
    }
    if (supportsRanges) {
      return downloadByRangeChunks(url, {
        filename: resolvedFilename,
        totalBytes,
        mimeType: contentType,
        onProgress,
      });
    }
  }

  // Small file or non-Range endpoint (e.g. launcher scripts): fetch directly as Blob
  const res = await fetch(resolvedUrl, {
    credentials: getApiBaseUrl() ? 'omit' : 'same-origin',
    cache: 'no-store',
  });
  if (!res.ok) {
    let detail = `Download failed (${res.status})`;
    try {
      const errJson = (await res.json()) as { error?: string };
      if (errJson?.error) detail = errJson.error;
    } catch {
      // ignore non-JSON body
    }
    throw new Error(detail);
  }

  const finalName = extractFilenameFromDisposition(
    res.headers.get('content-disposition'),
    resolvedFilename
  );
  const responseType = (res.headers.get('content-type') || '').toLowerCase();
  const expectsHtml = /\.html?$/i.test(finalName) || /\.html?$/i.test(fallbackFilename);
  const blob = await res.blob();

  if (!expectsHtml && (responseType.includes('text/html') || blob.type.toLowerCase().includes('text/html'))) {
    throw new Error(
      'Download was intercepted by a session check page instead of the file data. Refresh the page and click Download again.'
    );
  }

  onProgress?.({
    phase: 'saving',
    loadedBytes: blob.size,
    totalBytes: blob.size,
    percent: 100,
  });
  triggerBlobDownload(blob, finalName);
  return { filename: finalName, sizeBytes: blob.size };
}

/**
 * Prepares the server's disk-cached multi-file ZIP archive for a job, then streams it
 * directly to disk on local desktop/localhost or via 15 MiB HTTP Range chunks in cloud previews.
 */
export async function downloadJobArchiveSafely(
  jobId: string,
  onProgress?: (progress: DownloadProgress) => void
): Promise<{ filename: string; sizeBytes: number; fileCount: number }> {
  onProgress?.({
    phase: 'preparing',
    loadedBytes: 0,
    totalBytes: 0,
    percent: 0,
  });

  const infoRes = await fetch(resolveApiUrl(`/api/jobs/${encodeURIComponent(jobId)}/archive-info`), {
    credentials: getApiBaseUrl() ? 'omit' : 'same-origin',
    cache: 'no-store',
  });
  if (!infoRes.ok) {
    let detail = `Unable to prepare ZIP archive (${infoRes.status})`;
    try {
      const errJson = (await infoRes.json()) as { error?: string };
      if (errJson?.error) detail = errJson.error;
    } catch {
      // ignore
    }
    throw new Error(detail);
  }

  const info = (await infoRes.json()) as {
    filename: string;
    sizeBytes: number;
    fileCount: number;
    downloadUrl: string;
  };

  if (shouldUseDirectStreamingDownload()) {
    onProgress?.({
      phase: 'saving',
      loadedBytes: info.sizeBytes,
      totalBytes: info.sizeBytes,
      percent: 100,
    });
    triggerDirectUrlDownload(info.downloadUrl, info.filename);
    return {
      filename: info.filename,
      sizeBytes: info.sizeBytes,
      fileCount: info.fileCount,
    };
  }

  const result = await downloadByRangeChunks(info.downloadUrl, {
    filename: info.filename,
    totalBytes: info.sizeBytes,
    mimeType: 'application/zip',
    onProgress,
  });

  return {
    filename: result.filename,
    sizeBytes: result.sizeBytes,
    fileCount: info.fileCount,
  };
}
