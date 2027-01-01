import {
  AlertCircle,
  ArrowRight,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  FolderOpen,
  KeyRound,
  ListOrdered,
  ListVideo,
  Loader2,
  Music,
  Plus,
  RefreshCw,
  RotateCcw,
  Scissors,
  ShieldCheck,
  Smartphone,
  Trash2,
  Upload,
  Video,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import {
  downloadFileSafely,
  downloadJobArchiveSafely,
  type DownloadProgress,
} from '../lib/download';
import {
  extractChaptersFromDescription,
  formatBytes,
  formatDuration,
  getJobDisplayProgress,
  getPlaylistMissingCount,
  parseTimestamp,
  resolveJobCourseId,
  resolveJobOutputDisplayNames,
} from '../lib/media-utils';
import type {
  AudioBitrate,
  AudioCodec,
  ChapterMark,
  Course,
  ID3Tags,
  MediaJob,
  PlaylistMetadata,
  UserSettings,
  VideoQuality,
  YouTubeCookiesStatus,
  YouTubeMetadata,
} from '../lib/types';
import { useI18n } from '../lib/i18n';
import { SUPPORTED_MEDIA_PLATFORMS, validateMediaUrl } from '../lib/validation';
import { MediaImage } from './MediaImage';

interface DownloaderViewProps {
  courses: Course[];
  settings: UserSettings;
  jobs: MediaJob[];
  prefillUrl?: string;
  onJobQueued: (job: MediaJob) => void;
  onDeleteJob?: (jobId: string) => Promise<void> | void;
  onUpdateSettings: (patch: Partial<UserSettings>) => Promise<void> | void;
  onSendToTrimSplit: (meta: YouTubeMetadata, chapters: ChapterMark[]) => void;
  onOpenCourse: (courseId: string) => void;
  onNotify: (message: string, tone?: 'info' | 'error') => void;
  onOpenQueue: () => void;
  onOpenOnPhoneDownloader?: (targetUrl?: string) => void;
}

const SAMPLE_URLS = [
  {
    label: 'MIT 6.824 Distributed Systems',
    url: 'https://www.youtube.com/watch?v=cQP8WApzIQQ',
    mode: 'single' as const,
  },
  {
    label: '3B1B Linear Algebra & SVD',
    url: 'https://www.youtube.com/watch?v=PFDu9oVAE-g',
    mode: 'single' as const,
  },
  {
    label: 'MIT 6.006 Algorithms Playlist',
    url: 'https://www.youtube.com/playlist?list=PLUl4u3cNGP63WbdDYBOZZimages01',
    mode: 'playlist' as const,
  },
  {
    label: 'CC-BY Focus Piano Session',
    url: 'https://www.youtube.com/watch?v=acousticStudy01',
    mode: 'music' as const,
  },
];

const VIDEO_QUALITIES: VideoQuality[] = [
  '2160p',
  '1440p',
  '1080p',
  '720p',
  '480p',
  '360p',
  '240p',
  '144p',
];
const AUDIO_BITRATES: AudioBitrate[] = ['128k', '192k', '256k', '320k'];
const AUDIO_CODECS: AudioCodec[] = ['mp3', 'aac', 'opus', 'flac'];

function TimestampField({
  valueSeconds,
  ariaLabel,
  onCommit,
}: {
  valueSeconds: number;
  ariaLabel: string;
  onCommit: (seconds: number) => void;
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
      className="w-[74px] px-2 py-1 text-xs font-mono tabular-nums text-center rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-600"
    />
  );
}

export function DownloaderView({
  courses,
  settings,
  jobs,
  prefillUrl,
  onJobQueued,
  onDeleteJob,
  onUpdateSettings,
  onSendToTrimSplit,
  onOpenCourse,
  onNotify,
  onOpenQueue,
  onOpenOnPhoneDownloader,
}: DownloaderViewProps) {
  const { t } = useI18n();
  const [subMode, setSubMode] = useState<'single' | 'playlist' | 'music'>('single');
  const [url, setUrl] = useState(prefillUrl || '');
  const [loadingMeta, setLoadingMeta] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submittingSplit, setSubmittingSplit] = useState(false);
  const [downloadingJobId, setDownloadingJobId] = useState<string | null>(null);
  const [recentDownloadProgress, setRecentDownloadProgress] = useState<DownloadProgress | null>(null);
  const [deletingJobId, setDeletingJobId] = useState<string | null>(null);
  const [retryingJobId, setRetryingJobId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [complianceHighlight, setComplianceHighlight] = useState(false);

  const [videoMeta, setVideoMeta] = useState<YouTubeMetadata | null>(null);
  const [playlistMeta, setPlaylistMeta] = useState<PlaylistMetadata | null>(null);

  // Editable chapter list detected from YouTube video
  const [chapters, setChapters] = useState<ChapterMark[]>([]);
  const [selectedChapterIds, setSelectedChapterIds] = useState<Record<string, boolean>>({});
  const [showRawTimestamps, setShowRawTimestamps] = useState(false);
  const [rawTimestampsText, setRawTimestampsText] = useState('');
  const [splitCourseTitle, setSplitCourseTitle] = useState('');
  const [splitModuleTitle, setSplitModuleTitle] = useState('Course Lessons');
  const [splitOutputMode, setSplitOutputMode] = useState<'video' | 'audio'>('video');
  const [splitTargetCourseId, setSplitTargetCourseId] = useState('');
  const [activeSplitJobId, setActiveSplitJobId] = useState<string | null>(null);
  const [showFullDownloadOptions, setShowFullDownloadOptions] = useState(false);

  const [videoQuality, setVideoQuality] = useState<VideoQuality>(settings.defaultVideoQuality);
  const [audioBitrate, setAudioBitrate] = useState<AudioBitrate>(settings.defaultAudioBitrate);
  const [audioCodec, setAudioCodec] = useState<AudioCodec>(settings.defaultAudioCodec);
  const [downloadAsAudioOnly, setDownloadAsAudioOnly] = useState(false);
  const [downloadSubtitles, setDownloadSubtitles] = useState(true);
  const [embedSubtitles, setEmbedSubtitles] = useState(settings.embedSubtitles);
  const [extractThumbnail, setExtractThumbnail] = useState(settings.extractThumbnails);
  const [normalizeLoudness, setNormalizeLoudness] = useState(settings.musicNormalizeLoudness);
  const [targetCourseId, setTargetCourseId] = useState('');
  const [createPlaylistCourse, setCreatePlaylistCourse] = useState(true);
  const [playlistDownloadSubtitles, setPlaylistDownloadSubtitles] = useState(false);
  const [folderName, setFolderName] = useState('');
  const [personalUseConfirmed, setPersonalUseConfirmed] = useState(settings.complianceAcknowledged);

  const [id3Tags, setId3Tags] = useState<ID3Tags>({
    title: '',
    artist: '',
    album: 'StudyStream Focus Audio',
    year: '2026',
    genre: 'Study / Ambient',
    track: '1',
  });

  const [cookiesStatus, setCookiesStatus] = useState<YouTubeCookiesStatus | null>(null);
  const [cookiesBusy, setCookiesBusy] = useState(false);
  const [uploadingLocalSplit, setUploadingLocalSplit] = useState(false);
  const [localUploadPct, setLocalUploadPct] = useState<number | null>(null);
  const [copiedCmd, setCopiedCmd] = useState(false);
  const [showCookiesHelp, setShowCookiesHelp] = useState(false);
  const [splitDownloadProgress, setSplitDownloadProgress] = useState<DownloadProgress | null>(null);
  const cookiesInputRef = useRef<HTMLInputElement | null>(null);
  const localVideoInputRef = useRef<HTMLInputElement | null>(null);

  const lastInspectedRef = useRef<string>('');
  const inspectSeqRef = useRef<number>(0);

  useEffect(() => {
    setPersonalUseConfirmed(settings.complianceAcknowledged);
  }, [settings.complianceAcknowledged]);

  useEffect(() => {
    api
      .getYouTubeCookiesStatus()
      .then(setCookiesStatus)
      .catch(() => {});
  }, []);

  const hydrateChapters = useCallback((meta: YouTubeMetadata) => {
    const list = meta.chapters || [];
    setChapters(list);
    const sel: Record<string, boolean> = {};
    for (const ch of list) sel[ch.id] = true;
    setSelectedChapterIds(sel);
    setSplitCourseTitle(meta.title);
    setSplitModuleTitle(
      list.length > 0 ? `Module 1: ${list.length} Video Chapters` : 'Course Lessons'
    );
    setRawTimestampsText(
      list.map((c) => `${formatDuration(c.startSeconds)} - ${c.title}`).join('\n')
    );
    setShowRawTimestamps(list.length === 0);
    setShowFullDownloadOptions(list.length === 0);
  }, []);

  const handleInspect = useCallback(
    async (
      e?: React.FormEvent,
      overrideUrl?: string,
      overrideMode?: 'single' | 'playlist' | 'music'
    ) => {
      e?.preventDefault();
      const targetUrl = (overrideUrl ?? url).trim();
      const check = validateMediaUrl(targetUrl);
      if (!check.valid) {
        setError(check.error || 'Please enter a valid public video URL.');
        return;
      }

      const activeMode =
        overrideMode ??
        (check.isPlaylist && (!check.videoId || subMode === 'playlist') ? 'playlist' : subMode);
      if (activeMode !== subMode) {
        setSubMode(activeMode);
      }

      const seq = ++inspectSeqRef.current;
      setError(null);
      setLoadingMeta(true);
      setActiveSplitJobId(null);
      try {
        if (activeMode === 'playlist') {
          const pl = await api.fetchPlaylistMetadata(targetUrl);
          if (seq !== inspectSeqRef.current) return;
          setPlaylistMeta(pl);
          setVideoMeta(null);
          setChapters([]);
          setFolderName(pl.folderName);
        } else {
          const meta = await api.fetchYouTubeMetadata(targetUrl);
          if (seq !== inspectSeqRef.current) return;
          setVideoMeta(meta);
          setPlaylistMeta(null);
          hydrateChapters(meta);
          setId3Tags((prev) => ({
            ...prev,
            title: meta.title,
            artist: meta.channel,
            year: meta.uploadDate.slice(0, 4) || '2026',
          }));
        }
      } catch (err) {
        if (seq !== inspectSeqRef.current) return;
        setError(err instanceof Error ? err.message : 'Unable to inspect URL.');
      } finally {
        if (seq === inspectSeqRef.current) {
          setLoadingMeta(false);
        }
      }
    },
    [url, subMode, hydrateChapters]
  );

  // Auto-inspect whenever a prefillUrl arrives from Landing Page or Course Search
  useEffect(() => {
    if (prefillUrl && prefillUrl !== lastInspectedRef.current) {
      lastInspectedRef.current = prefillUrl;
      setUrl(prefillUrl);
      const checked = validateMediaUrl(prefillUrl);
      const mode = checked.isPlaylist && !checked.videoId ? 'playlist' : 'single';
      setSubMode(mode);
      void handleInspect(undefined, prefillUrl, mode);
    }
  }, [prefillUrl, handleInspect]);

  function handleComplianceToggle(checked: boolean) {
    setPersonalUseConfirmed(checked);
    setComplianceHighlight(false);
    void onUpdateSettings({ complianceAcknowledged: checked });
  }

  function handleApplyRawTimestamps() {
    const durationHint = videoMeta?.durationSeconds || 3600;
    const parsed = extractChaptersFromDescription(rawTimestampsText, durationHint);
    if (parsed.length === 0) {
      setError(
        'No valid timestamps detected. Format lines like "0:00:00 - Lesson 1" or "07:57 Lesson 2".'
      );
      return;
    }
    setError(null);
    setChapters(parsed);
    const sel: Record<string, boolean> = {};
    for (const ch of parsed) sel[ch.id] = true;
    setSelectedChapterIds(sel);
    setSplitModuleTitle(`Module 1: ${parsed.length} Course Lessons`);
    setShowRawTimestamps(false);
    onNotify(`Parsed ${parsed.length} course lessons from timestamps.`);
  }

  function handleAddManualChapter() {
    const lastEnd = chapters[chapters.length - 1]?.endSeconds ?? 0;
    const newItem: ChapterMark = {
      id: `ch_${Date.now()}`,
      title: `Lesson ${chapters.length + 1}`,
      startSeconds: lastEnd,
      endSeconds: lastEnd + 300,
    };
    setChapters((prev) => [...prev, newItem]);
    setSelectedChapterIds((prev) => ({ ...prev, [newItem.id]: true }));
  }

  const selectedChapters = chapters.filter((c) => selectedChapterIds[c.id]);

  async function handleSplitCourse() {
    setError(null);
    if (!videoMeta) return;
    if (!personalUseConfirmed) {
      setComplianceHighlight(true);
      setError('Please check "I confirm permitted personal use" above before splitting.');
      return;
    }
    if (selectedChapters.length === 0) {
      setError('Select at least one chapter/lesson to split.');
      return;
    }

    setSubmittingSplit(true);
    try {
      const res = await api.splitYouTubeCourse({
        url: videoMeta.url,
        mode: splitOutputMode,
        videoQuality,
        audioBitrate,
        audioCodec,
        courseId: splitTargetCourseId || undefined,
        courseTitle: splitTargetCourseId ? undefined : splitCourseTitle.trim() || videoMeta.title,
        moduleTitle: splitModuleTitle.trim() || `Course Lessons (${selectedChapters.length} Parts)`,
        chapters: selectedChapters.map((c) => ({
          title: c.title.trim() || 'Untitled Lesson',
          startSeconds: c.startSeconds,
          endSeconds: Math.max(c.startSeconds + 1, c.endSeconds),
        })),
        personalUseConfirmed: true,
      });
      setActiveSplitJobId(res.job.id);
      onJobQueued(res.job);
      onNotify(
        cookiesStatus?.directDownloadReady || cookiesStatus?.configured
          ? `Downloading & splitting ${selectedChapters.length} real lesson files via yt-dlp + FFmpeg.`
          : `Building ${selectedChapters.length} playable YouTube chapter lessons in your Course Library.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to start course split.');
    } finally {
      setSubmittingSplit(false);
    }
  }

  async function handleUploadCookiesFile(file: File) {
    setCookiesBusy(true);
    setError(null);
    try {
      const text = await file.text();
      const updated = await api.saveYouTubeCookies(text);
      setCookiesStatus(updated);
      onNotify(
        `Connected YouTube cookies.txt (${updated.cookieCount} entries). Click Split & Save to extract real MP4 lesson files.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid cookies.txt file.');
    } finally {
      setCookiesBusy(false);
    }
  }

  async function handleRemoveCookies() {
    setCookiesBusy(true);
    try {
      const updated = await api.clearYouTubeCookies();
      setCookiesStatus(updated);
      onNotify('Removed YouTube cookies.txt.');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not remove cookies.', 'error');
    } finally {
      setCookiesBusy(false);
    }
  }

  async function handleUploadLocalVideoAndSplit(file: File) {
    if (selectedChapters.length === 0) {
      setError('Select at least one chapter before uploading a local video to split.');
      return;
    }
    setError(null);
    setUploadingLocalSplit(true);
    setLocalUploadPct(0);
    try {
      const uploaded = await api.uploadMedia(file, (info) => setLocalUploadPct(info.percent));
      setLocalUploadPct(null);
      const res = await api.splitMedia({
        sourceFilename: uploaded.filename,
        mode: 'chapters',
        lessonMode: true,
        courseId: splitTargetCourseId || undefined,
        courseTitle: splitTargetCourseId
          ? undefined
          : splitCourseTitle.trim() || videoMeta?.title || file.name,
        moduleTitle: splitModuleTitle.trim() || `Course Lessons (${selectedChapters.length} Parts)`,
        chapters: selectedChapters.map((c) => ({
          title: c.title.trim() || 'Untitled Lesson',
          startSeconds: c.startSeconds,
          endSeconds: Math.max(c.startSeconds + 1, c.endSeconds),
        })),
      });
      setActiveSplitJobId(res.job.id);
      onJobQueued(res.job);
      onNotify(
        `Uploaded ${file.name} — splitting into ${selectedChapters.length} real MP4 lesson files via FFmpeg.`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Local video upload or split failed.';
      setError(msg);
      onNotify(msg, 'error');
    } finally {
      setUploadingLocalSplit(false);
      setLocalUploadPct(null);
    }
  }

  async function handleCopyLocalYtDlpCommand() {
    if (!videoMeta) return;
    const height = videoQuality.replace('p', '');
    const fmtFlag =
      splitOutputMode === 'video'
        ? `-f "bestvideo[height<=${height}]+bestaudio/best[height<=${height}]/best" --merge-output-format mp4`
        : `-x --audio-format ${audioCodec === 'aac' ? 'm4a' : audioCodec} --audio-quality ${audioBitrate}`;
    const cmd = `yt-dlp --no-playlist --split-chapters ${fmtFlag} -o "chapter:lessons/%(section_number)02d_%(section_title)s.%(ext)s" "${videoMeta.url}"`;
    try {
      await navigator.clipboard.writeText(cmd);
      setCopiedCmd(true);
      onNotify('Copied 1-line yt-dlp chapter-split command to clipboard.');
      setTimeout(() => setCopiedCmd(false), 2500);
    } catch {
      onNotify('Download the Scripts & Chapters ZIP to run the split script locally.', 'info');
    }
  }

  async function handleStartDownload() {
    setError(null);
    const check = validateMediaUrl(url);
    if (!check.valid) {
      setError(check.error || 'Please enter a valid public video URL.');
      return;
    }
    if (!personalUseConfirmed) {
      setComplianceHighlight(true);
      setError('Please check "I confirm permitted personal use" above before starting a download.');
      return;
    }

    setSubmitting(true);
    try {
      if (subMode === 'playlist') {
        const res = await api.startPlaylistDownload({
          url: url.trim(),
          mode: downloadAsAudioOnly ? 'audio' : 'video',
          videoQuality,
          audioBitrate,
          audioCodec,
          downloadSubtitles: playlistDownloadSubtitles,
          createCourse: createPlaylistCourse,
          folderName: folderName || undefined,
          personalUseConfirmed: true,
        });
        onJobQueued(res.job);
        onNotify(
          `Queued playlist download: ${res.playlist.title} (${res.playlist.itemCount} items).`
        );
      } else {
        const effectiveMode =
          subMode === 'music' ? 'music' : downloadAsAudioOnly ? 'audio' : 'video';
        const res = await api.startDownload({
          url: url.trim(),
          mode: effectiveMode,
          videoQuality,
          audioBitrate,
          audioCodec,
          downloadSubtitles: subMode === 'music' ? false : downloadSubtitles,
          embedSubtitles: subMode === 'music' ? false : embedSubtitles,
          extractThumbnail: subMode === 'music' ? false : extractThumbnail,
          normalizeLoudness: subMode === 'music' ? normalizeLoudness : false,
          id3Tags: subMode === 'music' ? id3Tags : undefined,
          courseId: targetCourseId || undefined,
          personalUseConfirmed: true,
        });
        onJobQueued(res.job);
        onNotify(`Download queued: ${res.job.title}`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to queue download.');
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
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-white">
            {t.downloaderTitle}
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            {t.downloaderSubtitle}
          </p>
        </div>

        {/* Mode Segmented Control */}
        <div
          role="tablist"
          aria-label="Download mode"
          className="inline-flex flex-wrap items-center gap-1 max-w-full p-1 rounded-xl bg-slate-200/70 dark:bg-slate-800/90 shrink-0"
        >
          {[
            { id: 'single' as const, label: t.tabSingleVideo, icon: Video },
            { id: 'playlist' as const, label: t.tabPlaylist, icon: ListVideo },
            { id: 'music' as const, label: t.tabMusicMode, icon: Music },
          ].map((tab) => {
            const Icon = tab.icon;
            const active = subMode === tab.id;
            return (
              <button
                key={tab.id}
                role="tab"
                type="button"
                aria-selected={active}
                onClick={() => {
                  setSubMode(tab.id);
                  setError(null);
                }}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  active
                    ? 'bg-white dark:bg-slate-950 text-slate-900 dark:text-white shadow-sm'
                    : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <Icon className="w-3.5 h-3.5" aria-hidden="true" />
                {tab.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* URL Input Form — Primary Action First */}
      <form
        onSubmit={(e) => void handleInspect(e)}
        className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 p-6 space-y-4"
      >
        <div className="flex flex-col sm:flex-row gap-3">
          <div className="flex-1">
            <label
              htmlFor="yt-url-input"
              className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
            >
              {subMode === 'playlist'
                ? 'Playlist, Showcase, or Profile Video URL'
                : subMode === 'music'
                  ? 'Video or Audio Track URL (Any Platform)'
                  : 'Video URL (YouTube, TikTok, Instagram, Facebook, Vimeo, Snapchat & more)'}
            </label>
            <input
              id="yt-url-input"
              type="url"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              onPaste={(e) => {
                const pasted = e.clipboardData.getData('text').trim();
                const check = validateMediaUrl(pasted);
                if (check.valid) {
                  e.preventDefault();
                  setUrl(pasted);
                  const nextMode =
                    check.isPlaylist && (!check.videoId || subMode === 'playlist')
                      ? 'playlist'
                      : subMode === 'music'
                        ? 'music'
                        : 'single';
                  void handleInspect(undefined, pasted, nextMode);
                }
              }}
              placeholder={
                subMode === 'playlist'
                  ? 'Paste a YouTube playlist, Vimeo showcase, SoundCloud set, or TikTok profile URL...'
                  : 'https:// (YouTube, TikTok, Instagram Reel, Facebook, Vimeo, Snapchat, X, Reddit...)'
              }
              className="w-full px-4 py-2.5 text-sm rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
          </div>
          <div className="flex flex-wrap items-end gap-2">
            <button
              type="submit"
              disabled={loadingMeta}
              className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-5 py-2.5 text-sm font-semibold rounded-xl bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {loadingMeta && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />}
              {loadingMeta
                ? subMode === 'playlist'
                  ? t.analyzingPlaylist
                  : t.analyzingLink
                : subMode === 'playlist'
                  ? t.analyzePlaylist
                  : t.analyzeLink}
            </button>
            {onOpenOnPhoneDownloader && (
              <button
                type="button"
                onClick={() => onOpenOnPhoneDownloader(url.trim() || undefined)}
                className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-semibold rounded-xl border border-blue-600/40 bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300 hover:bg-blue-100 dark:hover:bg-blue-950/70 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Smartphone className="w-4 h-4" aria-hidden="true" />
                {t.onPhoneDownloadBtn}
              </button>
            )}
          </div>
        </div>

        {/* Supported platforms line */}
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
          <span className="font-medium text-slate-600 dark:text-slate-300">{t.worksWith}</span>
          <span>
            {SUPPORTED_MEDIA_PLATFORMS.map((p) => p.label).join(' · ')} · {t.andMoreSites}
          </span>
        </div>

        {/* Sample quick-fill buttons */}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 pt-1 text-xs text-slate-500 dark:text-slate-400 border-t border-slate-100 dark:border-slate-800/80">
          <span>Quick samples:</span>
          {SAMPLE_URLS.map((s) => (
            <button
              key={s.url}
              type="button"
              onClick={() => {
                setSubMode(s.mode);
                setUrl(s.url);
                void handleInspect(undefined, s.url, s.mode);
              }}
              className="text-blue-600 dark:text-blue-400 hover:underline font-medium cursor-pointer"
            >
              {s.label}
            </button>
          ))}
        </div>

        {/* Compact Compliance Guardrail Personal-Use Notice */}
        <div
          className={`rounded-xl p-3.5 border flex flex-col md:flex-row md:items-center justify-between gap-3 transition-colors ${
            complianceHighlight
              ? 'bg-amber-50 dark:bg-amber-950/30 border-amber-400 dark:border-amber-700'
              : 'bg-slate-50 dark:bg-slate-950 border-slate-200/80 dark:border-slate-800'
          }`}
        >
          <div className="flex items-start gap-2.5">
            <ShieldCheck
              className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0 mt-0.5"
              aria-hidden="true"
            />
            <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
              <strong className="font-semibold text-slate-900 dark:text-white">
                Personal Use &amp; Content Rights:
              </strong>{' '}
              Only download or split content you own, under a permissive license (Creative Commons /
              OpenCourseWare), or with permission. No DRM bypass.
            </p>
          </div>
          <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-800 dark:text-slate-200 shrink-0 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={personalUseConfirmed}
              onChange={(e) => handleComplianceToggle(e.target.checked)}
              className="w-4 h-4 rounded border-slate-300 text-blue-600 focus:ring-blue-600"
            />
            <span>I confirm permitted personal use</span>
          </label>
        </div>

        {error && (
          <div
            role="alert"
            className="flex items-start gap-2.5 p-3.5 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300"
          >
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
            <span>{error}</span>
          </div>
        )}
      </form>

      {/* Skeleton Loader */}
      {loadingMeta && (
        <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 p-6 animate-pulse space-y-5">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <div className="lg:col-span-4 aspect-video rounded-xl bg-slate-200 dark:bg-slate-800" />
            <div className="lg:col-span-8 space-y-3">
              <div className="h-6 w-3/4 rounded bg-slate-200 dark:bg-slate-800" />
              <div className="h-4 w-1/2 rounded bg-slate-200 dark:bg-slate-800" />
              <div className="h-20 w-full rounded bg-slate-100 dark:bg-slate-800/70" />
            </div>
          </div>
          <div className="space-y-2">
            <div className="h-10 w-full rounded-xl bg-slate-100 dark:bg-slate-800/60" />
            <div className="h-10 w-full rounded-xl bg-slate-100 dark:bg-slate-800/60" />
            <div className="h-10 w-full rounded-xl bg-slate-100 dark:bg-slate-800/60" />
          </div>
        </div>
      )}

      {/* Single Video / Course Splitter & Music Mode */}
      {!loadingMeta && videoMeta && subMode !== 'playlist' && (
        <div className="space-y-6">
          {/* Video Metadata Summary Header */}
          <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 p-6">
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
              <div className="lg:col-span-4 rounded-xl overflow-hidden aspect-video bg-slate-100 dark:bg-slate-800">
                <MediaImage
                  src={videoMeta.thumbnail}
                  alt={videoMeta.title}
                  className="w-full h-full object-cover"
                  fallbackTitle={videoMeta.title}
                />
              </div>

              <div className="lg:col-span-8 space-y-2.5">
                <h2
                  dir="auto"
                  className="font-display text-xl font-bold text-slate-900 dark:text-white leading-snug"
                >
                  {videoMeta.title}
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                  <span className="font-semibold text-slate-700 dark:text-slate-200">
                    {videoMeta.platformLabel || 'YouTube'}
                  </span>{' '}
                  · {videoMeta.channel} · Duration {formatDuration(videoMeta.durationSeconds)}
                  {videoMeta.viewCount > 0 ? ` · ${videoMeta.viewCount.toLocaleString()} views` : ''}
                  {chapters.length > 0 ? (
                    <>
                      {' · '}
                      <span className="font-semibold text-blue-600 dark:text-blue-400">
                        {chapters.length} course lessons detected
                      </span>
                    </>
                  ) : null}
                </p>
                {videoMeta.description && (
                  <p
                    dir="auto"
                    className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed line-clamp-2"
                  >
                    {videoMeta.description}
                  </p>
                )}
                {videoMeta.licenseNote && videoMeta.platform && videoMeta.platform !== 'youtube' && (
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {videoMeta.licenseNote}
                  </p>
                )}
              </div>
            </div>
          </div>

          {/* Inline Live Course Split Progress Card */}
          {activeSplitJob && (
            <div className="rounded-2xl bg-white dark:bg-slate-900 border border-blue-500/40 p-5 space-y-3 shadow-xs">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2.5 min-w-0">
                  {activeSplitJob.status === 'completed' ? (
                    <CheckCircle2 className="w-5 h-5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                  ) : activeSplitJob.status === 'failed' ? (
                    <AlertCircle className="w-5 h-5 text-red-600 shrink-0" />
                  ) : (
                    <Loader2 className="w-5 h-5 text-blue-600 animate-spin shrink-0" />
                  )}
                  <div className="min-w-0">
                    <p
                      dir="auto"
                      className="text-sm font-semibold text-slate-900 dark:text-white truncate"
                    >
                      {activeSplitJob.status === 'completed'
                        ? `Course ready — ${selectedChapters.length} ordered lessons created`
                        : activeSplitJob.title}
                    </p>
                    <p dir="auto" className="text-xs text-slate-500 dark:text-slate-400 truncate">
                      {activeSplitJob.error || activeSplitJob.stage}
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                  <span className="font-mono text-xs font-semibold text-slate-700 dark:text-slate-300 tabular-nums">
                    {activeSplitJob.progress}%
                  </span>
                  {activeSplitJob.status === 'completed' && activeSplitJob.outputFilename && (
                    <button
                      type="button"
                      disabled={Boolean(splitDownloadProgress)}
                      onClick={() => {
                        if (splitDownloadProgress) return;
                        const isMulti =
                          activeSplitJob.outputFiles && activeSplitJob.outputFiles.length > 1;
                        void (async () => {
                          try {
                            if (isMulti) {
                              const res = await downloadJobArchiveSafely(
                                activeSplitJob.id,
                                setSplitDownloadProgress
                              );
                              onNotify(
                                `Saved ${res.filename} (${formatBytes(res.sizeBytes)} across ${res.fileCount} files).`
                              );
                            } else {
                              const fname = activeSplitJob.outputFilename!;
                              const res = await downloadFileSafely(
                                `/api/files/${encodeURIComponent(fname)}?download=1`,
                                fname,
                                setSplitDownloadProgress
                              );
                              onNotify(`Saved ${res.filename} (${formatBytes(res.sizeBytes)}).`);
                            }
                          } catch (err) {
                            onNotify(
                              err instanceof Error ? err.message : 'Download failed.',
                              'error'
                            );
                          } finally {
                            setSplitDownloadProgress(null);
                          }
                        })();
                      }}
                      className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-xl whitespace-nowrap cursor-pointer disabled:opacity-75 ${
                        activeSplitJob.outputFiles && activeSplitJob.outputFiles.length > 1
                          ? 'bg-blue-600 text-white hover:bg-blue-700'
                          : 'border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800'
                      }`}
                    >
                      {splitDownloadProgress ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                      ) : (
                        <Download className="w-3.5 h-3.5" aria-hidden="true" />
                      )}
                      {splitDownloadProgress
                        ? splitDownloadProgress.phase === 'preparing'
                          ? 'Preparing ZIP...'
                          : splitDownloadProgress.phase === 'saving'
                            ? 'Saving ZIP...'
                            : `Downloading ${splitDownloadProgress.percent}% (${formatBytes(splitDownloadProgress.loadedBytes)} / ${formatBytes(splitDownloadProgress.totalBytes)})`
                        : activeSplitJob.outputFiles && activeSplitJob.outputFiles.length > 1
                          ? `Download All (${activeSplitJob.outputFiles.length} Media Files .zip)`
                          : 'Download Scripts & Chapters (.zip · No MP4s)'}
                    </button>
                  )}
                  {activeSplitJob.status === 'completed' && createdCourseId && (
                    <button
                      type="button"
                      onClick={() => onOpenCourse(createdCourseId)}
                      className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-xl bg-emerald-600 text-white hover:bg-emerald-700 transition-colors whitespace-nowrap cursor-pointer"
                    >
                      Open Course in Library
                      <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                  )}
                </div>
              </div>
              {typeof activeSplitJob.payload?.downloadNotice === 'string' && (
                <div className="rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200/80 dark:border-amber-900/60 p-4 space-y-3">
                  <p className="text-xs text-amber-900 dark:text-amber-200 leading-relaxed">
                    <strong className="font-semibold">Why you don&apos;t see MP4 video files yet:</strong>{' '}
                    YouTube blocks cloud servers from downloading raw MP4 bytes without authentication
                    (&ldquo;Sign in to confirm you&apos;re not a bot&rdquo;). Pick any option below to
                    export all {selectedChapters.length} real MP4 lesson files:
                  </p>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={cookiesBusy}
                      onClick={() => cookiesInputRef.current?.click()}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                    >
                      <KeyRound className="w-3.5 h-3.5" aria-hidden="true" />
                      {cookiesStatus?.configured
                        ? 'Re-upload cookies.txt'
                        : '1. Upload cookies.txt (Download on Server)'}
                    </button>
                    {cookiesStatus?.configured && (
                      <button
                        type="button"
                        disabled={submittingSplit}
                        onClick={() => void handleSplitCourse()}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                      >
                        <Scissors className="w-3.5 h-3.5" aria-hidden="true" />
                        Retry Real MP4 Download Now
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={uploadingLocalSplit || selectedChapters.length === 0}
                      onClick={() => localVideoInputRef.current?.click()}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg bg-slate-900 dark:bg-white text-white dark:text-slate-900 hover:opacity-90 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                    >
                      <Upload className="w-3.5 h-3.5" aria-hidden="true" />
                      {uploadingLocalSplit
                        ? localUploadPct !== null
                          ? `Uploading ${localUploadPct}%...`
                          : 'Splitting...'
                        : '2. Upload Local MP4 & Split Now'}
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleCopyLocalYtDlpCommand()}
                      className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-lg border border-amber-300 dark:border-amber-800 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-200 hover:bg-amber-100/60 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap"
                    >
                      {copiedCmd ? (
                        <Check className="w-3.5 h-3.5 text-emerald-600" aria-hidden="true" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                      )}
                      {copiedCmd ? 'Copied Command!' : '3. Copy 1-Line Terminal Command'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowCookiesHelp((v) => !v)}
                      className="text-xs font-semibold text-amber-900 dark:text-amber-300 underline cursor-pointer ml-1"
                    >
                      {showCookiesHelp ? 'Hide guide' : 'How to get cookies.txt (30s)'}
                    </button>
                  </div>

                  {showCookiesHelp && (
                    <ol className="text-xs text-amber-900/90 dark:text-amber-200/90 list-decimal pl-5 space-y-1 pt-1 border-t border-amber-200/70 dark:border-amber-900/50">
                      <li>
                        In Chrome/Edge/Firefox while logged into YouTube, install the{' '}
                        <strong className="font-semibold">Get cookies.txt LOCALLY</strong> browser
                        extension and click <strong className="font-semibold">Export</strong> on{' '}
                        <code className="font-mono">youtube.com</code>.
                      </li>
                      <li>
                        Click <strong className="font-semibold">Upload cookies.txt</strong> above,
                        then click <strong className="font-semibold">Retry Real MP4 Download Now</strong>{' '}
                        — StudyStream will download the video and produce a full ZIP of all{' '}
                        {selectedChapters.length} real MP4 files.
                      </li>
                      <li>
                        Or click <strong className="font-semibold">Copy 1-Line Terminal Command</strong>{' '}
                        and paste it into Terminal on your computer (with{' '}
                        <code className="font-mono">yt-dlp</code> + <code className="font-mono">ffmpeg</code>)
                        to download all 18 MP4s straight into a local <code className="font-mono">lessons/</code> folder.
                      </li>
                    </ol>
                  )}
                </div>
              )}
              <div className="h-2 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                <div
                  className={`h-full rounded-full transition-all duration-300 ${
                    activeSplitJob.status === 'completed'
                      ? 'bg-emerald-600'
                      : activeSplitJob.status === 'failed'
                        ? 'bg-red-600'
                        : 'bg-blue-600'
                  }`}
                  style={{ width: `${activeSplitJob.progress}%` }}
                />
              </div>
            </div>
          )}

          {/* Course Chapters & One-Click Lesson Splitter (Single Video Mode) */}
          {subMode === 'single' && (videoMeta.platform === undefined || videoMeta.platform === 'youtube' || chapters.length > 0) && (
            <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 p-6 space-y-5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                  <div className="flex items-center gap-2">
                    <ListOrdered
                      className="w-5 h-5 text-blue-600 dark:text-blue-400 shrink-0"
                      aria-hidden="true"
                    />
                    <h3 className="font-display text-lg font-bold text-slate-900 dark:text-white">
                      Split Course by Video Chapters ({selectedChapters.length} of {chapters.length}{' '}
                      selected)
                    </h3>
                  </div>
                  <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                    Each timestamped chapter becomes an ordered, playable lesson inside your Course
                    Library. Edit any lesson title or H:MM:SS timestamp below.
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => setShowRawTimestamps((v) => !v)}
                    className="px-3 py-1.5 text-xs font-semibold rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                  >
                    {showRawTimestamps ? 'Hide Timestamp Editor' : 'Paste / Edit Raw Timestamps'}
                  </button>
                  <button
                    type="button"
                    onClick={() => onSendToTrimSplit(videoMeta, selectedChapters.length > 0 ? selectedChapters : chapters)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                  >
                    <Scissors className="w-3.5 h-3.5" aria-hidden="true" />
                    Open in Trim &amp; Split Studio
                  </button>
                </div>
              </div>

              {/* Optional Raw Timestamps Paste Drawer */}
              {showRawTimestamps && (
                <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-3">
                  <label
                    htmlFor="raw-course-timestamps"
                    className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
                  >
                    Paste YouTube Timestamps (supports 0:00:00, 07:57, Arabic &amp; English titles)
                  </label>
                  <textarea
                    id="raw-course-timestamps"
                    dir="auto"
                    rows={6}
                    value={rawTimestampsText}
                    onChange={(e) => setRawTimestampsText(e.target.value)}
                    placeholder={`0:00:00 - Lesson 1: Introduction\n0:07:57 - Lesson 2: Core Concepts`}
                    className="w-full p-3 text-xs font-mono rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
                  />
                  <div className="flex items-center justify-end gap-2">
                    <button
                      type="button"
                      onClick={handleApplyRawTimestamps}
                      className="px-4 py-2 text-xs font-semibold rounded-lg bg-slate-900 dark:bg-white text-white dark:text-slate-900 hover:opacity-90 cursor-pointer"
                    >
                      Apply Timestamps ({extractChaptersFromDescription(rawTimestampsText, videoMeta.durationSeconds).length} lines detected)
                    </button>
                  </div>
                </div>
              )}

              {/* Selection Bar */}
              {chapters.length > 0 && (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
                    <div className="flex items-center gap-3">
                      <button
                        type="button"
                        onClick={() => {
                          const all: Record<string, boolean> = {};
                          for (const c of chapters) all[c.id] = true;
                          setSelectedChapterIds(all);
                        }}
                        className="font-semibold text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                      >
                        Select all ({chapters.length})
                      </button>
                      <span className="text-slate-300 dark:text-slate-700">·</span>
                      <button
                        type="button"
                        onClick={() => setSelectedChapterIds({})}
                        className="font-medium text-slate-600 dark:text-slate-400 hover:underline cursor-pointer"
                      >
                        Clear selection
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={handleAddManualChapter}
                      className="inline-flex items-center gap-1 font-semibold text-slate-700 dark:text-slate-300 hover:text-blue-600 dark:hover:text-blue-400 cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                      Add Chapter
                    </button>
                  </div>

                  {/* Chapters Table / Editable Rows */}
                  <div
                    data-testid="detected-chapters-list"
                    className="space-y-2 max-h-[420px] overflow-y-auto pr-1"
                  >
                    {chapters.map((ch, idx) => {
                      const checked = Boolean(selectedChapterIds[ch.id]);
                      const clipLen = Math.max(1, ch.endSeconds - ch.startSeconds);
                      return (
                        <div
                          key={ch.id}
                          className={`p-3 rounded-xl border transition-colors flex flex-wrap md:flex-nowrap items-center gap-3 ${
                            checked
                              ? 'border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60'
                              : 'border-slate-200/50 dark:border-slate-800/50 opacity-60'
                          }`}
                        >
                          <input
                            type="checkbox"
                            aria-label={`Include lesson ${idx + 1}: ${ch.title}`}
                            checked={checked}
                            onChange={(e) =>
                              setSelectedChapterIds((prev) => ({
                                ...prev,
                                [ch.id]: e.target.checked,
                              }))
                            }
                            className="w-4 h-4 rounded border-slate-300 text-blue-600 shrink-0 cursor-pointer"
                          />
                          <span className="font-mono text-xs font-semibold text-blue-600 dark:text-blue-400 tabular-nums w-6 shrink-0">
                            {String(idx + 1).padStart(2, '0')}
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
                            className="flex-1 min-w-[200px] px-3 py-1.5 text-sm font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-600"
                          />
                          <div className="flex items-center gap-1.5 shrink-0">
                            <TimestampField
                              valueSeconds={ch.startSeconds}
                              ariaLabel={`Lesson ${idx + 1} start time`}
                              onCommit={(secs) =>
                                setChapters((prev) =>
                                  prev.map((item) =>
                                    item.id === ch.id ? { ...item, startSeconds: secs } : item
                                  )
                                )
                              }
                            />
                            <span className="text-xs text-slate-400">–</span>
                            <TimestampField
                              valueSeconds={ch.endSeconds}
                              ariaLabel={`Lesson ${idx + 1} end time`}
                              onCommit={(secs) =>
                                setChapters((prev) =>
                                  prev.map((item) =>
                                    item.id === ch.id ? { ...item, endSeconds: secs } : item
                                  )
                                )
                              }
                            />
                            <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400 tabular-nums w-12 text-right">
                              {formatDuration(clipLen)}
                            </span>
                          </div>
                          <button
                            type="button"
                            aria-label={`Remove lesson ${ch.title}`}
                            onClick={() =>
                              setChapters((prev) => prev.filter((item) => item.id !== ch.id))
                            }
                            className="p-1.5 rounded-lg text-slate-400 hover:text-red-600 cursor-pointer shrink-0"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      );
                    })}
                  </div>

                  {/* Course Split Options & Primary Action */}
                  <div className="pt-4 border-t border-slate-100 dark:border-slate-800 space-y-4">
                    <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                      <div className="md:col-span-2">
                        <label
                          htmlFor="split-course-title"
                          className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1"
                        >
                          Course Name in Library
                        </label>
                        <input
                          id="split-course-title"
                          type="text"
                          dir="auto"
                          disabled={Boolean(splitTargetCourseId)}
                          value={splitCourseTitle}
                          onChange={(e) => setSplitCourseTitle(e.target.value)}
                          className="w-full px-3 py-2 text-sm rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white disabled:opacity-50"
                        />
                      </div>
                      <div>
                        <label
                          htmlFor="split-dest-course"
                          className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1"
                        >
                          Destination
                        </label>
                        <select
                          id="split-dest-course"
                          value={splitTargetCourseId}
                          onChange={(e) => setSplitTargetCourseId(e.target.value)}
                          className="w-full px-3 py-2 text-sm rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white"
                        >
                          <option value="">Create New Course</option>
                          {courses.map((c) => (
                            <option key={c.id} value={c.id}>
                              Add to: {c.title}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label
                          htmlFor="split-output-mode"
                          className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1"
                        >
                          Lesson Format
                        </label>
                        <select
                          id="split-output-mode"
                          value={splitOutputMode}
                          onChange={(e) =>
                            setSplitOutputMode(e.target.value as 'video' | 'audio')
                          }
                          className="w-full px-3 py-2 text-sm rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white"
                        >
                          <option value="video">Video Lessons (MP4 · {videoQuality})</option>
                          <option value="audio">Audio Lessons ({audioCodec.toUpperCase()} · {audioBitrate})</option>
                        </select>
                      </div>
                    </div>

                    {/* Direct MP4 Export Options (YouTube cookies.txt OR Local MP4 Upload) */}
                    <div className="rounded-xl p-4 bg-slate-50 dark:bg-slate-950 border border-slate-200/80 dark:border-slate-800 space-y-3">
                      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                        <div className="space-y-0.5">
                          <p className="text-xs font-semibold text-slate-900 dark:text-white flex items-center gap-1.5">
                            <KeyRound className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" aria-hidden="true" />
                            <span>
                              Need downloadable MP4 video files for all {selectedChapters.length} lessons?
                            </span>
                          </p>
                          <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                            {cookiesStatus?.source === 'uploaded' || cookiesStatus?.source === 'env'
                              ? `YouTube cookies.txt connected (${cookiesStatus.cookieCount} entries) — Split & Save below will download and split real MP4/MP3 files via yt-dlp + FFmpeg.`
                              : cookiesStatus?.directDownloadReady || cookiesStatus?.isCloudEnvironment === false
                                ? 'Desktop Speed Mode active — downloads and splits all real MP4/MP3 lessons directly on your computer with zero cookies.txt upload needed (upload cookies.txt only for private or age-restricted videos).'
                                : 'In cloud preview, YouTube blocks raw server downloads. Unzip the Scripts & Chapters pack and double-click Run-Download-Mac.command / Run-Download-Windows.bat (auto-uses your browser), OR upload cookies.txt / a local MP4 below.'}
                          </p>
                        </div>

                        <div className="flex flex-wrap items-center gap-2 shrink-0">
                          <input
                            ref={cookiesInputRef}
                            type="file"
                            accept=".txt,text/plain"
                            className="hidden"
                            onChange={(e) => {
                              const file = e.target.files?.[0];
                              if (file) void handleUploadCookiesFile(file);
                              e.target.value = '';
                            }}
                          />
                          <button
                            type="button"
                            disabled={cookiesBusy}
                            onClick={() => cookiesInputRef.current?.click()}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                          >
                            <KeyRound className="w-3.5 h-3.5" aria-hidden="true" />
                            {cookiesStatus?.source === 'uploaded'
                              ? 'Replace cookies.txt'
                              : cookiesStatus?.directDownloadReady
                                ? 'Optional cookies.txt'
                                : 'Upload cookies.txt'}
                          </button>

                          {cookiesStatus?.configured && cookiesStatus.source === 'uploaded' && (
                            <button
                              type="button"
                              disabled={cookiesBusy}
                              onClick={() => void handleRemoveCookies()}
                              className="px-2.5 py-1.5 text-xs font-medium rounded-lg text-red-600 dark:text-red-400 hover:underline cursor-pointer whitespace-nowrap"
                            >
                              Disconnect
                            </button>
                          )}

                          <input
                            ref={localVideoInputRef}
                            type="file"
                            accept=".mp4,.mkv,.mov,.webm,.avi"
                            className="hidden"
                            onChange={(e) => {
                              const file = e.target.files?.[0];
                              if (file) void handleUploadLocalVideoAndSplit(file);
                              e.target.value = '';
                            }}
                          />
                          <button
                            type="button"
                            disabled={uploadingLocalSplit || selectedChapters.length === 0}
                            onClick={() => localVideoInputRef.current?.click()}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg bg-slate-900 dark:bg-white text-white dark:text-slate-900 hover:opacity-90 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                          >
                            <Upload className="w-3.5 h-3.5" aria-hidden="true" />
                            {uploadingLocalSplit
                              ? localUploadPct !== null
                                ? `Uploading ${localUploadPct}%...`
                                : 'Splitting...'
                              : 'Upload Local MP4 & Split Now'}
                          </button>
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-4">
                      <span className="text-xs text-slate-500 dark:text-slate-400">
                        {cookiesStatus?.directDownloadReady || cookiesStatus?.configured
                          ? 'Downloads real video with 8x fragment acceleration and splits every chapter in parallel via FFmpeg.'
                          : 'Creates all ordered playable YouTube chapter lessons in Course Library (+ local split scripts).'}
                      </span>
                      <button
                        type="button"
                        disabled={submittingSplit || selectedChapters.length === 0}
                        onClick={() => void handleSplitCourse()}
                        className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-semibold rounded-xl bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        <Scissors className="w-4 h-4" aria-hidden="true" />
                        {submittingSplit
                          ? 'Starting Course Split...'
                          : cookiesStatus?.directDownloadReady || cookiesStatus?.configured
                            ? `Download & Split ${selectedChapters.length} Real Lessons`
                            : `Split & Save ${selectedChapters.length} Lessons to Course Library`}
                      </button>
                    </div>
                  </div>
                </>
              )}
            </div>
          )}

          {/* Full Video Download / Music Mode Panel */}
          <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 p-6 space-y-5">
            {subMode === 'single' ? (
              <button
                type="button"
                onClick={() => setShowFullDownloadOptions((v) => !v)}
                className="w-full flex items-center justify-between gap-4 text-left cursor-pointer"
              >
                <div>
                  <h3 className="font-display text-base font-semibold text-slate-900 dark:text-white">
                    {videoMeta.platform && videoMeta.platform !== 'youtube' && chapters.length === 0
                      ? `Download ${videoMeta.platformLabel || 'Video'} (Video / Audio)`
                      : 'Or Download Full Unsplit Video / Audio'}
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    Select resolution (144p – 4K), audio codec, subtitles, and thumbnail extraction.
                  </p>
                </div>
                {showFullDownloadOptions ? (
                  <ChevronUp className="w-4 h-4 text-slate-500 shrink-0" />
                ) : (
                  <ChevronDown className="w-4 h-4 text-slate-500 shrink-0" />
                )}
              </button>
            ) : (
              <div>
                <h3 className="font-display text-base font-semibold text-slate-900 dark:text-white">
                  Music Mode Settings &amp; Auto-Filled ID3 Tags
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Audio-only pipeline with album art metadata and EBU R128 loudness normalization (-16 LUFS).
                </p>
              </div>
            )}

            {(subMode === 'music' || showFullDownloadOptions) && (
              <div className="space-y-5 pt-2 border-t border-slate-100 dark:border-slate-800">
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
                  {subMode === 'single' && (
                    <div>
                      <label
                        htmlFor="video-quality-select"
                        className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
                      >
                        Video Quality
                      </label>
                      <select
                        id="video-quality-select"
                        value={videoQuality}
                        disabled={downloadAsAudioOnly}
                        onChange={(e) => setVideoQuality(e.target.value as VideoQuality)}
                        className="w-full px-3 py-2 text-sm rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white disabled:opacity-50"
                      >
                        {VIDEO_QUALITIES.map((q) => (
                          <option key={q} value={q}>
                            {q === '2160p' ? '4K (2160p)' : q === '1440p' ? '2K (1440p)' : q}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  <div>
                    <label
                      htmlFor="audio-codec-select"
                      className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
                    >
                      Audio Codec
                    </label>
                    <select
                      id="audio-codec-select"
                      value={audioCodec}
                      onChange={(e) => setAudioCodec(e.target.value as AudioCodec)}
                      className="w-full px-3 py-2 text-sm rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white"
                    >
                      {AUDIO_CODECS.map((c) => (
                        <option key={c} value={c}>
                          {c.toUpperCase()}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label
                      htmlFor="audio-bitrate-select"
                      className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
                    >
                      Audio Bitrate
                    </label>
                    <select
                      id="audio-bitrate-select"
                      value={audioBitrate}
                      onChange={(e) => setAudioBitrate(e.target.value as AudioBitrate)}
                      className="w-full px-3 py-2 text-sm rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white"
                    >
                      {AUDIO_BITRATES.map((b) => (
                        <option key={b} value={b}>
                          {b.replace('k', ' kbps')}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label
                      htmlFor="target-course-select"
                      className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
                    >
                      Add to Course (Optional)
                    </label>
                    <select
                      id="target-course-select"
                      value={targetCourseId}
                      onChange={(e) => setTargetCourseId(e.target.value)}
                      className="w-full px-3 py-2 text-sm rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white"
                    >
                      <option value="">Library Files Only</option>
                      {courses.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.title}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {subMode === 'single' ? (
                  <div className="flex flex-wrap items-center gap-6 text-xs text-slate-700 dark:text-slate-300">
                    <label className="inline-flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={downloadAsAudioOnly}
                        onChange={(e) => setDownloadAsAudioOnly(e.target.checked)}
                        className="rounded border-slate-300 text-blue-600"
                      />
                      <span>Audio only</span>
                    </label>
                    <label className="inline-flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={downloadSubtitles}
                        onChange={(e) => setDownloadSubtitles(e.target.checked)}
                        className="rounded border-slate-300 text-blue-600"
                      />
                      <span>Download subtitles (.vtt)</span>
                    </label>
                    <label className="inline-flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={embedSubtitles}
                        onChange={(e) => setEmbedSubtitles(e.target.checked)}
                        className="rounded border-slate-300 text-blue-600"
                      />
                      <span>Embed subtitles in container</span>
                    </label>
                    <label className="inline-flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={extractThumbnail}
                        onChange={(e) => setExtractThumbnail(e.target.checked)}
                        className="rounded border-slate-300 text-blue-600"
                      />
                      <span>Extract thumbnail (.jpg)</span>
                    </label>
                  </div>
                ) : (
                  <div className="space-y-4">
                    <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-300 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={normalizeLoudness}
                        onChange={(e) => setNormalizeLoudness(e.target.checked)}
                        className="rounded border-slate-300 text-blue-600"
                      />
                      <span>Normalize loudness (-16 LUFS)</span>
                    </label>

                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                      {(
                        [
                          ['title', 'Track Title'],
                          ['artist', 'Artist / Channel'],
                          ['album', 'Album'],
                          ['year', 'Year'],
                          ['genre', 'Genre'],
                          ['track', 'Track #'],
                        ] as const
                      ).map(([field, label]) => (
                        <div key={field}>
                          <label
                            htmlFor={`music-id3-${field}`}
                            className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1"
                          >
                            {label}
                          </label>
                          <input
                            id={`music-id3-${field}`}
                            type="text"
                            dir="auto"
                            value={id3Tags[field] || ''}
                            onChange={(e) =>
                              setId3Tags((prev) => ({ ...prev, [field]: e.target.value }))
                            }
                            className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white"
                          />
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                <div className="pt-4 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-4">
                  <button
                    type="button"
                    onClick={onOpenQueue}
                    className="text-xs font-semibold text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white cursor-pointer"
                  >
                    View active jobs in Queue Manager
                  </button>
                  <div className="flex flex-wrap items-center gap-2">
                    {onOpenOnPhoneDownloader && (
                      <button
                        type="button"
                        onClick={() => onOpenOnPhoneDownloader(videoMeta?.url || url.trim() || undefined)}
                        className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-semibold rounded-xl bg-blue-600 text-white hover:bg-blue-700 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        <Smartphone className="w-4 h-4" aria-hidden="true" />
                        {t.onPhoneDownloadBtn}
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => void handleStartDownload()}
                      className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-semibold rounded-xl bg-slate-900 dark:bg-white text-white dark:text-slate-900 hover:opacity-90 disabled:opacity-50 transition-opacity whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <Download className="w-4 h-4" aria-hidden="true" />
                      {submitting
                        ? 'Queueing...'
                        : onOpenOnPhoneDownloader
                          ? t.onPhoneSaveCloudBtn
                          : subMode === 'music'
                            ? 'Download Music Track'
                            : 'Download Full Video'}
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Playlist Preview & One-Click Download */}
      {!loadingMeta && playlistMeta && subMode === 'playlist' && (
        <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 p-6 space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
              <h2
                dir="auto"
                className="font-display text-xl font-bold text-slate-900 dark:text-white"
              >
                {playlistMeta.title}
              </h2>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                {playlistMeta.channel} · {playlistMeta.itemCount} items · Parallel multi-stream download · Order preserved
              </p>
            </div>
            <div className="flex items-center gap-2 text-xs font-mono text-slate-600 dark:text-slate-300 min-w-0">
              <FolderOpen className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" aria-hidden="true" />
              <span className="break-all">{folderName || playlistMeta.folderName}/</span>
            </div>
          </div>

          <div className="space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label
                  htmlFor="pl-folder"
                  className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
                >
                  Output Folder Prefix
                </label>
                <input
                  id="pl-folder"
                  type="text"
                  value={folderName}
                  onChange={(e) => setFolderName(e.target.value)}
                  className="w-full px-3 py-2 text-sm rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white"
                />
              </div>
              <div>
                <label
                  htmlFor="pl-quality"
                  className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
                >
                  Quality for All Items
                </label>
                <select
                  id="pl-quality"
                  value={videoQuality}
                  onChange={(e) => setVideoQuality(e.target.value as VideoQuality)}
                  className="w-full px-3 py-2 text-sm rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white"
                >
                  {VIDEO_QUALITIES.map((q) => (
                    <option key={q} value={q}>
                      {q}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-x-6 gap-y-2 pt-1">
              <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={createPlaylistCourse}
                  onChange={(e) => setCreatePlaylistCourse(e.target.checked)}
                  className="rounded border-slate-300 text-blue-600"
                />
                <span>Auto-create matching Course in Library</span>
              </label>
              <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={playlistDownloadSubtitles}
                  onChange={(e) => setPlaylistDownloadSubtitles(e.target.checked)}
                  className="rounded border-slate-300 text-blue-600"
                />
                <span>Include subtitles (.vtt, slower)</span>
              </label>
            </div>
          </div>

          <div className="divide-y divide-slate-100 dark:divide-slate-800 border-t border-b border-slate-100 dark:border-slate-800">
            {playlistMeta.items.map((item) => (
              <div key={`${item.index}_${item.id}`} className="py-3 flex items-center justify-between gap-4">
                <div className="flex items-center gap-3 min-w-0">
                  <span className="font-mono text-xs text-slate-400 tabular-nums w-6 shrink-0">
                    {String(item.index).padStart(2, '0')}
                  </span>
                  <span
                    dir="auto"
                    className="text-sm font-medium text-slate-900 dark:text-white truncate"
                  >
                    {item.title}
                  </span>
                </div>
                <span className="font-mono text-xs text-slate-500 dark:text-slate-400 tabular-nums shrink-0">
                  {formatDuration(item.durationSeconds)}
                </span>
              </div>
            ))}
          </div>

          <div className="flex items-center justify-end gap-3">
            <button
              type="button"
              disabled={submitting}
              onClick={() => void handleStartDownload()}
              className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-semibold rounded-xl bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50 transition-colors cursor-pointer"
            >
              <CheckCircle2 className="w-4 h-4" aria-hidden="true" />
              {submitting ? 'Queueing Playlist...' : `Download All ${playlistMeta.itemCount} Items`}
            </button>
          </div>
        </div>
      )}

      {/* Recent Video & Audio Downloads with Save + Delete */}
      {(() => {
        const recentVideoJobs = jobs
          .filter(
            (j) =>
              j.type === 'youtube_download' ||
              j.type === 'playlist_download' ||
              j.type === 'youtube_course_split'
          )
          .slice(0, 8);
        if (recentVideoJobs.length === 0) return null;
        return (
          <section className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 p-6 space-y-4">
            <div className="flex items-center justify-between gap-4">
              <h2 className="font-display text-base font-semibold text-slate-900 dark:text-white">
                Recent Video &amp; Audio Downloads ({recentVideoJobs.length})
              </h2>
            </div>
            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {recentVideoJobs.map((job) => {
                const resolvedOutputs = resolveJobOutputDisplayNames(job, courses);
                const hasMulti = resolvedOutputs.length > 1;
                const createdCourseId = resolveJobCourseId(job, courses);
                const missingCount = getPlaylistMissingCount(job);
                const displayProgress = getJobDisplayProgress(job);
                const isActive = job.status === 'running' || job.status === 'queued';
                const isPartialPlaylist = job.status === 'completed' && missingCount > 0;
                const canResumePlaylistMissing = !isActive && missingCount > 0;
                const canRetryFailed =
                  (job.status === 'failed' || job.status === 'cancelled') && !canResumePlaylistMissing;
                return (
                  <div
                    key={job.id}
                    className="py-3 first:pt-0 last:pb-0 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex items-center gap-2 min-w-0">
                        {isPartialPlaylist ? (
                          <AlertCircle
                            className="w-4 h-4 text-amber-500 dark:text-amber-400 shrink-0"
                            aria-hidden="true"
                          />
                        ) : job.status === 'completed' ? (
                          <CheckCircle2
                            className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0"
                            aria-hidden="true"
                          />
                        ) : job.status === 'failed' || job.status === 'cancelled' ? (
                          <AlertCircle
                            className="w-4 h-4 text-red-600 dark:text-red-400 shrink-0"
                            aria-hidden="true"
                          />
                        ) : (
                          <Loader2
                            className="w-4 h-4 text-blue-600 dark:text-blue-400 animate-spin shrink-0"
                            aria-hidden="true"
                          />
                        )}
                        <p dir="auto" className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                          {job.title}
                        </p>
                        {canResumePlaylistMissing && (
                          <span className="text-[11px] font-semibold text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/50 border border-amber-200 dark:border-amber-800 px-2 py-0.5 rounded-md shrink-0 tabular-nums">
                            {missingCount} missed
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                        {isPartialPlaylist ? 'partial' : job.status} · {displayProgress}% · {job.stage}
                        {job.outputSizeBytes ? ` · ${formatBytes(job.outputSizeBytes)}` : ''}
                      </p>
                      {job.error && (
                        <p className="text-xs text-red-600 dark:text-red-400">{job.error}</p>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      {canResumePlaylistMissing && (
                        <button
                          type="button"
                          disabled={retryingJobId === job.id}
                          title={`Resume downloading the ${missingCount} missing playlist video${missingCount === 1 ? '' : 's'}`}
                          onClick={() => {
                            setRetryingJobId(job.id);
                            void (async () => {
                              try {
                                const res = await api.retryJob(job.id);
                                onJobQueued(res.job);
                                onNotify(
                                  `Resuming download for ${missingCount} missing playlist video${missingCount === 1 ? '' : 's'} (keeping existing downloads).`
                                );
                              } catch (err) {
                                onNotify(
                                  err instanceof Error
                                    ? err.message
                                    : 'Could not resume missing videos.',
                                  'error'
                                );
                              } finally {
                                setRetryingJobId((curr) => (curr === job.id ? null : curr));
                              }
                            })();
                          }}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg bg-amber-600 text-white hover:bg-amber-700 disabled:opacity-50 cursor-pointer whitespace-nowrap shadow-xs"
                        >
                          <RotateCcw
                            className={`w-3.5 h-3.5 ${retryingJobId === job.id ? 'animate-spin' : ''}`}
                            aria-hidden="true"
                          />
                          {retryingJobId === job.id
                            ? 'Resuming...'
                            : `Resume Missing (${missingCount})`}
                        </button>
                      )}
                      {canRetryFailed && (
                        <button
                          type="button"
                          disabled={retryingJobId === job.id}
                          onClick={() => {
                            setRetryingJobId(job.id);
                            void (async () => {
                              try {
                                const res = await api.retryJob(job.id);
                                onJobQueued(res.job);
                                onNotify('Re-queued download to resume.');
                              } catch (err) {
                                onNotify(
                                  err instanceof Error ? err.message : 'Could not resume download.',
                                  'error'
                                );
                              } finally {
                                setRetryingJobId((curr) => (curr === job.id ? null : curr));
                              }
                            })();
                          }}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                        >
                          <RotateCcw
                            className={`w-3.5 h-3.5 ${retryingJobId === job.id ? 'animate-spin' : ''}`}
                            aria-hidden="true"
                          />
                          {retryingJobId === job.id ? 'Resuming...' : 'Resume'}
                        </button>
                      )}
                      {job.status === 'completed' && createdCourseId && (
                        <button
                          type="button"
                          onClick={() => onOpenCourse(createdCourseId)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg bg-emerald-600 text-white hover:bg-emerald-700 cursor-pointer whitespace-nowrap"
                        >
                          <BookOpen className="w-3.5 h-3.5" aria-hidden="true" />
                          Open Course
                        </button>
                      )}
                      {job.status === 'completed' && job.outputFilename && (
                        <button
                          type="button"
                          disabled={downloadingJobId === job.id}
                          onClick={() => {
                            setDownloadingJobId(job.id);
                            setRecentDownloadProgress({
                              phase: 'preparing',
                              loadedBytes: 0,
                              totalBytes: 0,
                              percent: 0,
                            });
                            void (async () => {
                              try {
                                if (hasMulti) {
                                  const saved = await downloadJobArchiveSafely(
                                    job.id,
                                    setRecentDownloadProgress
                                  );
                                  onNotify(`Saved ${saved.filename} (${saved.fileCount} files).`);
                                } else {
                                  const fname = job.outputFilename!;
                                  const cleanSingle = resolvedOutputs[0]?.downloadFilename || fname;
                                  const nameQuery =
                                    cleanSingle !== fname
                                      ? `&name=${encodeURIComponent(cleanSingle)}`
                                      : '';
                                  const saved = await downloadFileSafely(
                                    `/api/files/${encodeURIComponent(fname)}?download=1${nameQuery}`,
                                    cleanSingle,
                                    setRecentDownloadProgress
                                  );
                                  onNotify(`Saved ${saved.filename} (${formatBytes(saved.sizeBytes)}).`);
                                }
                              } catch (err) {
                                onNotify(
                                  err instanceof Error ? err.message : 'Download failed.',
                                  'error'
                                );
                              } finally {
                                setDownloadingJobId((curr) => (curr === job.id ? null : curr));
                                setRecentDownloadProgress(null);
                              }
                            })();
                          }}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50 whitespace-nowrap cursor-pointer"
                        >
                          <Download className="w-3.5 h-3.5" aria-hidden="true" />
                          {downloadingJobId === job.id
                            ? recentDownloadProgress?.phase === 'preparing'
                              ? 'Preparing ZIP...'
                              : recentDownloadProgress?.phase === 'saving'
                                ? 'Saving ZIP...'
                                : recentDownloadProgress && recentDownloadProgress.totalBytes > 0
                                  ? `Downloading ${recentDownloadProgress.percent}%`
                                  : 'Downloading...'
                            : hasMulti
                              ? `Download All (${job.outputFiles?.length} ZIP)`
                              : `Download ${job.outputFilename.split('.').pop()?.toUpperCase()}`}
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={deletingJobId === job.id}
                        onClick={() => {
                          setDeletingJobId(job.id);
                          void (async () => {
                            try {
                              if (onDeleteJob) {
                                await onDeleteJob(job.id);
                              } else {
                                await api.deleteJob(job.id);
                                onNotify('Removed item from download list.');
                              }
                            } catch (err) {
                              onNotify(
                                err instanceof Error ? err.message : 'Could not delete item.',
                                'error'
                              );
                            } finally {
                              setDeletingJobId((curr) => (curr === job.id ? null : curr));
                            }
                          })();
                        }}
                        aria-label={`Delete ${job.title} from download list`}
                        title="Delete from download list"
                        className="p-1.5 rounded-lg text-slate-400 hover:text-red-600 dark:hover:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 disabled:opacity-50 transition-colors cursor-pointer"
                      >
                        <Trash2 className="w-4 h-4" aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        );
      })()}
    </div>
  );
}
