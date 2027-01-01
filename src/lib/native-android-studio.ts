import type { ChapterMark, TrackDetectionResult, TrackDetectionSensitivity } from './types';

export interface OnPhoneStudioProgressEvent {
  jobId: string;
  phase: 'initializing' | 'downloading' | 'scanning' | 'splitting' | 'completed' | 'error' | 'cancelled';
  progress: number;
  stage: string;
  completedTracks?: number;
  totalTracks?: number;
  outputFolder?: string;
  files?: string[];
  error?: string;
}

export interface OnPhoneSplitResult {
  jobId: string;
  files: string[];
  fileCount: number;
  outputFolder: string;
  message: string;
}

interface CapacitorListenerHandle {
  remove: () => Promise<void> | void;
}

interface StudyStreamOnPhoneStudioPluginBridge {
  getCapabilities?: () => Promise<{ available: boolean; platform: string; busy: boolean }>;
  detectTracks: (options: {
    url: string;
    sensitivity?: TrackDetectionSensitivity;
    minTrackSeconds?: number;
  }) => Promise<{
    tracks: ChapterMark[];
    totalDurationSeconds: number;
    method: 'silence' | 'energy-transition' | 'single';
    summary: string;
  }>;
  splitCourse: (options: {
    url: string;
    mode: 'video' | 'audio';
    videoQuality?: string;
    audioCodec?: 'mp3' | 'm4a';
    audioBitrate?: string;
    courseTitle?: string;
    chapters: Array<{ title: string; startSeconds: number; endSeconds: number }>;
  }) => Promise<OnPhoneSplitResult>;
  cancelJob?: () => Promise<{ cancelled: boolean }>;
  addListener?: (
    eventName: 'studioProgress',
    listenerFunc: (data: Record<string, unknown>) => void
  ) => Promise<CapacitorListenerHandle> | CapacitorListenerHandle;
}

interface CapacitorStudioWindow extends Window {
  Capacitor?: {
    getPlatform?: () => string;
    Plugins?: {
      StudyStreamOnPhoneStudio?: StudyStreamOnPhoneStudioPluginBridge;
    };
  };
}

function getStudioPlugin(): StudyStreamOnPhoneStudioPluginBridge | null {
  if (typeof window === 'undefined') return null;
  const cap = (window as CapacitorStudioWindow).Capacitor;
  const plugin = cap?.Plugins?.StudyStreamOnPhoneStudio;
  if (
    !plugin ||
    typeof plugin.detectTracks !== 'function' ||
    typeof plugin.splitCourse !== 'function'
  ) {
    return null;
  }
  if (typeof cap?.getPlatform === 'function' && cap.getPlatform() !== 'android') {
    return null;
  }
  return plugin;
}

/**
 * Returns true inside the native StudyStream Android APK (>= v1.1.7) that embeds
 * StudyStreamOnPhoneStudioPlugin for direct URL track-detection & FFmpeg splitting on-phone.
 */
export function isNativeAndroidStudioAvailable(): boolean {
  return getStudioPlugin() !== null;
}

export function subscribeOnPhoneStudioProgress(
  onProgress: (event: OnPhoneStudioProgressEvent) => void
): () => void {
  const plugin = getStudioPlugin();
  if (!plugin?.addListener) return () => {};
  let disposed = false;
  let handle: CapacitorListenerHandle | null = null;

  Promise.resolve(
    plugin.addListener('studioProgress', (data) => {
      if (disposed) return;
      const phase = String(data?.phase || 'downloading') as OnPhoneStudioProgressEvent['phase'];
      onProgress({
        jobId: String(data?.jobId || ''),
        phase,
        progress: typeof data?.progress === 'number' ? data.progress : 0,
        stage: typeof data?.stage === 'string' ? data.stage : '',
        completedTracks:
          typeof data?.completedTracks === 'number' ? data.completedTracks : undefined,
        totalTracks: typeof data?.totalTracks === 'number' ? data.totalTracks : undefined,
        outputFolder: typeof data?.outputFolder === 'string' ? data.outputFolder : undefined,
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

export async function detectTracksOnPhone(params: {
  url: string;
  sensitivity?: TrackDetectionSensitivity;
  minTrackSeconds?: number;
}): Promise<TrackDetectionResult> {
  const plugin = getStudioPlugin();
  if (!plugin) {
    throw new Error('On-phone track detection requires the StudyStream Android APK.');
  }
  const raw = await plugin.detectTracks({
    url: params.url.trim(),
    sensitivity: params.sensitivity || 'auto',
    minTrackSeconds: params.minTrackSeconds ?? 45,
  });
  const tracks: ChapterMark[] = Array.isArray(raw.tracks)
    ? raw.tracks.map((t, idx) => ({
        id: t.id || `tr_${idx + 1}`,
        title: t.title || `Track ${idx + 1}`,
        startSeconds: Number(t.startSeconds) || 0,
        endSeconds: Math.max((Number(t.startSeconds) || 0) + 1, Number(t.endSeconds) || 1),
      }))
    : [];
  const method: TrackDetectionResult['method'] =
    raw.method === 'energy-transition'
      ? 'energy-transition'
      : raw.method === 'single'
        ? 'single-track'
        : 'silence';
  return {
    tracks,
    detectedCount: tracks.length,
    durationSeconds: Number(raw.totalDurationSeconds) || 0,
    method,
    summary:
      raw.summary ||
      `Detected ${tracks.length} ${tracks.length === 1 ? 'track' : 'tracks'} on your phone.`,
  };
}

export async function splitCourseOnPhone(params: {
  url: string;
  mode: 'video' | 'audio';
  videoQuality?: string;
  audioCodec?: 'mp3' | 'm4a';
  audioBitrate?: string;
  courseTitle?: string;
  chapters: Array<{ title: string; startSeconds: number; endSeconds: number }>;
}): Promise<OnPhoneSplitResult> {
  const plugin = getStudioPlugin();
  if (!plugin) {
    throw new Error('On-phone course splitting requires the StudyStream Android APK.');
  }
  return plugin.splitCourse({
    url: params.url.trim(),
    mode: params.mode,
    videoQuality: params.videoQuality || '720p',
    audioCodec: params.audioCodec === 'm4a' ? 'm4a' : 'mp3',
    audioBitrate: params.audioBitrate || '192k',
    courseTitle: params.courseTitle || 'Split_Course',
    chapters: params.chapters,
  });
}

export async function cancelOnPhoneStudioJob(): Promise<boolean> {
  const plugin = getStudioPlugin();
  if (!plugin?.cancelJob) return false;
  try {
    const res = await plugin.cancelJob();
    return Boolean(res?.cancelled);
  } catch {
    return false;
  }
}
