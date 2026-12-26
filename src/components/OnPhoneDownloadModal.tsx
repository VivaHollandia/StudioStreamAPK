import {
  AlertCircle,
  CheckCircle2,
  Download,
  Loader2,
  Music,
  Smartphone,
  Video,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import {
  cancelOnPhoneDownload,
  extractFirstMediaUrl,
  startOnPhoneDownload,
  subscribeOnPhoneDownloadProgress,
  type OnPhoneAudioCodec,
  type OnPhoneDownloadMode,
  type OnPhoneDownloadProgressEvent,
  type OnPhoneVideoQuality,
} from '../lib/native-android-downloader';

interface OnPhoneDownloadModalProps {
  open: boolean;
  initialUrl?: string;
  onClose: () => void;
  onNotify: (message: string, tone?: 'info' | 'error') => void;
}

const QUALITIES: OnPhoneVideoQuality[] = ['1080p', '720p', '480p', '360p'];

export function OnPhoneDownloadModal({
  open,
  initialUrl,
  onClose,
  onNotify,
}: OnPhoneDownloadModalProps) {
  const [url, setUrl] = useState(initialUrl || '');
  const [mode, setMode] = useState<OnPhoneDownloadMode>('video');
  const [quality, setQuality] = useState<OnPhoneVideoQuality>('720p');
  const [audioCodec, setAudioCodec] = useState<OnPhoneAudioCodec>('mp3');
  const [allowPlaylist, setAllowPlaylist] = useState(false);

  const [running, setRunning] = useState(false);
  const [progressEvent, setProgressEvent] = useState<OnPhoneDownloadProgressEvent | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [savedFiles, setSavedFiles] = useState<string[]>([]);

  useEffect(() => {
    if (initialUrl) {
      setUrl(initialUrl);
      setAllowPlaylist(/[?&]list=/.test(initialUrl) && !/[?&]v=/.test(initialUrl));
    }
  }, [initialUrl]);

  useEffect(() => {
    if (!open) return;
    return subscribeOnPhoneDownloadProgress((evt) => {
      setProgressEvent(evt);
      if (evt.status === 'completed') {
        setRunning(false);
        if (evt.files && evt.files.length > 0) {
          setSavedFiles(evt.files);
        }
      } else if (evt.status === 'error' || evt.status === 'cancelled') {
        setRunning(false);
        if (evt.error) setError(evt.error);
      }
    });
  }, [open]);

  const looksLikePlaylist = useMemo(() => /[?&]list=/.test(url), [url]);

  if (!open) return null;

  async function handleStart(e: React.FormEvent) {
    e.preventDefault();
    const cleaned = extractFirstMediaUrl(url);
    if (!cleaned) {
      setError('Paste a valid YouTube or video URL starting with https://');
      return;
    }
    setError(null);
    setSavedFiles([]);
    setRunning(true);
    setProgressEvent({
      processId: '',
      status: 'initializing',
      progress: 2,
      line: 'Starting on-phone download...',
      outputFolder: 'Download/StudyStream',
    });

    try {
      const res = await startOnPhoneDownload({
        url: cleaned,
        mode,
        quality,
        audioCodec,
        allowPlaylist: looksLikePlaylist && allowPlaylist,
      });
      setSavedFiles(res.files || []);
      setProgressEvent({
        processId: res.processId,
        status: 'completed',
        progress: 100,
        line: `Saved ${res.fileCount} file${res.fileCount === 1 ? '' : 's'} to ${res.outputFolder}`,
        outputFolder: res.outputFolder,
        files: res.files,
      });
      onNotify(
        `Saved ${res.fileCount} file${res.fileCount === 1 ? '' : 's'} to ${res.outputFolder}.`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'On-phone download failed.';
      setError(msg);
      onNotify(msg, 'error');
    } finally {
      setRunning(false);
    }
  }

  async function handleCancel() {
    await cancelOnPhoneDownload(progressEvent?.processId);
    setRunning(false);
    setProgressEvent(null);
    onNotify('Cancelled on-phone download.');
  }

  const pct = typeof progressEvent?.progress === 'number' ? progressEvent.progress : 0;

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
      onClick={() => {
        if (!running) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="On-Phone YouTube Downloader"
        className="w-full sm:max-w-lg rounded-t-2xl sm:rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 sm:p-6 shadow-xl space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-blue-600/10 text-blue-600 dark:text-blue-400 flex items-center justify-center shrink-0">
              <Smartphone className="w-4 h-4" aria-hidden="true" />
            </div>
            <div>
              <h2 className="font-display text-base font-bold text-slate-900 dark:text-white">
                Download Directly on Phone
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Uses your phone&apos;s own connection (no cookies.txt or PC needed). Saves to{' '}
                <code className="font-mono">Download/StudyStream</code>.
              </p>
            </div>
          </div>
          <button
            type="button"
            aria-label="Close on-phone downloader"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={(e) => void handleStart(e)} className="space-y-4">
          <div>
            <label
              htmlFor="onphone-url-input"
              className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
            >
              YouTube or Video URL
            </label>
            <input
              id="onphone-url-input"
              type="url"
              value={url}
              disabled={running}
              onChange={(e) => {
                const next = e.target.value;
                setUrl(next);
                if (/[?&]list=/.test(next) && !/[?&]v=/.test(next)) {
                  setAllowPlaylist(true);
                }
              }}
              placeholder="https://youtube.com/watch?v=... or share from YouTube"
              className="w-full px-3.5 py-2.5 text-sm rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-600 disabled:opacity-60"
            />
          </div>

          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              disabled={running}
              onClick={() => setMode('video')}
              className={`flex items-center justify-center gap-2 px-3 py-2.5 rounded-xl border text-xs font-semibold cursor-pointer transition-colors ${
                mode === 'video'
                  ? 'border-blue-600 bg-blue-600 text-white'
                  : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300'
              }`}
            >
              <Video className="w-4 h-4" aria-hidden="true" />
              Video (MP4)
            </button>
            <button
              type="button"
              disabled={running}
              onClick={() => setMode('audio')}
              className={`flex items-center justify-center gap-2 px-3 py-2.5 rounded-xl border text-xs font-semibold cursor-pointer transition-colors ${
                mode === 'audio'
                  ? 'border-blue-600 bg-blue-600 text-white'
                  : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300'
              }`}
            >
              <Music className="w-4 h-4" aria-hidden="true" />
              Audio (MP3 / M4A)
            </button>
          </div>

          {mode === 'video' ? (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-medium text-slate-600 dark:text-slate-400">Quality:</span>
              {QUALITIES.map((q) => (
                <button
                  key={q}
                  type="button"
                  disabled={running}
                  onClick={() => setQuality(q)}
                  className={`px-2.5 py-1 text-xs font-mono font-semibold rounded-lg border cursor-pointer ${
                    quality === q
                      ? 'border-blue-600 bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300'
                      : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400'
                  }`}
                >
                  {q}
                </button>
              ))}
            </div>
          ) : (
            <div className="flex items-center gap-2">
              <span className="text-xs font-medium text-slate-600 dark:text-slate-400">Format:</span>
              {(['mp3', 'm4a'] as OnPhoneAudioCodec[]).map((fmt) => (
                <button
                  key={fmt}
                  type="button"
                  disabled={running}
                  onClick={() => setAudioCodec(fmt)}
                  className={`px-3 py-1 text-xs font-mono font-semibold uppercase rounded-lg border cursor-pointer ${
                    audioCodec === fmt
                      ? 'border-blue-600 bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300'
                      : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400'
                  }`}
                >
                  {fmt}
                </button>
              ))}
            </div>
          )}

          {looksLikePlaylist && (
            <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={allowPlaylist}
                disabled={running}
                onChange={(e) => setAllowPlaylist(e.target.checked)}
                className="w-4 h-4 rounded border-slate-300 text-blue-600"
              />
              <span>Download entire playlist on phone (keep app open while running)</span>
            </label>
          )}

          {running && (
            <div className="rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 p-3.5 space-y-2">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="inline-flex items-center gap-1.5 font-semibold text-slate-800 dark:text-slate-200">
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-600" aria-hidden="true" />
                  {progressEvent?.status === 'saving'
                    ? 'Saving to Download/StudyStream...'
                    : progressEvent?.status === 'initializing'
                      ? 'Starting download engine...'
                      : 'Downloading on phone...'}
                </span>
                <span className="font-mono font-semibold tabular-nums text-blue-600 dark:text-blue-400">
                  {pct}%
                </span>
              </div>
              <div className="h-2 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                <div
                  className="h-full bg-blue-600 transition-all duration-200 rounded-full"
                  style={{ width: `${Math.max(3, Math.min(100, pct))}%` }}
                />
              </div>
              {progressEvent?.line && (
                <p className="text-[11px] font-mono text-slate-500 dark:text-slate-400 truncate">
                  {progressEvent.line}
                </p>
              )}
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Keep StudyStream open until the download finishes.
              </p>
            </div>
          )}

          {error && (
            <div
              role="alert"
              className="flex items-start gap-2 p-3 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300"
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
              <span className="break-words">{error}</span>
            </div>
          )}

          {!running && savedFiles.length > 0 && (
            <div className="rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900/60 p-3.5 space-y-1.5">
              <div className="flex items-center gap-2 text-xs font-semibold text-emerald-800 dark:text-emerald-300">
                <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>
                  Saved {savedFiles.length} file{savedFiles.length === 1 ? '' : 's'} to{' '}
                  <code className="font-mono">Download/StudyStream</code>
                </span>
              </div>
              <ul className="text-[11px] text-emerald-700 dark:text-emerald-300/90 space-y-0.5 max-h-24 overflow-y-auto">
                {savedFiles.slice(0, 8).map((fname) => (
                  <li key={fname} className="truncate font-mono">
                    {fname}
                  </li>
                ))}
                {savedFiles.length > 8 && (
                  <li>…and {savedFiles.length - 8} more</li>
                )}
              </ul>
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-1">
            {running ? (
              <button
                type="button"
                onClick={() => void handleCancel()}
                className="px-4 py-2 text-xs font-semibold rounded-xl border border-red-300 dark:border-red-800 text-red-700 dark:text-red-300 hover:bg-red-50 dark:hover:bg-red-950/40 cursor-pointer"
              >
                Cancel Download
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={onClose}
                  className="px-3.5 py-2 text-xs font-semibold rounded-xl border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                >
                  Close
                </button>
                <button
                  type="submit"
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-xl bg-blue-600 text-white hover:bg-blue-700 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" aria-hidden="true" />
                  Download {mode === 'audio' ? audioCodec.toUpperCase() : `MP4 (${quality})`}
                </button>
              </>
            )}
          </div>
        </form>
      </div>
    </div>
  );
}
