import {
  AlertCircle,
  Download,
  FileArchive,
  FileAudio,
  FileSpreadsheet,
  Layers,
  Loader2,
  Trash2,
  Upload,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { api } from '../lib/api';
import { downloadFileSafely, downloadJobArchiveSafely } from '../lib/download';
import { formatBytes } from '../lib/media-utils';
import type {
  AudioBitrate,
  ID3Tags,
  MediaFileItem,
  MediaFormat,
  MediaJob,
  QualityPreset,
} from '../lib/types';
import { AUDIO_ONLY_FORMATS, SUPPORTED_FORMATS } from '../lib/validation';

interface ConverterViewProps {
  files: MediaFileItem[];
  jobs: MediaJob[];
  onJobQueued: (job: MediaJob) => void;
  onDeleteJob?: (jobId: string) => Promise<void> | void;
  onRefreshFiles: () => void;
  onOpenDocsConverter?: () => void;
  onNotify: (msg: string, tone?: 'info' | 'error') => void;
}

const BITRATES: AudioBitrate[] = ['128k', '192k', '256k', '320k'];
const MEDIA_JOB_TYPES = new Set([
  'mp4_to_mp3',
  'convert',
  'youtube_download',
  'playlist_download',
  'youtube_course_split',
  'trim',
  'split',
  'gif',
  'thumbnail',
]);

export function ConverterView({
  files,
  jobs,
  onJobQueued,
  onDeleteJob,
  onRefreshFiles,
  onOpenDocsConverter,
  onNotify,
}: ConverterViewProps) {
  const mediaFiles = useMemo(
    () => files.filter((f) => f.kind === 'video' || f.kind === 'audio'),
    [files]
  );
  const [mode, setMode] = useState<'mp4-to-mp3' | 'universal'>('mp4-to-mp3');

  const [selectedFiles, setSelectedFiles] = useState<string[]>(
    mediaFiles[0] ? [mediaFiles[0].filename] : []
  );

  useEffect(() => {
    setSelectedFiles((prev) => {
      if (prev.length === 0) {
        return mediaFiles[0] ? [mediaFiles[0].filename] : [];
      }
      const stillPresent = prev.filter((name) => mediaFiles.some((f) => f.filename === name));
      if (stillPresent.length > 0) return stillPresent;
      return mediaFiles[0] ? [mediaFiles[0].filename] : [];
    });
  }, [mediaFiles]);
  const [targetFormat, setTargetFormat] = useState<MediaFormat>('mp3');
  const [preset, setPreset] = useState<QualityPreset>('balanced');
  const [audioBitrate, setAudioBitrate] = useState<AudioBitrate>('192k');
  const [videoCodec, setVideoCodec] = useState<'auto' | 'libx264' | 'libx265' | 'libvpx-vp9'>('auto');
  const [resolution, setResolution] = useState<
    'original' | '1920x1080' | '1280x720' | '854x480' | '640x360'
  >('original');
  const [fps, setFps] = useState<string>('');
  const [normalizeLoudness, setNormalizeLoudness] = useState(false);
  const [id3, setId3] = useState<ID3Tags>({
    title: '',
    artist: '',
    album: '',
    year: '2026',
    genre: 'Education',
  });

  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<{
    percent: number;
    loadedBytes: number;
    totalBytes: number;
  } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [deletingFile, setDeletingFile] = useState<string | null>(null);
  const [deletingJobId, setDeletingJobId] = useState<string | null>(null);
  const [downloadingJobId, setDownloadingJobId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const recentMediaJobs = useMemo(
    () => jobs.filter((j) => MEDIA_JOB_TYPES.has(j.type)).slice(0, 10),
    [jobs]
  );

  const effectiveFormat: MediaFormat = mode === 'mp4-to-mp3' ? 'mp3' : targetFormat;
  const isAudioOutput = AUDIO_ONLY_FORMATS.has(effectiveFormat);

  function toggleFile(filename: string) {
    if (mode === 'mp4-to-mp3') {
      setSelectedFiles([filename]);
      return;
    }
    setSelectedFiles((prev) =>
      prev.includes(filename) ? prev.filter((f) => f !== filename) : [...prev, filename]
    );
  }

  async function handleDeleteMediaFile(filename: string) {
    setDeletingFile(filename);
    setError(null);
    try {
      await api.deleteFile(filename);
      setSelectedFiles((prev) => prev.filter((name) => name !== filename));
      onRefreshFiles();
      onNotify(`Deleted ${filename}.`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : `Could not delete ${filename}.`, 'error');
    } finally {
      setDeletingFile((curr) => (curr === filename ? null : curr));
    }
  }

  async function handleDeleteDownloadJob(jobId: string) {
    setDeletingJobId(jobId);
    try {
      if (onDeleteJob) {
        await onDeleteJob(jobId);
      } else {
        await api.deleteJob(jobId);
        onNotify('Removed item from download list.');
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not delete item.', 'error');
    } finally {
      setDeletingJobId((curr) => (curr === jobId ? null : curr));
    }
  }

  async function handleDownloadOutput(job: MediaJob) {
    if (!job.outputFilename) return;
    setDownloadingJobId(job.id);
    try {
      const saved = await downloadFileSafely(
        `/api/files/${encodeURIComponent(job.outputFilename)}?download=1`,
        job.outputFilename
      );
      onNotify(`Saved ${saved.filename} (${formatBytes(saved.sizeBytes)}).`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Download failed.', 'error');
    } finally {
      setDownloadingJobId((curr) => (curr === job.id ? null : curr));
    }
  }

  async function handleDownloadZip(jobId: string) {
    setDownloadingJobId(`${jobId}:zip`);
    try {
      const saved = await downloadJobArchiveSafely(jobId);
      onNotify(`Saved ${saved.filename} (${saved.fileCount} files).`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'ZIP archive download failed.', 'error');
    } finally {
      setDownloadingJobId((curr) => (curr === `${jobId}:zip` ? null : curr));
    }
  }

  async function handleFileUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    setUploading(true);
    setUploadProgress({ percent: 0, loadedBytes: 0, totalBytes: file.size });
    try {
      const uploaded = await api.uploadMedia(file, (info) => setUploadProgress(info));
      onRefreshFiles();
      setSelectedFiles((prev) =>
        mode === 'mp4-to-mp3' ? [uploaded.filename] : [...prev, uploaded.filename]
      );
      onNotify(`Uploaded ${uploaded.filename}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Upload failed.';
      setError(msg);
      onNotify(msg, 'error');
    } finally {
      setUploading(false);
      setUploadProgress(null);
      e.target.value = '';
    }
  }

  async function handleConvert() {
    setError(null);
    const activeSelection =
      selectedFiles.length > 0
        ? selectedFiles
        : mediaFiles[0]
          ? [mediaFiles[0].filename]
          : [];

    if (activeSelection.length === 0) {
      setError('Please select or upload at least one media file to convert.');
      return;
    }

    setSubmitting(true);
    try {
      const parsedFps = fps.trim() ? Number(fps.trim()) : undefined;
      if (parsedFps !== undefined && (Number.isNaN(parsedFps) || parsedFps < 5 || parsedFps > 60)) {
        setError('Frame rate (FPS) must be between 5 and 60.');
        setSubmitting(false);
        return;
      }

      if (activeSelection.length === 1) {
        const res = await api.convertMedia({
          sourceFilename: activeSelection[0],
          targetFormat: effectiveFormat,
          preset,
          audioBitrate,
          videoCodec,
          resolution,
          fps: parsedFps,
          normalizeLoudness,
          id3Tags: id3,
        });
        onJobQueued(res.job);
        onNotify(`Conversion queued: ${activeSelection[0]} → ${effectiveFormat.toUpperCase()}`);
      } else {
        const res = await api.batchConvertMedia(
          activeSelection.map((sourceFilename) => ({
            sourceFilename,
            targetFormat: effectiveFormat,
            preset,
            audioBitrate,
            videoCodec,
            resolution,
            fps: parsedFps,
            normalizeLoudness,
            id3Tags: id3,
          }))
        );
        res.jobs.forEach(onJobQueued);
        onNotify(`Queued ${res.jobs.length} batch conversion jobs to ${effectiveFormat.toUpperCase()}.`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not queue conversion.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="space-y-6 min-w-0">
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 min-w-0">
        <div className="min-w-0">
          <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-white">
            Media Converter
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            Extract MP3 audio with ID3 tags or batch-transcode across 12 audio and video formats using native FFmpeg.
          </p>
        </div>

        <div
          role="tablist"
          aria-label="Converter mode"
          className="flex flex-wrap sm:inline-flex items-center gap-1 p-1 rounded-xl bg-slate-200/70 dark:bg-slate-800/90 w-full sm:w-auto max-w-full"
        >
          <button
            role="tab"
            type="button"
            aria-selected={mode === 'mp4-to-mp3'}
            onClick={() => {
              setMode('mp4-to-mp3');
              setTargetFormat('mp3');
            }}
            className={`flex-1 sm:flex-initial inline-flex items-center justify-center gap-1.5 px-3 py-2 sm:py-1.5 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
              mode === 'mp4-to-mp3'
                ? 'bg-white dark:bg-slate-950 text-slate-900 dark:text-white shadow-sm'
                : 'text-slate-600 dark:text-slate-300'
            }`}
          >
            <FileAudio className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            MP4 to MP3
          </button>
          <button
            role="tab"
            type="button"
            aria-selected={mode === 'universal'}
            onClick={() => setMode('universal')}
            className={`flex-1 sm:flex-initial inline-flex items-center justify-center gap-1.5 px-3 py-2 sm:py-1.5 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
              mode === 'universal'
                ? 'bg-white dark:bg-slate-950 text-slate-900 dark:text-white shadow-sm'
                : 'text-slate-600 dark:text-slate-300'
            }`}
          >
            <Layers className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            Universal &amp; Batch
          </button>
          {onOpenDocsConverter && (
            <button
              role="tab"
              type="button"
              aria-selected={false}
              onClick={onOpenDocsConverter}
              className="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 px-3 py-2 sm:py-1.5 text-xs font-semibold rounded-lg text-blue-600 dark:text-blue-400 hover:bg-white/70 dark:hover:bg-slate-950/60 transition-colors whitespace-nowrap cursor-pointer"
            >
              <FileSpreadsheet className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              Excel, Word, PDF &amp; Images
            </button>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 sm:gap-6 min-w-0">
        {/* Left: File picker + upload */}
        <div className="lg:col-span-5 min-w-0 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 p-4 sm:p-6 space-y-4">
          <div className="flex flex-wrap sm:flex-nowrap items-start sm:items-center justify-between gap-3">
            <div className="min-w-0 flex-1">
              <h2 className="font-display text-base font-semibold text-slate-900 dark:text-white">
                Source Media ({selectedFiles.length} selected)
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {mode === 'universal'
                  ? 'Select multiple files for batch conversion or upload local media.'
                  : 'Choose a library video or upload an MP4 to extract MP3.'}
              </p>
            </div>
            <label className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap shrink-0">
              {uploading ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-600" aria-hidden="true" />
              ) : (
                <Upload className="w-3.5 h-3.5" aria-hidden="true" />
              )}
              {uploading
                ? uploadProgress
                  ? `${uploadProgress.percent}%`
                  : 'Uploading...'
                : 'Upload File'}
              <input
                type="file"
                accept="video/*,audio/*,.mkv,.webm,.flac,.ogg,.opus"
                onChange={handleFileUpload}
                disabled={uploading}
                className="sr-only"
              />
            </label>
          </div>
          {uploading && uploadProgress && (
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

          {mediaFiles.length === 0 ? (
            <div className="py-10 text-center border border-dashed border-slate-200 dark:border-slate-800 rounded-xl">
              <p className="text-sm font-medium text-slate-700 dark:text-slate-300">No media files yet</p>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                Upload a video/audio file or download a lecture first.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800 max-h-[380px] overflow-y-auto">
              {mediaFiles.map((file) => {
                const checked = selectedFiles.includes(file.filename);
                return (
                  <div
                    key={file.filename}
                    className={`py-3 px-2 flex items-center justify-between gap-3 rounded-lg transition-colors ${
                      checked ? 'bg-blue-50/70 dark:bg-blue-950/30' : 'hover:bg-slate-50 dark:hover:bg-slate-800/50'
                    }`}
                  >
                    <label className="flex items-center gap-3 min-w-0 flex-1 cursor-pointer">
                      <input
                        type={mode === 'universal' ? 'checkbox' : 'radio'}
                        name="convert-source-file"
                        checked={checked}
                        onChange={() => toggleFile(file.filename)}
                        className="rounded border-slate-300 text-blue-600"
                      />
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-slate-900 dark:text-white truncate">
                          {file.filename}
                        </p>
                        <p className="text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                          {file.extension.toUpperCase()} · {formatBytes(file.sizeBytes)}
                        </p>
                      </div>
                    </label>
                    <button
                      type="button"
                      disabled={deletingFile === file.filename}
                      onClick={() => void handleDeleteMediaFile(file.filename)}
                      aria-label={`Delete media file ${file.filename}`}
                      title={`Delete ${file.filename}`}
                      className="p-1.5 rounded-lg text-slate-400 hover:text-red-600 dark:hover:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 disabled:opacity-50 transition-colors shrink-0 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Right: Encoding & ID3 Settings */}
        <div className="lg:col-span-7 min-w-0 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 p-4 sm:p-6 space-y-6">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {mode === 'universal' && (
              <div>
                <label
                  htmlFor="conv-format"
                  className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
                >
                  Target Format (12 Supported)
                </label>
                <select
                  id="conv-format"
                  value={targetFormat}
                  onChange={(e) => setTargetFormat(e.target.value as MediaFormat)}
                  className="w-full px-3 py-2 text-sm rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white"
                >
                  {SUPPORTED_FORMATS.map((fmt) => (
                    <option key={fmt} value={fmt}>
                      {fmt.toUpperCase()} {AUDIO_ONLY_FORMATS.has(fmt) ? '(Audio)' : fmt === 'gif' ? '(Animation)' : '(Video)'}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div>
              <label
                htmlFor="conv-bitrate"
                className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
              >
                Audio Bitrate
              </label>
              <select
                id="conv-bitrate"
                value={audioBitrate}
                onChange={(e) => setAudioBitrate(e.target.value as AudioBitrate)}
                className="w-full px-3 py-2 text-sm rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white"
              >
                {BITRATES.map((b) => (
                  <option key={b} value={b}>
                    {b.replace('k', ' kbps')}
                  </option>
                ))}
              </select>
            </div>

            {mode === 'universal' && (
              <div>
                <label
                  htmlFor="conv-preset"
                  className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
                >
                  Quality Preset
                </label>
                <select
                  id="conv-preset"
                  value={preset}
                  onChange={(e) => setPreset(e.target.value as QualityPreset)}
                  className="w-full px-3 py-2 text-sm rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white"
                >
                  <option value="high">High Quality (Archive)</option>
                  <option value="balanced">Balanced (Recommended)</option>
                  <option value="small">Small File Size (Compact)</option>
                </select>
              </div>
            )}

            {mode === 'universal' && !isAudioOutput && effectiveFormat !== 'gif' && (
              <>
                <div>
                  <label
                    htmlFor="conv-codec"
                    className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
                  >
                    Video Codec
                  </label>
                  <select
                    id="conv-codec"
                    value={videoCodec}
                    onChange={(e) =>
                      setVideoCodec(e.target.value as 'auto' | 'libx264' | 'libx265' | 'libvpx-vp9')
                    }
                    className="w-full px-3 py-2 text-sm rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white"
                  >
                    <option value="auto">Auto (Best for container)</option>
                    <option value="libx264">H.264 (libx264)</option>
                    <option value="libx265">H.265 / HEVC (libx265)</option>
                    <option value="libvpx-vp9">VP9 (libvpx-vp9)</option>
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="conv-res"
                    className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
                  >
                    Resolution
                  </label>
                  <select
                    id="conv-res"
                    value={resolution}
                    onChange={(e) =>
                      setResolution(
                        e.target.value as
                          | 'original'
                          | '1920x1080'
                          | '1280x720'
                          | '854x480'
                          | '640x360'
                      )
                    }
                    className="w-full px-3 py-2 text-sm rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white"
                  >
                    <option value="original">Keep Original</option>
                    <option value="1920x1080">1080p (1920×1080)</option>
                    <option value="1280x720">720p (1280×720)</option>
                    <option value="854x480">480p (854×480)</option>
                    <option value="640x360">360p (640×360)</option>
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="conv-fps"
                    className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
                  >
                    Frame Rate (Optional FPS)
                  </label>
                  <input
                    id="conv-fps"
                    type="number"
                    min={5}
                    max={60}
                    placeholder="Original"
                    value={fps}
                    onChange={(e) => setFps(e.target.value)}
                    className="w-full px-3 py-2 text-sm rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white"
                  />
                </div>
              </>
            )}
          </div>

          {/* ID3 Metadata Tags */}
          <div className="pt-4 border-t border-slate-100 dark:border-slate-800 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                Optional ID3 / Container Metadata Tags
              </h3>
              <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={normalizeLoudness}
                  onChange={(e) => setNormalizeLoudness(e.target.checked)}
                  className="rounded border-slate-300 text-blue-600"
                />
                <span>Normalize loudness (-16 LUFS)</span>
              </label>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {(
                [
                  ['title', 'Title'],
                  ['artist', 'Artist / Instructor'],
                  ['album', 'Album / Course'],
                  ['year', 'Year'],
                  ['genre', 'Genre'],
                ] as const
              ).map(([field, label]) => (
                <div key={field}>
                  <label
                    htmlFor={`conv-id3-${field}`}
                    className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1"
                  >
                    {label}
                  </label>
                  <input
                    id={`conv-id3-${field}`}
                    type="text"
                    value={id3[field] || ''}
                    onChange={(e) => setId3((prev) => ({ ...prev, [field]: e.target.value }))}
                    placeholder={label}
                    className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white"
                  />
                </div>
              ))}
            </div>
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

          <div className="pt-4 border-t border-slate-100 dark:border-slate-800 flex items-center justify-end">
            <button
              type="button"
              disabled={submitting}
              onClick={handleConvert}
              className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-5 py-2.5 text-sm font-semibold rounded-xl bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50 transition-colors cursor-pointer"
            >
              {submitting
                ? 'Starting FFmpeg...'
                : selectedFiles.length > 1
                  ? `Batch Convert ${selectedFiles.length} Files to ${effectiveFormat.toUpperCase()}`
                  : `Convert to ${effectiveFormat.toUpperCase()}`}
            </button>
          </div>
        </div>
      </div>

      {/* Live Video & Audio Downloads / Conversions List */}
      <section className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 p-4 sm:p-6 space-y-4">
        <div className="flex items-center justify-between gap-4">
          <h2 className="font-display text-base font-semibold text-slate-900 dark:text-white">
            Converted &amp; Downloaded Videos / Audio ({recentMediaJobs.length})
          </h2>
        </div>

        {recentMediaJobs.length === 0 ? (
          <p className="text-xs text-slate-500 dark:text-slate-400 py-4">
            No video or audio downloads or conversions yet. Convert a media file above or download from YouTube to see ready-to-save files here.
          </p>
        ) : (
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {recentMediaJobs.map((job) => {
              const hasMulti = Boolean(job.outputFiles && job.outputFiles.length > 1);
              return (
                <div
                  key={job.id}
                  className="py-3 first:pt-0 last:pb-0 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                >
                  <div className="min-w-0 space-y-0.5">
                    <p dir="auto" className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                      {job.title}
                    </p>
                    <p className="text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                      {job.status} · {job.progress}% · {job.stage}
                      {job.outputSizeBytes ? ` · ${formatBytes(job.outputSizeBytes)}` : ''}
                    </p>
                    {job.error && (
                      <p className="text-xs text-red-600 dark:text-red-400">{job.error}</p>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {job.status === 'completed' && job.outputFilename && (
                      <>
                        <button
                          type="button"
                          disabled={downloadingJobId === job.id}
                          onClick={() => void handleDownloadOutput(job)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50 whitespace-nowrap cursor-pointer"
                        >
                          <Download className="w-3.5 h-3.5" aria-hidden="true" />
                          {downloadingJobId === job.id
                            ? 'Downloading...'
                            : `Download ${hasMulti ? 'First' : job.outputFilename.split('.').pop()?.toUpperCase()}`}
                        </button>
                        {hasMulti && (
                          <button
                            type="button"
                            disabled={downloadingJobId === `${job.id}:zip`}
                            onClick={() => void handleDownloadZip(job.id)}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg border border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap cursor-pointer"
                          >
                            <FileArchive className="w-3.5 h-3.5" aria-hidden="true" />
                            {downloadingJobId === `${job.id}:zip`
                              ? 'Packing ZIP...'
                              : `Download All (${job.outputFiles?.length} ZIP)`}
                          </button>
                        )}
                      </>
                    )}
                    <button
                      type="button"
                      disabled={deletingJobId === job.id}
                      onClick={() => void handleDeleteDownloadJob(job.id)}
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
        )}
      </section>
    </div>
  );
}
