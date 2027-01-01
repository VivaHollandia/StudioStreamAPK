import {
  AlertCircle,
  ArrowRight,
  AudioWaveform,
  Camera,
  CheckCircle2,
  Download,
  Film,
  HardDrive,
  Link2,
  ListOrdered,
  Loader2,
  Plus,
  Scissors,
  ShieldCheck,
  Trash2,
  Upload,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { api, resolveApiUrl } from '../lib/api';
import {
  downloadFileSafely,
  downloadJobArchiveSafely,
  type DownloadProgress,
} from '../lib/download';
import {
  extractChaptersFromDescription,
  formatBytes,
  formatDuration,
  parseTimestamp,
} from '../lib/media-utils';
import type {
  ChapterMark,
  Course,
  MediaFileItem,
  MediaJob,
  TrackDetectionSensitivity,
  UserSettings,
  YouTubeMetadata,
} from '../lib/types';
import {
  cancelOnPhoneDownload,
  isNativeAndroidDownloaderAvailable,
  startOnPhoneDownload,
  subscribeOnPhoneDownloadProgress,
  type OnPhoneDownloadProgressEvent,
} from '../lib/native-android-downloader';
import {
  cancelOnPhoneStudioJob,
  detectTracksOnPhone,
  isNativeAndroidStudioAvailable,
  splitCourseOnPhone,
  subscribeOnPhoneStudioProgress,
  type OnPhoneSplitResult,
  type OnPhoneStudioProgressEvent,
} from '../lib/native-android-studio';
import { validateMediaUrl } from '../lib/validation';
import { MediaImage } from './MediaImage';

interface TrimSplitViewProps {
  files: MediaFileItem[];
  courses: Course[];
  settings: UserSettings;
  jobs: MediaJob[];
  prefillCourseSplit?: { metadata: YouTubeMetadata; chapters: ChapterMark[] } | null;
  onJobQueued: (job: MediaJob) => void;
  onRefreshFiles: () => void;
  onUpdateSettings: (patch: Partial<UserSettings>) => Promise<void> | void;
  onOpenCourse: (courseId: string) => void;
  onNotify: (msg: string, tone?: 'info' | 'error') => void;
}

const SAMPLE_TIMESTAMPS = `00:00 Introduction & Partial Failure
00:04 Quorum Replication Model
00:08 Deterministic State Machines
00:12 Recovery & Summary`;

function TimestampInput({
  valueSeconds,
  ariaLabel,
  id,
  onCommit,
  className = '',
}: {
  valueSeconds: number;
  ariaLabel?: string;
  id?: string;
  onCommit: (seconds: number) => void;
  className?: string;
}) {
  const [text, setText] = useState(formatDuration(valueSeconds));

  useEffect(() => {
    setText(formatDuration(valueSeconds));
  }, [valueSeconds]);

  function commit() {
    const parsed = parseTimestamp(text);
    if (parsed !== null && parsed >= 0) {
      onCommit(parsed);
      setText(formatDuration(parsed));
    } else {
      setText(formatDuration(valueSeconds));
    }
  }

  return (
    <input
      id={id}
      type="text"
      inputMode="numeric"
      aria-label={ariaLabel}
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          commit();
        }
      }}
      className={className}
    />
  );
}

