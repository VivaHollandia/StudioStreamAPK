import {
  AlertCircle,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  Download,
  FileArchive,
  KeyRound,
  Loader2,
  RefreshCw,
  RotateCcw,
  Scissors,
  Search,
  Trash2,
  Upload,
  XCircle,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import {
  downloadFileSafely,
  downloadJobArchiveSafely,
  type DownloadProgress,
} from '../lib/download';
import {
  formatBytes,
  getJobDisplayProgress,
  getPlaylistMissingCount,
  resolveJobCourseId,
  resolveJobOutputDisplayNames,
} from '../lib/media-utils';
import type { Course, MediaFileItem, MediaJob, YouTubeCookiesStatus } from '../lib/types';

interface QueueHistoryViewProps {
  jobs: MediaJob[];
  files: MediaFileItem[];
  courses?: Course[];
  onJobQueued?: (job: MediaJob) => void;
  onRefreshJobs: () => Promise<void>;
  onOpenCourse: (courseId: string) => void;
  onNotify: (msg: string, tone?: 'info' | 'error') => void;
}

export function QueueHistoryView({
  jobs,
  files,
  courses = [],
  onJobQueued,
  onRefreshJobs,
  onOpenCourse,
  onNotify,
}: QueueHistoryViewProps) {
  const [filter, setFilter] = useState<'all' | 'active' | 'completed' | 'failed'>('all');
  const [query, setQuery] = useState('');
  const [expandedJobs, setExpandedJobs] = useState<Record<string, boolean>>({});
  const [cookiesStatus, setCookiesStatus] = useState<YouTubeCookiesStatus | null>(null);
  const [busyJobId, setBusyJobId] = useState<string | null>(null);
  const [copiedJobId, setCopiedJobId] = useState<string | null>(null);
  const [downloadProgress, setDownloadProgress] = useState<Record<string, DownloadProgress>>({});
  const cookiesTargetJobRef = useRef<MediaJob | null>(null);
  const localVideoTargetJobRef = useRef<MediaJob | null>(null);
  const cookiesInputRef = useRef<HTMLInputElement | null>(null);
  const localVideoInputRef = useRef<HTMLInputElement | null>(null);

  async function handleDownloadJobZip(job: MediaJob) {
    const key = `zip:${job.id}`;
    if (downloadProgress[key]) return;
    try {
      const result = await downloadJobArchiveSafely(job.id, (progress) => {
        setDownloadProgress((prev) => ({ ...prev, [key]: progress }));
      });
      onNotify(
        `Saved ${result.filename} (${formatBytes(result.sizeBytes)} across ${result.fileCount} files).`
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'ZIP download failed.', 'error');
    } finally {
      setDownloadProgress((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
    }
  }

  async function handleDownloadSingleFile(
    filename: string,
    keyOverride?: string,
    displayName?: string
  ) {
    const key = keyOverride || `file:${filename}`;
    if (downloadProgress[key]) return;
    try {
      const nameQuery = displayName ? `&name=${encodeURIComponent(displayName)}` : '';
      const url = `/api/files/${encodeURIComponent(filename)}?download=1${nameQuery}`;
      const result = await downloadFileSafely(url, displayName || filename, (progress) => {
        setDownloadProgress((prev) => ({ ...prev, [key]: progress }));
      });
      onNotify(`Saved ${result.filename} (${formatBytes(result.sizeBytes)}).`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'File download failed.', 'error');
    } finally {
      setDownloadProgress((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
    }
  }

  useEffect(() => {
    api
      .getYouTubeCookiesStatus()
      .then(setCookiesStatus)
      .catch(() => {});
  }, []);

  const fileSizeMap = new Map<string, number>();
  for (const f of files) {
    fileSizeMap.set(f.filename, f.sizeBytes);
  }

  const filtered = jobs.filter((job) => {
    if (filter === 'active' && job.status !== 'running' && job.status !== 'queued') return false;
    if (filter === 'completed' && job.status !== 'completed') return false;
    if (
      filter === 'failed' &&
      job.status !== 'failed' &&
      job.status !== 'cancelled' &&
      getPlaylistMissingCount(job) <= 0
    ) {
      return false;
    }
    if (query.trim()) {
      const q = query.trim().toLowerCase();
      return (
        job.title.toLowerCase().includes(q) ||
        job.source.toLowerCase().includes(q) ||
        (job.outputFilename || '').toLowerCase().includes(q)
      );
    }
    return true;
  });

  async function handleCancel(id: string) {
    try {
      await api.cancelJob(id);
      await onRefreshJobs();
      onNotify('Job cancelled.');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not cancel job.', 'error');
    }
  }

  async function handleRetry(id: string, missingCount = 0) {
    setBusyJobId(id);
    try {
      await api.retryJob(id);
      await onRefreshJobs();
      onNotify(
        missingCount > 0
          ? `Resuming download for the ${missingCount} missing playlist video${missingCount === 1 ? '' : 's'} (keeping existing downloads).`
          : 'Job re-queued to resume download.'
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not retry job.', 'error');
    } finally {
      setBusyJobId((curr) => (curr === id ? null : curr));
    }
  }

  async function handleDelete(id: string) {
    try {
      await api.deleteJob(id);
      await onRefreshJobs();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not delete history entry.', 'error');
    }
  }

  async function handleCookiesUploadAndRetry(file: File, targetJob: MediaJob) {
    setBusyJobId(targetJob.id);
    try {
      const text = await file.text();
      const updated = await api.saveYouTubeCookies(text);
      setCookiesStatus(updated);
      await api.retryJob(targetJob.id);
      await onRefreshJobs();
      onNotify(
        `Connected cookies.txt (${updated.cookieCount} entries) and started downloading real MP4 files.`
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Invalid cookies.txt file.', 'error');
    } finally {
      setBusyJobId(null);
    }
  }

  async function handleLocalVideoUploadAndSplit(file: File, targetJob: MediaJob) {
    setBusyJobId(targetJob.id);
    try {
      let lastBucket = -1;
      const uploaded = await api.uploadMedia(file, (info) => {
        const bucket = Math.floor(info.percent / 25);
        if (bucket > lastBucket && info.percent > 0 && info.percent < 100) {
          lastBucket = bucket;
          onNotify(`Uploading ${file.name}… ${info.percent}%`);
        }
      });
      const rawChapters = Array.isArray(targetJob.payload?.chapters)
        ? (targetJob.payload.chapters as Array<{
            title: string;
            startSeconds: number;
            endSeconds: number;
          }>)
        : [];
      const res = await api.splitMedia({
        sourceFilename: uploaded.filename,
        mode: rawChapters.length > 0 ? 'chapters' : 'fixed',
        lessonMode: true,
        courseId:
          typeof targetJob.payload?.createdCourseId === 'string'
            ? targetJob.payload.createdCourseId
            : undefined,
        courseTitle:
          typeof targetJob.payload?.courseTitle === 'string'
            ? targetJob.payload.courseTitle
            : targetJob.title.replace(/^Split Course:\s*/i, ''),
        moduleTitle: 'Offline MP4 Lessons',
        chapters: rawChapters.length > 0 ? rawChapters : undefined,
      });
      onJobQueued?.(res.job);
      await onRefreshJobs();
      onNotify(
        `Uploaded ${file.name} — splitting into real downloadable MP4 lesson files via FFmpeg.`
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Local MP4 upload or split failed.', 'error');
    } finally {
      setBusyJobId(null);
    }
  }

  async function handleCopyTerminalCommand(job: MediaJob) {
    const url = typeof job.payload?.url === 'string' ? job.payload.url : job.source;
    const mode = job.payload?.mode === 'audio' ? 'audio' : 'video';
    const quality = String(job.payload?.videoQuality || '720p').replace('p', '');
    const audioCodec = String(job.payload?.audioCodec || 'mp3');
    const audioBitrate = String(job.payload?.audioBitrate || '192k');
    const fmtFlag =
      mode === 'video'
        ? `-f "bestvideo[height<=${quality}]+bestaudio/best[height<=${quality}]/best" --merge-output-format mp4`
        : `-x --audio-format ${audioCodec === 'aac' ? 'm4a' : audioCodec} --audio-quality ${audioBitrate}`;
    const cmd = `yt-dlp --no-playlist --split-chapters ${fmtFlag} -o "chapter:lessons/%(section_number)02d_%(section_title)s.%(ext)s" "${url}"`;
    try {
      await navigator.clipboard.writeText(cmd);
      setCopiedJobId(job.id);
      onNotify('Copied 1-line yt-dlp chapter-split command to clipboard.');
      setTimeout(() => setCopiedJobId((curr) => (curr === job.id ? null : curr)), 2500);
    } catch {
      onNotify('Download the Scripts & Chapters ZIP to run the split script locally.', 'info');
    }
  }

  return (
    <div className="space-y-6">
      {/* Hidden shared file inputs for inline Queue actions */}
      <input
        ref={cookiesInputRef}
        type="file"
        accept=".txt,text/plain"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          const targetJob = cookiesTargetJobRef.current;
          if (file && targetJob) {
            void handleCookiesUploadAndRetry(file, targetJob);
          }
          e.target.value = '';
        }}
      />
      <input
        ref={localVideoInputRef}
        type="file"
        accept=".mp4,.mkv,.mov,.webm,.avi"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          const targetJob = localVideoTargetJobRef.current;
          if (file && targetJob) {
            void handleLocalVideoUploadAndSplit(file, targetJob);
          }
          e.target.value = '';
        }}
      />

      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-white">
            Queue Manager &amp; History
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            Monitor live FFmpeg and extraction jobs, download full multi-file ZIP archives or individual lessons, and retry or remove tasks.
          </p>
        </div>

        <div
          role="tablist"
          aria-label="Job status filter"
          className="flex flex-wrap sm:inline-flex items-center gap-1 p-1 rounded-xl bg-slate-200/70 dark:bg-slate-800/90 w-full sm:w-auto max-w-full"
        >
          {(
            [
              ['all', 'All'],
              ['active', 'Active'],
              ['completed', 'Completed'],
              ['failed', 'Failed / Cancelled'],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              role="tab"
              type="button"
              aria-selected={filter === key}
              onClick={() => setFilter(key)}
              className={`flex-1 sm:flex-initial px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap text-center cursor-pointer ${
                filter === key
                  ? 'bg-white dark:bg-slate-950 text-slate-900 dark:text-white shadow-sm'
                  : 'text-slate-600 dark:text-slate-300'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Search Bar */}
      <div className="relative max-w-md">
        <Search
          className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
          aria-hidden="true"
        />
        <input
          type="search"
          aria-label="Filter jobs history"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search downloads, conversions, filenames..."
          className="w-full pl-10 pr-4 py-2 text-sm rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
        />
      </div>

      {filtered.length === 0 ? (
        <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 p-12 text-center">
          <p className="text-base font-semibold text-slate-900 dark:text-white">
            No matching queue entries
          </p>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Start a download, format conversion, or chapter split to see live progress and history here.
          </p>
        </div>
      ) : (
        <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 divide-y divide-slate-100 dark:divide-slate-800">
          {filtered.map((job) => {
            const isActive = job.status === 'running' || job.status === 'queued';
            const resolvedOutputs = resolveJobOutputDisplayNames(job, courses);
            const outputList = resolvedOutputs.map((item) => item.rawFilename);
            const isMultiFile = outputList.length > 1;
            const isExpanded = Boolean(expandedJobs[job.id]);
            const createdCourseId = resolveJobCourseId(job, courses);
            const downloadNotice =
              typeof job.payload?.downloadNotice === 'string'
                ? job.payload.downloadNotice
                : undefined;
            const singleExactSize =
              !isMultiFile && job.outputFilename
                ? fileSizeMap.get(job.outputFilename) ?? job.outputSizeBytes
                : job.outputSizeBytes;
            const isSplitPackZip = Boolean(
              !isMultiFile &&
                (job.payload?.packKind === 'scripts-only' ||
                  job.outputFilename?.toLowerCase().endsWith('.zip'))
            );
            const isBusy = busyJobId === job.id;
            const missingCount = getPlaylistMissingCount(job);
            const displayProgress = getJobDisplayProgress(job);
            const isPartialPlaylist = job.status === 'completed' && missingCount > 0;
            const canResumePlaylistMissing = !isActive && missingCount > 0;

            return (
              <div key={job.id} className="p-5 space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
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
                        <Clock
                          className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0"
                          aria-hidden="true"
                        />
                      )}
                      <h2
                        dir="auto"
                        className="text-sm font-semibold text-slate-900 dark:text-white truncate"
                      >
                        {job.title}
                      </h2>
                      {canResumePlaylistMissing && (
                        <span className="text-[11px] font-semibold text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/50 border border-amber-200 dark:border-amber-800 px-2 py-0.5 rounded-md shrink-0 tabular-nums">
                          {missingCount} missed
                        </span>
                      )}
                    </div>
                    <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                      {isPartialPlaylist ? 'PARTIAL' : job.status.toUpperCase()} · {job.stage}
                      {singleExactSize ? ` · ${formatBytes(singleExactSize)}` : ''}
                      {isMultiFile ? ` total across ${outputList.length} media files` : ''}
                    </p>
                    {job.error && (
                      <p className="mt-1 text-xs text-red-600 dark:text-red-400">{job.error}</p>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {isActive && (
                      <button
                        type="button"
                        onClick={() => void handleCancel(job.id)}
                        className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold rounded-lg border border-red-300 dark:border-red-800 text-red-700 dark:text-red-300 hover:bg-red-50 dark:hover:bg-red-950/40 cursor-pointer"
                      >
                        <XCircle className="w-3.5 h-3.5" aria-hidden="true" />
                        Cancel
                      </button>
                    )}

                    {canResumePlaylistMissing && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleRetry(job.id, missingCount)}
                        title={`Resume downloading the ${missingCount} missing playlist video${missingCount === 1 ? '' : 's'}`}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg bg-amber-600 text-white hover:bg-amber-700 disabled:opacity-50 cursor-pointer whitespace-nowrap shadow-xs"
                      >
                        <RotateCcw
                          className={`w-3.5 h-3.5 ${isBusy ? 'animate-spin' : ''}`}
                          aria-hidden="true"
                        />
                        {isBusy ? 'Resuming...' : `Resume Missing (${missingCount})`}
                      </button>
                    )}

                    {(job.status === 'failed' || job.status === 'cancelled') &&
                      !canResumePlaylistMissing && (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleRetry(job.id)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                        >
                          <RotateCcw
                            className={`w-3.5 h-3.5 ${isBusy ? 'animate-spin' : ''}`}
                            aria-hidden="true"
                          />
                          {isBusy ? 'Resuming...' : 'Resume / Retry'}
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

                    {job.status === 'completed' && isMultiFile && (() => {
                      const zipProg = downloadProgress[`zip:${job.id}`];
                      return (
                        <>
                          <button
                            type="button"
                            disabled={Boolean(zipProg)}
                            onClick={() => void handleDownloadJobZip(job)}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-75 whitespace-nowrap cursor-pointer"
                          >
                            {zipProg ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                            ) : (
                              <FileArchive className="w-3.5 h-3.5" aria-hidden="true" />
                            )}
                            {zipProg
                              ? zipProg.phase === 'preparing'
                                ? 'Preparing ZIP...'
                                : zipProg.phase === 'saving'
                                  ? 'Saving ZIP...'
                                  : `Downloading ${zipProg.percent}% (${formatBytes(zipProg.loadedBytes)} / ${formatBytes(zipProg.totalBytes)})`
                              : `Download All (${outputList.length} Media Files .zip)`}
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedJobs((prev) => ({ ...prev, [job.id]: !prev[job.id] }))
                            }
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap"
                          >
                            <span>Files ({outputList.length})</span>
                            {isExpanded ? (
                              <ChevronUp className="w-3.5 h-3.5" />
                            ) : (
                              <ChevronDown className="w-3.5 h-3.5" />
                            )}
                          </button>
                        </>
                      );
                    })()}

                    {job.status === 'completed' && !isMultiFile && job.outputFilename && (() => {
                      const fileKey = `jobfile:${job.id}`;
                      const fileProg = downloadProgress[fileKey];
                      const singleCleanName = resolvedOutputs[0]?.downloadFilename;
                      return (
                        <button
                          type="button"
                          disabled={Boolean(fileProg)}
                          onClick={() =>
                            void handleDownloadSingleFile(
                              job.outputFilename!,
                              fileKey,
                              singleCleanName
                            )
                          }
                          className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg whitespace-nowrap cursor-pointer disabled:opacity-75 ${
                            isSplitPackZip
                              ? 'border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800'
                              : 'bg-blue-600 text-white hover:bg-blue-700'
                          }`}
                        >
                          {fileProg ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                          ) : (
                            <Download className="w-3.5 h-3.5" aria-hidden="true" />
                          )}
                          {fileProg
                            ? fileProg.phase === 'downloading'
                              ? `Downloading ${fileProg.percent}%`
                              : 'Saving...'
                            : isSplitPackZip
                              ? `Scripts & Chapters (.zip · ${singleExactSize ? formatBytes(singleExactSize) : ''} · No MP4s)`
                              : `Save File${singleExactSize ? ` (${formatBytes(singleExactSize)})` : ''}`}
                        </button>
                      );
                    })()}

                    {job.status === 'completed' && job.subtitleFilename && (
                      <button
                        type="button"
                        onClick={() =>
                          void handleDownloadSingleFile(
                            job.subtitleFilename!,
                            `vtt:${job.id}`
                          )
                        }
                        className="px-2.5 py-1.5 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                      >
                        .VTT
                      </button>
                    )}

                    <button
                      type="button"
                      aria-label={`Remove job ${job.title}`}
                      onClick={() => void handleDelete(job.id)}
                      className="p-1.5 rounded-lg text-slate-400 hover:text-red-600 cursor-pointer"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                {/* Inline MP4 Export Actions for scripts-only YouTube course splits */}
                {job.status === 'completed' && isSplitPackZip && (
                  <div className="rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200/80 dark:border-amber-900/60 p-3.5 space-y-2.5">
                    <p className="text-xs text-amber-900 dark:text-amber-200 leading-relaxed">
                      {downloadNotice ||
                        'No MP4 videos are inside this small ZIP (YouTube blocks raw video downloads from cloud server IPs without authentication). Choose an option below to export real MP4 lesson files:'}
                    </p>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => {
                          cookiesTargetJobRef.current = job;
                          cookiesInputRef.current?.click();
                        }}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                      >
                        <KeyRound className="w-3.5 h-3.5" aria-hidden="true" />
                        {isBusy
                          ? 'Working...'
                          : cookiesStatus?.configured
                            ? 'Replace cookies.txt & Retry'
                            : '1. Upload cookies.txt & Retry MP4s'}
                      </button>

                      {(cookiesStatus?.configured || cookiesStatus?.directDownloadReady) &&
                        job.type === 'youtube_course_split' && (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleRetry(job.id)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                        >
                          <Scissors className="w-3.5 h-3.5" aria-hidden="true" />
                          Retry Real MP4 Download
                        </button>
                      )}

                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => {
                          localVideoTargetJobRef.current = job;
                          localVideoInputRef.current?.click();
                        }}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg bg-slate-900 dark:bg-white text-white dark:text-slate-900 hover:opacity-90 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                      >
                        <Upload className="w-3.5 h-3.5" aria-hidden="true" />
                        2. Upload Local MP4 &amp; Split
                      </button>

                      <button
                        type="button"
                        onClick={() => void handleCopyTerminalCommand(job)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg border border-amber-300 dark:border-amber-800 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-200 hover:bg-amber-100/60 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap"
                      >
                        {copiedJobId === job.id ? (
                          <Check className="w-3.5 h-3.5 text-emerald-600" aria-hidden="true" />
                        ) : (
                          <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                        )}
                        {copiedJobId === job.id
                          ? 'Copied Command!'
                          : '3. Copy 1-Line Terminal Command'}
                      </button>
                    </div>
                  </div>
                )}

                {/* Progress Bar */}
                <div className="flex items-center gap-3">
                  <div className="flex-1 h-1.5 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                    <div
                      className={`h-full rounded-full transition-all duration-200 ${
                        job.status === 'failed' || job.status === 'cancelled'
                          ? 'bg-red-500'
                          : isPartialPlaylist
                            ? 'bg-amber-500'
                            : job.status === 'completed'
                              ? 'bg-emerald-600 dark:bg-emerald-500'
                              : 'bg-blue-600 dark:bg-blue-500'
                      }`}
                      style={{ width: `${displayProgress}%` }}
                    />
                  </div>
                  <span className="font-mono text-xs text-slate-500 dark:text-slate-400 tabular-nums w-10 text-right">
                    {displayProgress}%
                  </span>
                </div>

                {/* Expanded Individual Files Drawer for Multi-File Jobs */}
                {isMultiFile && isExpanded && (
                  <div className="mt-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200/80 dark:border-slate-800 divide-y divide-slate-200/60 dark:divide-slate-800/80 max-h-64 overflow-y-auto">
                    {resolvedOutputs.map((item, idx) => {
                      const fname = item.rawFilename;
                      const fSize = fileSizeMap.get(fname);
                      const chapterTitle = item.displayTitle;
                      const idxPad = String(idx + 1).padStart(2, '0');
                      const cleanDownloadName = item.downloadFilename;
                      return (
                        <div
                          key={`${job.id}_${fname}`}
                          className="px-3.5 py-2 flex items-center justify-between gap-3 text-xs"
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <span className="font-mono text-slate-400 tabular-nums w-5 shrink-0">
                              {idxPad}
                            </span>
                            <span
                              dir="auto"
                              title={cleanDownloadName}
                              className={
                                chapterTitle
                                  ? 'font-medium text-slate-800 dark:text-slate-200 truncate'
                                  : 'font-mono text-slate-800 dark:text-slate-200 truncate'
                              }
                            >
                              {chapterTitle || fname}
                            </span>
                          </div>
                          <div className="flex items-center gap-3 shrink-0">
                            {fSize !== undefined && (
                              <span className="font-mono text-slate-500 dark:text-slate-400 tabular-nums">
                                {formatBytes(fSize)}
                              </span>
                            )}
                            {(() => {
                              const itemKey = `item:${job.id}:${fname}`;
                              const itemProg = downloadProgress[itemKey];
                              return (
                                <button
                                  type="button"
                                  disabled={Boolean(itemProg)}
                                  onClick={() =>
                                    void handleDownloadSingleFile(
                                      fname,
                                      itemKey,
                                      cleanDownloadName
                                    )
                                  }
                                  className="inline-flex items-center gap-1 font-semibold text-blue-600 dark:text-blue-400 hover:underline whitespace-nowrap cursor-pointer disabled:opacity-60"
                                >
                                  {itemProg ? (
                                    <>
                                      <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
                                      {itemProg.phase === 'downloading'
                                        ? `${itemProg.percent}%`
                                        : 'Saving...'}
                                    </>
                                  ) : (
                                    'Save'
                                  )}
                                </button>
                              );
                            })()}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
