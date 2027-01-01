import type {
  AuthUser,
  CookieBrowser,
  Course,
  CourseSearchResult,
  MediaFileItem,
  MediaJob,
  PlaylistMetadata,
  StorageStats,
  TrackDetectionResult,
  TrackDetectionSensitivity,
  TranscriptSegment,
  UserSettings,
  YouTubeCookiesStatus,
  YouTubeMetadata,
} from './types';

import { normalizeMobileServerUrl, resolveApiUrlWithBase } from './mobile-kit';

const API_BASE_STORAGE_KEY = 'studystream_api_base_url';
let memoryAuthToken: string | null = null;

export function setAuthToken(token: string | null): void {
  memoryAuthToken = token;
}

export function getAuthToken(): string | null {
  return memoryAuthToken;
}

export function getApiBaseUrl(): string {
  if (typeof window !== 'undefined') {
    try {
      const saved = window.localStorage.getItem(API_BASE_STORAGE_KEY);
      const normalized = saved ? normalizeMobileServerUrl(saved) : null;
      if (normalized) return normalized;
    } catch {
      // Ignore storage access errors in restricted WebViews
    }
  }
  const envBase =
    typeof import.meta !== 'undefined' && import.meta.env?.VITE_API_BASE_URL
      ? String(import.meta.env.VITE_API_BASE_URL)
      : '';
  return normalizeMobileServerUrl(envBase) || '';
}

export function setApiBaseUrl(raw: string): string {
  const normalized = raw.trim() ? normalizeMobileServerUrl(raw) : null;
  if (raw.trim() && !normalized) {
    throw new Error('Enter a valid http:// or https:// backend URL.');
  }
  if (typeof window !== 'undefined') {
    try {
      if (normalized) {
        window.localStorage.setItem(API_BASE_STORAGE_KEY, normalized);
      } else {
        window.localStorage.removeItem(API_BASE_STORAGE_KEY);
      }
    } catch {
      // Ignore storage errors
    }
  }
  return normalized || '';
}