export function TrimSplitView({
  files,
  courses,
  settings,
  jobs,
  prefillCourseSplit,
  onJobQueued,
  onRefreshFiles,
  onUpdateSettings,
  onOpenCourse,
  onNotify,
}: TrimSplitViewProps) {
  const videoFiles = files.filter((f) => f.kind === 'video' || f.kind === 'audio');
  const [sourceType, setSourceType] = useState<'youtube' | 'local'>(
    prefillCourseSplit ? 'youtube' : 'youtube'
  );
  const [sourceFilename, setSourceFilename] = useState(
    videoFiles[0]?.filename || 'sample_distributed_systems.mp4'
  );
  const [uploadingLocal, setUploadingLocal] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<{
    percent: number;
    loadedBytes: number;
    totalBytes: number;
  } | null>(null);
  const [localUploadError, setLocalUploadError] = useState<string | null>(null);
  const [onPhoneDownloading, setOnPhoneDownloading] = useState(false);
  const [onPhoneProgress, setOnPhoneProgress] = useState<OnPhoneDownloadProgressEvent | null>(null);
  const [onPhoneDoneFolder, setOnPhoneDoneFolder] = useState<string | null>(null);
  const nativeAndroidReady = isNativeAndroidDownloaderAvailable();
  const nativeAndroidStudioReady = isNativeAndroidStudioAvailable();
  const [studioProgress, setStudioProgress] = useState<OnPhoneStudioProgressEvent | null>(null);
  const [studioSplitResult, setStudioSplitResult] = useState<OnPhoneSplitResult | null>(null);
  const [activeTab, setActiveTab] = useState<'trim' | 'split'>('split');

  // YouTube source state
  const [ytUrl, setYtUrl] = useState(prefillCourseSplit?.metadata.url || '');
  const [ytMeta, setYtMeta] = useState<YouTubeMetadata | null>(
    prefillCourseSplit?.metadata || null
  );
  const [loadingYt, setLoadingYt] = useState(false);
  const [ytSplitFormat, setYtSplitFormat] = useState<'video' | 'audio'>('video');
  const [ytAudioCodec, setYtAudioCodec] = useState<'mp3' | 'm4a'>(
    settings.defaultAudioCodec === 'aac' ? 'm4a' : 'mp3'
  );
  const [personalUseConfirmed, setPersonalUseConfirmed] = useState(
    settings.complianceAcknowledged
  );
  const [activeSplitJobId, setActiveSplitJobId] = useState<string | null>(null);
  const [downloadProg, setDownloadProg] = useState<DownloadProgress | null>(null);

  // Trim & GIF state (local file)
  const [startSeconds, setStartSeconds] = useState(0);
  const [endSeconds, setEndSeconds] = useState(6);
  const [trimFormat, setTrimFormat] = useState<'mp4' | 'mp3' | 'webm' | 'gif'>('mp4');
  const [gifFps, setGifFps] = useState(12);
  const [thumbTime, setThumbTime] = useState(2);

  // Split & Lesson Mode state
  const [splitMode, setSplitMode] = useState<'chapters' | 'fixed'>('chapters');
  const [descriptionInput, setDescriptionInput] = useState(
    prefillCourseSplit
      ? prefillCourseSplit.chapters
          .map((c) => `${formatDuration(c.startSeconds)} - ${c.title}`)
          .join('\n')
      : SAMPLE_TIMESTAMPS
  );
  const [chapters, setChapters] = useState<ChapterMark[]>(() =>
    prefillCourseSplit?.chapters.length
      ? prefillCourseSplit.chapters
      : extractChaptersFromDescription(SAMPLE_TIMESTAMPS, 16)
  );
  const [fixedSeconds, setFixedSeconds] = useState(300);
  const [lessonMode, setLessonMode] = useState(true);
  const [targetCourseId, setTargetCourseId] = useState('');
  const [newCourseTitle, setNewCourseTitle] = useState(
    prefillCourseSplit?.metadata.title || 'Distributed Systems — Split Course'
  );
  const [moduleTitle, setModuleTitle] = useState('Module 1: Auto-Split Lessons');

  const [submitting, setSubmitting] = useState(false);
  const [detectingTracks, setDetectingTracks] = useState(false);
  const [trackSensitivity, setTrackSensitivity] = useState<TrackDetectionSensitivity>('auto');
  const [minTrackSeconds, setMinTrackSeconds] = useState(45);
  const [trackScanSummary, setTrackScanSummary] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setPersonalUseConfirmed(settings.complianceAcknowledged);
  }, [settings.complianceAcknowledged]);

  useEffect(() => {
    if (!nativeAndroidReady) return;
    return subscribeOnPhoneDownloadProgress((ev) => {
      setOnPhoneProgress(ev);
      if (ev.status === 'completed') {
        setOnPhoneDownloading(false);
        setOnPhoneDoneFolder(ev.outputFolder || 'Download/StudyStream');
      } else if (ev.status === 'error' || ev.status === 'cancelled') {
        setOnPhoneDownloading(false);
      }
    });
  }, [nativeAndroidReady]);

  useEffect(() => {
    if (!nativeAndroidStudioReady) return;
    return subscribeOnPhoneStudioProgress((ev) => {
      setStudioProgress(ev);
    });
  }, [nativeAndroidStudioReady]);

  async function handleOnPhoneDownload(requestedMode: 'audio' | 'video') {
    const clean = ytUrl.trim();
    const check = validateMediaUrl(clean);
    if (!check.valid) {
      const msg = check.error || 'Paste a valid public video URL first.';
      setError(msg);
      onNotify(msg, 'error');
      return;
    }
    setError(null);
    setOnPhoneDoneFolder(null);
    setOnPhoneDownloading(true);
    setOnPhoneProgress({
      processId: '',
      status: 'initializing',
      progress: 0,
      line: 'Starting on-phone download (no cookies required)...',
    });
    try {
      const res = await startOnPhoneDownload({
        url: clean,
        mode: requestedMode,
        quality: '720p',
        audioCodec: requestedMode === 'audio' ? 'm4a' : 'mp3',
      });
      setOnPhoneDoneFolder(res.outputFolder || 'Download/StudyStream');
      onNotify(
        `Saved ${res.fileCount} file(s) directly to ${res.outputFolder || 'Download/StudyStream'} without cookies.`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'On-phone download failed.';
      setError(msg);
      onNotify(msg, 'error');
    } finally {
      setOnPhoneDownloading(false);
    }
  }

  // Apply transferred course from DownloaderView
  useEffect(() => {
    if (prefillCourseSplit) {
      setSourceType('youtube');
      setActiveTab('split');
      setSplitMode('chapters');
      setYtUrl(prefillCourseSplit.metadata.url);
      setYtMeta(prefillCourseSplit.metadata);
      setChapters(prefillCourseSplit.chapters);
      setDescriptionInput(
        prefillCourseSplit.chapters
          .map((c) => `${formatDuration(c.startSeconds)} - ${c.title}`)
          .join('\n')
      );
      setNewCourseTitle(prefillCourseSplit.metadata.title);
      setModuleTitle(`Module 1: ${prefillCourseSplit.chapters.length} Course Lessons`);
    }
  }, [prefillCourseSplit]);

  async function handleFetchYouTubeChapters(e?: React.FormEvent, overrideUrl?: string) {
    e?.preventDefault();
    const target = (overrideUrl ?? ytUrl).trim();
    const check = validateMediaUrl(target);
    if (!check.valid) {
      setError(check.error || 'Please paste a valid public video URL.');
      return;
    }
    setError(null);
    setLoadingYt(true);
    try {
      const meta = await api.fetchYouTubeMetadata(target);
      setYtMeta(meta);
      setNewCourseTitle(meta.title);
      if (meta.chapters.length > 0) {
        setChapters(meta.chapters);
        setDescriptionInput(
          meta.chapters
            .map((c) => `${formatDuration(c.startSeconds)} - ${formatDuration(c.endSeconds)} ${c.title}`)
            .join('\n')
        );
        setTrackScanSummary(null);
        setModuleTitle(`Module 1: ${meta.chapters.length} Course Lessons`);
        onNotify(`Loaded ${meta.chapters.length} exact chapters from "${meta.title}".`);
      } else {
        setChapters([]);
        setTrackScanSummary(null);
        setDescriptionInput(meta.description || '');
        onNotify(
          'Video loaded with no official chapters — click "Auto-Detect Tracks (Audio Scan)" to find every track automatically.'
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to fetch YouTube chapters.');
    } finally {
      setLoadingYt(false);
    }
  }

  async function handleAutoDetectAudioTracks() {
    setError(null);
    setTrackScanSummary(null);

    if (sourceType === 'youtube') {
      const check = validateMediaUrl(ytUrl.trim());
      if (!check.valid) {
        setError(check.error || 'Paste a valid public video URL first.');
        return;
      }
    } else if (!sourceFilename) {
      setError('Select or upload a local video/audio file first.');
      return;
    }

    setDetectingTracks(true);
    if (sourceType === 'youtube' && nativeAndroidStudioReady) {
      setStudioProgress({
        jobId: '',
        phase: 'initializing',
        progress: 2,
        stage: 'Starting on-phone track scan (no cookies required)...',
      });
    }
    try {
      const res =
        sourceType === 'youtube' && nativeAndroidStudioReady
          ? await detectTracksOnPhone({
              url: ytUrl.trim(),
              sensitivity: trackSensitivity,
              minTrackSeconds,
            })
          : await api.detectTracks({
              sourceType,
              url: sourceType === 'youtube' ? ytUrl.trim() : undefined,
              sourceFilename: sourceType === 'local' ? sourceFilename : undefined,
              sensitivity: trackSensitivity,
              minTrackSeconds,
              forceAudioScan: true,
            });

      setSplitMode('chapters');
      setChapters(res.tracks);
      setDescriptionInput(
        res.tracks
          .map((c) => `${formatDuration(c.startSeconds)} - ${formatDuration(c.endSeconds)} ${c.title}`)
          .join('\n')
      );
      setTrackScanSummary(res.summary);
      setModuleTitle(
        `Module 1: ${res.tracks.length} Detected ${res.tracks.length === 1 ? 'Track' : 'Tracks'}`
      );
      onNotify(res.summary);
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Automatic audio track detection failed.';
      setError(msg);
      onNotify(msg, 'error');
    } finally {
      setDetectingTracks(false);
    }
  }

  function handleAutoDetectChapters() {
    const durationHint = sourceType === 'youtube' ? ytMeta?.durationSeconds || 3600 : 3600;
    const detected = extractChaptersFromDescription(descriptionInput, durationHint);
    if (detected.length === 0) {
      setError(
        'No timestamps found. Format lines like "0:00:00 - Lesson 1" or "07:57 Lesson 2".'
      );
      return;
    }
    setError(null);
    setChapters(detected);
    setModuleTitle(`Module 1: ${detected.length} Course Lessons`);
    onNotify(`Detected ${detected.length} ordered chapters from timestamps.`);
  }

  function handleAddChapter() {
    const lastEnd = chapters[chapters.length - 1]?.endSeconds ?? 0;
    setChapters((prev) => [
      ...prev,
      {
        id: `ch_${Date.now()}`,
        title: `Lesson ${prev.length + 1}`,
        startSeconds: lastEnd,
        endSeconds: lastEnd + 300,
      },
    ]);
  }

  async function handleTrimSubmit() {
    setError(null);
    if (endSeconds <= startSeconds) {
      setError('End time must be greater than start time.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await api.trimMedia({
        sourceFilename,
        startSeconds,
        endSeconds,
        outputFormat: trimFormat,
        fps: trimFormat === 'gif' ? gifFps : undefined,
      });
      onJobQueued(res.job);
      onNotify(
        trimFormat === 'gif'
          ? `GIF export queued (${formatDuration(startSeconds)} – ${formatDuration(endSeconds)}).`
          : `Trim job queued (${formatDuration(startSeconds)} – ${formatDuration(endSeconds)}).`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Trim request failed.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleExtractThumb() {
    setError(null);
    try {
      const res = await api.extractThumbnail({
        sourceFilename,
        timestampSeconds: thumbTime,
      });
      onJobQueued(res.job);
      onNotify(`Thumbnail extraction queued at ${formatDuration(thumbTime)}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Thumbnail extraction failed.');
    }
  }

  async function handleSplitSubmit() {
    setError(null);

    if (sourceType === 'youtube') {
      const check = validateMediaUrl(ytUrl);
      if (!check.valid) {
        setError(check.error || 'Paste and fetch a supported video course URL first.');
        return;
      }
      if (!personalUseConfirmed) {
        setError('Please confirm permitted personal use before splitting an online course.');
        return;
      }
      if (chapters.length === 0) {
        setError('Fetch or paste at least one chapter before splitting.');
        return;
      }
      setSubmitting(true);
      setStudioSplitResult(null);
      try {
        if (nativeAndroidStudioReady) {
          setStudioProgress({
            jobId: '',
            phase: 'initializing',
            progress: 2,
            stage: `Starting on-phone split (${chapters.length} tracks, no cookies required)...`,
            completedTracks: 0,
            totalTracks: chapters.length,
          });
          const phoneRes = await splitCourseOnPhone({
            url: ytUrl.trim(),
            mode: ytSplitFormat,
            videoQuality: settings.defaultVideoQuality,
            audioCodec: ytAudioCodec,
            audioBitrate: settings.defaultAudioBitrate,
            courseTitle: newCourseTitle.trim() || ytMeta?.title || 'Split_Course',
            chapters: chapters.map((c) => ({
              title: c.title.trim() || 'Untitled Lesson',
              startSeconds: c.startSeconds,
              endSeconds: Math.max(c.startSeconds + 1, c.endSeconds),
            })),
          });
          setStudioSplitResult(phoneRes);
          onNotify(
            phoneRes.message ||
              `Saved ${phoneRes.fileCount} tracks directly to ${phoneRes.outputFolder}.`
          );
        } else {
          const res = await api.splitYouTubeCourse({
            url: ytUrl.trim(),
            mode: ytSplitFormat,
            videoQuality: settings.defaultVideoQuality,
            audioBitrate: settings.defaultAudioBitrate,
            audioCodec: ytAudioCodec === 'm4a' ? 'aac' : 'mp3',
            courseId: targetCourseId || undefined,
            courseTitle: targetCourseId ? undefined : newCourseTitle.trim() || ytMeta?.title,
            moduleTitle: moduleTitle.trim() || `Course Lessons (${chapters.length} Parts)`,
            chapters: chapters.map((c) => ({
              title: c.title.trim() || 'Untitled Lesson',
              startSeconds: c.startSeconds,
              endSeconds: Math.max(c.startSeconds + 1, c.endSeconds),
            })),
            personalUseConfirmed: true,
          });
          setActiveSplitJobId(res.job.id);
          onJobQueued(res.job);
          onNotify(`Splitting ${chapters.length} YouTube lessons into your Course Library.`);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'YouTube course split failed.';
        setError(msg);
        onNotify(msg, 'error');
      } finally {
        setSubmitting(false);
      }
      return;
    }

    if (splitMode === 'chapters' && chapters.length === 0) {
      setError('Detect or add at least one chapter before splitting.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await api.splitMedia({
        sourceFilename,
        mode: splitMode,
        chapters:
          splitMode === 'chapters'
            ? chapters.map((c) => ({
                title: c.title,
                startSeconds: c.startSeconds,
                endSeconds: Math.max(c.startSeconds + 1, c.endSeconds),
              }))
            : undefined,
        segmentLengthSeconds: splitMode === 'fixed' ? fixedSeconds : undefined,
        lessonMode,
        courseId: targetCourseId || undefined,
        courseTitle: targetCourseId ? undefined : newCourseTitle,
        moduleTitle,
      });
      setActiveSplitJobId(res.job.id);
      onJobQueued(res.job);
      onNotify(
        lessonMode
          ? 'Lesson Mode split queued — numbered lessons will appear in your Course Library.'
          : 'Segment split queued via FFmpeg.'
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Split request failed.');
    } finally {
      setSubmitting(false);
    }
  }

  const activeSplitJob = activeSplitJobId
    ? jobs.find((j) => j.id === activeSplitJobId) || null
    : null;
  const createdCourseId =
    typeof activeSplitJob?.payload?.createdCourseId === 'string'
      ? activeSplitJob.payload.createdCourseId
      : undefined;

  return (
    <div className="space-y-6 min-w-0">
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 min-w-0">
        <div className="min-w-0">
          <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-white">
            Trim, Split &amp; Lesson Studio
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            Split any long YouTube course directly by its chapters, or trim local media files into
            clips, GIFs, thumbnails, and lessons.
          </p>
        </div>

        <div
          role="tablist"
          aria-label="Editing mode"
          className="flex flex-wrap sm:inline-flex items-center gap-1 p-1 rounded-xl bg-slate-200/70 dark:bg-slate-800/90 w-full sm:w-auto max-w-full"
        >
          <button
            role="tab"
            type="button"
            aria-selected={activeTab === 'split'}
            onClick={() => setActiveTab('split')}
            className={`flex-1 sm:flex-initial inline-flex items-center justify-center gap-1.5 px-3 py-2 sm:py-1.5 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
              activeTab === 'split'
                ? 'bg-white dark:bg-slate-950 text-slate-900 dark:text-white shadow-sm'
                : 'text-slate-600 dark:text-slate-300'
            }`}
          >
            <ListOrdered className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            Chapter Split &amp; Lesson Mode
          </button>
          <button
            role="tab"
            type="button"
            aria-selected={activeTab === 'trim'}
            onClick={() => {
              setActiveTab('trim');
              setSourceType('local');
            }}
            className={`flex-1 sm:flex-initial inline-flex items-center justify-center gap-1.5 px-3 py-2 sm:py-1.5 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
              activeTab === 'trim'
                ? 'bg-white dark:bg-slate-950 text-slate-900 dark:text-white shadow-sm'
                : 'text-slate-600 dark:text-slate-300'
            }`}
          >
            <Scissors className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            Trim, GIF &amp; Thumbnail
          </button>
        </div>
      </div>

      {/* Source Selector Card: YouTube Course URL vs Local File */}
      <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 p-4 sm:p-6 space-y-5">
        {activeTab === 'split' && (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap sm:inline-flex items-center gap-1 p-1 rounded-xl bg-slate-100 dark:bg-slate-800 w-full sm:w-auto max-w-full">
              <button
                type="button"
                onClick={() => setSourceType('youtube')}
                className={`flex-1 sm:flex-initial inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
                  sourceType === 'youtube'
                    ? 'bg-white dark:bg-slate-950 text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-300'
                }`}
              >
                <Link2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                YouTube Course URL
              </button>
              <button
                type="button"
                onClick={() => setSourceType('local')}
                className={`flex-1 sm:flex-initial inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
                  sourceType === 'local'
                    ? 'bg-white dark:bg-slate-950 text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-300'
                }`}
              >
                <HardDrive className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                Local Media File
              </button>
            </div>
            <span className="text-xs text-slate-500 dark:text-slate-400">
              {sourceType === 'youtube'
                ? 'Automatically reads official YouTube chapters & description timestamps'
                : 'Splits any downloaded or uploaded local video/audio file'}
            </span>
          </div>
        )}

        {sourceType === 'youtube' && activeTab === 'split' ? (
          <div className="space-y-4">
            <form
              onSubmit={(e) => void handleFetchYouTubeChapters(e)}
              className="flex flex-col sm:flex-row gap-3"
            >
              <input
                type="url"
                aria-label="YouTube course URL to split"
                value={ytUrl}
                onChange={(e) => setYtUrl(e.target.value)}
                onPaste={(e) => {
                  const pasted = e.clipboardData.getData('text').trim();
                  if (validateMediaUrl(pasted).valid) {
                    setTimeout(() => void handleFetchYouTubeChapters(undefined, pasted), 50);
                  }
                }}
                placeholder="Paste a video URL (YouTube, Vimeo, TikTok, Instagram, Facebook, Snapchat...)"
                className="flex-1 px-4 py-2.5 text-sm rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
              <button
                type="submit"
                disabled={loadingYt}
                className="inline-flex items-center justify-center gap-2 px-5 py-2.5 text-sm font-semibold rounded-xl bg-slate-900 dark:bg-white text-white dark:text-slate-900 hover:opacity-90 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
              >
                {loadingYt && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />}
                {loadingYt ? 'Fetching Chapters...' : 'Fetch Video Chapters'}
              </button>
            </form>

            {ytMeta && (
              <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200/80 dark:border-slate-800 flex flex-col sm:flex-row items-start sm:items-center gap-4">
                <div className="w-36 aspect-video rounded-lg overflow-hidden bg-slate-200 dark:bg-slate-800 shrink-0">
                  <MediaImage
                    src={ytMeta.thumbnail}
                    alt={ytMeta.title}
                    className="w-full h-full object-cover"
                    fallbackTitle={ytMeta.title}
                  />
                </div>
                <div className="min-w-0 flex-1 space-y-1">
                  <p
                    dir="auto"
                    className="text-sm font-bold text-slate-900 dark:text-white leading-snug"
                  >
                    {ytMeta.title}
                  </p>
                  <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                    {ytMeta.channel} · Duration {formatDuration(ytMeta.durationSeconds)} ·{' '}
                    <span className="font-semibold text-blue-600 dark:text-blue-400">
                      {chapters.length} {chapters.length === 1 ? 'track' : 'tracks / chapters'} loaded
                    </span>
                  </p>
                </div>
              </div>
            )}

            {ytMeta && chapters.length <= 1 && (
              <div className="p-3.5 rounded-xl bg-blue-50/80 dark:bg-blue-950/40 border border-blue-200/80 dark:border-blue-800/70 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex items-start gap-2.5 min-w-0">
                  <AudioWaveform
                    className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0 mt-0.5"
                    aria-hidden="true"
                  />
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-slate-900 dark:text-white">
                      Multi-track music video with no chapters?
                    </p>
                    <p className="text-[11px] text-slate-600 dark:text-slate-300 leading-relaxed">
                      Scan the audio waveform to automatically detect the start and end timestamp of every track inside this video.
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={detectingTracks}
                  onClick={() => void handleAutoDetectAudioTracks()}
                  className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-xl bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-60 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {detectingTracks ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <AudioWaveform className="w-3.5 h-3.5" aria-hidden="true" />
                  )}
                  {detectingTracks ? 'Scanning Audio...' : 'Auto-Detect Tracks'}
                </button>
              </div>
            )}

            {nativeAndroidReady && (
              <div className="p-3.5 rounded-xl bg-emerald-50/80 dark:bg-emerald-950/30 border border-emerald-200/80 dark:border-emerald-800/70 space-y-2.5">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-slate-900 dark:text-white">
                      {nativeAndroidStudioReady
                        ? 'Android On-Phone Studio Ready (No Cookies Needed)'
                        : 'Android On-Phone Download (No Cookies Needed)'}
                    </p>
                    <p className="text-[11px] text-slate-600 dark:text-slate-300 leading-relaxed">
                      {nativeAndroidStudioReady
                        ? 'Auto-Detect Tracks and Split YouTube Course run directly on your phone via bundled yt-dlp & FFmpeg — saving every split track straight to Download/StudyStream with zero cookies.'
                        : 'Downloads directly using your phone’s own connection instead of the cloud server, so YouTube won’t ask for cookies.txt.'}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {onPhoneDownloading ? (
                      <button
                        type="button"
                        onClick={() => void cancelOnPhoneDownload(onPhoneProgress?.processId)}
                        className="px-3.5 py-2 text-xs font-semibold rounded-xl border border-red-300 dark:border-red-700 text-red-700 dark:text-red-300 hover:bg-red-50 dark:hover:bg-red-950/40 whitespace-nowrap cursor-pointer"
                      >
                        Cancel
                      </button>
                    ) : (
                      <>
                        <button
                          type="button"
                          onClick={() => void handleOnPhoneDownload('audio')}
                          className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-xl bg-emerald-600 text-white hover:bg-emerald-700 whitespace-nowrap cursor-pointer"
                        >
                          <Download className="w-3.5 h-3.5" aria-hidden="true" />
                          Download Audio (Fastest)
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleOnPhoneDownload('video')}
                          className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-xl border border-emerald-600 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100/60 dark:hover:bg-emerald-900/40 whitespace-nowrap cursor-pointer"
                        >
                          <Download className="w-3.5 h-3.5" aria-hidden="true" />
                          Download Video
                        </button>
                      </>
                    )}
                  </div>
                </div>
                {onPhoneDownloading && (
                  <div className="space-y-1">
                    <div className="h-2 rounded-full bg-emerald-200/70 dark:bg-emerald-900/50 overflow-hidden">
                      <div
                        className="h-full bg-emerald-600 transition-all duration-200"
                        style={{
                          width: `${Math.min(100, Math.max(2, Math.round(onPhoneProgress?.progress || 0)))}%`,
                        }}
                      />
                    </div>
                    <p className="text-[11px] font-mono text-slate-600 dark:text-slate-300 truncate">
                      {Math.round(onPhoneProgress?.progress || 0)}% ·{' '}
                      {onPhoneProgress?.line || 'Downloading on phone...'}
                    </p>
                  </div>
                )}
                {onPhoneDoneFolder && !onPhoneDownloading && (
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-emerald-800 dark:text-emerald-200">
                    <span>Saved to {onPhoneDoneFolder}.</span>
                    <button
                      type="button"
                      onClick={() => setSourceType('local')}
                      className="font-semibold underline underline-offset-2 cursor-pointer"
                    >
                      Switch to Local File to upload &amp; split
                    </button>
                  </div>
                )}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1 text-xs">
              <div className="flex items-center gap-2 text-slate-600 dark:text-slate-400">
                <ShieldCheck
                  className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0"
                  aria-hidden="true"
                />
                <span>Permitted personal study or permissive-license content only.</span>
              </div>
              <label className="inline-flex items-center gap-2 font-semibold text-slate-800 dark:text-slate-200 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={personalUseConfirmed}
                  onChange={(e) => {
                    setPersonalUseConfirmed(e.target.checked);
                    void onUpdateSettings({ complianceAcknowledged: e.target.checked });
                  }}
                  className="w-4 h-4 rounded border-slate-300 text-blue-600"
                />
                <span>I confirm permitted personal use</span>
              </label>
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-center">
            <div className="lg:col-span-5 space-y-3">
              <label
                htmlFor="trim-source-select"
                className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
              >
                Active Local Media File
              </label>
              <div className="flex items-center gap-2">
                <select
                  id="trim-source-select"
                  value={sourceFilename}
                  onChange={(e) => setSourceFilename(e.target.value)}
                  className="flex-1 min-w-0 px-3 py-2.5 text-sm rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white"
                >
                  {videoFiles.map((f) => (
                    <option key={f.filename} value={f.filename}>
                      {f.filename}
                    </option>
                  ))}
                </select>
                {videoFiles.some((f) => f.filename === sourceFilename) && (
                  <button
                    type="button"
                    aria-label={`Delete media file ${sourceFilename}`}
                    title={`Delete ${sourceFilename}`}
                    onClick={() => {
                      const deleting = sourceFilename;
                      void (async () => {
                        try {
                          await api.deleteFile(deleting);
                          const remaining = videoFiles.filter((f) => f.filename !== deleting);
                          setSourceFilename(remaining[0]?.filename || '');
                          onRefreshFiles();
                          onNotify(`Deleted ${deleting}.`);
                        } catch (err) {
                          onNotify(
                            err instanceof Error ? err.message : `Could not delete ${deleting}.`,
                            'error'
                          );
                        }
                      })();
                    }}
                    className="p-2.5 rounded-xl border border-slate-300 dark:border-slate-700 text-slate-500 hover:text-red-600 dark:hover:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 shrink-0 transition-colors cursor-pointer"
                  >
                    <Trash2 className="w-4 h-4" aria-hidden="true" />
                  </button>
                )}
              </div>
              <label className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold rounded-xl border border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer">
                {uploadingLocal ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-600" aria-hidden="true" />
                ) : (
                  <Upload className="w-3.5 h-3.5" aria-hidden="true" />
                )}
                <span>
                  {uploadingLocal
                    ? uploadProgress
                      ? `Uploading ${uploadProgress.percent}% (${formatBytes(uploadProgress.loadedBytes)} / ${formatBytes(uploadProgress.totalBytes)})`
                      : 'Preparing upload...'
                    : 'Upload Local Video (.mp4 / .mkv / .mov)'}
                </span>
                <input
                  type="file"
                  accept="video/*,audio/*,.mkv,.webm,.flac,.ogg,.opus"
                  className="sr-only"
                  disabled={uploadingLocal}
                  onChange={async (e) => {
                    const file = e.target.files?.[0];
                    if (!file) return;
                    setUploadingLocal(true);
                    setUploadProgress({ percent: 0, loadedBytes: 0, totalBytes: file.size });
                    setLocalUploadError(null);
                    setError(null);
                    setTrackScanSummary(null);
                    try {
                      const uploaded = await api.uploadMedia(file, (info) =>
                        setUploadProgress(info)
                      );
                      setSourceFilename(uploaded.filename);
                      onRefreshFiles();
                      onNotify(`Uploaded "${uploaded.filename}" — ready to split via FFmpeg.`);
                    } catch (err) {
                      const msg = err instanceof Error ? err.message : 'Upload failed.';
                      setLocalUploadError(msg);
                      setError(msg);
                      onNotify(msg, 'error');
                    } finally {
                      setUploadingLocal(false);
                      setUploadProgress(null);
                      e.target.value = '';
                    }
                  }}
                />
              </label>
              {uploadingLocal && uploadProgress && (
                <div className="space-y-1">
                  <div className="h-2 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                    <div
                      className="h-full bg-blue-600 transition-all duration-200"
                      style={{ width: `${Math.min(100, Math.max(0, uploadProgress.percent))}%` }}
                    />
                  </div>
                  <p className="text-[11px] font-mono text-slate-500 dark:text-slate-400 tabular-nums">
                    Uploading in chunks · {uploadProgress.percent}% (
                    {formatBytes(uploadProgress.loadedBytes)} /{' '}
                    {formatBytes(uploadProgress.totalBytes)})
                  </p>
                </div>
              )}
              {localUploadError && !uploadingLocal && (
                <div
                  role="alert"
                  className="flex items-start gap-2 p-2.5 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300"
                >
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                  <span>{localUploadError}</span>
                </div>
              )}
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Upload any local course video or audio (up to 1 GB, 2 MB chunks for reliable mobile
                uploads) to split it into real full-length lessons using your detected or pasted
                chapters below.
              </p>
            </div>

            <div className="lg:col-span-7">
              {sourceFilename.endsWith('.mp3') || sourceFilename.endsWith('.wav') ? (
                <div className="p-5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
                  <audio
                    controls
                    src={resolveApiUrl(`/api/files/${encodeURIComponent(sourceFilename)}`)}
                    className="w-full"
                  />
                </div>
              ) : (
                <div className="aspect-video max-h-[240px] rounded-xl overflow-hidden bg-slate-950">
                  <video
                    key={sourceFilename}
                    controls
                    src={resolveApiUrl(`/api/files/${encodeURIComponent(sourceFilename)}`)}
                    className="w-full h-full object-contain"
                  />
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Inline Native Android On-Phone Studio Live Progress Banner */}
      {nativeAndroidStudioReady &&
        (detectingTracks || submitting || studioSplitResult) && (
          <div className="rounded-2xl bg-white dark:bg-slate-900 border border-emerald-500/40 p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                {!detectingTracks && !submitting && studioSplitResult ? (
                  <CheckCircle2 className="w-5 h-5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                ) : (
                  <Loader2 className="w-5 h-5 text-emerald-600 animate-spin shrink-0" />
                )}
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                    {studioSplitResult && !submitting && !detectingTracks
                      ? `Saved ${studioSplitResult.fileCount} tracks on phone`
                      : detectingTracks
                        ? 'On-Phone Track Detection (No Cookies)'
                        : 'On-Phone FFmpeg Course Split (No Cookies)'}
                  </p>
                  <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                    {studioSplitResult && !submitting && !detectingTracks
                      ? studioSplitResult.message
                      : studioProgress?.stage || 'Working on your phone...'}
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2.5 shrink-0">
                <span className="font-mono text-xs font-semibold tabular-nums text-emerald-700 dark:text-emerald-300">
                  {studioSplitResult && !submitting && !detectingTracks
                    ? '100%'
                    : `${studioProgress?.progress ?? 0}%`}
                </span>
                {(detectingTracks || submitting) && (
                  <button
                    type="button"
                    onClick={() => void cancelOnPhoneStudioJob()}
                    className="px-3 py-1.5 text-xs font-semibold rounded-lg border border-red-300 dark:border-red-700 text-red-700 dark:text-red-300 hover:bg-red-50 dark:hover:bg-red-950/40 cursor-pointer"
                  >
                    Cancel
                  </button>
                )}
              </div>
            </div>
            <div className="h-2 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
              <div
                className="h-full bg-emerald-600 transition-all duration-300"
                style={{
                  width: `${
                    studioSplitResult && !submitting && !detectingTracks
                      ? 100
                      : Math.max(2, studioProgress?.progress ?? 2)
                  }%`,
                }}
              />
            </div>
            {studioSplitResult && !submitting && !detectingTracks && (
              <p className="text-xs text-emerald-700 dark:text-emerald-300">
                All {studioSplitResult.fileCount} files are ready in your phone&apos;s{' '}
                <span className="font-mono font-semibold">{studioSplitResult.outputFolder}</span>{' '}
                folder.
              </p>
            )}
          </div>
        )}

      {/* Inline Live Split Progress Banner */}
      {activeSplitJob && (
        <div className="rounded-2xl bg-white dark:bg-slate-900 border border-blue-500/40 p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              {activeSplitJob.status === 'completed' ? (
                <CheckCircle2 className="w-5 h-5 text-emerald-600 dark:text-emerald-400 shrink-0" />
              ) : (
                <Loader2 className="w-5 h-5 text-blue-600 animate-spin shrink-0" />
              )}
              <div className="min-w-0">
                <p dir="auto" className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                  {activeSplitJob.title}
                </p>
                <p dir="auto" className="text-xs text-slate-500 dark:text-slate-400 truncate">
                  {activeSplitJob.error || activeSplitJob.stage}
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2.5 shrink-0">
              <span className="font-mono text-xs font-semibold tabular-nums">
                {activeSplitJob.progress}%
              </span>
              {activeSplitJob.status === 'completed' && activeSplitJob.outputFilename && (
                <button
                  type="button"
                  disabled={Boolean(downloadProg)}
                  onClick={() => {
                    if (downloadProg) return;
                    const isMulti =
                      activeSplitJob.outputFiles && activeSplitJob.outputFiles.length > 1;
                    void (async () => {
                      try {
                        if (isMulti) {
                          const res = await downloadJobArchiveSafely(
                            activeSplitJob.id,
                            setDownloadProg
                          );
                          onNotify(
                            `Saved ${res.filename} (${formatBytes(res.sizeBytes)} across ${res.fileCount} files).`
                          );
                        } else {
                          const fname = activeSplitJob.outputFilename!;
                          const res = await downloadFileSafely(
                            `/api/files/${encodeURIComponent(fname)}?download=1`,
                            fname,
                            setDownloadProg
                          );
                          onNotify(`Saved ${res.filename} (${formatBytes(res.sizeBytes)}).`);
                        }
                      } catch (err) {
                        onNotify(
                          err instanceof Error ? err.message : 'Download failed.',
                          'error'
                        );
                      } finally {
                        setDownloadProg(null);
                      }
                    })();
                  }}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-xl border border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap cursor-pointer disabled:opacity-75"
                >
                  {downloadProg ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <Download className="w-3.5 h-3.5" aria-hidden="true" />
                  )}
                  {downloadProg
                    ? downloadProg.phase === 'preparing'
                      ? 'Preparing ZIP...'
                      : downloadProg.phase === 'downloading'
                        ? `Downloading ${downloadProg.percent}%`
                        : 'Saving...'
                    : activeSplitJob.outputFiles && activeSplitJob.outputFiles.length > 1
                      ? `Download All (${activeSplitJob.outputFiles.length} .zip)`
                      : 'Download Split Pack (.zip)'}
                </button>
              )}
              {activeSplitJob.status === 'completed' && createdCourseId && (
                <button
                  type="button"
                  onClick={() => onOpenCourse(createdCourseId)}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-xl bg-emerald-600 text-white hover:bg-emerald-700 cursor-pointer"
                >
                  Open Course in Library
                  <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
              )}
            </div>
          </div>
          {typeof activeSplitJob.payload?.downloadNotice === 'string' && (
            <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
              {activeSplitJob.payload.downloadNotice}
            </p>
          )}
          <div className="h-2 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
            <div
              className={`h-full rounded-full transition-all duration-300 ${
                activeSplitJob.status === 'completed' ? 'bg-emerald-600' : 'bg-blue-600'
              }`}
              style={{ width: `${activeSplitJob.progress}%` }}
            />
          </div>
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="flex items-start gap-2.5 p-3.5 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300"
        >
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      {activeTab === 'trim' ? (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 sm:gap-6 min-w-0">
          <div className="lg:col-span-8 min-w-0 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 p-4 sm:p-6 space-y-5">
            <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-white">
              Trim Segment or Export GIF
            </h2>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div>
                <label
                  htmlFor="trim-start"
                  className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
                >
                  Start Time (MM:SS or H:MM:SS)
                </label>
                <TimestampInput
                  id="trim-start"
                  valueSeconds={startSeconds}
                  onCommit={setStartSeconds}
                  className="w-full px-3 py-2 text-sm font-mono tabular-nums rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white"
                />
              </div>
              <div>
                <label
                  htmlFor="trim-end"
                  className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
                >
                  End Time (MM:SS or H:MM:SS)
                </label>
                <TimestampInput
                  id="trim-end"
                  valueSeconds={endSeconds}
                  onCommit={setEndSeconds}
                  className="w-full px-3 py-2 text-sm font-mono tabular-nums rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white"
                />
              </div>
              <div>
                <label
                  htmlFor="trim-format"
                  className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
                >
                  Output Format
                </label>
                <select
                  id="trim-format"
                  value={trimFormat}
                  onChange={(e) => setTrimFormat(e.target.value as 'mp4' | 'mp3' | 'webm' | 'gif')}
                  className="w-full px-3 py-2 text-sm rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white"
                >
                  <option value="mp4">MP4 Video Clip</option>
                  <option value="mp3">MP3 Audio Clip</option>
                  <option value="webm">WEBM Clip</option>
                  <option value="gif">Animated GIF (Palette Optimized)</option>
                </select>
              </div>
            </div>

            {trimFormat === 'gif' && (
              <div className="max-w-xs">
                <label
                  htmlFor="gif-fps"
                  className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
                >
                  GIF Frame Rate ({gifFps} FPS)
                </label>
                <input
                  id="gif-fps"
                  type="range"
                  min={6}
                  max={24}
                  value={gifFps}
                  onChange={(e) => setGifFps(Number(e.target.value))}
                  className="w-full accent-blue-600"
                />
              </div>
            )}

            <div className="pt-4 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
              <span className="text-xs font-mono text-slate-500 dark:text-slate-400 tabular-nums">
                Clip length: {formatDuration(Math.max(0, endSeconds - startSeconds))}
              </span>
              <button
                type="button"
                disabled={submitting}
                onClick={() => void handleTrimSubmit()}
                className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-5 py-2.5 text-sm font-semibold rounded-xl bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50 cursor-pointer"
              >
                <Film className="w-4 h-4" aria-hidden="true" />
                {trimFormat === 'gif' ? 'Create GIF' : 'Export Trimmed Clip'}
              </button>
            </div>
          </div>

          <div className="lg:col-span-4 min-w-0 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 p-4 sm:p-6 space-y-4">
            <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-white">
              Thumbnail Extraction
            </h2>
            <p className="text-xs text-slate-600 dark:text-slate-400">
              Capture a crisp JPEG frame at any timestamp for course cards or study notes.
            </p>
            <div>
              <label
                htmlFor="thumb-ts"
                className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
              >
                Frame Timestamp (MM:SS)
              </label>
              <TimestampInput
                id="thumb-ts"
                valueSeconds={thumbTime}
                onCommit={setThumbTime}
                className="w-full px-3 py-2 text-sm font-mono tabular-nums rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white"
              />
            </div>
            <button
              type="button"
              onClick={() => void handleExtractThumb()}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-semibold rounded-xl bg-slate-900 dark:bg-white text-white dark:text-slate-900 hover:opacity-90 cursor-pointer"
            >
              <Camera className="w-4 h-4" aria-hidden="true" />
              Extract Thumbnail (.jpg)
            </button>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 sm:gap-6 min-w-0">
          {/* Left: Timestamps & Lesson Mode config */}
          <div className="lg:col-span-5 min-w-0 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 p-4 sm:p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-display text-base font-semibold text-slate-900 dark:text-white">
                Split Strategy
              </h2>
              {sourceType === 'local' && (
                <div className="inline-flex p-0.5 rounded-lg bg-slate-100 dark:bg-slate-800">
                  <button
                    type="button"
                    onClick={() => setSplitMode('chapters')}
                    className={`px-2.5 py-1 text-xs font-semibold rounded-md cursor-pointer ${
                      splitMode === 'chapters'
                        ? 'bg-white dark:bg-slate-950 text-slate-900 dark:text-white shadow-xs'
                        : 'text-slate-500'
                    }`}
                  >
                    Chapters
                  </button>
                  <button
                    type="button"
                    onClick={() => setSplitMode('fixed')}
                    className={`px-2.5 py-1 text-xs font-semibold rounded-md cursor-pointer ${
                      splitMode === 'fixed'
                        ? 'bg-white dark:bg-slate-950 text-slate-900 dark:text-white shadow-xs'
                        : 'text-slate-500'
                    }`}
                  >
                    Fixed Length
                  </button>
                </div>
              )}
            </div>

            {sourceType === 'youtube' || splitMode === 'chapters' ? (
              <div className="space-y-4">
                {/* Automatic Audio Track Boundary Detector */}
                <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200/80 dark:border-slate-800 space-y-3">
                  <div className="flex items-start gap-2">
                    <AudioWaveform
                      className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0 mt-0.5"
                      aria-hidden="true"
                    />
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-slate-900 dark:text-white">
                        Auto-Detect Tracks (Audio Scan)
                      </p>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                        Automatically finds each track&apos;s start &amp; end using silence gaps and continuous mix energy/timbre transitions.
                      </p>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <div>
                      <label
                        htmlFor="track-detect-mode"
                        className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1"
                      >
                        Detection Mode
                      </label>
                      <select
                        id="track-detect-mode"
                        value={trackSensitivity}
                        onChange={(e) =>
                          setTrackSensitivity(e.target.value as TrackDetectionSensitivity)
                        }
                        className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
                      >
                        <option value="auto">Auto (Silence + Crossfade)</option>
                        <option value="clear">Clear Silence Gaps (Albums)</option>
                        <option value="continuous">Continuous Mix / Crossfade</option>
                      </select>
                    </div>
                    <div>
                      <label
                        htmlFor="track-min-len"
                        className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1"
                      >
                        Min Track Length
                      </label>
                      <select
                        id="track-min-len"
                        value={minTrackSeconds}
                        onChange={(e) => setMinTrackSeconds(Number(e.target.value))}
                        className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
                      >
                        <option value={20}>20 seconds</option>
                        <option value={30}>30 seconds</option>
                        <option value={45}>45 seconds (Default)</option>
                        <option value={60}>1 minute</option>
                        <option value={90}>1 min 30 sec</option>
                        <option value={120}>2 minutes</option>
                      </select>
                    </div>
                  </div>

                  <button
                    type="button"
                    disabled={detectingTracks}
                    onClick={() => void handleAutoDetectAudioTracks()}
                    className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-semibold rounded-xl bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-60 transition-colors cursor-pointer"
                  >
                    {detectingTracks ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                    ) : (
                      <AudioWaveform className="w-3.5 h-3.5" aria-hidden="true" />
                    )}
                    {detectingTracks
                      ? 'Scanning Audio for Track Boundaries...'
                      : 'Auto-Detect Tracks from Audio'}
                  </button>

                  {detectingTracks && (
                    <p
                      role="status"
                      className="text-[11px] text-slate-600 dark:text-slate-300 leading-relaxed"
                    >
                      Downloading lightweight audio and analyzing waveforms. Videos over 1 hour can take 1–2 minutes — please keep this window open.
                    </p>
                  )}

                  {trackScanSummary && !detectingTracks && (
                    <p
                      role="status"
                      className="text-[11px] text-emerald-700 dark:text-emerald-400 flex items-start gap-1.5"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5 shrink-0 mt-0.5" aria-hidden="true" />
                      <span>{trackScanSummary}</span>
                    </p>
                  )}
                </div>

                <div className="space-y-2.5">
                  <label
                    htmlFor="yt-desc-timestamps"
                    className="block text-xs font-medium text-slate-600 dark:text-slate-400"
                  >
                    Or Paste / Edit Track &amp; Chapter Timestamps
                  </label>
                  <textarea
                    id="yt-desc-timestamps"
                    dir="auto"
                    rows={6}
                    value={descriptionInput}
                    onChange={(e) => setDescriptionInput(e.target.value)}
                    placeholder={`00:00 - 03:45 Track 1\n03:46 - 07:12 Track 2\n07:15 Track 3`}
                    className="w-full p-3 text-xs font-mono rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white"
                  />
                  <button
                    type="button"
                    onClick={handleAutoDetectChapters}
                    className="w-full px-4 py-2 text-xs font-semibold rounded-xl border border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                  >
                    Parse Chapters from Timestamps Text
                  </button>
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                <label
                  htmlFor="fixed-len"
                  className="block text-xs font-medium text-slate-600 dark:text-slate-400"
                >
                  Segment Length (seconds)
                </label>
                <input
                  id="fixed-len"
                  type="number"
                  min={5}
                  max={3600}
                  value={fixedSeconds}
                  onChange={(e) => setFixedSeconds(Number(e.target.value))}
                  className="w-full px-3 py-2 text-sm font-mono tabular-nums rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white"
                />
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Long videos will be divided evenly into numbered segments of {formatDuration(fixedSeconds)} each.
                </p>
              </div>
            )}

            {/* Lesson Mode Configuration */}
            <div className="pt-4 border-t border-slate-100 dark:border-slate-800 space-y-3">
              {sourceType === 'local' && (
                <label className="flex items-start gap-2.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={lessonMode}
                    onChange={(e) => setLessonMode(e.target.checked)}
                    className="mt-0.5 rounded border-slate-300 text-blue-600"
                  />
                  <div>
                    <span className="text-sm font-semibold text-slate-900 dark:text-white">
                      Enable Lesson Mode
                    </span>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Turns every split segment into a named, numbered lesson in your Course Library.
                    </p>
                  </div>
                </label>
              )}

              {(sourceType === 'youtube' || lessonMode) && (
                <div className="space-y-2.5 pt-1">
                  {sourceType === 'youtube' && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <div>
                        <label
                          htmlFor="yt-split-fmt"
                          className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1"
                        >
                          Output Format
                        </label>
                        <select
                          id="yt-split-fmt"
                          value={ytSplitFormat}
                          onChange={(e) => setYtSplitFormat(e.target.value as 'video' | 'audio')}
                          className="w-full px-3 py-2 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white"
                        >
                          <option value="video">Video Lessons (MP4)</option>
                          <option value="audio">Audio Lessons (MP3 / M4A)</option>
                        </select>
                      </div>
                      {ytSplitFormat === 'audio' && (
                        <div>
                          <label
                            htmlFor="yt-audio-codec"
                            className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1"
                          >
                            Audio Codec
                          </label>
                          <select
                            id="yt-audio-codec"
                            value={ytAudioCodec}
                            onChange={(e) => setYtAudioCodec(e.target.value as 'mp3' | 'm4a')}
                            className="w-full px-3 py-2 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white"
                          >
                            <option value="mp3">MP3 (Universal)</option>
                            <option value="m4a">M4A (Fastest Stream Copy)</option>
                          </select>
                        </div>
                      )}
                    </div>
                  )}
                  <div>
                    <label
                      htmlFor="lesson-target-course"
                      className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1"
                    >
                      Destination Course
                    </label>
                    <select
                      id="lesson-target-course"
                      value={targetCourseId}
                      onChange={(e) => setTargetCourseId(e.target.value)}
                      className="w-full px-3 py-2 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white"
                    >
                      <option value="">Create New Course</option>
                      {courses.map((c) => (
                        <option key={c.id} value={c.id}>
                          Add module to: {c.title}
                        </option>
                      ))}
                    </select>
                  </div>
                  {!targetCourseId && (
                    <div>
                      <label
                        htmlFor="new-course-name"
                        className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1"
                      >
                        New Course Title
                      </label>
                      <input
                        id="new-course-name"
                        type="text"
                        dir="auto"
                        value={newCourseTitle}
                        onChange={(e) => setNewCourseTitle(e.target.value)}
                        className="w-full px-3 py-2 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white"
                      />
                    </div>
                  )}
                  <div>
                    <label
                      htmlFor="module-name"
                      className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1"
                    >
                      Module Name
                    </label>
                    <input
                      id="module-name"
                      type="text"
                      dir="auto"
                      value={moduleTitle}
                      onChange={(e) => setModuleTitle(e.target.value)}
                      className="w-full px-3 py-2 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white"
                    />
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Right: Ordered Lesson / Chapter Preview List */}
          <div className="lg:col-span-7 min-w-0 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 p-4 sm:p-6 flex flex-col justify-between space-y-5">
            <div className="space-y-4 min-w-0">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <h2 className="font-display text-base font-semibold text-slate-900 dark:text-white">
                    Ordered Lessons Preview ({chapters.length})
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Edit lesson names or H:MM:SS timestamps before splitting.
                  </p>
                </div>
                {(sourceType === 'youtube' || splitMode === 'chapters') && (
                  <button
                    type="button"
                    onClick={handleAddChapter}
                    className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer shrink-0"
                  >
                    <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                    Add Chapter
                  </button>
                )}
              </div>

              {sourceType === 'youtube' || splitMode === 'chapters' ? (
                <div className="space-y-2 max-h-[440px] overflow-y-auto pr-0.5">
                  {chapters.map((ch, idx) => {
                    const clipLen = Math.max(1, ch.endSeconds - ch.startSeconds);
                    return (
                      <div
                        key={ch.id}
                        className="p-3 rounded-xl border border-slate-200/70 dark:border-slate-800 flex flex-wrap sm:flex-nowrap items-center gap-2 min-w-0"
                      >
                        <div className="flex items-center gap-2 flex-1 min-w-0 w-full sm:w-auto">
                          <span className="font-mono text-xs font-semibold text-blue-600 dark:text-blue-400 tabular-nums w-6 shrink-0">
                            {String(idx + 1).padStart(2, '0')}.
                          </span>
                          <input
                            type="text"
                            dir="auto"
                            aria-label={`Lesson ${idx + 1} title`}
                            value={ch.title}
                            onChange={(e) =>
                              setChapters((prev) =>
                                prev.map((item) =>
                                  item.id === ch.id ? { ...item, title: e.target.value } : item
                                )
                              )
                            }
                            className="flex-1 min-w-0 w-full px-2.5 py-1.5 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white"
                          />
                        </div>
                        <div className="flex items-center justify-between sm:justify-end gap-1.5 w-full sm:w-auto ps-8 sm:ps-0 shrink-0">
                          <div className="flex items-center gap-1.5">
                            <TimestampInput
                              valueSeconds={ch.startSeconds}
                              ariaLabel={`Lesson ${idx + 1} start timestamp`}
                              onCommit={(secs) =>
                                setChapters((prev) =>
                                  prev.map((item) =>
                                    item.id === ch.id ? { ...item, startSeconds: secs } : item
                                  )
                                )
                              }
                              className="w-[68px] px-2 py-1.5 text-xs font-mono tabular-nums text-center rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white"
                            />
                            <span className="text-xs text-slate-400">–</span>
                            <TimestampInput
                              valueSeconds={ch.endSeconds}
                              ariaLabel={`Lesson ${idx + 1} end timestamp`}
                              onCommit={(secs) =>
                                setChapters((prev) =>
                                  prev.map((item) =>
                                    item.id === ch.id ? { ...item, endSeconds: secs } : item
                                  )
                                )
                              }
                              className="w-[68px] px-2 py-1.5 text-xs font-mono tabular-nums text-center rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white"
                            />
                            <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400 tabular-nums w-11 text-right">
                              {formatDuration(clipLen)}
                            </span>
                          </div>
                          <button
                            type="button"
                            aria-label={`Remove chapter ${ch.title}`}
                            onClick={() =>
                              setChapters((prev) => prev.filter((item) => item.id !== ch.id))
                            }
                            className="p-1.5 rounded-lg text-slate-400 hover:text-red-600 cursor-pointer shrink-0"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="p-5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200/70 dark:border-slate-800 text-xs text-slate-600 dark:text-slate-400">
                  FFmpeg will probe{' '}
                  <span className="font-mono text-slate-900 dark:text-white break-all">{sourceFilename}</span>{' '}
                  and divide it into sequential {formatDuration(fixedSeconds)} lessons automatically.
                </div>
              )}
            </div>

            <div className="pt-4 border-t border-slate-100 dark:border-slate-800 flex items-center justify-end">
              <button
                type="button"
                disabled={submitting}
                onClick={() => void handleSplitSubmit()}
                className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-5 py-2.5 text-sm font-semibold rounded-xl bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50 cursor-pointer"
              >
                <Scissors className="w-4 h-4 shrink-0" aria-hidden="true" />
                {submitting
                  ? 'Splitting via FFmpeg...'
                  : sourceType === 'youtube'
                    ? `Split YouTube Course into ${chapters.length} Lessons`
                    : lessonMode
                      ? 'Split into Ordered Lessons'
                      : 'Split Video Segments'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