export function resolveApiUrl(pathOrUrl: string): string {
  return resolveApiUrlWithBase(pathOrUrl, getApiBaseUrl());
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers || {});
  if (!(init?.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (memoryAuthToken) {
    headers.set('Authorization', `Bearer ${memoryAuthToken}`);
  }

  const targetUrl = resolveApiUrl(url);
  const res = await fetch(targetUrl, { ...init, headers });
  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  const rawText = await res.text();

  if (!contentType.includes('application/json')) {
    const missingApiRoute =
      res.status === 404 && /Cannot\s+(?:GET|POST|PUT|PATCH|DELETE)\s+\/api\//i.test(rawText);
    if (missingApiRoute) {
      throw new Error(
        'Your connected StudyStream server is running an older version without this feature yet. Republish your web app backend (or update your self-hosted server) and try again.'
      );
    }
    const looksLikeHtml = /^\s*<(?:!doctype|html)/i.test(rawText);
    if (looksLikeHtml) {
      throw new Error(
        'Server returned an HTML page instead of API JSON. On Android/iOS, do not use an AI Studio ais-dev preview URL (it requires a browser cookie bridge). Connect to a published public URL or a self-hosted StudyStream server.'
      );
    }
    if (!res.ok) {
      throw new Error(`Request failed (${res.status}).`);
    }
    throw new Error('Server returned a non-JSON API response.');
  }

  let data: unknown = {};
  try {
    data = rawText ? JSON.parse(rawText) : {};
  } catch {
    throw new Error('Server returned a non-JSON API response.');
  }

  if (!res.ok) {
    throw new Error((data as { error?: string }).error || `Request failed (${res.status})`);
  }
  return data as T;
}

export const api = {
  getSettings: () => request<UserSettings>('/api/settings'),
  updateSettings: (patch: Partial<UserSettings>) =>
    request<UserSettings>('/api/settings', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  register: (payload: { email: string; displayName: string; password: string }) =>
    request<{ user: AuthUser; token: string; settings: UserSettings }>('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  login: (payload: { email: string; password: string }) =>
    request<{ user: AuthUser; token: string; settings: UserSettings }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  fetchYouTubeMetadata: (url: string) =>
    request<YouTubeMetadata>('/api/youtube/metadata', {
      method: 'POST',
      body: JSON.stringify({ url }),
    }),
  fetchPlaylistMetadata: (url: string) =>
    request<PlaylistMetadata>('/api/youtube/playlist', {
      method: 'POST',
      body: JSON.stringify({ url }),
    }),
  startDownload: (payload: Record<string, unknown>) =>
    request<{ job: MediaJob }>('/api/youtube/download', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  startPlaylistDownload: (payload: Record<string, unknown>) =>
    request<{ job: MediaJob; playlist: PlaylistMetadata }>('/api/youtube/playlist/download', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  splitYouTubeCourse: (payload: Record<string, unknown>) =>
    request<{ job: MediaJob }>('/api/youtube/split-course', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  getYouTubeCookiesStatus: () => request<YouTubeCookiesStatus>('/api/youtube/cookies/status'),
  saveYouTubeCookies: (content: string) =>
    request<YouTubeCookiesStatus>('/api/youtube/cookies', {
      method: 'POST',
      body: JSON.stringify({ content }),
    }),
  clearYouTubeCookies: () =>
    request<YouTubeCookiesStatus>('/api/youtube/cookies', { method: 'DELETE' }),
  setYouTubeBrowserMode: (browser: CookieBrowser) =>
    request<YouTubeCookiesStatus>('/api/youtube/browser-cookies', {
      method: 'POST',
      body: JSON.stringify({ browser }),
    }),

  searchCourses: (params: {
    q: string;
    duration?: string;
    uploadDate?: string;
    sortBy?: string;
    coursesOnly?: boolean;
  }) => {
    const qs = new URLSearchParams();
    if (params.q) qs.set('q', params.q);
    if (params.duration) qs.set('duration', params.duration);
    if (params.uploadDate) qs.set('uploadDate', params.uploadDate);
    if (params.sortBy) qs.set('sortBy', params.sortBy);
    if (params.coursesOnly) qs.set('coursesOnly', 'true');
    return request<{ results: CourseSearchResult[] }>(`/api/search?${qs.toString()}`);
  },

  uploadMedia: async (
    file: File,
    onProgress?: (info: { percent: number; loadedBytes: number; totalBytes: number }) => void
  ): Promise<{ filename: string; sizeBytes: number; durationSeconds: number; url: string }> => {
    const CHUNK_THRESHOLD_BYTES = 4 * 1024 * 1024;
    if (file.size <= CHUNK_THRESHOLD_BYTES) {
      onProgress?.({ percent: 10, loadedBytes: 0, totalBytes: file.size });
      const fd = new FormData();
      fd.append('file', file);
      const uploaded = await request<{
        filename: string;
        sizeBytes: number;
        durationSeconds: number;
        url: string;
      }>('/api/media/upload', { method: 'POST', body: fd });
      onProgress?.({ percent: 100, loadedBytes: file.size, totalBytes: file.size });
      return uploaded;
    }

    const init = await request<{
      uploadId: string;
      chunkSizeBytes: number;
      totalChunks: number;
    }>('/api/media/upload/init', {
      method: 'POST',
      body: JSON.stringify({
        filename: file.name || 'uploaded_media',
        mimeType: file.type || '',
        sizeBytes: file.size,
      }),
    });

    const chunkSize = init.chunkSizeBytes || 2 * 1024 * 1024;
    const totalChunks = Math.ceil(file.size / chunkSize);
    onProgress?.({ percent: 1, loadedBytes: 0, totalBytes: file.size });

    const readSliceBuffer = async (blob: Blob): Promise<ArrayBuffer> => {
      if (typeof blob.arrayBuffer === 'function') {
        return blob.arrayBuffer();
      }
      return new Promise<ArrayBuffer>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as ArrayBuffer);
        reader.onerror = () => reject(new Error('Could not read selected file on device.'));
        reader.readAsArrayBuffer(blob);
      });
    };

    let i = 0;
    while (i < totalChunks) {
      const start = i * chunkSize;
      const end = Math.min(file.size, start + chunkSize);
      const slice = file.slice(start, end);
      // Android WebView content:// URIs can stall when passing a raw Blob slice directly to fetch().
      // Materializing the 2 MB slice into an ArrayBuffer guarantees reliable transmission.
      const chunkBuffer = await readSliceBuffer(slice);
      if (end > start && chunkBuffer.byteLength === 0) {
        throw new Error(
          'Your phone could not read this file from the picker. Try choosing it directly from Downloads or Internal Storage.'
        );
      }

      const headers = new Headers({
        'Content-Type': 'application/octet-stream',
      });
      if (memoryAuthToken) {
        headers.set('Authorization', `Bearer ${memoryAuthToken}`);
      }
      const chunkUrl = resolveApiUrl(
        `/api/media/upload/chunk?uploadId=${encodeURIComponent(init.uploadId)}&chunkIndex=${i}`
      );

      let ok = false;
      let resynced = false;
      let lastErr: Error | null = null;
      for (let attempt = 0; attempt < 3 && !ok && !resynced; attempt += 1) {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 90_000);
        try {
          const resp = await fetch(chunkUrl, {
            method: 'POST',
            headers,
            body: chunkBuffer,
            signal: controller.signal,
          });
          if (resp.status === 409) {
            const conflict = (await resp.json().catch(() => ({}))) as { nextIndex?: number };
            if (
              typeof conflict.nextIndex === 'number' &&
              Number.isInteger(conflict.nextIndex) &&
              conflict.nextIndex >= 0 &&
              conflict.nextIndex <= totalChunks
            ) {
              i = conflict.nextIndex;
              resynced = true;
              break;
            }
          }
          if (!resp.ok) {
            const errText = await resp.text().catch(() => '');
            let msg = `Chunk upload failed (${resp.status}).`;
            try {
              const parsed = JSON.parse(errText) as { error?: string };
              if (parsed.error) msg = parsed.error;
            } catch {
              // ignore non-JSON body
            }
            throw new Error(msg);
          }
          ok = true;
        } catch (err) {
          if (err instanceof Error && err.name === 'AbortError') {
            lastErr = new Error('Upload timed out while sending a chunk. Check your connection and try again.');
          } else {
            lastErr = err instanceof Error ? err : new Error('Network error during chunk upload.');
          }
          if (attempt < 2) {
            await new Promise((r) => setTimeout(r, 700 * (attempt + 1)));
          }
        } finally {
          clearTimeout(timeoutId);
        }
      }
      if (resynced) {
        const syncedBytes = Math.min(file.size, i * chunkSize);
        const pct = Math.min(98, Math.round((syncedBytes / file.size) * 98));
        onProgress?.({ percent: pct, loadedBytes: syncedBytes, totalBytes: file.size });
        continue;
      }
      if (!ok) {
        throw lastErr || new Error('Upload interrupted. Please try again.');
      }
      i += 1;
      const pct = Math.min(98, Math.round((end / file.size) * 98));
      onProgress?.({ percent: pct, loadedBytes: end, totalBytes: file.size });
    }

    const completed = await request<{
      filename: string;
      sizeBytes: number;
      durationSeconds: number;
      url: string;
    }>('/api/media/upload/complete', {
      method: 'POST',
      body: JSON.stringify({ uploadId: init.uploadId }),
    });
    onProgress?.({ percent: 100, loadedBytes: file.size, totalBytes: file.size });
    return completed;
  },

  convertMedia: (payload: Record<string, unknown>) =>
    request<{ job: MediaJob }>('/api/media/convert', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  batchConvertMedia: (items: Record<string, unknown>[]) =>
    request<{ jobs: MediaJob[] }>('/api/media/batch-convert', {
      method: 'POST',
      body: JSON.stringify({ items }),
    }),
  getDocCapabilities: () =>
    request<{ ffmpeg: boolean; ghostscript: boolean }>('/api/docs/capabilities'),
  uploadDocuments: (files: File[]) => {
    const fd = new FormData();
    files.forEach((f) => fd.append('files', f));
    return request<{
      files: Array<{ filename: string; sizeBytes: number; extension: string; url: string }>;
    }>('/api/docs/upload', { method: 'POST', body: fd });
  },
  convertDocument: (payload: Record<string, unknown>) =>
    request<{ job: MediaJob }>('/api/docs/convert', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  batchConvertDocuments: (items: Record<string, unknown>[]) =>
    request<{ jobs: MediaJob[] }>('/api/docs/batch-convert', {
      method: 'POST',
      body: JSON.stringify({ items }),
    }),
  trimMedia: (payload: Record<string, unknown>) =>
    request<{ job: MediaJob }>('/api/media/trim', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  splitMedia: (payload: Record<string, unknown>) =>
    request<{ job: MediaJob }>('/api/media/split', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  detectTracks: (payload: {
    sourceType: 'local' | 'youtube';
    sourceFilename?: string;
    url?: string;
    sensitivity?: TrackDetectionSensitivity;
    minTrackSeconds?: number;
    forceAudioScan?: boolean;
  }) =>
    request<TrackDetectionResult>('/api/media/detect-tracks', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  extractThumbnail: (payload: { sourceFilename: string; timestampSeconds: number }) =>
    request<{ job: MediaJob }>('/api/media/thumbnail', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getJobs: () => request<{ jobs: MediaJob[] }>('/api/jobs'),
  cancelJob: (id: string) => request<{ job: MediaJob }>(`/api/jobs/${id}/cancel`, { method: 'POST' }),
  retryJob: (id: string) => request<{ job: MediaJob }>(`/api/jobs/${id}/retry`, { method: 'POST' }),
  deleteJob: (id: string) => request<{ deleted: boolean }>(`/api/jobs/${id}`, { method: 'DELETE' }),

  getFiles: () => request<{ files: MediaFileItem[] }>('/api/files'),
  deleteFile: (filename: string) =>
    request<{ deleted: boolean }>(`/api/files/${encodeURIComponent(filename)}`, { method: 'DELETE' }),
  getStorage: () => request<StorageStats>('/api/storage'),

  getCourses: () => request<{ courses: Course[] }>('/api/courses'),
  createCourse: (payload: {
    title: string;
    instructor: string;
    description: string;
    tags: string[];
  }) =>
    request<{ course: Course }>('/api/courses', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  deleteCourse: (id: string) =>
    request<{ deleted: boolean }>(`/api/courses/${id}`, { method: 'DELETE' }),
  createModule: (courseId: string, title: string) =>
    request<{ module: Course['modules'][number] }>(`/api/courses/${courseId}/modules`, {
      method: 'POST',
      body: JSON.stringify({ title }),
    }),
  createLesson: (moduleId: string, payload: Record<string, unknown>) =>
    request<{ lesson: Course['modules'][number]['lessons'][number] }>(
      `/api/modules/${moduleId}/lessons`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),
  updateLesson: (lessonId: string, payload: Record<string, unknown>) =>
    request<{ updated: boolean }>(`/api/lessons/${lessonId}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  deleteLesson: (lessonId: string) =>
    request<{ deleted: boolean }>(`/api/lessons/${lessonId}`, { method: 'DELETE' }),
  reorderLessons: (
    courseId: string,
    updates: Array<{ lessonId: string; moduleId: string; orderIndex: number }>
  ) =>
    request<{ reordered: boolean }>(`/api/courses/${courseId}/reorder`, {
      method: 'POST',
      body: JSON.stringify({ updates }),
    }),
  generateTranscript: (lessonId: string, source: 'youtube' | 'whisper', title: string) =>
    request<{ transcript: TranscriptSegment[]; source: string }>(
      `/api/lessons/${lessonId}/transcript`,
      {
        method: 'POST',
        body: JSON.stringify({ source, title }),
      }
    ),
};
