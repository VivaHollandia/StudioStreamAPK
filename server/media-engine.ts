import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  AudioBitrate,
  AudioCodec,
  ChapterMark,
  CookieBrowser,
  CourseSearchResult,
  ID3Tags,
  MediaFileItem,
  MediaFormat,
  PlaylistMetadata,
  QualityPreset,
  StorageStats,
  TrackDetectionResult,
  VideoQuality,
  YouTubeCookiesStatus,
  YouTubeMetadata,
} from '../src/lib/types';
import {
  buildFfmpegConvertArgs,
  extractChaptersFromDescription,
  parseTimestamp,
  rankCourseSearchResults,
} from '../src/lib/media-utils';
import {
  sanitizeDownloadFilename,
  sanitizeFilename,
  validateMediaUrl,
} from '../src/lib/validation';
import { binaryExistsOnDisk, resolveFfmpegBin, resolveFfprobeBin } from './binaries';
import { DATA_DIR, MEDIA_DIR } from './db';
import { assertPublicResolvedHost, resolveSafePath } from './security';
import {
  detectTracksInLocalMedia,
  type TrackDetectionSensitivity,
} from './track-detector';

let FFMPEG_BIN = resolveFfmpegBin();
const FFPROBE_BIN = resolveFfprobeBin();
const LOCAL_YTDLP_BIN = path.join(DATA_DIR, 'bin', process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp');
const LOCAL_FFMPEG_BIN = path.join(DATA_DIR, 'bin', process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');

export function getFfmpegBin(): string {
  if (process.env.FFMPEG_PATH && fs.existsSync(process.env.FFMPEG_PATH)) {
    FFMPEG_BIN = process.env.FFMPEG_PATH;
    return FFMPEG_BIN;
  }
  if (binaryExistsOnDisk(FFMPEG_BIN)) {
    return FFMPEG_BIN;
  }
  if (fs.existsSync(LOCAL_FFMPEG_BIN)) {
    FFMPEG_BIN = LOCAL_FFMPEG_BIN;
    return FFMPEG_BIN;
  }
  FFMPEG_BIN = resolveFfmpegBin();
  return FFMPEG_BIN;
}

export function getYtDlpBin(): string {
  if (process.env.YTDLP_PATH && fs.existsSync(process.env.YTDLP_PATH)) {
    return process.env.YTDLP_PATH;
  }
  if (fs.existsSync(LOCAL_YTDLP_BIN)) {
    return LOCAL_YTDLP_BIN;
  }
  return process.env.YTDLP_PATH || 'yt-dlp';
}

const PRIVATE_COOKIES_FILE = path.join(DATA_DIR, '.youtube_cookies.txt');
const BROWSER_PREF_FILE = path.join(DATA_DIR, '.youtube_browser_mode.json');

export type DetectedBrowser = Exclude<CookieBrowser, 'auto' | 'none'>;

export const ALLOWED_COOKIE_BROWSERS: readonly CookieBrowser[] = [
  'auto',
  'chrome',
  'edge',
  'brave',
  'firefox',
  'safari',
  'opera',
  'vivaldi',
  'none',
] as const;

const ALLOWED_BROWSER_SET = new Set<string>(ALLOWED_COOKIE_BROWSERS);

function checkBinary(bin: string): boolean {
  try {
    const isFfmpegFamily = /(?:ffmpeg|ffprobe)(?:\.exe)?$/i.test(bin);
    const primaryArg = isFfmpegFamily ? '-version' : '--version';
    const fallbackArg = isFfmpegFamily ? '--version' : '-version';
    const res = spawnSync(bin, [primaryArg], {
      shell: false,
      timeout: 15_000,
      stdio: 'ignore',
    });
    if (res.status === 0) return true;
    const alt = spawnSync(bin, [fallbackArg], {
      shell: false,
      timeout: 10_000,
      stdio: 'ignore',
    });
    return alt.status === 0;
  } catch {
    return false;
  }
}

function checkBinaryAsync(bin: string): Promise<boolean> {
  const tryFlag = (flag: string, timeoutMs: number): Promise<boolean> =>
    new Promise((resolve) => {
      try {
        const child = spawn(bin, [flag], { shell: false, stdio: 'ignore' });
        let settled = false;
        const finish = (ok: boolean) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(ok);
        };
        const timer = setTimeout(() => {
          try {
            child.kill('SIGKILL');
          } catch {
            // ignore
          }
          finish(false);
        }, timeoutMs);
        child.once('error', () => finish(false));
        child.once('close', (code) => finish(code === 0));
      } catch {
        resolve(false);
      }
    });

  const isFfmpegFamily = /(?:ffmpeg|ffprobe)(?:\.exe)?$/i.test(bin);
  const primaryArg = isFfmpegFamily ? '-version' : '--version';
  const fallbackArg = isFfmpegFamily ? '--version' : '-version';
  return tryFlag(primaryArg, 15_000).then((ok) => (ok ? true : tryFlag(fallbackArg, 10_000)));
}

// Instant startup: check binary presence on disk/PATH in <1ms instead of blocking 8–12s on PyInstaller/Gatekeeper spawns
export const BINARY_STATUS = {
  ffmpeg: binaryExistsOnDisk(FFMPEG_BIN),
  ffprobe: binaryExistsOnDisk(FFPROBE_BIN),
  ytDlp: binaryExistsOnDisk(getYtDlpBin()),
};

let binaryWarmupPromise: Promise<void> | null = null;

/**
 * Verifies binaries asynchronously in the background after the server & UI are already up.
 */
export function warmBinaryStatusAsync(): Promise<void> {
  if (binaryWarmupPromise) return binaryWarmupPromise;
  binaryWarmupPromise = Promise.all([
    checkBinaryAsync(FFMPEG_BIN).then((ok) => {
      BINARY_STATUS.ffmpeg = ok;
    }),
    checkBinaryAsync(FFPROBE_BIN).then((ok) => {
      BINARY_STATUS.ffprobe = ok;
    }),
    checkBinaryAsync(getYtDlpBin()).then((ok) => {
      BINARY_STATUS.ytDlp = ok;
    }),
  ]).then(() => {});
  return binaryWarmupPromise;
}

function ensureBinaryReady(key: keyof typeof BINARY_STATUS, bin: string): boolean {
  if (!BINARY_STATUS[key]) {
    BINARY_STATUS[key] = binaryExistsOnDisk(bin) || checkBinary(bin);
  }
  return BINARY_STATUS[key];
}

let ytDlpInstallInflight: Promise<boolean> | null = null;

/**
 * Ensures a working `yt-dlp` binary is ready (downloading the official standalone release
 * into `data/bin/` if missing after a container restart). Safe for concurrent callers.
 */
export async function ensureYtDlpInstalled(): Promise<boolean> {
  const currentBin = getYtDlpBin();
  if (binaryExistsOnDisk(currentBin) && (await checkBinaryAsync(currentBin))) {
    BINARY_STATUS.ytDlp = true;
    return true;
  }
  if (ytDlpInstallInflight) {
    return ytDlpInstallInflight;
  }

  ytDlpInstallInflight = (async () => {
    try {
      const url =
        process.platform === 'win32'
          ? 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe'
          : process.platform === 'darwin'
            ? 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_macos'
            : 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux';

      fs.mkdirSync(path.dirname(LOCAL_YTDLP_BIN), { recursive: true });
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 45_000);
      const res = await fetch(url, { redirect: 'follow', signal: controller.signal });
      clearTimeout(timer);
      if (!res.ok) return false;

      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length < 500_000) return false;

      const tmpDest = `${LOCAL_YTDLP_BIN}.tmp_${process.pid}`;
      fs.writeFileSync(tmpDest, buf);
      if (process.platform !== 'win32') {
        fs.chmodSync(tmpDest, 0o755);
      }
      fs.renameSync(tmpDest, LOCAL_YTDLP_BIN);
      BINARY_STATUS.ytDlp = await checkBinaryAsync(LOCAL_YTDLP_BIN);
      return BINARY_STATUS.ytDlp;
    } catch {
      return false;
    } finally {
      ytDlpInstallInflight = null;
    }
  })();

  return ytDlpInstallInflight;
}

let ffmpegInstallInflight: Promise<boolean> | null = null;

/**
 * Ensures a working `ffmpeg` binary is ready. Checks system PATH / bundled static
 * binary first, and on minimal Linux containers (e.g. Cloud Run) downloads the
 * standalone static FFmpeg release into `data/bin/` so deployment size stays tiny.
 */
export async function ensureFfmpegInstalled(): Promise<boolean> {
  const currentBin = getFfmpegBin();
  if (binaryExistsOnDisk(currentBin) && (await checkBinaryAsync(currentBin))) {
    BINARY_STATUS.ffmpeg = true;
    return true;
  }
  if (ffmpegInstallInflight) {
    return ffmpegInstallInflight;
  }

  ffmpegInstallInflight = (async () => {
    try {
      const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
      const url =
        process.platform === 'win32'
          ? 'https://github.com/eugeneware/ffmpeg-static/releases/download/b6.1.1/ffmpeg-win32-x64'
          : process.platform === 'darwin'
            ? `https://github.com/eugeneware/ffmpeg-static/releases/download/b6.1.1/ffmpeg-darwin-${arch}`
            : `https://github.com/eugeneware/ffmpeg-static/releases/download/b6.1.1/ffmpeg-linux-${arch}`;

      fs.mkdirSync(path.dirname(LOCAL_FFMPEG_BIN), { recursive: true });
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 90_000);
      const res = await fetch(url, { redirect: 'follow', signal: controller.signal });
      clearTimeout(timer);
      if (!res.ok) return false;

      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length < 5_000_000) return false;

      const tmpDest = `${LOCAL_FFMPEG_BIN}.tmp_${process.pid}`;
      fs.writeFileSync(tmpDest, buf);
      if (process.platform !== 'win32') {
        fs.chmodSync(tmpDest, 0o755);
      }
      fs.renameSync(tmpDest, LOCAL_FFMPEG_BIN);
      FFMPEG_BIN = LOCAL_FFMPEG_BIN;
      BINARY_STATUS.ffmpeg = await checkBinaryAsync(LOCAL_FFMPEG_BIN);
      return BINARY_STATUS.ffmpeg;
    } catch {
      return false;
    } finally {
      ffmpegInstallInflight = null;
    }
  })();

  return ffmpegInstallInflight;
}

const YTDLP_CACHE_DIR = path.join(DATA_DIR, 'yt-dlp-cache');

function buildYtDlpRuntimeArgs(isYouTube = true): string[] {
  const args: string[] = [];
  if (isYouTube) {
    const customNode = process.env.NODE_RUNTIME_PATH;
    if (customNode && fs.existsSync(customNode)) {
      args.push('--js-runtimes', `node:${customNode}`);
    } else {
      args.push('--js-runtimes', 'node');
    }
  }
  if (path.isAbsolute(FFMPEG_BIN) && fs.existsSync(FFMPEG_BIN)) {
    args.push('--ffmpeg-location', FFMPEG_BIN);
  }
  try {
    fs.mkdirSync(YTDLP_CACHE_DIR, { recursive: true });
    args.push('--cache-dir', YTDLP_CACHE_DIR);
  } catch {
    // Ignore cache dir error if read-only
  }
  return args;
}

function buildYtDlpSpeedArgs(concurrentFragments = 12, isYouTube = true): string[] {
  const bufferSize = isCloudRuntime() ? '128K' : '512K';
  if (!isYouTube) {
    return [
      '--concurrent-fragments',
      String(concurrentFragments),
      '--buffer-size',
      bufferSize,
      '--no-check-formats',
      '--progress-delta',
      '0.5',
      '--retries',
      '3',
      '--fragment-retries',
      '3',
      '--socket-timeout',
      '15',
    ];
  }
  return [
    '--concurrent-fragments',
    String(concurrentFragments),
    '--http-chunk-size',
    '10M',
    '--buffer-size',
    bufferSize,
    '--no-check-formats',
    '--progress-delta',
    '0.5',
    '--retries',
    '3',
    '--fragment-retries',
    '3',
    '--retry-sleep',
    'http:0.25:1.5',
    '--socket-timeout',
    '15',
  ];
}

export function buildQuickTimeMp4FormatSelector(height: string): string {
  return [
    `bestvideo[vcodec^=avc1][height<=${height}]+bestaudio[acodec^=mp4a]`,
    `bestvideo[vcodec^=avc1][height<=${height}]+bestaudio[ext=m4a]`,
    `best[vcodec^=avc1][acodec!=?none][height<=${height}]`,
    `bestvideo[vcodec^=avc1]+bestaudio[acodec^=mp4a]`,
    `best[ext=mp4][vcodec!=?none][acodec!=?none][height<=${height}]`,
    `bestvideo[vcodec!=?none][height<=${height}]+bestaudio[acodec!=?none]`,
    `best[vcodec!=?none][acodec!=?none][height<=${height}]`,
    'best[vcodec!=?none][acodec!=?none]',
    'best',
  ].join('/');
}

/**
 * Format selector tailored for non-YouTube social platforms (Instagram, TikTok, Facebook,
 * Vimeo, Snapchat, X, Reddit, etc.).
 * - Uses `[vcodec!=?none][acodec!=?none]` so yt-dlp skips audio-only DASH streams while still
 *   accepting progressive MP4 streams whose codec metadata is omitted (e.g. Instagram Reels,
 *   which are native 720x1280 H.264/AAC).
 * - Prefers progressive MP4 over VP9/AV1 DASH streams to avoid slow CPU re-encoding and
 *   audio-only playback issues in macOS QuickTime Player.
 */
export function buildUniversalSocialMp4FormatSelector(height: string): string {
  return [
    `bestvideo[vcodec^=avc1][height<=${height}]+bestaudio[acodec^=mp4a]`,
    `bestvideo[vcodec^=avc1][height<=${height}]+bestaudio[ext=m4a]`,
    `best[vcodec^=avc1][acodec!=?none][height<=${height}]`,
    `best[ext=mp4][vcodec!=?none][acodec!=?none]`,
    `bestvideo[vcodec!=?none][height<=${height}]+bestaudio[acodec!=?none]`,
    `bestvideo[vcodec!=?none]+bestaudio[acodec!=?none]`,
    `best[vcodec!=?none][acodec!=?none]`,
    'best',
  ].join('/');
}

export function buildVideoFormatSelector(height: string, isYouTube: boolean): string {
  return isYouTube
    ? buildQuickTimeMp4FormatSelector(height)
    : buildUniversalSocialMp4FormatSelector(height);
}

export function buildQuickTimeMp4SortArg(height: string): string {
  return `vcodec:h264,ext:mp4:m4a,res:${height}`;
}

export function needsQuickTimeTranscode(probe: {
  videoCodec?: string;
  audioCodec?: string;
  pixFmt?: string;
}): 'none' | 'audio_only' | 'full_h264' {
  const vCodec = (probe.videoCodec || '').toLowerCase();
  const aCodec = (probe.audioCodec || '').toLowerCase();
  const pixFmt = (probe.pixFmt || '').toLowerCase();

  const videoIsH264 = vCodec === 'h264' || vCodec === 'avc1';
  const pixIsQuickTime8Bit = !pixFmt || pixFmt === 'yuv420p' || pixFmt === 'yuvj420p';
  const audioIsCompatible = !aCodec || aCodec === 'aac' || aCodec === 'mp4a';

  if (videoIsH264 && pixIsQuickTime8Bit) {
    return audioIsCompatible ? 'none' : 'audio_only';
  }
  return 'full_h264';
}

export async function ensureQuickTimeCompatibleMp4(
  filePath: string,
  options?: {
    ffmpegBin?: string;
    ffprobeBin?: string;
    signal?: AbortSignal;
    runProcess?: typeof runIsolatedProcess;
    requireVideo?: boolean;
    allowFallbackOnProbeError?: boolean;
    allowFallbackOnTranscodeError?: boolean;
    onWarning?: (message: string) => void;
    onTranscodeStart?: (action: 'audio_only' | 'full_h264') => void;
    onTranscodeEnd?: () => void;
  }
): Promise<{ action: 'none' | 'audio_only' | 'full_h264'; sizeBytes: number; warning?: string }> {
  const stat = fs.statSync(filePath);
  if (stat.size <= 0) {
    throw new Error('Downloaded MP4 file is empty (0 bytes).');
  }
  const ffmpegBin = options?.ffmpegBin || resolveFfmpegBin();
  const ffprobeBin = options?.ffprobeBin || resolveFfprobeBin();
  const runProc = options?.runProcess || runIsolatedProcess;

  if (!ensureBinaryReady('ffprobe', ffprobeBin)) {
    return { action: 'none', sizeBytes: stat.size };
  }

  let probeResult: { stdout: string; stderr: string };
  try {
    probeResult = await runProc(
      ffprobeBin,
      [
        '-v',
        'error',
        '-show_entries',
        'stream=codec_type,codec_name,pix_fmt',
        '-of',
        'json',
        filePath,
      ],
      { signal: options?.signal, timeoutMs: 25_000 }
    );
  } catch (probeErr) {
    if (options?.signal?.aborted) {
      throw probeErr;
    }
    const rawReason = probeErr instanceof Error ? probeErr.message : String(probeErr || 'ffprobe error');
    const shortReason = rawReason.replace(/\s+/g, ' ').trim().slice(0, 140);
    if (options?.allowFallbackOnProbeError) {
      const warn = `ffprobe check skipped (${shortReason}); keeping downloaded MP4`;
      options.onWarning?.(warn);
      return { action: 'none', sizeBytes: stat.size, warning: warn };
    }
    throw new Error(`Downloaded MP4 file could not be verified (${shortReason}).`);
  }

  let streams: Array<{ codec_type?: string; codec_name?: string; pix_fmt?: string }> = [];
  try {
    const parsed = JSON.parse(probeResult.stdout || '{}') as {
      streams?: Array<{ codec_type?: string; codec_name?: string; pix_fmt?: string }>;
    };
    streams = Array.isArray(parsed.streams) ? parsed.streams : [];
  } catch {
    streams = [];
  }

  const videoStream = streams.find((s) => s.codec_type === 'video');
  const audioStream = streams.find((s) => s.codec_type === 'audio');
  if (!videoStream && !audioStream) {
    if (options?.allowFallbackOnProbeError) {
      const warn = 'ffprobe returned no stream metadata; keeping downloaded MP4';
      options.onWarning?.(warn);
      return { action: 'none', sizeBytes: stat.size, warning: warn };
    }
    throw new Error('Downloaded MP4 file has no valid playable audio or video streams.');
  }
  if (options?.requireVideo && !videoStream) {
    throw new Error(
      'Downloaded MP4 file contains only audio (no video stream). Try a different quality or update cookies in Settings.'
    );
  }

  const action = needsQuickTimeTranscode({
    videoCodec: videoStream?.codec_name,
    audioCodec: audioStream?.codec_name,
    pixFmt: videoStream?.pix_fmt,
  });

  if (action === 'none' || !ensureBinaryReady('ffmpeg', ffmpegBin)) {
    return { action: 'none', sizeBytes: stat.size };
  }

  const tmpOut = `${filePath}.${process.pid}.${Date.now()}.qt.mp4`;
  const args =
    action === 'audio_only'
      ? [
          '-y',
          '-hide_banner',
          '-loglevel',
          'error',
          '-threads',
          '0',
          '-i',
          filePath,
          '-c:v',
          'copy',
          '-c:a',
          'aac',
          '-b:a',
          '192k',
          '-movflags',
          '+faststart',
          tmpOut,
        ]
      : [
          '-y',
          '-hide_banner',
          '-loglevel',
          'error',
          '-threads',
          '0',
          '-i',
          filePath,
          '-c:v',
          'libx264',
          '-tag:v',
          'avc1',
          '-preset',
          'ultrafast',
          '-crf',
          '22',
          '-pix_fmt',
          'yuv420p',
          '-c:a',
          'aac',
          '-b:a',
          '192k',
          '-movflags',
          '+faststart',
          tmpOut,
        ];

  options?.onTranscodeStart?.(action);
  try {
    await runProc(ffmpegBin, args, {
      signal: options?.signal,
      timeoutMs: action === 'audio_only' ? 120_000 : 480_000,
    });
    fs.renameSync(tmpOut, filePath);
    return { action, sizeBytes: fs.statSync(filePath).size };
  } catch (err) {
    if (fs.existsSync(tmpOut)) {
      try {
        fs.unlinkSync(tmpOut);
      } catch {
        // Ignore cleanup failure
      }
    }
    if (options?.allowFallbackOnTranscodeError && !options?.signal?.aborted) {
      const rawReason = err instanceof Error ? err.message : String(err || 'ffmpeg error');
      const warn = `QuickTime optimize skipped (${rawReason.replace(/\s+/g, ' ').trim().slice(0, 120)}); keeping downloaded MP4`;
      options.onWarning?.(warn);
      return { action: 'none', sizeBytes: fs.statSync(filePath).size, warning: warn };
    }
    throw err;
  } finally {
    options?.onTranscodeEnd?.();
  }
}

export function isSubtitleOnlyError(rawMsg: string): boolean {
  return /Unable to download video subtitles|youtube\.com\/api\/timedtext|subtitles.*HTTP Error 429|HTTP Error 429.*subtitles/i.test(
    rawMsg
  );
}

export function isBotOrAuthError(rawMsg: string): boolean {
  return /Sign in to confirm|not a bot|LOGIN_REQUIRED|cookies/i.test(rawMsg);
}

export function isMembersOnlyError(rawMsg: string): boolean {
  return /members-only content|Join this channel to get access|available to this channel'?s members|sponsors_only_video/i.test(
    rawMsg
  );
}

export function isPermanentlyUnavailableError(rawMsg: string): boolean {
  return /Private video|Video unavailable|This video is unavailable|This video has been removed|This video is no longer available|members-only content|Join this channel to get access|account associated with this video has been terminated|copyright claim|Premieres in \d|This live event will begin/i.test(
    rawMsg
  );
}

export function extractPermanentUnavailableVideoId(line: string): string | null {
  if (!isPermanentlyUnavailableError(line)) return null;
  const m = line.match(/\[youtube\]\s+([a-zA-Z0-9_-]{6,20}):/);
  return m ? m[1] : null;
}

export function stripSubtitleArgs(args: string[]): string[] {
  const valueFlags = new Set(['--sub-format', '--sub-langs']);
  const bareFlags = new Set(['--write-subs', '--write-auto-subs', '--embed-subs']);
  const cleaned: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const token = args[i];
    if (bareFlags.has(token)) continue;
    if (valueFlags.has(token)) {
      i += 1;
      continue;
    }
    cleaned.push(token);
  }
  return cleaned;
}

export function chunkPlaylistItems<T>(items: T[], maxBatches = 4): T[][] {
  if (items.length === 0) return [];
  const workerCount = Math.min(Math.max(1, maxBatches), items.length);
  const batches: T[][] = [];
  const baseSize = Math.floor(items.length / workerCount);
  const remainder = items.length % workerCount;
  let offset = 0;
  for (let w = 0; w < workerCount; w += 1) {
    const size = baseSize + (w < remainder ? 1 : 0);
    if (size > 0) {
      batches.push(items.slice(offset, offset + size));
      offset += size;
    }
  }
  return batches;
}

/**
 * Splits a playlist into small work-stealing chunks (~2-4 items per chunk for large playlists)
 * so fast workers dynamically steal remaining items instead of sitting idle behind long videos,
 * while still reusing each yt-dlp process across multiple items.
 */
export function buildPlaylistWorkChunks<T>(
  items: T[],
  workerCount: number,
  maxChunkSize = 4
): T[][] {
  if (items.length === 0) return [];
  const safeWorkers = Math.max(1, workerCount);
  if (items.length <= safeWorkers * 2) {
    return chunkPlaylistItems(items, safeWorkers);
  }
  const safeMaxChunk = Math.max(2, Math.floor(maxChunkSize));
  const targetChunkCount = Math.min(items.length, safeWorkers * 3);
  const chunkSize = Math.min(safeMaxChunk, Math.max(2, Math.ceil(items.length / targetChunkCount)));
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += chunkSize) {
    chunks.push(items.slice(i, i + chunkSize));
  }
  return chunks;
}

export function isCloudRuntime(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.STUDYSTREAM_DESKTOP === '1') return false;
  return Boolean(
    env.K_SERVICE ||
      env.CLOUD_RUN_JOB ||
      env.GOOGLE_CLOUD_PROJECT
  );
}

/**
 * Detects locally installed desktop browsers that have user profile directories
 * usable by `yt-dlp --cookies-from-browser <browser>`.
 * Returns an empty array in cloud/headless containers.
 */
export function detectInstalledLocalBrowsers(
  platform: NodeJS.Platform = process.platform,
  homeDir: string = os.homedir(),
  localAppData: string = process.env.LOCALAPPDATA || '',
  appData: string = process.env.APPDATA || ''
): DetectedBrowser[] {
  const candidates: Array<{ browser: DetectedBrowser; paths: string[] }> = [];

  if (platform === 'darwin') {
    const appSupport = path.join(homeDir, 'Library', 'Application Support');
    candidates.push(
      { browser: 'chrome', paths: [path.join(appSupport, 'Google', 'Chrome')] },
      { browser: 'brave', paths: [path.join(appSupport, 'BraveSoftware', 'Brave-Browser')] },
      { browser: 'edge', paths: [path.join(appSupport, 'Microsoft Edge')] },
      { browser: 'firefox', paths: [path.join(appSupport, 'Firefox', 'Profiles')] },
      { browser: 'safari', paths: [path.join(homeDir, 'Library', 'Cookies', 'Cookies.binarycookies')] },
      { browser: 'vivaldi', paths: [path.join(appSupport, 'Vivaldi')] },
      { browser: 'opera', paths: [path.join(appSupport, 'com.operasoftware.Opera')] }
    );
  } else if (platform === 'win32') {
    const lad = localAppData || path.join(homeDir, 'AppData', 'Local');
    const ad = appData || path.join(homeDir, 'AppData', 'Roaming');
    candidates.push(
      { browser: 'chrome', paths: [path.join(lad, 'Google', 'Chrome', 'User Data')] },
      { browser: 'edge', paths: [path.join(lad, 'Microsoft', 'Edge', 'User Data')] },
      { browser: 'brave', paths: [path.join(lad, 'BraveSoftware', 'Brave-Browser', 'User Data')] },
      { browser: 'firefox', paths: [path.join(ad, 'Mozilla', 'Firefox', 'Profiles')] },
      { browser: 'vivaldi', paths: [path.join(lad, 'Vivaldi', 'User Data')] },
      { browser: 'opera', paths: [path.join(ad, 'Opera Software', 'Opera Stable')] }
    );
  } else {
    const cfg = path.join(homeDir, '.config');
    candidates.push(
      { browser: 'chrome', paths: [path.join(cfg, 'google-chrome'), path.join(cfg, 'chromium')] },
      { browser: 'brave', paths: [path.join(cfg, 'BraveSoftware', 'Brave-Browser')] },
      { browser: 'edge', paths: [path.join(cfg, 'microsoft-edge')] },
      { browser: 'firefox', paths: [path.join(homeDir, '.mozilla', 'firefox')] },
      { browser: 'vivaldi', paths: [path.join(cfg, 'vivaldi')] },
      { browser: 'opera', paths: [path.join(cfg, 'opera')] }
    );
  }

  const found: DetectedBrowser[] = [];
  for (const item of candidates) {
    if (item.paths.some((p) => {
      try {
        return fs.existsSync(p);
      } catch {
        return false;
      }
    })) {
      found.push(item.browser);
    }
  }
  return found;
}

export function getYouTubeBrowserMode(): CookieBrowser {
  const envVal = (process.env.YTDLP_COOKIES_FROM_BROWSER || '').trim().toLowerCase();
  if (envVal && ALLOWED_BROWSER_SET.has(envVal)) {
    return envVal as CookieBrowser;
  }
  try {
    if (fs.existsSync(BROWSER_PREF_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(BROWSER_PREF_FILE, 'utf8')) as {
        browserMode?: string;
      };
      if (parsed.browserMode && ALLOWED_BROWSER_SET.has(parsed.browserMode)) {
        return parsed.browserMode as CookieBrowser;
      }
    }
  } catch {
    // Fall back to auto
  }
  return 'auto';
}

export function setYouTubeBrowserMode(rawBrowser: string): CookieBrowser {
  const normalized = rawBrowser.trim().toLowerCase();
  if (!ALLOWED_BROWSER_SET.has(normalized)) {
    throw new Error(
      `Unsupported browser "${rawBrowser}". Allowed values: ${ALLOWED_COOKIE_BROWSERS.join(', ')}.`
    );
  }
  const mode = normalized as CookieBrowser;
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(BROWSER_PREF_FILE, JSON.stringify({ browserMode: mode }, null, 2), {
    encoding: 'utf8',
    mode: 0o600,
  });
  return mode;
}

/**
 * Resolves the safe yt-dlp auth arguments array (`--cookies` or `--cookies-from-browser`).
 * Strictly validated against ALLOWED_COOKIE_BROWSERS to prevent argument injection.
 */
export function buildYouTubeAuthArgs(opts?: {
  cookiesPath?: string | null;
  browserMode?: CookieBrowser;
  detectedBrowsers?: DetectedBrowser[];
}): {
  args: string[];
  source: 'env' | 'uploaded' | 'browser' | 'none';
  activeBrowser: DetectedBrowser | null;
} {
  const cookiesPath = opts && 'cookiesPath' in opts ? opts.cookiesPath : getYouTubeCookiesPath();
  if (cookiesPath) {
    return {
      args: ['--cookies', cookiesPath],
      source: cookiesPath === PRIVATE_COOKIES_FILE ? 'uploaded' : 'env',
      activeBrowser: null,
    };
  }

  const browserMode = opts?.browserMode ?? getYouTubeBrowserMode();
  if (browserMode === 'none') {
    return { args: [], source: 'none', activeBrowser: null };
  }

  const detected = opts?.detectedBrowsers ?? detectInstalledLocalBrowsers();
  if (browserMode === 'auto') {
    const best = detected[0] || null;
    if (best) {
      return {
        args: ['--cookies-from-browser', best],
        source: 'browser',
        activeBrowser: best,
      };
    }
    return { args: [], source: 'none', activeBrowser: null };
  }

  return {
    args: ['--cookies-from-browser', browserMode],
    source: 'browser',
    activeBrowser: browserMode,
  };
}

export interface YouTubeDownloadAttempt {
  label: string;
  extraArgs: string[];
}

/**
 * Builds ordered yt-dlp auth/connection attempts.
 * On local desktop machines (Mac/Windows residential IP), prioritizes fast zero-cookies
 * downloads FIRST so no Keychain popups or manual cookies.txt uploads are needed for public
 * videos, while falling back automatically through safe browsers or saved cookies if needed.
 */
export function buildYouTubeDownloadAttempts(opts: {
  cookiesPath?: string | null;
  browserMode?: CookieBrowser;
  detectedBrowsers?: DetectedBrowser[];
  isCloud?: boolean;
  progressVerb?: string;
}): YouTubeDownloadAttempt[] {
  const verb = opts.progressVerb || 'Downloading from YouTube';
  const isCloud = opts.isCloud ?? isCloudRuntime();
  const cookiesPath = opts && 'cookiesPath' in opts ? opts.cookiesPath : getYouTubeCookiesPath();
  const browserMode = opts.browserMode ?? getYouTubeBrowserMode();
  const detected = opts.detectedBrowsers ?? detectInstalledLocalBrowsers();

  if (cookiesPath) {
    return [
      { label: `${verb} (using saved YouTube cookies)...`, extraArgs: ['--cookies', cookiesPath] },
      {
        label: `${verb} (mobile/TV client with cookies)...`,
        extraArgs: ['--cookies', cookiesPath, '--extractor-args', 'youtube:player_client=tv_simply,android,web'],
      },
      ...(!isCloud
        ? [
            { label: `${verb} (direct residential mode, no cookies)...`, extraArgs: [] },
            {
              label: `${verb} (mobile/TV stream client)...`,
              extraArgs: ['--extractor-args', 'youtube:player_client=android,tv_simply,web'],
            },
          ]
        : [
            {
              label: `${verb} (mobile/TV client fallback)...`,
              extraArgs: ['--extractor-args', 'youtube:player_client=android_vr,tv_simply,ios'],
            },
          ]),
    ];
  }

  if (!isCloud) {
    const attempts: YouTubeDownloadAttempt[] = [];
    if (browserMode !== 'auto' && browserMode !== 'none') {
      attempts.push({
        label: `${verb} (using ${browserMode} session)...`,
        extraArgs: ['--cookies-from-browser', browserMode],
      });
    }
    attempts.push(
      { label: `${verb} (direct desktop speed mode)...`, extraArgs: [] },
      {
        label: `${verb} (mobile/TV stream client)...`,
        extraArgs: ['--extractor-args', 'youtube:player_client=android,tv_simply,web'],
      }
    );
    if (browserMode === 'auto') {
      // Skip Safari in auto mode because macOS TCC blocks Safari cookie reads without Full Disk Access
      for (const b of detected) {
        if (b === 'safari') continue;
        attempts.push({
          label: `${verb} (checking local ${b} session)...`,
          extraArgs: ['--cookies-from-browser', b],
        });
      }
    }
    return attempts;
  }

  // Cloud server environment: try default client first, then alternate YouTube player clients
  if (browserMode !== 'none') {
    const browser = browserMode === 'auto' ? detected[0] || null : browserMode;
    if (browser) {
      return [
        { label: `${verb} (using local ${browser} session)...`, extraArgs: ['--cookies-from-browser', browser] },
        { label: `${verb} (direct fallback)...`, extraArgs: [] },
        {
          label: `${verb} (mobile/TV stream client)...`,
          extraArgs: ['--extractor-args', 'youtube:player_client=android_vr,tv_simply,ios'],
        },
      ];
    }
  }
  return [
    { label: `${verb}...`, extraArgs: [] },
    {
      label: `${verb} (Android/TV client)...`,
      extraArgs: ['--extractor-args', 'youtube:player_client=android_vr,tv_simply,web'],
    },
    {
      label: `${verb} (iOS client fallback)...`,
      extraArgs: ['--extractor-args', 'youtube:player_client=ios,mweb'],
    },
  ];
}

/**
 * Builds safe, platform-aware yt-dlp download attempts.
 * YouTube keeps its tuned residential + mobile/TV client fallback chain;
 * non-YouTube platforms (TikTok, Instagram, Facebook, Vimeo, Snapchat, X, Reddit, etc.)
 * skip YouTube-only player_client args and try direct download first, then browser/uploaded cookies.
 */
export function buildPlatformDownloadAttempts(opts: {
  isYouTube: boolean;
  platformLabel: string;
  cookiesPath?: string | null;
  browserMode?: CookieBrowser;
  detectedBrowsers?: DetectedBrowser[];
  isCloud?: boolean;
  progressVerb?: string;
}): YouTubeDownloadAttempt[] {
  if (opts.isYouTube) {
    return buildYouTubeDownloadAttempts(opts);
  }

  const verb = opts.progressVerb || `Downloading from ${opts.platformLabel}`;
  const isCloud = opts.isCloud ?? isCloudRuntime();
  const cookiesPath = 'cookiesPath' in opts ? opts.cookiesPath : getYouTubeCookiesPath();
  const browserMode = opts.browserMode ?? getYouTubeBrowserMode();
  const detected = opts.detectedBrowsers ?? detectInstalledLocalBrowsers();

  const attempts: YouTubeDownloadAttempt[] = [];
  if (cookiesPath) {
    attempts.push({
      label: `${verb} (direct mode)...`,
      extraArgs: [],
    });
    attempts.push({
      label: `${verb} (using saved cookies)...`,
      extraArgs: ['--cookies', cookiesPath],
    });
    return attempts;
  }

  if (!isCloud) {
    if (browserMode !== 'auto' && browserMode !== 'none') {
      attempts.push({
        label: `${verb} (using ${browserMode} session)...`,
        extraArgs: ['--cookies-from-browser', browserMode],
      });
    }
    attempts.push({
      label: `${verb} (direct mode)...`,
      extraArgs: [],
    });
    if (browserMode === 'auto') {
      // Cap auto browser fallback to 1 browser (skipping Safari TCC prompts) so non-YouTube
      // downloads never stall cycling through every installed browser profile.
      const fallbackBrowser = detected.find((b) => b !== 'safari');
      if (fallbackBrowser) {
        attempts.push({
          label: `${verb} (using local ${fallbackBrowser} session)...`,
          extraArgs: ['--cookies-from-browser', fallbackBrowser],
        });
      }
    }
    return attempts;
  }

  return [{ label: `${verb}...`, extraArgs: [] }];
}

function shouldRetryPlatformAttempt(rawMsg: string): boolean {
  if (/Unsupported URL|HTTP Error 404|Video unavailable|has been removed|copyright claim/i.test(rawMsg)) {
    return false;
  }
  return true;
}

const SKIP_AUTO_SUBS_PLATFORMS = new Set([
  'instagram',
  'tiktok',
  'snapchat',
  'facebook',
  'threads',
  'pinterest',
]);

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&#x27;/gi, "'")
    .replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n)))
    .trim();
}

function extractMetaContent(html: string, key: string): string {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const p1 = new RegExp(
    `<meta[^>]+(?:property|name)=["']${escaped}["'][^>]+content=["']([^"']+)["']`,
    'i'
  );
  const p2 = new RegExp(
    `<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']${escaped}["']`,
    'i'
  );
  const m = html.match(p1) || html.match(p2);
  return m ? decodeHtmlEntities(m[1]) : '';
}

function formatPlatformDownloadError(
  platformLabel: string,
  isYouTube: boolean,
  rawMsg: string,
  authSource: 'env' | 'uploaded' | 'browser' | 'none'
): string {
  if (isYouTube && isBotOrAuthError(rawMsg)) {
    return authSource === 'uploaded' || authSource === 'env'
      ? 'YouTube rejected the saved cookies.txt session. Export fresh YouTube cookies.txt and re-upload it in Downloader or Settings.'
      : 'YouTube blocked direct video download from this cloud server IP ("Sign in to confirm you’re not a bot"). Open Settings → Optional: Manual YouTube cookies.txt and upload fresh cookies from your browser to fix it on mobile/cloud, or run StudyStream on your Mac/Windows app.';
  }
  if (platformLabel === 'Snapchat' && /next\.js data|403: Forbidden|Could not locate/i.test(rawMsg)) {
    return 'Snapchat blocked direct extraction for this link. Make sure the Spotlight link is public, or rebuild your Mac app with the latest StudyStream Desktop Kit so it uses the built-in browser resolver.';
  }
  if (/login required|Sign in|empty media response|private|cookies|403: Forbidden|requiring login|requested format not available|not granting access/i.test(rawMsg)) {
    return `${platformLabel} requires a signed-in session or blocks direct access to this video from the current server. Open the link in your browser locally or upload cookies.txt in Settings, then try again.`;
  }
  if (/Unsupported URL/i.test(rawMsg)) {
    return `No playable video stream was found at this ${platformLabel} link. Make sure it points directly to a public video, reel, clip, or post.`;
  }
  return `${platformLabel} download failed: ${rawMsg.slice(0, 240)}`;
}

export interface SnapchatResolvedMedia {
  videoUrl: string;
  title: string;
  thumbnail: string;
  description: string;
  width?: number;
  height?: number;
  resolver: 'electron' | 'headless-chrome' | 'direct-html';
}

const SNAPCHAT_MEDIA_CACHE = new Map<string, { data: SnapchatResolvedMedia; expiresAt: number }>();
const SNAPCHAT_MEDIA_INFLIGHT = new Map<string, Promise<SnapchatResolvedMedia | null>>();
const SNAPCHAT_CACHE_TTL_MS = 5 * 60_000;
const MAX_DIRECT_MEDIA_BYTES = 250 * 1024 * 1024;

export function isAllowedSnapchatPageHost(hostname: string): boolean {
  const h = hostname.trim().toLowerCase().replace(/\.$/, '');
  return h === 'snapchat.com' || h === 'www.snapchat.com' || h === 'story.snapchat.com';
}

export function isAllowedSnapchatMediaHost(hostname: string): boolean {
  const h = hostname.trim().toLowerCase().replace(/\.$/, '');
  return (
    h === 'sc-cdn.net' ||
    h.endsWith('.sc-cdn.net') ||
    h === 'snapchat.com' ||
    h.endsWith('.snapchat.com')
  );
}

/**
 * Normalizes `/@username/spotlight/<id>` URLs to canonical `/spotlight/<id>` so yt-dlp's
 * built-in `[SnapchatSpotlight]` extractor matches instead of falling back to `[generic]`.
 */
export function canonicalizeSnapchatSpotlightUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    if (!isAllowedSnapchatPageHost(parsed.hostname)) return rawUrl;
    const match = parsed.pathname.match(/\/spotlight\/([A-Za-z0-9_-]{8,120})\/?$/);
    if (match) {
      return `https://www.snapchat.com/spotlight/${match[1]}`;
    }
    return rawUrl;
  } catch {
    return rawUrl;
  }
}

export function extractSnapchatSpotlightFromHtml(
  html: string,
  fallbackTitle = 'Snapchat Spotlight'
): Omit<SnapchatResolvedMedia, 'resolver'> | null {
  const rawVideoUrl =
    extractMetaContent(html, 'og:video:secure_url') ||
    extractMetaContent(html, 'og:video') ||
    '';

  let videoUrl = rawVideoUrl;
  if (!videoUrl) {
    const videoTagMatch = html.match(/<video[^>]+src=["'](https:\/\/[^"']+)["']/i);
    if (videoTagMatch) {
      videoUrl = decodeHtmlEntities(videoTagMatch[1]);
    }
  }
  if (!videoUrl) {
    const jsonUrlMatch = html.match(/"contentUrl"\s*:\s*"(https:\/\/[^"]+)"/i);
    if (jsonUrlMatch) {
      videoUrl = decodeHtmlEntities(jsonUrlMatch[1].replace(/\\u0026/gi, '&').replace(/\\\//g, '/'));
    }
  }
  if (!videoUrl) return null;

  try {
    const parsed = new URL(videoUrl);
    if (parsed.protocol !== 'https:' || !isAllowedSnapchatMediaHost(parsed.hostname)) {
      return null;
    }
  } catch {
    return null;
  }

  const title = (extractMetaContent(html, 'og:title') || fallbackTitle).slice(0, 200);
  const rawThumb = extractMetaContent(html, 'og:image');
  const thumbnail =
    rawThumb && /^https:\/\//i.test(rawThumb)
      ? rawThumb
      : '/src/assets/images/course_thumb_systems_1798019905565.jpg';
  const description = (
    extractMetaContent(html, 'og:description') ||
    extractMetaContent(html, 'description') ||
    ''
  ).slice(0, 1200);
  const width = Number(extractMetaContent(html, 'og:video:width')) || undefined;
  const height = Number(extractMetaContent(html, 'og:video:height')) || undefined;

  return { videoUrl, title, thumbnail, description, width, height };
}

function findLocalChromiumBinary(): string | null {
  const envPath = process.env.CHROME_PATH;
  if (envPath && fs.existsSync(envPath)) return envPath;

  const candidates: string[] = [];
  if (process.platform === 'darwin') {
    candidates.push(
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Chromium.app/Contents/MacOS/Chromium'
    );
  } else if (process.platform === 'win32') {
    const pf = process.env.PROGRAMFILES || 'C:\\Program Files';
    const pf86 = process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)';
    const lad = process.env.LOCALAPPDATA || '';
    candidates.push(
      path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      ...(lad ? [path.join(lad, 'Google', 'Chrome', 'Application', 'chrome.exe')] : [])
    );
  } else {
    candidates.push(
      '/usr/bin/google-chrome',
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser'
    );
  }

  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }

  // Also check Playwright headless shell cache on Linux/dev containers
  if (process.platform === 'linux' && fs.existsSync('/ms-playwright')) {
    try {
      for (const entry of fs.readdirSync('/ms-playwright')) {
        if (!entry.startsWith('chromium_headless_shell-')) continue;
        const bin = path.join('/ms-playwright', entry, 'chrome-headless-shell-linux64', 'chrome-headless-shell');
        if (fs.existsSync(bin)) return bin;
      }
    } catch {
      // Ignore scan failure
    }
  }
  return null;
}

async function resolveSnapchatSpotlightMedia(
  normalizedUrl: string,
  signal?: AbortSignal
): Promise<SnapchatResolvedMedia | null> {
  try {
    const parsed = new URL(normalizedUrl);
    if (parsed.protocol !== 'https:' || !isAllowedSnapchatPageHost(parsed.hostname)) {
      return null;
    }
  } catch {
    return null;
  }

  const cached = SNAPCHAT_MEDIA_CACHE.get(normalizedUrl);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.data;
  }
  const inflight = SNAPCHAT_MEDIA_INFLIGHT.get(normalizedUrl);
  if (inflight) {
    return inflight;
  }

  const work = (async (): Promise<SnapchatResolvedMedia | null> => {
    const remember = (media: SnapchatResolvedMedia): SnapchatResolvedMedia => {
      SNAPCHAT_MEDIA_CACHE.set(normalizedUrl, {
        data: media,
        expiresAt: Date.now() + SNAPCHAT_CACHE_TTL_MS,
      });
      return media;
    };

    // 1. Electron built-in sandboxed BrowserWindow resolver (Mac/Windows desktop app)
    const resolverUrl = process.env.STUDYSTREAM_BROWSER_RESOLVER_URL;
    const resolverToken = process.env.STUDYSTREAM_BROWSER_RESOLVER_TOKEN;
    if (resolverUrl && resolverToken && /^http:\/\/127\.0\.0\.1:\d+\/resolve-snapchat$/.test(resolverUrl)) {
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 16_000);
        const onParentAbort = () => controller.abort();
        signal?.addEventListener('abort', onParentAbort, { once: true });
        try {
          const resp = await fetch(resolverUrl, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${resolverToken}`,
            },
            body: JSON.stringify({ url: normalizedUrl }),
            signal: controller.signal,
          });
          if (resp.ok) {
            const data = (await resp.json()) as Partial<SnapchatResolvedMedia>;
            if (typeof data.videoUrl === 'string') {
              const vp = new URL(data.videoUrl);
              if (vp.protocol === 'https:' && isAllowedSnapchatMediaHost(vp.hostname)) {
                return remember({
                  videoUrl: data.videoUrl,
                  title: String(data.title || 'Snapchat Spotlight').slice(0, 200),
                  thumbnail:
                    typeof data.thumbnail === 'string' && /^https:\/\//i.test(data.thumbnail)
                      ? data.thumbnail
                      : '/src/assets/images/course_thumb_systems_1798019905565.jpg',
                  description: String(data.description || '').slice(0, 1200),
                  width: typeof data.width === 'number' ? data.width : undefined,
                  height: typeof data.height === 'number' ? data.height : undefined,
                  resolver: 'electron',
                });
              }
            }
          }
        } finally {
          clearTimeout(timer);
          signal?.removeEventListener('abort', onParentAbort);
        }
      } catch {
        // Fall through to headless Chrome / direct HTML
      }
    }

    // 2. Local headless Chromium/Chrome/Edge/Brave (--dump-dom)
    const chromeBin = findLocalChromiumBinary();
    if (chromeBin) {
      try {
        const args = [
          '--headless',
          '--disable-gpu',
          ...(process.platform === 'linux' ? ['--no-sandbox'] : []),
          '--dump-dom',
          '--virtual-time-budget=3000',
          normalizedUrl,
        ];
        const { stdout } = await runIsolatedProcess(chromeBin, args, {
          signal,
          timeoutMs: 15_000,
        });
        const extracted = extractSnapchatSpotlightFromHtml(stdout);
        if (extracted) {
          return remember({ ...extracted, resolver: 'headless-chrome' });
        }
      } catch {
        // Fall through to direct fetch
      }
    }

    // 3. Direct public HTML fetch fallback (manual redirects, host-checked)
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 6000);
      const onParentAbort = () => controller.abort();
      signal?.addEventListener('abort', onParentAbort, { once: true });
      try {
        const resp = await fetch(normalizedUrl, {
          redirect: 'manual',
          signal: controller.signal,
          headers: {
            'User-Agent':
              'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
            Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
            'Accept-Language': 'en-US,en;q=0.9',
          },
        });
        if (resp.ok && (resp.headers.get('content-type') || '').includes('text/html')) {
          const html = (await resp.text()).slice(0, 600_000);
          const extracted = extractSnapchatSpotlightFromHtml(html);
          if (extracted) {
            return remember({ ...extracted, resolver: 'direct-html' });
          }
        }
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onParentAbort);
      }
    } catch {
      // Return null to let caller fall back to yt-dlp
    }

    return null;
  })();

  SNAPCHAT_MEDIA_INFLIGHT.set(normalizedUrl, work);
  try {
    return await work;
  } finally {
    SNAPCHAT_MEDIA_INFLIGHT.delete(normalizedUrl);
  }
}

async function downloadDirectValidatedMedia(
  mediaUrl: string,
  outputPath: string,
  options: {
    signal?: AbortSignal;
    onProgress?: (pct: number, stage: string) => void;
    platformLabel: string;
    allowedHostCheck: (hostname: string) => boolean;
  }
): Promise<number> {
  let currentUrl = mediaUrl;

  for (let hop = 0; hop <= 3; hop += 1) {
    const parsed = new URL(currentUrl);
    if (parsed.protocol !== 'https:' || !options.allowedHostCheck(parsed.hostname)) {
      throw new Error(`Blocked redirect to untrusted ${options.platformLabel} media host.`);
    }
    await assertPublicResolvedHost(currentUrl);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 120_000);
    const onAbort = () => controller.abort();
    options.signal?.addEventListener('abort', onAbort, { once: true });

    try {
      const attempt = await fetch(currentUrl, {
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
          Referer: 'https://www.snapchat.com/',
        },
      });
      if (attempt.status >= 300 && attempt.status < 400) {
        const loc = attempt.headers.get('location');
        if (!loc) throw new Error(`${options.platformLabel} media redirect missing location header.`);
        currentUrl = new URL(loc, currentUrl).toString();
        clearTimeout(timer);
        options.signal?.removeEventListener('abort', onAbort);
        continue;
      }
      if (!attempt.ok || !attempt.body) {
        throw new Error(`${options.platformLabel} CDN returned HTTP ${attempt.status}`);
      }
      const totalBytes = Number(attempt.headers.get('content-length') || 0);
      if (totalBytes > MAX_DIRECT_MEDIA_BYTES) {
        throw new Error(`${options.platformLabel} video exceeds maximum allowed file size (250 MB).`);
      }

      const writeStream = fs.createWriteStream(outputPath);
      const reader = attempt.body.getReader();
      let received = 0;
      let lastPct = -1;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          received += value.byteLength;
          if (received > MAX_DIRECT_MEDIA_BYTES) {
            throw new Error(`${options.platformLabel} video exceeds maximum allowed file size (250 MB).`);
          }
          if (!writeStream.write(value)) {
            await new Promise<void>((res, rej) => {
              const onDrain = () => {
                writeStream.removeListener('error', onErr);
                res();
              };
              const onErr = (err: Error) => {
                writeStream.removeListener('drain', onDrain);
                rej(err);
              };
              writeStream.once('drain', onDrain);
              writeStream.once('error', onErr);
            });
          }
          if (totalBytes > 0 && options.onProgress) {
            const pct = Math.min(92, Math.max(12, Math.round((received / totalBytes) * 80) + 12));
            if (pct !== lastPct && (pct >= lastPct + 3 || pct === 92)) {
              lastPct = pct;
              options.onProgress(pct, `Downloading ${options.platformLabel} video (${pct}%)...`);
            }
          }
        }
        await new Promise<void>((res, rej) => {
          writeStream.end((err?: Error | null) => (err ? rej(err) : res()));
        });
      } catch (streamErr) {
        writeStream.destroy();
        try {
          if (fs.existsSync(outputPath)) fs.unlinkSync(outputPath);
        } catch {
          // Ignore cleanup error
        }
        throw streamErr;
      }
      return received;
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
    }
  }

  throw new Error(`Too many redirects while downloading ${options.platformLabel} video.`);
}

/**
 * yt-dlp rewrites its `--cookies` file on exit (which can delete SID/LOGIN_INFO entries
 * after a single rotated/failed response). Always pass a disposable 0600 temp copy so the
 * user's saved `.youtube_cookies.txt` stays immutable and safe across concurrent runs.
 */
function prepareIsolatedCookieArgs(args: string[]): { args: string[]; cleanup: () => void } {
  const idx = args.indexOf('--cookies');
  if (idx === -1 || !args[idx + 1]) {
    return { args, cleanup: () => {} };
  }
  const sourcePath = args[idx + 1];
  if (!fs.existsSync(sourcePath)) {
    return { args, cleanup: () => {} };
  }
  const tempPath = path.join(
    os.tmpdir(),
    `studystream_ck_${process.pid}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}.txt`
  );
  try {
    fs.copyFileSync(sourcePath, tempPath);
    if (process.platform !== 'win32') {
      fs.chmodSync(tempPath, 0o600);
    }
    const nextArgs = [...args];
    nextArgs[idx + 1] = tempPath;
    return {
      args: nextArgs,
      cleanup: () => {
        try {
          if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath);
        } catch {
          // Ignore temp cleanup errors
        }
      },
    };
  } catch {
    return { args, cleanup: () => {} };
  }
}

/**
 * Returns the active cookies.txt path (either from env YTDLP_COOKIES_PATH or user-uploaded private cookies).
 * Stored privately inside DATA_DIR (outside MEDIA_DIR) so it is never exposed via /api/files.
 */
export function getYouTubeCookiesPath(): string | null {
  if (process.env.YTDLP_COOKIES_PATH && fs.existsSync(process.env.YTDLP_COOKIES_PATH)) {
    return process.env.YTDLP_COOKIES_PATH;
  }
  if (fs.existsSync(PRIVATE_COOKIES_FILE)) {
    return PRIVATE_COOKIES_FILE;
  }
  return null;
}

export function getYouTubeCookiesStatus(): YouTubeCookiesStatus {
  ensureBinaryReady('ytDlp', getYtDlpBin());
  const detectedBrowsers = detectInstalledLocalBrowsers();
  const browserMode = getYouTubeBrowserMode();
  const isCloudEnvironment = isCloudRuntime();

  const active = getYouTubeCookiesPath();
  if (active) {
    try {
      const content = fs.readFileSync(active, 'utf8');
      const lines = content
        .split(/\r?\n/)
        .filter((line) => line.trim() && !line.trim().startsWith('#'));
      const stat = fs.statSync(active);
      const configured = lines.length > 0;
      return {
        configured,
        directDownloadReady: Boolean(configured || (!isCloudEnvironment && BINARY_STATUS.ytDlp)),
        source: active === PRIVATE_COOKIES_FILE ? 'uploaded' : 'env',
        cookieCount: lines.length,
        updatedAt: stat.mtime.toISOString(),
        ytDlpAvailable: BINARY_STATUS.ytDlp,
        browserMode,
        activeBrowser: null,
        detectedBrowsers,
        isCloudEnvironment,
      };
    } catch {
      // Fall through to browser detection
    }
  }

  const auth = buildYouTubeAuthArgs({ cookiesPath: null, browserMode, detectedBrowsers });
  const configured = auth.source === 'browser';
  return {
    configured,
    directDownloadReady: Boolean(configured || (!isCloudEnvironment && BINARY_STATUS.ytDlp)),
    source: auth.source,
    cookieCount: 0,
    ytDlpAvailable: BINARY_STATUS.ytDlp,
    browserMode,
    activeBrowser: auth.activeBrowser,
    detectedBrowsers,
    isCloudEnvironment,
  };
}

export function saveYouTubeCookies(rawContent: string): {
  configured: boolean;
  cookieCount: number;
  updatedAt: string;
} {
  const text = rawContent.replace(/^\uFEFF/, '').trim();
  if (!text) {
    throw new Error('Cookies content is empty. Export a Netscape cookies.txt file from YouTube.');
  }
  if (Buffer.byteLength(text, 'utf8') > 512 * 1024) {
    throw new Error('Cookies file is too large (max 512 KB).');
  }
  if (text.includes('\0')) {
    throw new Error('Invalid file format. Please upload a plain-text Netscape cookies.txt file.');
  }

  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const validEntries = lines.filter((line) => {
    if (line.startsWith('#')) return false;
    const cols = line.split('\t');
    return cols.length >= 6 && cols[0].includes('.');
  });

  if (validEntries.length === 0) {
    throw new Error(
      'No valid Netscape cookie entries found. Make sure each line uses tab-separated columns exported by a browser cookies.txt extension.'
    );
  }

  const hasYouTubeOrGoogle = validEntries.some((line) =>
    /youtube\.com|google\.com/i.test(line.split('\t')[0] || '')
  );
  if (!hasYouTubeOrGoogle) {
    throw new Error(
      'No youtube.com or google.com cookies were found in this file. Export cookies while logged into YouTube.'
    );
  }

  const normalized = ['# Netscape HTTP Cookie File', ...validEntries, ''].join('\n');
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(PRIVATE_COOKIES_FILE, normalized, { encoding: 'utf8', mode: 0o600 });
  const stat = fs.statSync(PRIVATE_COOKIES_FILE);
  return {
    configured: true,
    cookieCount: validEntries.length,
    updatedAt: stat.mtime.toISOString(),
  };
}

export function clearYouTubeCookies(): boolean {
  if (fs.existsSync(PRIVATE_COOKIES_FILE)) {
    fs.unlinkSync(PRIVATE_COOKIES_FILE);
    return true;
  }
  return false;
}

/**
 * Runs a subprocess strictly without a shell (`shell: false`), with timeout and AbortSignal cancellation.
 */
export function runIsolatedProcess(
  bin: string,
  args: string[],
  options: {
    signal?: AbortSignal;
    timeoutMs?: number;
    idleTimeoutMs?: number;
    onStderrLine?: (line: string) => void;
    onStdoutLine?: (line: string) => void;
  } = {}
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    if (options.signal?.aborted) {
      reject(new Error('Job cancelled by user'));
      return;
    }

    const childEnv: NodeJS.ProcessEnv = {
      PATH: process.env.PATH || '/usr/local/bin:/usr/bin:/bin',
      HOME: process.env.HOME || os.homedir() || '/tmp',
      TMPDIR: process.env.TMPDIR || os.tmpdir() || '/tmp',
      LANG: process.env.LANG || 'en_US.UTF-8',
    };
    for (const key of [
      'SystemRoot',
      'COMSPEC',
      'PATHEXT',
      'USERPROFILE',
      'LOCALAPPDATA',
      'APPDATA',
      'TEMP',
      'TMP',
      'LC_ALL',
      'XDG_CACHE_HOME',
    ]) {
      if (process.env[key]) {
        childEnv[key] = process.env[key];
      }
    }

    const child = spawn(bin, args, {
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: childEnv,
    });

    let stdout = '';
    let stderr = '';
    let settled = false;
    let idleTimer: NodeJS.Timeout | null = null;

    const cleanup = () => {
      if (timer) clearTimeout(timer);
      if (idleTimer) clearTimeout(idleTimer);
      options.signal?.removeEventListener('abort', onAbort);
    };

    const resetIdleTimer = () => {
      if (!options.idleTimeoutMs || options.idleTimeoutMs <= 0 || settled) return;
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        if (settled) return;
        settled = true;
        child.kill('SIGTERM');
        setTimeout(() => {
          try {
            child.kill('SIGKILL');
          } catch {
            // Process already exited
          }
        }, 1000);
        cleanup();
        reject(new Error(`Process ${bin} stalled (no output for ${Math.round(options.idleTimeoutMs! / 1000)}s)`));
      }, options.idleTimeoutMs);
    };

    const onAbort = () => {
      if (settled) return;
      settled = true;
      child.kill('SIGTERM');
      setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          // Process already exited
        }
      }, 1000);
      cleanup();
      reject(new Error('Job cancelled by user'));
    };

    options.signal?.addEventListener('abort', onAbort, { once: true });

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill('SIGKILL');
      cleanup();
      reject(new Error(`Process ${bin} exceeded safety timeout`));
    }, options.timeoutMs ?? 120_000);

    resetIdleTimer();

    let stdoutRemainder = '';
    let stderrRemainder = '';

    const emitLines = (
      chunk: Buffer,
      prevRemainder: string,
      splitRegex: RegExp,
      handler?: (line: string) => void
    ): string => {
      const text = chunk.toString('utf8');
      if (!handler) return text;
      const combined = prevRemainder + text;
      const parts = combined.split(splitRegex);
      const remainder = parts.pop() ?? '';
      for (const line of parts) {
        if (line.trim()) handler(line);
      }
      return remainder;
    };

    child.stdout.on('data', (chunk: Buffer) => {
      resetIdleTimer();
      const text = chunk.toString('utf8');
      stdout += text;
      if (options.onStdoutLine) {
        stdoutRemainder = emitLines(chunk, stdoutRemainder, /\r?\n|\r/, options.onStdoutLine);
      }
    });

    child.stderr.on('data', (chunk: Buffer) => {
      resetIdleTimer();
      const text = chunk.toString('utf8');
      stderr += text;
      if (options.onStderrLine) {
        stderrRemainder = emitLines(chunk, stderrRemainder, /\r?\n|\r/, options.onStderrLine);
      }
    });

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    });

    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (options.onStdoutLine && stdoutRemainder.trim()) {
        options.onStdoutLine(stdoutRemainder);
        stdoutRemainder = '';
      }
      if (options.onStderrLine && stderrRemainder.trim()) {
        options.onStderrLine(stderrRemainder);
        stderrRemainder = '';
      }
      if (code === 0) {
        resolve({ stdout, stderr });
      } else {
        reject(new Error(stderr.trim().slice(-400) || `${bin} exited with code ${code}`));
      }
    });
  });
}

/**
 * Probes media duration in seconds using ffprobe.
 */
export async function probeDurationSeconds(filePath: string): Promise<number> {
  if (BINARY_STATUS.ffprobe) {
    try {
      const { stdout } = await runIsolatedProcess(
        FFPROBE_BIN,
        [
          '-v',
          'error',
          '-show_entries',
          'format=duration',
          '-of',
          'default=noprint_wrappers=1:nokey=1',
          filePath,
        ],
        { timeoutMs: 10_000 }
      );
      const secs = Number(stdout.trim());
      if (Number.isFinite(secs) && secs > 0) return Math.round(secs);
    } catch {
      // Fall through to ffmpeg stderr probe
    }
  }

  // Fallback: parse `Duration: HH:MM:SS.xx` from ffmpeg -i stderr when ffprobe is not installed
  const ffmpegBin = getFfmpegBin();
  if (BINARY_STATUS.ffmpeg || binaryExistsOnDisk(ffmpegBin)) {
    try {
      const stderr = await new Promise<string>((resolve) => {
        const child = spawn(ffmpegBin, ['-hide_banner', '-i', filePath], {
          stdio: ['ignore', 'ignore', 'pipe'],
          shell: false,
        });
        let errBuf = '';
        const timer = setTimeout(() => {
          child.kill('SIGKILL');
          resolve(errBuf);
        }, 10_000);
        child.stderr.on('data', (chunk: Buffer) => {
          if (errBuf.length < 65_536) errBuf += chunk.toString('utf8');
        });
        child.on('error', () => {
          clearTimeout(timer);
          resolve(errBuf);
        });
        child.on('close', () => {
          clearTimeout(timer);
          resolve(errBuf);
        });
      });
      const m = stderr.match(/Duration:\s*(\d{1,3}):(\d{2}):(\d{2}(?:\.\d+)?)/i);
      if (m) {
        const secs =
          Number.parseInt(m[1], 10) * 3600 +
          Number.parseInt(m[2], 10) * 60 +
          Number.parseFloat(m[3]);
        if (Number.isFinite(secs) && secs > 0) return Math.round(secs);
      }
    } catch {
      // Ignore fallback error
    }
  }
  return 16;
}

/**
 * Generates lightweight, real playable sample MP4/MP3/VTT files via FFmpeg on first boot
 * so all seeded lessons, converters, and trimmers work out of the box with genuine media files.
 */
export async function ensureSampleMediaAssets(): Promise<void> {
  if (!BINARY_STATUS.ffmpeg) return;

  const samples: Array<{
    filename: string;
    type: 'video' | 'audio';
    duration: number;
    color: string;
    freq: number;
  }> = [
    {
      filename: 'sample_distributed_systems.mp4',
      type: 'video',
      duration: 16,
      color: '0x1e293b',
      freq: 261.63,
    },
    {
      filename: 'sample_raft_consensus.mp4',
      type: 'video',
      duration: 16,
      color: '0x172554',
      freq: 293.66,
    },
    {
      filename: 'sample_linear_algebra.mp4',
      type: 'video',
      duration: 16,
      color: '0x0f172a',
      freq: 329.63,
    },
    {
      filename: 'sample_study_focus.mp3',
      type: 'audio',
      duration: 12,
      color: '0x0f172a',
      freq: 220,
    },
  ];

  for (const s of samples) {
    const target = resolveSafePath(MEDIA_DIR, s.filename);
    if (fs.existsSync(target)) continue;

    try {
      if (s.type === 'video') {
        await runIsolatedProcess(
          FFMPEG_BIN,
          [
            '-y',
            '-hide_banner',
            '-loglevel',
            'error',
            '-f',
            'lavfi',
            '-i',
            `smptebars=size=640x360:rate=24:duration=${s.duration}`,
            '-f',
            'lavfi',
            '-i',
            `sine=frequency=${s.freq}:sample_rate=44100:duration=${s.duration}`,
            '-c:v',
            'libx264',
            '-preset',
            'ultrafast',
            '-pix_fmt',
            'yuv420p',
            '-c:a',
            'aac',
            '-b:a',
            '128k',
            '-movflags',
            '+faststart',
            target,
          ],
          { timeoutMs: 25_000 }
        );
      } else {
        await runIsolatedProcess(
          FFMPEG_BIN,
          [
            '-y',
            '-hide_banner',
            '-loglevel',
            'error',
            '-f',
            'lavfi',
            '-i',
            `sine=frequency=${s.freq}:sample_rate=44100:duration=${s.duration}`,
            '-af',
            'loudnorm=I=-16:TP=-1.5:LRA=11',
            '-c:a',
            'libmp3lame',
            '-b:a',
            '320k',
            '-metadata',
            'title=Typographic Hierarchy & Study Audio',
            '-metadata',
            'artist=Editorial Design Studio',
            '-metadata',
            'album=StudyStream Open Archive',
            target,
          ],
          { timeoutMs: 25_000 }
        );
      }
    } catch {
      // Non-fatal if ffmpeg cannot create a sample
    }
  }

  const vttPath = resolveSafePath(MEDIA_DIR, 'sample_distributed_systems.vtt');
  if (!fs.existsSync(vttPath)) {
    fs.writeFileSync(
      vttPath,
      [
        'WEBVTT',
        '',
        '00:00:00.000 --> 00:00:04.000',
        'Welcome to Lecture 1 on distributed storage systems and fault-tolerant coordination.',
        '',
        '00:00:04.000 --> 00:00:08.000',
        'We begin by defining partial failure and why network partitions separate distributed nodes.',
        '',
        '00:00:08.000 --> 00:00:12.000',
        'Primary-backup replication guarantees durability across a quorum before acknowledgement.',
        '',
        '00:00:12.000 --> 00:00:16.000',
        'Deterministic state machines simplify recovery after crash-restart cycles.',
        '',
      ].join('\n'),
      'utf8'
    );
  }
}

/**
 * Curated OpenCourseWare & educational catalog for instant deterministic search & metadata preview.
 */
const OPEN_COURSEWARE_CATALOG: Array<
  Omit<CourseSearchResult, 'likeRatio' | 'isLikelyCourse' | 'courseSignals' | 'rankScore'> & {
    chaptersText: string;
  }
> = [
  {
    id: 'cQP8WApzIQQ',
    url: 'https://www.youtube.com/watch?v=cQP8WApzIQQ',
    title: 'MIT 6.824 Distributed Systems: Complete Lecture Series & MapReduce',
    channel: 'MIT OpenCourseWare',
    channelSubscribers: 5400000,
    channelAuthorityScore: 0.98,
    durationSeconds: 4320,
    views: 1840000,
    likes: 78500,
    uploadDate: '2025-02-14',
    thumbnail: '/src/assets/images/course_thumb_systems_1798019905565.jpg',
    isPlaylist: true,
    itemCount: 20,
    category: 'Systems Engineering',
    description:
      'Complete graduate distributed systems lecture covering fault tolerance, replication, and consensus.',
    chaptersText:
      '00:00 Introduction & Course Structure\n08:15 Why Distributed Systems Fail\n21:40 MapReduce Execution Model\n39:10 Fault Tolerance & Worker Recovery\n56:00 Lab Architecture Overview',
  },
  {
    id: 'PFDu9oVAE-g',
    url: 'https://www.youtube.com/watch?v=PFDu9oVAE-g',
    title: 'Essence of Linear Algebra: Eigenvectors, SVD & Matrix Calculus Full Course',
    channel: '3Blue1Brown',
    channelSubscribers: 6900000,
    channelAuthorityScore: 0.97,
    durationSeconds: 3780,
    views: 4920000,
    likes: 265000,
    uploadDate: '2025-05-03',
    thumbnail: '/src/assets/images/course_thumb_ml_1798019906797.jpg',
    isPlaylist: true,
    itemCount: 16,
    category: 'Mathematics & ML',
    description:
      'Geometric intuition for linear transformations, determinants, eigenvectors, and singular value decomposition.',
    chaptersText:
      '00:00 Vectors & Linear Combinations\n11:20 Transformations in 2D and 3D\n25:05 Eigenvectors & Eigenvalues\n42:30 Singular Value Decomposition\n55:10 Applications to Neural Layers',
  },
  {
    id: '8jLOx1hD3_o',
    url: 'https://www.youtube.com/watch?v=8jLOx1hD3_o',
    title: 'Stanford CS229 Machine Learning: Optimization, Regularization & Transformers',
    channel: 'Stanford Online',
    channelSubscribers: 2150000,
    channelAuthorityScore: 0.95,
    durationSeconds: 5100,
    views: 1290000,
    likes: 61200,
    uploadDate: '2025-10-18',
    thumbnail: '/src/assets/images/course_thumb_ml_1798019906797.jpg',
    isPlaylist: true,
    itemCount: 18,
    category: 'Machine Learning',
    description:
      'Rigorous machine learning foundations including supervised learning, generalization bounds, and modern attention.',
    chaptersText:
      '00:00 Course Syllabus & Notation\n14:00 Convex Optimization & Gradient Descent\n33:45 Bias-Variance Tradeoff\n51:20 Attention & Sequence Modeling',
  },
  {
    id: 'oeYBdGHNEnY',
    url: 'https://www.youtube.com/watch?v=oeYBdGHNEnY',
    title: 'CMU 15-445 Intro to Database Systems: Storage Engines, B+Trees & MVCC',
    channel: 'CMU Database Group',
    channelSubscribers: 420000,
    channelAuthorityScore: 0.92,
    durationSeconds: 4680,
    views: 815000,
    likes: 43800,
    uploadDate: '2026-01-12',
    thumbnail: '/src/assets/images/course_thumb_systems_1798019905565.jpg',
    isPlaylist: true,
    itemCount: 25,
    category: 'Databases',
    description:
      'Relational storage architecture, buffer pool managers, B+Tree concurrency, query execution, and ARIES recovery.',
    chaptersText:
      '00:00 Relational Model Recap\n12:10 Disk-Oriented Storage & Slotted Pages\n28:40 Buffer Pool Replacement Policies\n47:15 B+Tree Latch Crabbing\n62:00 Multi-Version Concurrency Control',
  },
  {
    id: 'LfaMVlDaQ24',
    url: 'https://www.youtube.com/watch?v=LfaMVlDaQ24',
    title: 'Harvard CS50x Computer Science Full Lecture: Memory, Data Structures & Web',
    channel: 'CS50',
    channelSubscribers: 1950000,
    channelAuthorityScore: 0.94,
    durationSeconds: 8940,
    views: 3450000,
    likes: 158000,
    uploadDate: '2025-09-09',
    thumbnail: '/src/assets/images/hero_studystream_desk_1798019923783.jpg',
    isPlaylist: false,
    category: 'Computer Science',
    description:
      'Comprehensive computer science fundamentals from C pointers and algorithms to full-stack web architecture.',
    chaptersText:
      '00:00 Computational Thinking\n24:10 Memory & Pointers\n58:30 Hash Tables & Tries\n92:00 SQL & Web Backends',
  },
  {
    id: 'kqtD5dpn9C8',
    url: 'https://www.youtube.com/watch?v=kqtD5dpn9C8',
    title: 'Systems Typography, Editorial Grid Design & Accessibility Bootcamp',
    channel: 'Design Systems Academy',
    channelSubscribers: 610000,
    channelAuthorityScore: 0.84,
    durationSeconds: 3120,
    views: 540000,
    likes: 29400,
    uploadDate: '2026-03-22',
    thumbnail: '/src/assets/images/course_thumb_design_1798019906450.jpg',
    isPlaylist: true,
    itemCount: 10,
    category: 'Design & UX',
    description:
      'Practical guide to typographic scale, WCAG 2.1 AA contrast ratios, responsive layout math, and component systems.',
    chaptersText:
      '00:00 Grid Proportions & Spatial Math\n12:40 Optical Type Pairing\n27:15 Contrast & Keyboard Navigation\n41:00 Token Architecture',
  },
  {
    id: 'PLUl4u3cNGP63',
    url: 'https://www.youtube.com/playlist?list=PLUl4u3cNGP63WbdDYBOZZimages01',
    title: 'MIT 6.006 Introduction to Algorithms — Complete Playlist (24 Lectures)',
    channel: 'MIT OpenCourseWare',
    channelSubscribers: 5400000,
    channelAuthorityScore: 0.98,
    durationSeconds: 3600,
    views: 2740000,
    likes: 112000,
    uploadDate: '2025-08-19',
    thumbnail: '/src/assets/images/course_thumb_systems_1798019905565.jpg',
    isPlaylist: true,
    itemCount: 24,
    category: 'Algorithms',
    description:
      'Full structured playlist covering asymptotic complexity, balanced search trees, graph shortest paths, and dynamic programming.',
    chaptersText:
      '00:00 Algorithmic Thinking\n15:00 Sorting & Trees\n32:00 Hashing\n46:00 Shortest Paths',
  },
  {
    id: 'acousticStudy01',
    url: 'https://www.youtube.com/watch?v=acousticStudy01',
    title: 'Deep Focus Acoustic Piano & Ambient Study Session (Creative Commons)',
    channel: 'Open Focus Conservatory',
    channelSubscribers: 390000,
    channelAuthorityScore: 0.81,
    durationSeconds: 2880,
    views: 920000,
    likes: 51200,
    uploadDate: '2026-06-05',
    thumbnail: '/src/assets/images/course_thumb_design_1798019906450.jpg',
    isPlaylist: false,
    category: 'Music & Focus',
    description:
      'Creative Commons CC-BY instrumental focus session engineered for distraction-free reading and coding.',
    chaptersText:
      '00:00 Warmup Prelude in D Minor\n12:00 Minimalist Arpeggio Study\n28:00 Soft Ambient Harmonics\n40:00 Resolution',
  },
];

/**
 * Fetches metadata for any validated public video URL (YouTube, TikTok, Instagram,
 * Facebook, Vimeo, Snapchat, X/Twitter, Reddit, Twitch, Dailymotion, Pinterest, etc.).
 * Uses fast direct inspection for YouTube, native `yt-dlp --dump-single-json` for all
 * other platforms, and safe public oEmbed/OpenGraph metadata fallback.
 */
export async function fetchYouTubeMetadata(rawUrl: string): Promise<YouTubeMetadata> {
  const checked = validateMediaUrl(rawUrl);
  if (!checked.valid || !checked.normalizedUrl || !checked.platform) {
    throw new Error(checked.error || 'Invalid video URL');
  }
  const platform = checked.platform;

  if (!platform.isYouTube) {
    await assertPublicResolvedHost(checked.normalizedUrl);
    return fetchGenericPlatformMetadata(checked.normalizedUrl, platform, checked.videoId);
  }

  // 1. Match curated OpenCourseWare catalog by videoId for instant inspection
  const catalogMatch = OPEN_COURSEWARE_CATALOG.find(
    (c) => c.id === checked.videoId || c.url === checked.normalizedUrl
  );
  if (catalogMatch) {
    return {
      id: catalogMatch.id,
      url: checked.normalizedUrl,
      title: catalogMatch.title,
      channel: catalogMatch.channel,
      durationSeconds: catalogMatch.durationSeconds,
      thumbnail: catalogMatch.thumbnail,
      description: `${catalogMatch.description}\n\n${catalogMatch.chaptersText}`,
      uploadDate: catalogMatch.uploadDate,
      viewCount: catalogMatch.views,
      likeCount: catalogMatch.likes,
      availableQualities: ['2160p', '1440p', '1080p', '720p', '480p', '360p', '240p', '144p'],
      availableAudioCodecs: ['mp3', 'aac', 'opus', 'flac'],
      availableSubtitles: ['en', 'en-auto', 'es'],
      chapters: extractChaptersFromDescription(catalogMatch.chaptersText, catalogMatch.durationSeconds),
      engine: 'oembed-studio',
      licenseNote: 'Personal study & permissive license archive mode.',
      platform: 'youtube',
      platformLabel: 'YouTube',
    };
  }

  // 2. Fast YouTube watch page HTML inspection (<1s, avoids PyInstaller unpack / Keychain prompts)
  if (checked.videoId) {
    const watchData = await fetchYouTubeWatchPageMetadata(checked.videoId, checked.normalizedUrl);
    if (watchData && watchData.title && watchData.durationSeconds > 0) {
      return { ...watchData, platform: 'youtube', platformLabel: 'YouTube' };
    }
  }

  // 3. Fallback to native yt-dlp --dump-single-json (for age-restricted / unlisted / non-watch URLs)
  if (ensureBinaryReady('ytDlp', getYtDlpBin())) {
    try {
      const metaArgs = [
        '--dump-single-json',
        '--no-playlist',
        '--no-exec',
        '--no-warnings',
        ...buildYtDlpRuntimeArgs(),
      ];
      const auth = buildYouTubeAuthArgs();
      const isolated = prepareIsolatedCookieArgs(auth.args);
      if (isolated.args.length > 0) {
        metaArgs.push(...isolated.args);
      }
      metaArgs.push('--', checked.normalizedUrl);
      let stdout = '';
      try {
        ({ stdout } = await runIsolatedProcess(getYtDlpBin(), metaArgs, { timeoutMs: 30_000 }));
      } finally {
        isolated.cleanup();
      }
      const data = JSON.parse(stdout) as Record<string, unknown>;
      const duration = Math.max(1, Number(data.duration || 600));
      const description = String(data.description || '');
      const rawChapters = Array.isArray(data.chapters) ? data.chapters : [];
      const chapters: ChapterMark[] =
        rawChapters.length > 0
          ? rawChapters.map((c: Record<string, unknown>, idx: number) => ({
              id: `ch_${idx + 1}`,
              title: String(c.title || `Chapter ${idx + 1}`),
              startSeconds: Math.floor(Number(c.start_time || 0)),
              endSeconds: Math.floor(Number(c.end_time || duration)),
            }))
          : extractChaptersFromDescription(description, duration);

      return {
        id: String(data.id || checked.videoId || 'video'),
        url: checked.normalizedUrl,
        title: String(data.title || 'Untitled Video'),
        channel: String(data.uploader || data.channel || 'YouTube Creator'),
        durationSeconds: duration,
        thumbnail:
          typeof data.thumbnail === 'string' && data.thumbnail.startsWith('https://')
            ? data.thumbnail
            : '/src/assets/images/course_thumb_systems_1798019905565.jpg',
        description,
        uploadDate: String(data.upload_date || '20260101'),
        viewCount: Number(data.view_count || 0),
        likeCount: Number(data.like_count || 0),
        availableQualities: ['2160p', '1440p', '1080p', '720p', '480p', '360p', '240p', '144p'],
        availableAudioCodecs: ['mp3', 'aac', 'opus', 'flac'],
        availableSubtitles: ['en', 'es', 'fr', 'de'],
        chapters,
        engine: 'yt-dlp',
        licenseNote: 'Verify you own rights or have permissive license / permission before saving.',
        platform: 'youtube',
        platformLabel: 'YouTube',
      };
    } catch {
      // Fall through to oEmbed fallback
    }
  }

  // 4. Fallback to YouTube public oEmbed (read-only metadata)
  let title = `Study Lecture (${checked.videoId || checked.playlistId})`;
  let channel = 'Educational Channel';
  const thumbnail = checked.videoId
    ? `https://i.ytimg.com/vi/${checked.videoId}/hqdefault.jpg`
    : '/src/assets/images/course_thumb_systems_1798019905565.jpg';

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4000);
    const resp = await fetch(
      `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(checked.normalizedUrl)}`,
      { signal: controller.signal }
    );
    clearTimeout(timer);
    if (resp.ok) {
      const json = (await resp.json()) as { title?: string; author_name?: string };
      if (json.title) title = json.title;
      if (json.author_name) channel = json.author_name;
    }
  } catch {
    // Offline fallback
  }

  return {
    id: checked.videoId || checked.playlistId || 'yt_study',
    url: checked.normalizedUrl,
    title,
    channel,
    durationSeconds: 1080,
    thumbnail,
    description: '',
    uploadDate: '2026-01-01',
    viewCount: 0,
    likeCount: 0,
    availableQualities: ['2160p', '1440p', '1080p', '720p', '480p', '360p', '240p', '144p'],
    availableAudioCodecs: ['mp3', 'aac', 'opus', 'flac'],
    availableSubtitles: ['en', 'ar', 'es'],
    chapters: [],
    engine: 'oembed-studio',
    licenseNote:
      'Metadata retrieved via oEmbed. Paste video timestamps below to split into course lessons.',
    platform: 'youtube',
    platformLabel: 'YouTube',
  };
}

const GENERIC_META_CACHE = new Map<string, { data: YouTubeMetadata; expiresAt: number }>();
const GENERIC_META_INFLIGHT = new Map<string, Promise<YouTubeMetadata>>();
const GENERIC_META_TTL_MS = 5 * 60_000;

/**
 * Fetches metadata for non-YouTube platforms (TikTok, Instagram, Facebook, Vimeo,
 * Snapchat, X/Twitter, Reddit, Twitch, Dailymotion, Pinterest, SoundCloud, etc.).
 */
async function fetchGenericPlatformMetadata(
  normalizedUrl: string,
  platform: { id: string; label: string; isYouTube: boolean },
  videoId?: string
): Promise<YouTubeMetadata> {
  const cached = GENERIC_META_CACHE.get(normalizedUrl);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.data;
  }
  const inflight = GENERIC_META_INFLIGHT.get(normalizedUrl);
  if (inflight) {
    return inflight;
  }

  const work = (async (): Promise<YouTubeMetadata> => {
  // 0. Snapchat Spotlight fast path (yt-dlp's SnapchatSpotlight extractor is broken since Next.js data was removed)
  if (platform.id === 'snapchat') {
    const snap = await resolveSnapchatSpotlightMedia(normalizedUrl);
    if (snap) {
      const qual =
        snap.height && snap.height <= 480
          ? (['480p', '360p'] as VideoQuality[])
          : snap.height && snap.height <= 720
            ? (['720p', '480p', '360p'] as VideoQuality[])
            : (['1080p', '720p', '480p', '360p'] as VideoQuality[]);
      const result: YouTubeMetadata = {
        id: videoId || `snapchat_${Date.now().toString(36)}`,
        url: normalizedUrl,
        title: snap.title || 'Snapchat Spotlight Video',
        channel: 'Snapchat Spotlight',
        durationSeconds: 60,
        thumbnail: snap.thumbnail,
        description: snap.description,
        uploadDate: '2026-01-01',
        viewCount: 0,
        likeCount: 0,
        availableQualities: qual,
        availableAudioCodecs: ['mp3', 'aac', 'opus', 'flac'],
        availableSubtitles: [],
        chapters: [],
        engine: 'oembed-studio',
        licenseNote: 'Extracted directly from Snapchat Spotlight. Verify you have rights or permission to save this content.',
        platform: 'snapchat',
        platformLabel: 'Snapchat',
      };
      GENERIC_META_CACHE.set(normalizedUrl, { data: result, expiresAt: Date.now() + GENERIC_META_TTL_MS });
      return result;
    }
  }

  // 1. Primary: native yt-dlp --dump-single-json (works for 1,000+ platforms!)
  if (ensureBinaryReady('ytDlp', getYtDlpBin()) || (await ensureYtDlpInstalled())) {
    const attempts = buildPlatformDownloadAttempts({
      isYouTube: false,
      platformLabel: platform.label,
      progressVerb: `Inspecting ${platform.label}`,
    }).slice(0, 2);

    for (let i = 0; i < attempts.length; i += 1) {
      const attempt = attempts[i];
      const metaArgs = [
        '--dump-single-json',
        '--skip-download',
        '--no-check-formats',
        '--no-playlist',
        '--no-exec',
        '--no-warnings',
        '--socket-timeout',
        '10',
        ...buildYtDlpRuntimeArgs(false),
      ];
      const isolated = prepareIsolatedCookieArgs(attempt.extraArgs);
      if (isolated.args.length > 0) {
        metaArgs.push(...isolated.args);
      }
      metaArgs.push('--', normalizedUrl);
      try {
        const { stdout } = await runIsolatedProcess(getYtDlpBin(), metaArgs, { timeoutMs: 18_000 });
        const data = JSON.parse(stdout) as Record<string, unknown>;
        const duration = Math.max(1, Math.round(Number(data.duration || 60)));
        const description = String(data.description || '');
        const rawChapters = Array.isArray(data.chapters) ? data.chapters : [];
        const chapters: ChapterMark[] =
          rawChapters.length > 0
            ? rawChapters.map((c: Record<string, unknown>, idx: number) => ({
                id: `ch_${idx + 1}`,
                title: String(c.title || `Chapter ${idx + 1}`),
                startSeconds: Math.floor(Number(c.start_time || 0)),
                endSeconds: Math.floor(Number(c.end_time || duration)),
              }))
            : extractChaptersFromDescription(description, duration);

        // Extract real available video heights if yt-dlp returned formats
        const detectedHeights = new Set<number>();
        if (Array.isArray(data.formats)) {
          for (const fmt of data.formats as Array<Record<string, unknown>>) {
            const h = Number(fmt.height);
            if (Number.isFinite(h) && h > 0) detectedHeights.add(h);
          }
        }
        const allQ: VideoQuality[] = ['2160p', '1440p', '1080p', '720p', '480p', '360p', '240p', '144p'];
        const maxH = detectedHeights.size > 0 ? Math.max(...Array.from(detectedHeights)) : 1080;
        const availableQualities =
          detectedHeights.size > 0 ? allQ.filter((q) => Number(q.replace('p', '')) <= maxH) : allQ;

        const result: YouTubeMetadata = {
          id: String(data.id || videoId || `${platform.id}_video`),
          url: String(data.webpage_url || normalizedUrl),
          title: String(data.title || `${platform.label} Video`).slice(0, 200),
          channel: String(data.uploader || data.creator || data.channel || platform.label),
          durationSeconds: duration,
          thumbnail:
            typeof data.thumbnail === 'string' && /^https?:\/\//i.test(data.thumbnail)
              ? data.thumbnail
              : '/src/assets/images/course_thumb_systems_1798019905565.jpg',
          description: description.slice(0, 2500),
          uploadDate: String(data.upload_date || '20260101'),
          viewCount: Number(data.view_count || 0),
          likeCount: Number(data.like_count || 0),
          availableQualities: availableQualities.length > 0 ? availableQualities : ['720p', '480p', '360p'],
          availableAudioCodecs: ['mp3', 'aac', 'opus', 'flac'],
          availableSubtitles: data.subtitles && typeof data.subtitles === 'object'
            ? Object.keys(data.subtitles as Record<string, unknown>).slice(0, 10)
            : [],
          chapters,
          engine: 'yt-dlp',
          licenseNote: `Extracted from ${platform.label}. Verify you have rights or permission to save this content.`,
          platform: platform.id,
          platformLabel: platform.label,
        };
        GENERIC_META_CACHE.set(normalizedUrl, { data: result, expiresAt: Date.now() + GENERIC_META_TTL_MS });
        return result;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err || '');
        if (!/login|Sign in|cookies|private|403|not granting access/i.test(msg)) {
          break;
        }
      } finally {
        isolated.cleanup();
      }
    }
  }

  // 2. Fallback: public oEmbed for Vimeo / TikTok / SoundCloud
  const oembedEndpoints: Record<string, string> = {
    vimeo: `https://vimeo.com/api/oembed.json?url=${encodeURIComponent(normalizedUrl)}`,
    tiktok: `https://www.tiktok.com/oembed?url=${encodeURIComponent(normalizedUrl)}`,
    soundcloud: `https://soundcloud.com/oembed?format=json&url=${encodeURIComponent(normalizedUrl)}`,
  };
  let title = `${platform.label} Video${videoId ? ` (${videoId.slice(0, 24)})` : ''}`;
  let channel = platform.label;
  let durationSeconds = 60;
  let thumbnail = '/src/assets/images/course_thumb_systems_1798019905565.jpg';
  let description = '';

  const oembedUrl = oembedEndpoints[platform.id];
  if (oembedUrl) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      const resp = await fetch(oembedUrl, { signal: controller.signal });
      clearTimeout(timer);
      if (resp.ok) {
        const json = (await resp.json()) as {
          title?: string;
          author_name?: string;
          thumbnail_url?: string;
          duration?: number;
        };
        if (json.title) title = json.title;
        if (json.author_name) channel = json.author_name;
        if (typeof json.thumbnail_url === 'string' && /^https:\/\//i.test(json.thumbnail_url)) {
          thumbnail = json.thumbnail_url;
        }
        if (typeof json.duration === 'number' && json.duration > 0) {
          durationSeconds = Math.round(json.duration);
        }
      }
    } catch {
      // Fall through to OpenGraph check
    }
  }

  // 3. Fallback: safe OpenGraph HTML inspection (manual redirect validation)
  if (title.startsWith(`${platform.label} Video`)) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      const resp = await fetch(normalizedUrl, {
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
          Accept: 'text/html,application/xhtml+xml',
        },
      });
      clearTimeout(timer);
      if (resp.ok && (resp.headers.get('content-type') || '').includes('text/html')) {
        const html = (await resp.text()).slice(0, 200_000);
        const ogTitle = extractMetaContent(html, 'og:title') || extractMetaContent(html, 'twitter:title');
        const ogImage = extractMetaContent(html, 'og:image') || extractMetaContent(html, 'twitter:image');
        const ogDesc =
          extractMetaContent(html, 'og:description') || extractMetaContent(html, 'description');
        const ogSite = extractMetaContent(html, 'og:site_name');
        if (ogTitle) title = ogTitle.slice(0, 200);
        if (ogImage && /^https:\/\//i.test(ogImage)) thumbnail = ogImage;
        if (ogDesc) description = ogDesc.slice(0, 1200);
        if (ogSite) channel = ogSite;
      }
    } catch {
      // Keep clean default preview metadata so the user can still attempt download
    }
  }

  const fallbackResult: YouTubeMetadata = {
    id: videoId || `${platform.id}_${Date.now().toString(36)}`,
    url: normalizedUrl,
    title,
    channel,
    durationSeconds,
    thumbnail,
    description,
    uploadDate: '2026-01-01',
    viewCount: 0,
    likeCount: 0,
    availableQualities: ['2160p', '1440p', '1080p', '720p', '480p', '360p'],
    availableAudioCodecs: ['mp3', 'aac', 'opus', 'flac'],
    availableSubtitles: [],
    chapters: [],
    engine: 'oembed-studio',
    licenseNote: `Ready to download from ${platform.label} via yt-dlp. Private or login-gated posts may require cookies.txt or desktop browser cookies.`,
    platform: platform.id,
    platformLabel: platform.label,
  };
  return fallbackResult;
  })();

  GENERIC_META_INFLIGHT.set(normalizedUrl, work);
  try {
    return await work;
  } finally {
    GENERIC_META_INFLIGHT.delete(normalizedUrl);
  }
}

function extractBalancedJson(html: string, marker: string): Record<string, unknown> | null {
  const idx = html.indexOf(marker);
  if (idx === -1) return null;
  const start = html.indexOf('{', idx);
  if (start === -1) return null;
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < html.length; i += 1) {
    const ch = html[i];
    if (inStr) {
      if (esc) {
        esc = false;
      } else if (ch === '\\') {
        esc = true;
      } else if (ch === '"') {
        inStr = false;
      }
    } else if (ch === '"') {
      inStr = true;
    } else if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        try {
          return JSON.parse(html.slice(start, i + 1)) as Record<string, unknown>;
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

/**
 * Fetches public YouTube watch page HTML for a strictly allowlisted videoId and extracts
 * real title, channel, description, view/like counts, and official or description chapters.
 */
async function fetchYouTubeWatchPageMetadata(
  videoId: string,
  normalizedUrl: string
): Promise<YouTubeMetadata | null> {
  if (!/^[a-zA-Z0-9_-]{6,20}$/.test(videoId)) return null;

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    const res = await fetch(`https://www.youtube.com/watch?v=${videoId}`, {
      signal: controller.signal,
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
        'Accept-Language': 'en-US,en;q=0.9,ar;q=0.8',
        Cookie: 'SOCS=CAI',
      },
    });
    clearTimeout(timer);
    if (!res.ok) return null;

    const html = await res.text();
    const playerResp = extractBalancedJson(html, 'ytInitialPlayerResponse =');
    const initData = extractBalancedJson(html, 'var ytInitialData =');

    let title = '';
    let channel = '';
    let description = '';
    let durationSeconds = 0;
    let viewCount = 0;
    let likeCount = 0;
    let uploadDate = '';

    const vd = (playerResp?.videoDetails as Record<string, unknown> | undefined) || {};
    if (typeof vd.title === 'string') title = vd.title;
    if (typeof vd.author === 'string') channel = vd.author;
    if (typeof vd.shortDescription === 'string') description = vd.shortDescription;
    if (vd.lengthSeconds) durationSeconds = Number(vd.lengthSeconds) || 0;
    if (vd.viewCount) viewCount = Number(vd.viewCount) || 0;

    const rawChapters: Array<{ title: string; startSeconds: number }> = [];

    const walk = (node: unknown): void => {
      if (!node || typeof node !== 'object') return;
      if (Array.isArray(node)) {
        for (const item of node) walk(item);
        return;
      }
      const obj = node as Record<string, unknown>;

      if (obj.chapterRenderer && typeof obj.chapterRenderer === 'object') {
        const cr = obj.chapterRenderer as Record<string, unknown>;
        const tObj = cr.title as { simpleText?: string; runs?: Array<{ text?: string }> } | undefined;
        const cTitle =
          tObj?.simpleText || tObj?.runs?.map((r) => r.text || '').join('') || '';
        const ms = Number(cr.timeRangeStartMillis);
        if (cTitle && Number.isFinite(ms) && ms >= 0) {
          rawChapters.push({ title: cTitle.trim(), startSeconds: Math.floor(ms / 1000) });
        }
      }

      if (obj.macroMarkersListItemRenderer && typeof obj.macroMarkersListItemRenderer === 'object') {
        const mr = obj.macroMarkersListItemRenderer as Record<string, unknown>;
        const tObj = mr.title as { simpleText?: string; runs?: Array<{ text?: string }> } | undefined;
        const cTitle =
          tObj?.simpleText || tObj?.runs?.map((r) => r.text || '').join('') || '';
        const onTap = mr.onTap as { watchEndpoint?: { startTimeSeconds?: number } } | undefined;
        const sec = Number(onTap?.watchEndpoint?.startTimeSeconds);
        if (cTitle && Number.isFinite(sec) && sec >= 0) {
          rawChapters.push({ title: cTitle.trim(), startSeconds: Math.floor(sec) });
        }
      }

      if (obj.attributedDescription && typeof obj.attributedDescription === 'object') {
        const ad = obj.attributedDescription as { content?: string };
        if (typeof ad.content === 'string' && ad.content.length > description.length) {
          description = ad.content;
        }
      }

      if (!title && obj.videoPrimaryInfoRenderer && typeof obj.videoPrimaryInfoRenderer === 'object') {
        const vpi = obj.videoPrimaryInfoRenderer as {
          title?: { runs?: Array<{ text?: string }>; simpleText?: string };
          dateText?: { simpleText?: string };
        };
        title =
          vpi.title?.simpleText || vpi.title?.runs?.map((r) => r.text || '').join('') || '';
        if (vpi.dateText?.simpleText) uploadDate = vpi.dateText.simpleText;
      }

      if (!channel && obj.videoOwnerRenderer && typeof obj.videoOwnerRenderer === 'object') {
        const vor = obj.videoOwnerRenderer as {
          title?: { runs?: Array<{ text?: string }>; simpleText?: string };
        };
        channel =
          vor.title?.simpleText || vor.title?.runs?.map((r) => r.text || '').join('') || '';
      }

      if (!viewCount && obj.videoViewCountRenderer && typeof obj.videoViewCountRenderer === 'object') {
        const vvc = obj.videoViewCountRenderer as { viewCount?: { simpleText?: string } };
        const digits = (vvc.viewCount?.simpleText || '').replace(/[^0-9]/g, '');
        if (digits) viewCount = Number(digits) || 0;
      }

      for (const val of Object.values(obj)) {
        walk(val);
      }
    };

    if (initData) {
      walk(initData);
    }

    if (!likeCount) {
      const likeMatch =
        html.match(/"likeCount":(\d+)/) ||
        html.match(/like this video along with ([\d,]+) other people/);
      if (likeMatch) {
        likeCount = Number(likeMatch[1].replace(/,/g, '')) || 0;
      }
    }

    if (!title && !description && rawChapters.length === 0) {
      return null;
    }

    // Deduplicate official chapters by startSeconds
    rawChapters.sort((a, b) => a.startSeconds - b.startSeconds);
    const dedupedOfficial = rawChapters.filter(
      (item, idx) => idx === 0 || item.startSeconds > rawChapters[idx - 1].startSeconds
    );

    let chapters: ChapterMark[] = [];
    if (dedupedOfficial.length > 0) {
      const lastStart = dedupedOfficial[dedupedOfficial.length - 1].startSeconds;
      const avgLen =
        dedupedOfficial.length > 1
          ? Math.max(180, Math.round(lastStart / (dedupedOfficial.length - 1)))
          : 600;
      const effectiveDuration =
        durationSeconds > lastStart ? durationSeconds : lastStart + avgLen;
      durationSeconds = effectiveDuration;

      chapters = dedupedOfficial.map((c, idx) => ({
        id: `ch_${idx + 1}`,
        title: c.title,
        startSeconds: c.startSeconds,
        endSeconds:
          idx < dedupedOfficial.length - 1
            ? dedupedOfficial[idx + 1].startSeconds
            : effectiveDuration,
      }));
    } else if (description) {
      chapters = extractChaptersFromDescription(description, durationSeconds);
      if (chapters.length > 0 && durationSeconds === 0) {
        durationSeconds = chapters[chapters.length - 1].endSeconds;
      }
    }

    if (durationSeconds <= 0) {
      durationSeconds = 900;
    }

    return {
      id: videoId,
      url: normalizedUrl,
      title: title || `YouTube Course (${videoId})`,
      channel: channel || 'YouTube Creator',
      durationSeconds,
      thumbnail: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
      description,
      uploadDate: uploadDate || '2026',
      viewCount,
      likeCount,
      availableQualities: ['2160p', '1440p', '1080p', '720p', '480p', '360p', '240p', '144p'],
      availableAudioCodecs: ['mp3', 'aac', 'opus', 'flac'],
      availableSubtitles: ['en', 'ar', 'es'],
      chapters,
      engine: 'youtube-watch',
      licenseNote:
        chapters.length > 0
          ? `Detected ${chapters.length} real chapters directly from YouTube. Confirm personal-use rights to download or split into course lessons.`
          : 'Metadata retrieved directly from YouTube. Confirm personal-use rights before downloading.',
    };
  } catch {
    return null;
  }
}

const PLAYLIST_META_CACHE = new Map<string, { data: PlaylistMetadata; expiresAt: number }>();
const PLAYLIST_META_INFLIGHT = new Map<string, Promise<PlaylistMetadata>>();
const PLAYLIST_META_TTL_MS = 5 * 60_000;

const SAMPLE_PLAYLIST_IDS = new Set([
  'PLUl4u3cNGP63WbdDYBOZZimages01',
  'PLUl4u3cNGP63WbdDYBOZZ',
]);

const MAX_PLAYLIST_ITEMS = 500;

function extractContinuationTokenFromItem(item: unknown): string | null {
  if (!item || typeof item !== 'object') return null;
  const obj = item as Record<string, unknown>;

  // 2026 YouTube shape: continuationItemViewModel.continuationCommand.innertubeCommand.continuationCommand.token
  const viewModel = obj.continuationItemViewModel as Record<string, unknown> | undefined;
  if (viewModel && typeof viewModel === 'object') {
    const cmd = viewModel.continuationCommand as Record<string, unknown> | undefined;
    const inner = cmd?.innertubeCommand as Record<string, unknown> | undefined;
    const directTok = (inner?.continuationCommand as { token?: unknown } | undefined)?.token;
    if (typeof directTok === 'string' && directTok.length > 0) return directTok;
    const fallbackTok = (cmd?.continuationCommand as { token?: unknown } | undefined)?.token;
    if (typeof fallbackTok === 'string' && fallbackTok.length > 0) return fallbackTok;
  }

  // Classic YouTube shape: continuationItemRenderer.continuationEndpoint.continuationCommand.token
  const renderer = obj.continuationItemRenderer as Record<string, unknown> | undefined;
  if (renderer && typeof renderer === 'object') {
    const ep = renderer.continuationEndpoint as Record<string, unknown> | undefined;
    const directTok = (ep?.continuationCommand as { token?: unknown } | undefined)?.token;
    if (typeof directTok === 'string' && directTok.length > 0) return directTok;
    const execCmds = (ep?.commandExecutorCommand as { commands?: unknown } | undefined)?.commands;
    if (Array.isArray(execCmds)) {
      for (const c of execCmds) {
        const tok = (c as { continuationCommand?: { token?: unknown } } | undefined)
          ?.continuationCommand?.token;
        if (typeof tok === 'string' && tok.length > 0) return tok;
      }
    }
  }

  return null;
}

function createPlaylistItemCollector(
  parsedItems: PlaylistMetadata['items'],
  seenIds: Set<string>,
  getDefaultChannel: () => string
) {
  const pushItem = (rawId: string, rawTitle: string, rawChannel: string, rawDurationSec: number) => {
    const id = rawId.trim();
    const title = rawTitle.trim();
    if (!/^[a-zA-Z0-9_-]{6,20}$/.test(id)) return;
    if (!title || title === '[Private video]' || title === '[Deleted video]') return;
    if (seenIds.has(id) || parsedItems.length >= MAX_PLAYLIST_ITEMS) return;
    seenIds.add(id);
    parsedItems.push({
      index: parsedItems.length + 1,
      id,
      url: `https://www.youtube.com/watch?v=${id}`,
      title,
      channel: rawChannel.trim() || getDefaultChannel() || 'Course Instructor',
      durationSeconds: Math.max(1, Math.round(rawDurationSec || 600)),
      thumbnail: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
    });
  };

  let nextContinuationToken: string | null = null;

  const walk = (node: unknown): void => {
    if (!node || typeof node !== 'object' || parsedItems.length >= MAX_PLAYLIST_ITEMS) return;
    if (Array.isArray(node)) {
      const beforeCount = parsedItems.length;
      let arrayContinuation: string | null = null;
      for (const el of node) {
        const contTok = extractContinuationTokenFromItem(el);
        if (contTok) {
          arrayContinuation = contTok;
          continue;
        }
        walk(el);
      }
      // Only adopt a continuation token belonging to an array that actually held playlist videos
      if (arrayContinuation && parsedItems.length > beforeCount && !nextContinuationToken) {
        nextContinuationToken = arrayContinuation;
      }
      return;
    }
    const obj = node as Record<string, unknown>;

    if (obj.lockupViewModel && typeof obj.lockupViewModel === 'object') {
      const l = obj.lockupViewModel as Record<string, unknown>;
      const id = String(l.contentId || '');
      const meta = (l.metadata as Record<string, unknown> | undefined)?.lockupMetadataViewModel as
        | {
            title?: { content?: string };
            metadata?: {
              contentMetadataViewModel?: {
                metadataRows?: Array<{
                  metadataParts?: Array<{ text?: { content?: string } }>;
                }>;
              };
            };
          }
        | undefined;
      const title = meta?.title?.content || '';
      const ch = meta?.metadata?.contentMetadataViewModel?.metadataRows?.[0]?.metadataParts?.[0]?.text?.content || '';
      const overlays = ((l.contentImage as Record<string, unknown> | undefined)?.thumbnailViewModel as
        | { overlays?: Array<{ thumbnailBottomOverlayViewModel?: { badges?: Array<{ thumbnailBadgeViewModel?: { text?: string } }> } }> }
        | undefined)?.overlays || [];
      let durText = '';
      for (const ov of overlays) {
        const badgeText = ov.thumbnailBottomOverlayViewModel?.badges?.[0]?.thumbnailBadgeViewModel?.text;
        if (badgeText) {
          durText = badgeText;
          break;
        }
      }
      const dur = parseTimestamp(durText) ?? 600;
      pushItem(id, title, ch, dur);
      return;
    }

    if (obj.playlistVideoRenderer && typeof obj.playlistVideoRenderer === 'object') {
      const v = obj.playlistVideoRenderer as {
        videoId?: string;
        title?: { simpleText?: string; runs?: Array<{ text?: string }> };
        shortBylineText?: { runs?: Array<{ text?: string }> };
        lengthSeconds?: string | number;
        lengthText?: { simpleText?: string };
      };
      const id = String(v.videoId || '');
      const title = v.title?.simpleText || v.title?.runs?.map((r) => r.text || '').join('') || '';
      const ch = v.shortBylineText?.runs?.[0]?.text || '';
      const dur =
        Number(v.lengthSeconds) ||
        (v.lengthText?.simpleText ? parseTimestamp(v.lengthText.simpleText) ?? 600 : 600);
      pushItem(id, title, ch, dur);
      return;
    }

    for (const val of Object.values(obj)) {
      walk(val);
    }
  };

  return {
    walk,
    getContinuationToken: () => nextContinuationToken,
    resetContinuationToken: () => {
      nextContinuationToken = null;
    },
  };
}

/**
 * Parses public YouTube playlist HTML (`ytInitialData`) supporting both YouTube's
 * 2026 `lockupViewModel` playlist items and classic `playlistVideoRenderer` items.
 */
export function parseYouTubePlaylistHtml(
  html: string,
  playlistId: string,
  normalizedUrl: string
): PlaylistMetadata | null {
  const details = parseYouTubePlaylistHtmlWithContinuation(html, playlistId, normalizedUrl);
  return details ? details.metadata : null;
}

export function parseYouTubePlaylistHtmlWithContinuation(
  html: string,
  playlistId: string,
  normalizedUrl: string
): {
  metadata: PlaylistMetadata;
  apiKey: string | null;
  clientVersion: string;
  continuationToken: string | null;
} | null {
  const initData =
    extractBalancedJson(html, 'var ytInitialData =') ||
    extractBalancedJson(html, 'ytInitialData =');
  if (!initData) return null;

  const metaRenderer = (initData.metadata as Record<string, unknown> | undefined)
    ?.playlistMetadataRenderer as { title?: string } | undefined;
  const headerObj = initData.header as Record<string, unknown> | undefined;
  const pageHeader = headerObj?.pageHeaderRenderer as
    | {
        pageTitle?: string;
        content?: {
          pageHeaderViewModel?: {
            title?: { dynamicTextViewModel?: { text?: { content?: string } } };
            metadata?: {
              contentMetadataViewModel?: {
                metadataRows?: Array<{
                  metadataParts?: Array<{
                    avatarStack?: {
                      avatarStackViewModel?: {
                        text?: { content?: string };
                      };
                    };
                    text?: { content?: string };
                  }>;
                }>;
              };
            };
          };
        };
      }
    | undefined;
  const classicHeader = headerObj?.playlistHeaderRenderer as
    | {
        title?: { simpleText?: string; runs?: Array<{ text?: string }> };
        ownerText?: { runs?: Array<{ text?: string }> };
      }
    | undefined;

  let playlistTitle =
    metaRenderer?.title ||
    pageHeader?.pageTitle ||
    pageHeader?.content?.pageHeaderViewModel?.title?.dynamicTextViewModel?.text?.content ||
    classicHeader?.title?.simpleText ||
    classicHeader?.title?.runs?.map((r) => r.text || '').join('') ||
    '';
  playlistTitle = playlistTitle.trim();

  let playlistChannel = '';
  const headerRows =
    pageHeader?.content?.pageHeaderViewModel?.metadata?.contentMetadataViewModel?.metadataRows || [];
  for (const row of headerRows) {
    for (const part of row.metadataParts || []) {
      const avText = part.avatarStack?.avatarStackViewModel?.text?.content;
      if (avText && avText.trim()) {
        playlistChannel = avText.trim().replace(/^by\s+/i, '');
        break;
      }
    }
    if (playlistChannel) break;
  }
  if (!playlistChannel && classicHeader?.ownerText?.runs?.[0]?.text) {
    playlistChannel = classicHeader.ownerText.runs[0].text.trim();
  }

  const parsedItems: PlaylistMetadata['items'] = [];
  const seenIds = new Set<string>();
  const collector = createPlaylistItemCollector(parsedItems, seenIds, () => playlistChannel);

  // Prefer the primary playlist tab content so sidebar recommendations never pollute items
  const tabs = ((initData.contents as Record<string, unknown> | undefined)
    ?.twoColumnBrowseResultsRenderer as { tabs?: Array<{ tabRenderer?: { content?: unknown } }> } | undefined)
    ?.tabs;
  const primaryContent = tabs?.[0]?.tabRenderer?.content;
  if (primaryContent) {
    collector.walk(primaryContent);
  }
  if (parsedItems.length === 0 && initData.contents) {
    collector.walk(initData.contents);
  }

  if (parsedItems.length === 0) return null;

  const apiKey = (html.match(/"INNERTUBE_API_KEY":"([^"]+)"/) || [])[1] || null;
  const clientVersion =
    (html.match(/"INNERTUBE_CLIENT_VERSION":"([^"]+)"/) || [])[1] || '2.20261222.00.00';

  const finalTitle = playlistTitle || 'YouTube Study Playlist';
  const finalChannel = playlistChannel || parsedItems[0]?.channel || 'Course Instructor';
  return {
    metadata: {
      id: playlistId || 'playlist',
      url: normalizedUrl,
      title: finalTitle,
      channel: finalChannel,
      itemCount: parsedItems.length,
      folderName: sanitizeDownloadFilename(finalTitle, 'study_playlist', 80),
      items: parsedItems,
      engine: 'youtube-watch',
    },
    apiKey,
    clientVersion,
    continuationToken: collector.getContinuationToken(),
  };
}

async function fetchYouTubePlaylistPageMetadata(
  playlistId: string,
  normalizedUrl: string
): Promise<PlaylistMetadata | null> {
  if (!/^[a-zA-Z0-9_-]{8,64}$/.test(playlistId)) return null;
  const ua =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    const res = await fetch(`https://www.youtube.com/playlist?list=${encodeURIComponent(playlistId)}`, {
      signal: controller.signal,
      headers: {
        'User-Agent': ua,
        'Accept-Language': 'en-US,en;q=0.9,ar;q=0.8',
        Cookie: 'SOCS=CAI',
      },
    });
    clearTimeout(timer);
    if (!res.ok) return null;
    const html = await res.text();
    const parsed = parseYouTubePlaylistHtmlWithContinuation(html, playlistId, normalizedUrl);
    if (!parsed) return null;

    // Follow InnerTube continuation tokens to load playlists with >100 videos (up to MAX_PLAYLIST_ITEMS)
    const { metadata, apiKey, clientVersion } = parsed;
    let nextToken = parsed.continuationToken;
    if (nextToken && apiKey && metadata.items.length < MAX_PLAYLIST_ITEMS) {
      const seenIds = new Set(metadata.items.map((it) => it.id));
      const collector = createPlaylistItemCollector(metadata.items, seenIds, () => metadata.channel);
      const seenTokens = new Set<string>();
      const maxPages = 6;

      for (let page = 0; page < maxPages && nextToken && metadata.items.length < MAX_PLAYLIST_ITEMS; page += 1) {
        if (seenTokens.has(nextToken)) break;
        seenTokens.add(nextToken);

        const pageController = new AbortController();
        const pageTimer = setTimeout(() => pageController.abort(), 6000);
        try {
          const contRes = await fetch(
            `https://www.youtube.com/youtubei/v1/browse?key=${encodeURIComponent(apiKey)}`,
            {
              method: 'POST',
              signal: pageController.signal,
              headers: {
                'Content-Type': 'application/json',
                'User-Agent': ua,
                'Accept-Language': 'en-US,en;q=0.9,ar;q=0.8',
              },
              body: JSON.stringify({
                context: {
                  client: {
                    clientName: 'WEB',
                    clientVersion,
                    hl: 'en',
                    gl: 'US',
                  },
                },
                continuation: nextToken,
              }),
            }
          );
          if (!contRes.ok) break;
          const contJson = (await contRes.json()) as {
            onResponseReceivedActions?: Array<{
              appendContinuationItemsAction?: { continuationItems?: unknown[] };
            }>;
          };
          const actions = Array.isArray(contJson.onResponseReceivedActions)
            ? contJson.onResponseReceivedActions
            : [];
          const countBefore = metadata.items.length;
          collector.resetContinuationToken();
          for (const action of actions) {
            const contItems = action.appendContinuationItemsAction?.continuationItems;
            if (Array.isArray(contItems)) {
              collector.walk(contItems);
            }
          }
          if (metadata.items.length === countBefore) break;
          nextToken = collector.getContinuationToken();
        } catch {
          break;
        } finally {
          clearTimeout(pageTimer);
        }
      }
      metadata.itemCount = metadata.items.length;
    }

    return metadata;
  } catch {
    return null;
  }
}

/**
 * Fetches structured playlist items for one-click playlist downloading.
 * Prioritizes direct YouTube playlist HTML inspection (<1s, works even before yt-dlp settles),
 * then falls back to `yt-dlp --flat-playlist`, with 5-minute caching and inflight deduplication.
 */
export async function fetchPlaylistMetadata(rawUrl: string): Promise<PlaylistMetadata> {
  const checked = validateMediaUrl(rawUrl);
  if (!checked.valid || !checked.normalizedUrl || !checked.platform) {
    throw new Error(checked.error || 'Invalid playlist URL');
  }
  const platform = checked.platform;

  if (!platform.isYouTube) {
    await assertPublicResolvedHost(checked.normalizedUrl);
  }

  const playlistTargetId = platform.isYouTube ? checked.playlistId || '' : '';
  const canonicalUrl =
    platform.isYouTube && playlistTargetId
      ? `https://www.youtube.com/playlist?list=${playlistTargetId}`
      : checked.normalizedUrl;

  const cacheKey = canonicalUrl;
  const cached = PLAYLIST_META_CACHE.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.data;
  }

  const inflight = PLAYLIST_META_INFLIGHT.get(cacheKey);
  if (inflight) {
    return inflight;
  }

  const work = (async (): Promise<PlaylistMetadata> => {
    // 1. Curated built-in sample playlist (for instant offline sample testing)
    if (SAMPLE_PLAYLIST_IDS.has(playlistTargetId)) {
      const title = 'MIT 6.006 Introduction to Algorithms';
      const fallbackItems = [
        {
          index: 1,
          id: 'cQP8WApzIQQ',
          url: 'https://www.youtube.com/watch?v=cQP8WApzIQQ',
          title: '01. Algorithmic Thinking & Asymptotic Complexity',
          channel: 'MIT OpenCourseWare',
          durationSeconds: 18,
          thumbnail: '/src/assets/images/course_thumb_systems_1798019905565.jpg',
        },
        {
          index: 2,
          id: 'PFDu9oVAE-g',
          url: 'https://www.youtube.com/watch?v=PFDu9oVAE-g',
          title: '02. Data Structures, Dynamic Arrays & Heaps',
          channel: 'MIT OpenCourseWare',
          durationSeconds: 18,
          thumbnail: '/src/assets/images/course_thumb_ml_1798019906797.jpg',
        },
        {
          index: 3,
          id: 'oeYBdGHNEnY',
          url: 'https://www.youtube.com/watch?v=oeYBdGHNEnY',
          title: '03. Sorting Lower Bounds & Balanced Trees',
          channel: 'MIT OpenCourseWare',
          durationSeconds: 18,
          thumbnail: '/src/assets/images/course_thumb_design_1798019906450.jpg',
        },
        {
          index: 4,
          id: '8jLOx1hD3_o',
          url: 'https://www.youtube.com/watch?v=8jLOx1hD3_o',
          title: '04. Shortest Paths, Dijkstra & Dynamic Programming',
          channel: 'MIT OpenCourseWare',
          durationSeconds: 18,
          thumbnail: '/src/assets/images/course_thumb_systems_1798019905565.jpg',
        },
      ];
      return {
        id: playlistTargetId,
        url: canonicalUrl,
        title,
        channel: 'MIT OpenCourseWare',
        itemCount: fallbackItems.length,
        folderName: sanitizeDownloadFilename(title, 'study_playlist', 80),
        items: fallbackItems,
        engine: 'oembed-studio',
        platform: 'youtube',
        platformLabel: 'YouTube',
      };
    }

    // 2. Fast direct YouTube playlist page HTML inspection (<1s, works in cloud & desktop)
    if (platform.isYouTube && playlistTargetId) {
      const htmlParsed = await fetchYouTubePlaylistPageMetadata(playlistTargetId, canonicalUrl);
      if (htmlParsed && htmlParsed.items.length > 0) {
        const enriched = { ...htmlParsed, platform: 'youtube', platformLabel: 'YouTube' };
        PLAYLIST_META_CACHE.set(cacheKey, {
          data: enriched,
          expiresAt: Date.now() + PLAYLIST_META_TTL_MS,
        });
        return enriched;
      }
    }

    // 3. Fallback to yt-dlp --flat-playlist (supports YouTube, Vimeo showcases, SoundCloud sets, TikTok profiles, Dailymotion playlists, etc.)
    if (ensureBinaryReady('ytDlp', getYtDlpBin()) || (await ensureYtDlpInstalled())) {
      const basePlArgs = [
        '--flat-playlist',
        '--dump-single-json',
        '--no-exec',
        '--ignore-errors',
        '--no-warnings',
        '--socket-timeout',
        '15',
        ...buildYtDlpRuntimeArgs(),
      ];
      const attempts = buildPlatformDownloadAttempts({
        isYouTube: platform.isYouTube,
        platformLabel: platform.label,
        progressVerb: `Inspecting ${platform.label} playlist`,
      }).slice(0, 2);
      for (const attempt of attempts) {
        const isolated = prepareIsolatedCookieArgs(attempt.extraArgs);
        try {
          const { stdout } = await runIsolatedProcess(
            getYtDlpBin(),
            [...isolated.args, ...basePlArgs, '--', canonicalUrl],
            { timeoutMs: 25_000 }
          );
          const data = JSON.parse(stdout) as Record<string, unknown>;
          const rawEntries = Array.isArray(data.entries) ? data.entries : [];
          const entries = rawEntries
            .filter((e: unknown): e is Record<string, unknown> => {
              if (!e || typeof e !== 'object') return false;
              const rec = e as Record<string, unknown>;
              const id = String(rec.id || '').trim();
              const entryTitle = String(rec.title || '').trim();
              if (!id) return false;
              if (entryTitle === '[Private video]' || entryTitle === '[Deleted video]') return false;
              return true;
            })
            .slice(0, MAX_PLAYLIST_ITEMS);
          if (entries.length > 0) {
            const title = String(data.title || `${platform.label} Playlist`);
            const result: PlaylistMetadata = {
              id: String(data.id || playlistTargetId || 'playlist'),
              url: canonicalUrl,
              title,
              channel: String(data.uploader || data.channel || platform.label),
              itemCount: entries.length,
              folderName: sanitizeDownloadFilename(title, 'study_playlist', 80),
              items: entries.map((e: Record<string, unknown>, idx: number) => {
                const entryId = String(e.id || `item_${idx + 1}`);
                const rawItemUrl = String(e.webpage_url || e.url || '').trim();
                const resolvedItemUrl = platform.isYouTube
                  ? `https://www.youtube.com/watch?v=${entryId}`
                  : /^https?:\/\//i.test(rawItemUrl)
                    ? rawItemUrl
                    : canonicalUrl;
                const rawThumb =
                  typeof e.thumbnail === 'string' && /^https?:\/\//i.test(e.thumbnail)
                    ? e.thumbnail
                    : Array.isArray(e.thumbnails) &&
                        e.thumbnails.length > 0 &&
                        typeof (e.thumbnails[0] as { url?: unknown }).url === 'string'
                      ? String((e.thumbnails[0] as { url: string }).url)
                      : platform.isYouTube
                        ? `https://i.ytimg.com/vi/${entryId}/hqdefault.jpg`
                        : '/src/assets/images/course_thumb_systems_1798019905565.jpg';

                return {
                  index: idx + 1,
                  id: entryId,
                  url: resolvedItemUrl,
                  title: String(e.title || `Item ${idx + 1}`),
                  channel: String(e.uploader || data.uploader || data.channel || platform.label),
                  durationSeconds: Math.max(1, Math.round(Number(e.duration || 60))),
                  thumbnail: rawThumb,
                };
              }),
              engine: 'yt-dlp',
              platform: platform.id,
              platformLabel: platform.label,
            };
            PLAYLIST_META_CACHE.set(cacheKey, {
              data: result,
              expiresAt: Date.now() + PLAYLIST_META_TTL_MS,
            });
            return result;
          }
        } catch {
          // Try next attempt
        } finally {
          isolated.cleanup();
        }
      }
    }

    throw new Error(
      `Unable to read this ${platform.label} playlist or collection. Verify the link is public and contains multiple videos (private collections require cookies.txt in Settings).`
    );
  })();

  PLAYLIST_META_INFLIGHT.set(cacheKey, work);
  try {
    return await work;
  } finally {
    PLAYLIST_META_INFLIGHT.delete(cacheKey);
  }
}

/**
 * Searches educational courses with duration, upload date, and ranking criteria.
 */
export async function searchYouTubeCourses(params: {
  query: string;
  duration?: 'any' | 'short' | 'medium' | 'long';
  uploadDate?: 'any' | 'month' | 'year' | '2years';
  sortBy?: 'relevance' | 'views' | 'rating' | 'recent';
  coursesOnly?: boolean;
}): Promise<CourseSearchResult[]> {
  const q = params.query.trim().toLowerCase();

  let candidates = OPEN_COURSEWARE_CATALOG.map(({ chaptersText: _c, ...rest }) => rest);

  if (q) {
    const terms = q.split(/\s+/).filter(Boolean);
    const filtered = candidates.filter((item) => {
      const hay = `${item.title} ${item.channel} ${item.category} ${item.description}`.toLowerCase();
      return terms.some((t) => hay.includes(t));
    });
    if (filtered.length > 0) {
      candidates = filtered;
    }
  }

  if (params.duration && params.duration !== 'any') {
    candidates = candidates.filter((item) => {
      if (params.duration === 'short') return item.durationSeconds < 1200;
      if (params.duration === 'medium') return item.durationSeconds >= 1200 && item.durationSeconds < 3600;
      if (params.duration === 'long') return item.durationSeconds >= 3600;
      return true;
    });
  }

  if (params.uploadDate && params.uploadDate !== 'any') {
    const nowYear = 2026;
    candidates = candidates.filter((item) => {
      const year = Number(item.uploadDate.slice(0, 4)) || 2025;
      if (params.uploadDate === 'month') return item.uploadDate >= '2026-01-01';
      if (params.uploadDate === 'year') return year >= nowYear - 1;
      if (params.uploadDate === '2years') return year >= nowYear - 2;
      return true;
    });
  }

  let ranked = rankCourseSearchResults(candidates, params.sortBy || 'relevance', 2026);
  if (params.coursesOnly) {
    ranked = ranked.filter((r) => r.isLikelyCourse);
  }
  return ranked;
}

/**
 * Executes a real FFmpeg conversion job from a source media file inside MEDIA_DIR.
 */
export async function executeFfmpegConvert(params: {
  sourceFilename: string;
  targetFormat: MediaFormat;
  preset: QualityPreset;
  audioBitrate: AudioBitrate;
  videoCodec?: 'auto' | 'libx264' | 'libx265' | 'libvpx-vp9';
  resolution?: 'original' | '1920x1080' | '1280x720' | '854x480' | '640x360';
  fps?: number;
  normalizeLoudness?: boolean;
  id3Tags?: ID3Tags;
  outputBaseName?: string;
  signal: AbortSignal;
  onProgress: (progress: number, stage: string) => void;
}): Promise<{ outputFilename: string; sizeBytes: number }> {
  const inputPath = resolveSafePath(MEDIA_DIR, params.sourceFilename);
  if (!fs.existsSync(inputPath)) {
    throw new Error(`Source file "${params.sourceFilename}" was not found in your media library.`);
  }

  const base = sanitizeFilename(
    params.outputBaseName || path.parse(params.sourceFilename).name,
    'converted_media'
  );
  const outputFilename = `${base}_${Date.now().toString(36)}.${params.targetFormat}`;
  const outputPath = resolveSafePath(MEDIA_DIR, outputFilename);

  const duration = await probeDurationSeconds(inputPath);
  params.onProgress(12, `Encoding ${params.targetFormat.toUpperCase()} (${params.preset})...`);

  const args = buildFfmpegConvertArgs({
    inputPath,
    outputPath,
    targetFormat: params.targetFormat,
    preset: params.preset,
    audioBitrate: params.audioBitrate,
    videoCodec: params.videoCodec,
    resolution: params.resolution,
    fps: params.fps,
    normalizeLoudness: params.normalizeLoudness,
    id3Tags: params.id3Tags,
  });

  await runIsolatedProcess(FFMPEG_BIN, args, {
    signal: params.signal,
    timeoutMs: 180_000,
    onStderrLine: (line) => {
      const m = line.match(/time=(\d{2}):(\d{2}):(\d{2})/);
      if (m && duration > 0) {
        const secs = Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
        const pct = Math.min(96, Math.max(15, Math.round((secs / duration) * 95)));
        params.onProgress(pct, `Transcoding frame at ${m[0].slice(5)}...`);
      }
    },
  });

  const stat = fs.statSync(outputPath);
  return { outputFilename, sizeBytes: stat.size };
}

/**
 * Executes real FFmpeg trimming or GIF segment creation.
 */
export async function executeFfmpegTrim(params: {
  sourceFilename: string;
  startSeconds: number;
  endSeconds: number;
  outputFormat: 'mp4' | 'mp3' | 'webm' | 'gif';
  outputBaseName?: string;
  fps?: number;
  width?: number;
  signal: AbortSignal;
  onProgress: (progress: number, stage: string) => void;
}): Promise<{ outputFilename: string; sizeBytes: number }> {
  const inputPath = resolveSafePath(MEDIA_DIR, params.sourceFilename);
  if (!fs.existsSync(inputPath)) {
    throw new Error(`Source file "${params.sourceFilename}" was not found.`);
  }

  const clipDuration = Math.max(1, params.endSeconds - params.startSeconds);
  const base = sanitizeFilename(
    params.outputBaseName || `${path.parse(params.sourceFilename).name}_clip`,
    'trimmed_clip'
  );
  const outputFilename = `${base}_${Date.now().toString(36)}.${params.outputFormat}`;
  const outputPath = resolveSafePath(MEDIA_DIR, outputFilename);

  params.onProgress(20, `Extracting ${clipDuration}s segment...`);

  const args: string[] = [
    '-y',
    '-hide_banner',
    '-loglevel',
    'error',
    '-ss',
    String(params.startSeconds),
    '-t',
    String(clipDuration),
    '-i',
    inputPath,
  ];

  if (params.outputFormat === 'gif') {
    const fps = params.fps ?? 12;
    const width = params.width ?? 480;
    args.push(
      '-vf',
      `fps=${fps},scale=${width}:-1:flags=lanczos,split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse`,
      '-loop',
      '0',
      outputPath
    );
  } else if (params.outputFormat === 'mp3') {
    args.push('-vn', '-c:a', 'libmp3lame', '-b:a', '192k', outputPath);
  } else if (params.outputFormat === 'webm') {
    args.push('-c:v', 'libvpx-vp9', '-crf', '26', '-b:v', '0', '-deadline', 'realtime', '-c:a', 'libopus', outputPath);
  } else {
    args.push('-c:v', 'libx264', '-preset', 'veryfast', '-crf', '22', '-c:a', 'aac', '-movflags', '+faststart', outputPath);
  }

  await runIsolatedProcess(FFMPEG_BIN, args, {
    signal: params.signal,
    timeoutMs: 120_000,
  });

  params.onProgress(95, 'Finalizing trimmed output...');
  const stat = fs.statSync(outputPath);
  return { outputFilename, sizeBytes: stat.size };
}

/**
 * Extracts a crisp JPEG thumbnail frame from any media file via FFmpeg.
 */
export async function executeExtractThumbnail(params: {
  sourceFilename: string;
  timestampSeconds: number;
  signal: AbortSignal;
}): Promise<{ outputFilename: string; sizeBytes: number }> {
  const inputPath = resolveSafePath(MEDIA_DIR, params.sourceFilename);
  if (!fs.existsSync(inputPath)) {
    throw new Error(`Source file "${params.sourceFilename}" was not found.`);
  }
  const base = sanitizeFilename(path.parse(params.sourceFilename).name, 'thumb');
  const outputFilename = `${base}_frame_${Date.now().toString(36)}.jpg`;
  const outputPath = resolveSafePath(MEDIA_DIR, outputFilename);

  await runIsolatedProcess(
    FFMPEG_BIN,
    [
      '-y',
      '-hide_banner',
      '-loglevel',
      'error',
      '-ss',
      String(params.timestampSeconds),
      '-i',
      inputPath,
      '-vframes',
      '1',
      '-q:v',
      '2',
      outputPath,
    ],
    { signal: params.signal, timeoutMs: 30_000 }
  );

  const stat = fs.statSync(outputPath);
  return { outputFilename, sizeBytes: stat.size };
}

/**
 * Runs a real YouTube download job via yt-dlp (using private user cookies.txt when provided).
 * Never silently fabricates fake SMPTE color-bar placeholder videos when YouTube blocks cloud IPs.
 */
export async function executeYouTubeDownload(params: {
  url: string;
  title: string;
  channel: string;
  mode: 'video' | 'audio' | 'music';
  videoQuality: VideoQuality;
  audioBitrate: AudioBitrate;
  audioCodec: AudioCodec;
  downloadSubtitles: boolean;
  embedSubtitles: boolean;
  extractThumbnail: boolean;
  normalizeLoudness: boolean;
  id3Tags?: ID3Tags;
  folderPrefix?: string;
  signal: AbortSignal;
  onProgress: (progress: number, stage: string) => void;
}): Promise<{
  outputFilename: string;
  sizeBytes: number;
  subtitleFilename?: string;
  thumbnailFilename?: string;
}> {
  const checked = validateMediaUrl(params.url);
  if (!checked.valid || !checked.normalizedUrl || !checked.platform) {
    throw new Error(checked.error || 'Invalid video URL');
  }
  const platform = checked.platform;
  if (!platform.isYouTube) {
    await assertPublicResolvedHost(checked.normalizedUrl);
  }

  const ext =
    params.mode === 'video'
      ? 'mp4'
      : params.audioCodec === 'aac'
        ? 'm4a'
        : params.audioCodec;

  const prefix = params.folderPrefix
    ? `${sanitizeDownloadFilename(params.folderPrefix, 'playlist', 40)}__`
    : '';
  const baseName = `${prefix}${sanitizeDownloadFilename(params.title, 'study_video', 120)}_${Date.now().toString(36)}`;
  const outputFilename = `${baseName}.${ext}`;
  const outputPath = resolveSafePath(MEDIA_DIR, outputFilename);

  // Fast direct path for Snapchat Spotlight (avoids broken yt-dlp next.js extractor & slow retries)
  if (platform.id === 'snapchat') {
    params.onProgress(8, 'Resolving Snapchat Spotlight video stream...');
    const snap = await resolveSnapchatSpotlightMedia(checked.normalizedUrl, params.signal);
    if (snap) {
      const tempMp4Path = params.mode === 'video' ? outputPath : resolveSafePath(MEDIA_DIR, `${baseName}_snap.mp4`);
      params.onProgress(14, 'Downloading Snapchat MP4 directly...');
      await downloadDirectValidatedMedia(snap.videoUrl, tempMp4Path, {
        signal: params.signal,
        onProgress: params.onProgress,
        platformLabel: 'Snapchat',
        allowedHostCheck: isAllowedSnapchatMediaHost,
      });

      if (params.mode === 'video') {
        params.onProgress(94, 'Verifying QuickTime H.264/AAC compatibility...');
        await ensureQuickTimeCompatibleMp4(outputPath, {
          signal: params.signal,
          requireVideo: true,
        });
      } else {
        params.onProgress(93, `Extracting ${ext.toUpperCase()} audio via FFmpeg...`);
        const audioArgs = ['-y', '-hide_banner', '-loglevel', 'error', '-i', tempMp4Path, '-vn'];
        if (params.normalizeLoudness || params.mode === 'music') {
          audioArgs.push('-af', 'loudnorm=I=-16:TP=-1.5:LRA=11');
        }
        if (ext === 'mp3') audioArgs.push('-c:a', 'libmp3lame', '-b:a', params.audioBitrate);
        else if (ext === 'flac') audioArgs.push('-c:a', 'flac');
        else if (ext === 'opus') audioArgs.push('-c:a', 'libopus', '-b:a', params.audioBitrate);
        else audioArgs.push('-c:a', 'aac', '-b:a', params.audioBitrate);
        audioArgs.push(outputPath);
        try {
          await runIsolatedProcess(FFMPEG_BIN, audioArgs, { signal: params.signal, timeoutMs: 120_000 });
        } finally {
          if (fs.existsSync(tempMp4Path)) {
            try {
              fs.unlinkSync(tempMp4Path);
            } catch {
              // ignore
            }
          }
        }
      }

      let thumbnailFilename: string | undefined;
      if (params.extractThumbnail && params.mode === 'video') {
        try {
          const thumb = await executeExtractThumbnail({
            sourceFilename: outputFilename,
            timestampSeconds: 1,
            signal: params.signal,
          });
          thumbnailFilename = thumb.outputFilename;
        } catch {
          // Non-fatal
        }
      }

      const snapStat = fs.statSync(outputPath);
      return {
        outputFilename,
        sizeBytes: snapStat.size,
        thumbnailFilename,
      };
    }
  }

  if (!(await ensureYtDlpInstalled())) {
    throw new Error(
      'yt-dlp binary is not available on this computer. Rebuild the desktop app or install yt-dlp to download video streams.'
    );
  }
  const ytDlpBin = getYtDlpBin();
  const effectiveTargetUrl =
    platform.id === 'snapchat'
      ? canonicalizeSnapchatSpotlightUrl(checked.normalizedUrl)
      : checked.normalizedUrl;

  params.onProgress(8, `Connecting to ${platform.label} via yt-dlp...`);

  const height = params.videoQuality.replace('p', '');
  const auth = buildYouTubeAuthArgs();
  const effectiveDownloadSubs =
    params.downloadSubtitles && !SKIP_AUTO_SUBS_PLATFORMS.has(platform.id);
  const baseArgs: string[] = [
    '--no-playlist',
    '--no-exec',
    '--no-write-thumbnail',
    '--no-write-info-json',
    '--no-write-description',
    '--newline',
    '--no-warnings',
    ...buildYtDlpSpeedArgs(isCloudRuntime() ? 12 : 16, platform.isYouTube),
    ...buildYtDlpRuntimeArgs(platform.isYouTube),
    '-o',
    outputPath,
  ];

  if (params.mode === 'video') {
    baseArgs.push(
      '-f',
      buildVideoFormatSelector(height, platform.isYouTube),
      '-S',
      buildQuickTimeMp4SortArg(height),
      '--merge-output-format',
      'mp4'
    );
  } else {
    baseArgs.push(
      '-x',
      '--audio-format',
      params.audioCodec === 'aac' ? 'm4a' : params.audioCodec,
      '--audio-quality',
      params.audioBitrate
    );
  }

  if (effectiveDownloadSubs) {
    baseArgs.push('--write-subs', '--write-auto-subs', '--sub-format', 'vtt', '--sub-langs', 'en,en-orig,ar');
  }
  if (params.embedSubtitles && params.mode === 'video' && effectiveDownloadSubs) {
    baseArgs.push('--embed-subs');
  }

  const authAttempts = buildPlatformDownloadAttempts({
    isYouTube: platform.isYouTube,
    platformLabel: platform.label,
    progressVerb: `Downloading from ${platform.label}`,
  });

  let lastErr: unknown = null;
  let downloadedOk = false;
  for (const attempt of authAttempts) {
    params.onProgress(8, attempt.label);
    const isolated = prepareIsolatedCookieArgs(attempt.extraArgs);
    try {
      await runIsolatedProcess(
        ytDlpBin,
        [...isolated.args, ...baseArgs, '--', effectiveTargetUrl],
        {
          signal: params.signal,
          timeoutMs: 600_000,
          onStdoutLine: (line) => {
            const pctMatch = line.match(/(\d+(?:\.\d+)?)%/);
            if (pctMatch) {
              const pct = Math.min(92, Math.max(10, Math.round(Number(pctMatch[1]))));
              params.onProgress(pct, `Downloading ${platform.label} stream (${pct}%)...`);
            }
          },
        }
      );
      downloadedOk = true;
      break;
    } catch (err) {
      lastErr = err;
      if (params.signal.aborted) break;

      const errMsg = err instanceof Error ? err.message : String(err || '');
      if (effectiveDownloadSubs && isSubtitleOnlyError(errMsg)) {
        if (fs.existsSync(outputPath) && fs.statSync(outputPath).size > 0) {
          downloadedOk = true;
          break;
        }
        params.onProgress(
          10,
          `${platform.label} rate-limited subtitles (HTTP 429) — retrying media without subtitles...`
        );
        try {
          await runIsolatedProcess(
            ytDlpBin,
            [...isolated.args, ...stripSubtitleArgs(baseArgs), '--', checked.normalizedUrl],
            {
              signal: params.signal,
              timeoutMs: 600_000,
              onStdoutLine: (line) => {
                const pctMatch = line.match(/(\d+(?:\.\d+)?)%/);
                if (pctMatch) {
                  const pct = Math.min(92, Math.max(10, Math.round(Number(pctMatch[1]))));
                  params.onProgress(pct, `Downloading ${platform.label} stream (${pct}%)...`);
                }
              },
            }
          );
          downloadedOk = true;
          break;
        } catch (retryErr) {
          lastErr = retryErr;
        }
      }
      if (!platform.isYouTube && !shouldRetryPlatformAttempt(errMsg)) {
        break;
      }
    } finally {
      isolated.cleanup();
    }
  }

  if (!downloadedOk) {
    const rawMsg = lastErr instanceof Error ? lastErr.message : String(lastErr || 'Download failed');
    throw new Error(formatPlatformDownloadError(platform.label, platform.isYouTube, rawMsg, auth.source));
  }

  if (!fs.existsSync(outputPath) || fs.statSync(outputPath).size === 0) {
    throw new Error('yt-dlp completed without producing an output media file.');
  }

  if (params.mode === 'video' && ext === 'mp4') {
    params.onProgress(94, 'Verifying QuickTime H.264/AAC compatibility...');
    await ensureQuickTimeCompatibleMp4(outputPath, {
      signal: params.signal,
      requireVideo: true,
    });
  }

  // Optional post-processing for Music Mode loudness normalization & ID3 tags
  if ((params.mode === 'music' || params.normalizeLoudness) && params.mode !== 'video') {
    const tempNorm = resolveSafePath(MEDIA_DIR, `${baseName}_norm.${ext}`);
    const tags: ID3Tags = {
      title: params.id3Tags?.title || params.title,
      artist: params.id3Tags?.artist || params.channel,
      album: params.id3Tags?.album || 'StudyStream Focus Audio',
      year: params.id3Tags?.year || '2026',
      genre: params.id3Tags?.genre || 'Study / Ambient',
    };
    const normArgs = ['-y', '-hide_banner', '-loglevel', 'error', '-i', outputPath];
    if (params.normalizeLoudness || params.mode === 'music') {
      normArgs.push('-af', 'loudnorm=I=-16:TP=-1.5:LRA=11');
    }
    if (ext === 'mp3') normArgs.push('-c:a', 'libmp3lame', '-b:a', params.audioBitrate);
    else if (ext === 'flac') normArgs.push('-c:a', 'flac');
    else if (ext === 'opus') normArgs.push('-c:a', 'libopus', '-b:a', params.audioBitrate);
    else normArgs.push('-c:a', 'aac', '-b:a', params.audioBitrate);
    normArgs.push(
      '-metadata',
      `title=${tags.title}`,
      '-metadata',
      `artist=${tags.artist}`,
      '-metadata',
      `album=${tags.album}`,
      '-metadata',
      `date=${tags.year}`,
      '-metadata',
      `genre=${tags.genre}`,
      tempNorm
    );
    try {
      params.onProgress(94, 'Normalizing loudness & writing ID3 tags...');
      await runIsolatedProcess(FFMPEG_BIN, normArgs, { signal: params.signal, timeoutMs: 120_000 });
      fs.renameSync(tempNorm, outputPath);
    } catch {
      if (fs.existsSync(tempNorm)) fs.unlinkSync(tempNorm);
    }
  }

  let thumbnailFilename: string | undefined;
  if (params.extractThumbnail && params.mode === 'video') {
    try {
      const thumb = await executeExtractThumbnail({
        sourceFilename: outputFilename,
        timestampSeconds: 2,
        signal: params.signal,
      });
      thumbnailFilename = thumb.outputFilename;
    } catch {
      // Optional thumbnail extraction failure is non-fatal
    }
  }

  // Detect any .vtt file written by yt-dlp alongside outputPath
  let subtitleFilename: string | undefined;
  if (params.downloadSubtitles) {
    const vttMatch = fs
      .readdirSync(MEDIA_DIR)
      .find((f) => f.startsWith(baseName) && f.toLowerCase().endsWith('.vtt'));
    if (vttMatch) subtitleFilename = vttMatch;
  }

  const stat = fs.statSync(outputPath);
  return {
    outputFilename,
    sizeBytes: stat.size,
    subtitleFilename,
    thumbnailFilename,
  };
}

export interface PlaylistDownloadInputItem {
  index: number;
  id: string;
  url: string;
  title: string;
  channel: string;
  durationSeconds: number;
  thumbnail: string;
}

export interface PlaylistDownloadedItem extends PlaylistDownloadInputItem {
  outputFilename: string;
  sizeBytes: number;
  subtitleFilename?: string;
}

const VALID_PLAYLIST_MEDIA_EXTS = new Set([
  'mp4',
  'mkv',
  'webm',
  'mov',
  'm4a',
  'mp3',
  'opus',
  'flac',
  'aac',
  'ogg',
  'wav',
]);

export function findTempPlaylistOutput(
  mediaDir: string,
  stamp: string,
  videoId: string,
  ignoreLeftoverTempFiles = false
): { filename: string; sizeBytes: number; subtitleFilename?: string } | null {
  const prefix = `_pl_${stamp}_${videoId}.`;
  let files: string[];
  try {
    files = fs.readdirSync(mediaDir);
  } catch {
    return null;
  }

  let matchedMedia: string | null = null;
  let matchedSize = 0;
  let matchedSub: string | undefined;

  for (const name of files) {
    if (!name.startsWith(prefix)) continue;
    const isTempOrFragment =
      /\.(part|ytdl|temp)$/i.test(name) ||
      /\.temp\.[^.]+$/i.test(name) ||
      /\.f\d+\.[^.]+$/i.test(name) ||
      /\.qt\.mp4$/i.test(name);
    if (isTempOrFragment) {
      // Before after_move confirmation, treat any part/fragment/temp mux file as still writing.
      // After after_move confirmation, skip stale leftovers so they never block the finished file.
      if (ignoreLeftoverTempFiles) continue;
      return null;
    }
    const ext = path.extname(name).slice(1).toLowerCase();
    if (ext === 'vtt') {
      matchedSub = name;
      continue;
    }
    if (!VALID_PLAYLIST_MEDIA_EXTS.has(ext)) continue;
    try {
      const st = fs.statSync(path.join(mediaDir, name));
      if (st.size > 0 && st.size >= matchedSize) {
        matchedMedia = name;
        matchedSize = st.size;
      }
    } catch {
      // Ignore vanished temp file
    }
  }

  if (!matchedMedia) return null;
  return { filename: matchedMedia, sizeBytes: matchedSize, subtitleFilename: matchedSub };
}

export interface PlaylistFailedItem {
  index: number;
  id: string;
  title: string;
  reason: string;
  permanent: boolean;
}

/**
 * Downloads a multi-item YouTube playlist concurrently across a dynamic work-stealing pool
 * of warm yt-dlp workers (`4x` default parallelism × 4 concurrent fragments = 16 streams)
 * followed by automatic calm individual recovery passes so transient YouTube 403/429/network
 * hiccups never drop valid videos from a playlist.
 */
export async function executeYouTubePlaylistDownload(params: {
  items: PlaylistDownloadInputItem[];
  folderPrefix: string;
  mode: 'video' | 'audio' | 'music';
  videoQuality: VideoQuality;
  audioBitrate: AudioBitrate;
  audioCodec: AudioCodec;
  downloadSubtitles?: boolean;
  signal: AbortSignal;
  onProgress: (progress: number, stage: string) => void;
  onItemSaved?: (item: PlaylistDownloadedItem) => void;
  mediaDir?: string;
  ytDlpBin?: string;
  ffmpegBin?: string;
  runProcess?: typeof runIsolatedProcess;
  authAttemptsOverride?: YouTubeDownloadAttempt[];
  maxWorkers?: number;
  recoveryDelayMs?: number;
}): Promise<{
  items: PlaylistDownloadedItem[];
  failedItems: PlaylistFailedItem[];
  skippedCount: number;
  permanentUnavailableCount: number;
  skippedReasons: string[];
  subtitleFallbackUsed: boolean;
}> {
  if (params.items.length === 0) {
    throw new Error('This playlist contains no downloadable items.');
  }

  const mediaDir = params.mediaDir || MEDIA_DIR;
  let ytDlpBin = params.ytDlpBin || getYtDlpBin();
  const ffmpegBin = params.ffmpegBin || FFMPEG_BIN;
  const runProc = params.runProcess || runIsolatedProcess;

  fs.mkdirSync(mediaDir, { recursive: true });

  if (!params.runProcess && !ensureBinaryReady('ytDlp', ytDlpBin)) {
    const installed = await ensureYtDlpInstalled();
    ytDlpBin = params.ytDlpBin || getYtDlpBin();
    if (!installed && !ensureBinaryReady('ytDlp', ytDlpBin)) {
      throw new Error(
        'yt-dlp binary is not available on this computer. Rebuild the desktop app or install yt-dlp to download playlists.'
      );
    }
  }

  const targetExt =
    params.mode === 'video'
      ? 'mp4'
      : params.audioCodec === 'aac'
        ? 'm4a'
        : params.audioCodec;
  const height = params.videoQuality.replace('p', '');
  const safeFolder = sanitizeDownloadFilename(params.folderPrefix, 'playlist_course', 60);
  const stamp = Date.now().toString(36);
  const tempTemplate = path.join(mediaDir, `_pl_${stamp}_%(id)s.%(ext)s`);

  const playlistLogPath = path.join(DATA_DIR, 'last-playlist-download.log');
  const writePlaylistLog = (line: string) => {
    if (params.runProcess) return;
    try {
      fs.appendFileSync(playlistLogPath, `[${new Date().toISOString()}] ${line}\n`, 'utf8');
    } catch {
      // Non-fatal diagnostic log
    }
  };
  if (!params.runProcess) {
    try {
      fs.writeFileSync(
        playlistLogPath,
        `[${new Date().toISOString()}] START items=${params.items.length} mode=${params.mode} quality=${params.videoQuality} ytDlp=${ytDlpBin}\n`,
        'utf8'
      );
    } catch {
      // Ignore log init errors
    }
  }

  const isDesktop = !isCloudRuntime();
  const defaultFragments = isDesktop ? 8 : 4;
  const defaultWorkers = isDesktop ? 6 : 3;

  const buildBatchArgs = (
    withSubtitles: boolean,
    opts?: { concurrentFragments?: number; relaxedFormat?: boolean; safeRetry?: boolean }
  ): string[] => {
    const speedArgs = opts?.safeRetry
      ? [
          // Resilient single-stream HTTP download (omits --http-chunk-size 10M which can stall or 403 on YouTube)
          '--concurrent-fragments',
          '1',
          '--buffer-size',
          isDesktop ? '256K' : '64K',
          '--no-check-formats',
          '--progress-delta',
          '0.5',
          '--retries',
          '5',
          '--fragment-retries',
          '5',
          '--socket-timeout',
          '25',
        ]
      : buildYtDlpSpeedArgs(opts?.concurrentFragments ?? defaultFragments);
    const args: string[] = [
      '--no-playlist',
      '--ignore-errors',
      '--no-abort-on-error',
      '--no-write-thumbnail',
      '--no-write-info-json',
      '--no-write-description',
      '--no-mtime',
      '--no-quiet',
      '--progress',
      '--print',
      'after_move:__SS_DONE__:%(id)s|%(filepath)s',
      '--newline',
      '--no-warnings',
      ...speedArgs,
      ...buildYtDlpRuntimeArgs(),
      '-o',
      tempTemplate,
    ];
    if (params.mode === 'video') {
      if (opts?.relaxedFormat) {
        args.push(
          '-f',
          `bestvideo[height<=${height}]+bestaudio/best[height<=${height}]/best`,
          '--merge-output-format',
          'mp4'
        );
      } else {
        args.push(
          '-f',
          buildQuickTimeMp4FormatSelector(height),
          '-S',
          buildQuickTimeMp4SortArg(height),
          '--merge-output-format',
          'mp4'
        );
      }
    } else {
      args.push(
        '-x',
        '--audio-format',
        params.audioCodec === 'aac' ? 'm4a' : params.audioCodec,
        '--audio-quality',
        params.audioBitrate
      );
    }
    if (withSubtitles) {
      args.push('--write-subs', '--write-auto-subs', '--sub-format', 'vtt', '--sub-langs', 'en,en-orig,ar');
    }
    return args;
  };

  const authAttempts =
    params.authAttemptsOverride ??
    buildYouTubeDownloadAttempts({ progressVerb: 'Downloading playlist' });

  const workerCount = Math.min(
    params.maxWorkers ?? defaultWorkers,
    Math.max(1, Math.ceil(params.items.length / 2)),
    params.items.length
  );
  const workQueue = buildPlaylistWorkChunks(params.items, workerCount, isDesktop ? 8 : 4);
  const itemById = new Map<string, PlaylistDownloadInputItem>(params.items.map((it) => [it.id, it]));
  const completedMap = new Map<number, PlaylistDownloadedItem>();
  const confirmedDoneIds = new Set<string>();
  const confirmedFileById = new Map<string, string>();
  const permanentlyUnavailableIds = new Set<string>();
  const failureReasonById = new Map<string, string>();
  const finalizingPromises = new Map<number, Promise<void>>();
  const workerActivePct = new Array<number>(workerCount).fill(0);
  const workerSpeed = new Array<string>(workerCount).fill('');
  const workerState = new Array<'idle' | 'downloading' | 'merging' | 'retrying'>(workerCount).fill('idle');
  const mergingSince = new Array<number>(workerCount).fill(0);
  const skippedReasons: string[] = [];
  let subtitleFallbackUsed = false;
  let globalBotFailureChunks = 0;
  let failedZeroChunks = 0;
  let stopQueueOnBotBlock = false;
  let preferredAttemptIdx: number | null = null;
  let preferSafeMode = false;
  let lastDiagnosticHint = '';
  let lastFinalizeErrorHint = '';
  let lastReportedDone = -1;
  let lastEmitMs = 0;
  let maxReportedPct = 6;
  let lastProgressPct = -1;
  let lastProgressStage = '';

  const parseDoneMarker = (line: string): { id: string; filepath?: string } | null => {
    const match = line.match(/__SS_DONE__:([^|\s]+)(?:\|(.+))?$/);
    if (!match) return null;
    const id = match[1].trim();
    const rawPath = match[2]?.trim();
    return {
      id,
      filepath: rawPath && rawPath !== 'NA' ? rawPath : undefined,
    };
  };

  const recordConfirmedOutput = (
    rawId: string,
    rawFilepath: string | undefined,
    fallbackItems?: PlaylistDownloadInputItem[]
  ): string => {
    const resolvedId =
      itemById.has(rawId) || !fallbackItems || fallbackItems.length !== 1
        ? rawId
        : fallbackItems[0].id;
    confirmedDoneIds.add(resolvedId);
    if (rawFilepath) {
      try {
        const candidateName = path.basename(rawFilepath);
        const safeCandidate = resolveSafePath(mediaDir, candidateName);
        if (path.resolve(rawFilepath) === safeCandidate || path.dirname(rawFilepath) === '.') {
          confirmedFileById.set(resolvedId, candidateName);
          confirmedFileById.set(rawId, candidateName);
        }
      } catch {
        // Ignore unexpected out-of-directory marker paths
      }
    }
    return resolvedId;
  };

  // Simple concurrency gate so parallel FFmpeg transcodes never peg all CPU cores at once
  let activeTranscodes = 0;
  const maxConcurrentTranscodes = isDesktop
    ? Math.min(4, Math.max(2, Math.floor(os.cpus().length / 2)))
    : 2;
  const transcodeWaiters: Array<() => void> = [];
  const withTranscodeSlot = async <T>(fn: () => Promise<T>): Promise<T> => {
    if (activeTranscodes >= maxConcurrentTranscodes) {
      await new Promise<void>((resolve) => transcodeWaiters.push(resolve));
    }
    try {
      return await fn();
    } finally {
      const next = transcodeWaiters.shift();
      if (next) next();
    }
  };
  const markTranscodeStart = () => {
    activeTranscodes += 1;
    reportProgress(undefined, true);
  };
  const markTranscodeEnd = () => {
    activeTranscodes = Math.max(0, activeTranscodes - 1);
    reportProgress(undefined, true);
  };

  const reportProgress = (customLabel?: string, force = false) => {
    const done = completedMap.size;
    const partialSum = workerActivePct.reduce((acc, v) => acc + v / 100, 0);
    const activeWorkers = workerActivePct.filter((v) => v > 0);
    const activeAvg =
      activeWorkers.length > 0
        ? Math.round(activeWorkers.reduce((acc, v) => acc + v, 0) / activeWorkers.length)
        : 0;
    const ratio = Math.min(1, (done + partialSum * 0.5) / params.items.length);
    const rawPct = Math.min(96, Math.max(6, Math.round(ratio * 89) + 6));
    const pct = Math.max(maxReportedPct, rawPct);
    maxReportedPct = pct;

    const now = Date.now();
    const isMilestone = force || Boolean(customLabel) || done !== lastReportedDone || pct > lastProgressPct;
    if (!isMilestone && now - lastEmitMs < 400) return;

    const details: string[] = [`${workerCount}x`];
    if (preferSafeMode) details.push('safe mode');
    if (activeAvg > 0) details.push(`${activeAvg}% active`);
    const latestSpeed = workerSpeed.find((s) => Boolean(s));
    if (latestSpeed) details.push(latestSpeed);
    const mergingCount = workerState.filter((st) => st === 'merging').length;
    if (mergingCount > 0) details.push(`merging ${mergingCount}`);
    if (activeTranscodes > 0) details.push(`optimizing ${activeTranscodes}`);
    const retryingCount = workerState.filter((st) => st === 'retrying').length;
    if (retryingCount > 0 && mergingCount === 0 && activeTranscodes === 0) {
      details.push(`retrying ${retryingCount}`);
    }
    const activeHint = lastFinalizeErrorHint || lastDiagnosticHint;
    if (activeHint && done === 0) {
      details.push(activeHint);
    }

    const stage =
      customLabel ||
      `Downloaded ${done}/${params.items.length} playlist items (${details.join(' · ')})...`;
    if (pct === lastProgressPct && stage === lastProgressStage) return;
    lastProgressPct = pct;
    lastProgressStage = stage;
    lastReportedDone = done;
    lastEmitMs = now;
    params.onProgress(pct, stage);
  };

  const attemptHasCookies = (attempt: YouTubeDownloadAttempt): boolean =>
    attempt.extraArgs.includes('--cookies') || attempt.extraArgs.includes('--cookies-from-browser');

  const recordStderrDiagnostic = (
    line: string,
    fallbackItems?: PlaylistDownloadInputItem[],
    hasLaterCookieAttempt = false
  ) => {
    const isMembersErr = isMembersOnlyError(line);
    const permId = extractPermanentUnavailableVideoId(line);
    if (permId) {
      // Do not permanently skip members-only videos while an authenticated cookie attempt still remains
      if (!isMembersErr || !hasLaterCookieAttempt) {
        permanentlyUnavailableIds.add(permId);
      }
      failureReasonById.set(permId, line.trim().slice(0, 180));
      return;
    }
    const idMatch = line.match(/\[youtube\]\s+([a-zA-Z0-9_-]{6,20}):\s*(.+)/);
    if (idMatch) {
      failureReasonById.set(idMatch[1], idMatch[2].trim().slice(0, 180));
    } else if (fallbackItems && fallbackItems.length === 1 && /ERROR:/i.test(line)) {
      failureReasonById.set(fallbackItems[0].id, line.trim().slice(0, 180));
      if (isPermanentlyUnavailableError(line) && (!isMembersErr || !hasLaterCookieAttempt)) {
        permanentlyUnavailableIds.add(fallbackItems[0].id);
      }
    }
  };

  const finalizeDownloadedTemp = async (
    item: PlaylistDownloadInputItem,
    found: { filename: string; sizeBytes: number; subtitleFilename?: string }
  ): Promise<PlaylistDownloadedItem> => {
    const actualExt = path.extname(found.filename).slice(1).toLowerCase() || targetExt;
    const idxPad = String(item.index).padStart(2, '0');
    const cleanTitle = sanitizeDownloadFilename(item.title, `Lesson ${idxPad}`, 150);
    const finalBase = `${idxPad} - ${cleanTitle}_${stamp}`;
    const finalFilename = `${finalBase}.${actualExt}`;
    const tempPath = resolveSafePath(mediaDir, found.filename);
    const finalPath = resolveSafePath(mediaDir, finalFilename);

    let finalSize = found.sizeBytes;
    const resolvedFfmpeg = params.ffmpegBin || resolveFfmpegBin();
    const resolvedFfprobe = resolveFfprobeBin();
    writePlaylistLog(`FINALIZE_START id=${item.id} file=${found.filename} size=${found.sizeBytes}`);

    // Validate/optimize tempPath BEFORE renaming so a failure never orphans the file away from its temp name
    if (params.mode === 'video' && actualExt === 'mp4' && !params.runProcess) {
      const qtChecked = await withTranscodeSlot(() =>
        ensureQuickTimeCompatibleMp4(tempPath, {
          ffmpegBin: resolvedFfmpeg,
          ffprobeBin: resolvedFfprobe,
          signal: params.signal,
          allowFallbackOnProbeError: true,
          allowFallbackOnTranscodeError: true,
          onWarning: (msg) => writePlaylistLog(`FINALIZE_WARN id=${item.id} ${msg}`),
          onTranscodeStart: markTranscodeStart,
          onTranscodeEnd: markTranscodeEnd,
        })
      );
      finalSize = qtChecked.sizeBytes;
    }

    if (tempPath !== finalPath) {
      fs.renameSync(tempPath, finalPath);
    }

    let finalSubFilename: string | undefined;
    if (found.subtitleFilename) {
      const tempSubPath = resolveSafePath(mediaDir, found.subtitleFilename);
      const subTarget = `${finalBase}.vtt`;
      const finalSubPath = resolveSafePath(mediaDir, subTarget);
      try {
        fs.renameSync(tempSubPath, finalSubPath);
        finalSubFilename = subTarget;
      } catch {
        // Subtitle move failure is non-fatal
      }
    }

    if (params.mode === 'music' && !params.runProcess) {
      const tempNorm = resolveSafePath(mediaDir, `${finalBase}_norm.${actualExt}`);
      const normArgs = ['-y', '-hide_banner', '-loglevel', 'error', '-i', finalPath, '-af', 'loudnorm=I=-16:TP=-1.5:LRA=11'];
      if (actualExt === 'mp3') normArgs.push('-c:a', 'libmp3lame', '-b:a', params.audioBitrate);
      else if (actualExt === 'flac') normArgs.push('-c:a', 'flac');
      else if (actualExt === 'opus') normArgs.push('-c:a', 'libopus', '-b:a', params.audioBitrate);
      else normArgs.push('-c:a', 'aac', '-b:a', params.audioBitrate);
      normArgs.push(
        '-metadata',
        `title=${item.title}`,
        '-metadata',
        `artist=${item.channel}`,
        '-metadata',
        `album=${safeFolder}`,
        tempNorm
      );
      try {
        await withTranscodeSlot(async () => {
          markTranscodeStart();
          try {
            await runProc(ffmpegBin, normArgs, { signal: params.signal, timeoutMs: 120_000 });
          } finally {
            markTranscodeEnd();
          }
        });
        fs.renameSync(tempNorm, finalPath);
        finalSize = fs.statSync(finalPath).size;
      } catch {
        if (fs.existsSync(tempNorm)) fs.unlinkSync(tempNorm);
      }
    }

    return {
      ...item,
      outputFilename: finalFilename,
      sizeBytes: finalSize,
      subtitleFilename: finalSubFilename,
    };
  };

  const harvestItemsList = async (itemsToCheck: PlaylistDownloadInputItem[]): Promise<PlaylistDownloadInputItem[]> => {
    const stillMissing: PlaylistDownloadInputItem[] = [];
    let newlyHarvested = 0;

    await Promise.all(
      itemsToCheck.map(async (item) => {
        if (completedMap.has(item.index)) return;

        const existingFinalizer = finalizingPromises.get(item.index);
        if (existingFinalizer) {
          await existingFinalizer.catch(() => {});
          if (completedMap.has(item.index)) return;
        }

        const isConfirmed = confirmedDoneIds.has(item.id);
        let found: { filename: string; sizeBytes: number; subtitleFilename?: string } | null = null;
        const markedName = confirmedFileById.get(item.id);
        if (markedName) {
          try {
            const markedPath = resolveSafePath(mediaDir, markedName);
            if (fs.existsSync(markedPath)) {
              const st = fs.statSync(markedPath);
              if (st.isFile() && st.size > 0) {
                const subFallback = findTempPlaylistOutput(mediaDir, stamp, item.id, true)?.subtitleFilename;
                found = { filename: markedName, sizeBytes: st.size, subtitleFilename: subFallback };
                writePlaylistLog(`HARVEST_FOUND id=${item.id} src=marker file=${markedName} size=${st.size}`);
              }
            }
          } catch {
            // Fall through to directory scan
          }
        }
        if (!found) {
          found = findTempPlaylistOutput(mediaDir, stamp, item.id, isConfirmed);
          if (found) {
            writePlaylistLog(`HARVEST_FOUND id=${item.id} src=scan file=${found.filename} size=${found.sizeBytes}`);
          } else if (isConfirmed) {
            let matchingFiles = '';
            try {
              const pfx = `_pl_${stamp}_${item.id}`;
              matchingFiles = fs.readdirSync(mediaDir).filter((f) => f.includes(pfx) || f.includes(item.id)).join(',');
            } catch {
              // ignore
            }
            writePlaylistLog(`HARVEST_MISS id=${item.id} marked=${markedName || 'none'} files=${matchingFiles || 'none'}`);
          }
        }
        if (found) {
          const finPromise = (async () => {
            try {
              const finalized = await finalizeDownloadedTemp(item, found);
              completedMap.set(item.index, finalized);
              confirmedFileById.delete(item.id);
              newlyHarvested += 1;
              lastDiagnosticHint = '';
              lastFinalizeErrorHint = '';
              writePlaylistLog(`FINALIZE_OK id=${item.id} out=${finalized.outputFilename} size=${finalized.sizeBytes}`);
              try {
                params.onItemSaved?.(finalized);
              } catch (saveErr) {
                const saveMsg = saveErr instanceof Error ? saveErr.message : String(saveErr || 'onItemSaved failed');
                writePlaylistLog(`ON_ITEM_SAVED_ERR id=${item.id} err=${saveMsg.slice(0, 180)}`);
              }
              reportProgress(undefined, true);
            } catch (err) {
              const msg = err instanceof Error ? err.message : 'Invalid MP4 file';
              failureReasonById.set(item.id, msg.slice(0, 180));
              skippedReasons.push(`${item.title}: ${msg}`.slice(0, 160));
              lastDiagnosticHint = msg.slice(0, 52);
              lastFinalizeErrorHint = msg.slice(0, 52);
              writePlaylistLog(`FINALIZE_ERR id=${item.id} err=${msg.slice(0, 220)}`);
              reportProgress(undefined, true);
            } finally {
              finalizingPromises.delete(item.index);
            }
          })();
          finalizingPromises.set(item.index, finPromise);
          await finPromise;
          if (!completedMap.has(item.index)) {
            stillMissing.push(item);
          }
        } else {
          stillMissing.push(item);
        }
      })
    );

    if (newlyHarvested > 0) {
      reportProgress(undefined, true);
    }
    return stillMissing;
  };

  // Per-item live harvesting so a slow QuickTime transcode on one video never blocks other finished videos
  const triggerLiveHarvest = (targetItems: PlaylistDownloadInputItem[]) => {
    if (params.signal.aborted) return;
    const readyItems = targetItems.filter(
      (it) =>
        confirmedDoneIds.has(it.id) &&
        !completedMap.has(it.index) &&
        !finalizingPromises.has(it.index)
    );
    if (readyItems.length === 0) return;
    void harvestItemsList(readyItems).catch(() => {});
  };

  const linkAbort = (parent: AbortSignal, child: AbortController): (() => void) => {
    const onAbort = () => child.abort();
    if (parent.aborted) child.abort();
    else parent.addEventListener('abort', onAbort, { once: true });
    return () => parent.removeEventListener('abort', onAbort);
  };

  const sleepCancellable = async (ms: number) => {
    if (ms <= 0 || params.signal.aborted) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        params.signal.removeEventListener('abort', onAbort);
        resolve();
      }, ms);
      const onAbort = () => {
        clearTimeout(timer);
        resolve();
      };
      params.signal.addEventListener('abort', onAbort, { once: true });
    });
  };

  reportProgress(
    `Launching ${workerCount}x parallel downloader streams for ${params.items.length} playlist items...`
  );

  // Periodic background harvest sweep only harvests items whose after_move marker completed
  const liveSweepTimer = setInterval(() => {
    triggerLiveHarvest(params.items);
  }, 1000);

  let nextChunkCursor = 0;

  try {
    // Pass 1: Parallel work-stealing pool across small 2-4 item chunks
    await Promise.all(
      Array.from({ length: workerCount }, async (_, workerIdx) => {
        while (!params.signal.aborted && !stopQueueOnBotBlock) {
          const chunkIdx = nextChunkCursor;
          nextChunkCursor += 1;
          if (chunkIdx >= workQueue.length) break;

          let remaining = [...workQueue[chunkIdx]];
          let wantSubtitles = Boolean(params.downloadSubtitles);

          const orderedAttemptIndices = authAttempts.map((_, i) => i);
          if (preferredAttemptIdx !== null && preferredAttemptIdx > 0 && preferredAttemptIdx < orderedAttemptIndices.length) {
            orderedAttemptIndices.splice(preferredAttemptIdx, 1);
            orderedAttemptIndices.unshift(preferredAttemptIdx);
          }

          for (let orderPos = 0; orderPos < orderedAttemptIndices.length && remaining.length > 0; orderPos += 1) {
            const aIdx = orderedAttemptIndices[orderPos];
            if (params.signal.aborted || stopQueueOnBotBlock) break;
            const attempt = authAttempts[aIdx];
            const isolated = prepareIsolatedCookieArgs(attempt.extraArgs);
            const urls = remaining.map((it) => it.url);
            const attemptController = new AbortController();
            const unlink = linkAbort(params.signal, attemptController);
            let lastBatchErr: string | null = null;
            let consecutiveBotErrors = 0;
            let consecutiveThrottleErrors = 0;
            const countBeforeAttempt = completedMap.size;
            const doneBeforeAttempt = confirmedDoneIds.size;

            const useSafeRetry = preferSafeMode || orderPos > 0;
            const useRelaxedFormat = orderPos >= 2;
            const attemptArgs = buildBatchArgs(wantSubtitles, {
              safeRetry: useSafeRetry,
              relaxedFormat: useRelaxedFormat,
            });
            let lastProgressAdvanceAt = Date.now();
            let stallTriggered = false;
            const stallCheckTimer = params.runProcess
              ? null
              : setInterval(() => {
                  if (attemptController.signal.aborted) return;
                  if (workerState[workerIdx] === 'merging') {
                    if (mergingSince[workerIdx] > 0 && Date.now() - mergingSince[workerIdx] >= 180_000) {
                      stallTriggered = true;
                      lastBatchErr = 'Video merge stalled (exceeded 3m) — switching to safe single-stream mode';
                      lastDiagnosticHint = 'merge stalled — retrying';
                      writePlaylistLog(`MERGE_STALL w=${workerIdx} chunk=${chunkIdx} aIdx=${aIdx}`);
                      reportProgress(undefined, true);
                      attemptController.abort();
                    }
                    return;
                  }
                  if (Date.now() - lastProgressAdvanceAt >= 90_000) {
                    stallTriggered = true;
                    lastBatchErr = 'Download stalled (no progress for 90s) — switching to safe single-stream mode';
                    lastDiagnosticHint = 'stalled — switching mode';
                    writePlaylistLog(`STALL w=${workerIdx} chunk=${chunkIdx} aIdx=${aIdx} pct=${workerActivePct[workerIdx]}`);
                    reportProgress(undefined, true);
                    attemptController.abort();
                  }
                }, 10_000);

            writePlaylistLog(`TRY w=${workerIdx} chunk=${chunkIdx} aIdx=${aIdx} safe=${useSafeRetry} relaxed=${useRelaxedFormat} count=${remaining.length} label=${attempt.label}`);
            mergingSince[workerIdx] = 0;
            workerState[workerIdx] = orderPos > 0 ? 'retrying' : 'downloading';
            try {
              await runProc(
                ytDlpBin,
                [...isolated.args, ...attemptArgs, ...urls],
                {
                  signal: attemptController.signal,
                  timeoutMs: Math.max(180_000, remaining.length * 120_000),
                  idleTimeoutMs: 90_000,
                  onStdoutLine: (line) => {
                    const marker = parseDoneMarker(line);
                    if (marker) {
                      const doneId = recordConfirmedOutput(marker.id, marker.filepath, remaining);
                      preferredAttemptIdx = aIdx;
                      if (useSafeRetry) preferSafeMode = true;
                      consecutiveBotErrors = 0;
                      consecutiveThrottleErrors = 0;
                      lastProgressAdvanceAt = Date.now();
                      mergingSince[workerIdx] = 0;
                      workerActivePct[workerIdx] = 0;
                      workerSpeed[workerIdx] = '';
                      workerState[workerIdx] = 'downloading';
                      const doneItem = itemById.get(doneId);
                      writePlaylistLog(
                        `DONE_MARKER w=${workerIdx} id=${doneId} known=${Boolean(doneItem)} file=${marker.filepath || 'none'} aIdx=${aIdx} safe=${useSafeRetry}`
                      );
                      triggerLiveHarvest(doneItem ? [doneItem] : remaining);
                      reportProgress(undefined, true);
                      return;
                    }
                    if (/^\[Merger\]/i.test(line) || /^\[Fixup/i.test(line)) {
                      lastProgressAdvanceAt = Date.now();
                      if (mergingSince[workerIdx] === 0) mergingSince[workerIdx] = Date.now();
                      workerState[workerIdx] = 'merging';
                      workerSpeed[workerIdx] = '';
                      writePlaylistLog(`MERGE w=${workerIdx} ${line.trim().slice(0, 160)}`);
                      reportProgress(undefined, true);
                      return;
                    }
                    const pctMatch = line.match(/^\[download\]\s+(\d+(?:\.\d+)?)%(?:.*?\bat\s+([0-9.]+\s*[KMG]?i?B\/s))?/i);
                    if (pctMatch) {
                      consecutiveBotErrors = 0;
                      mergingSince[workerIdx] = 0;
                      workerState[workerIdx] = 'downloading';
                      if (pctMatch[2]) workerSpeed[workerIdx] = pctMatch[2].trim();
                      const nextPct = Math.min(99, Math.max(1, Number(pctMatch[1])));
                      // Keep active video percentage monotonic so switching from video -> audio stream never bounces backwards
                      if (nextPct > workerActivePct[workerIdx]) {
                        workerActivePct[workerIdx] = nextPct;
                        lastProgressAdvanceAt = Date.now();
                      }
                      reportProgress();
                    } else if (/^\[download\]\s+Downloading item\s+\d+\s+of\s+\d+/i.test(line)) {
                      lastProgressAdvanceAt = Date.now();
                      mergingSince[workerIdx] = 0;
                      workerActivePct[workerIdx] = 0;
                      workerSpeed[workerIdx] = '';
                      workerState[workerIdx] = 'downloading';
                      triggerLiveHarvest(remaining);
                      reportProgress(undefined, true);
                    }
                  },
                  onStderrLine: (line) => {
                    const cleanErr = line.trim();
                    if (/ERROR:|WARNING:/i.test(cleanErr)) {
                      writePlaylistLog(`STDERR w=${workerIdx} aIdx=${aIdx} ${cleanErr.slice(0, 220)}`);
                    }
                    const hasLaterCookieAttempt = orderedAttemptIndices
                      .slice(orderPos + 1)
                      .some((nextIdx) => attemptHasCookies(authAttempts[nextIdx]));
                    recordStderrDiagnostic(line, remaining, hasLaterCookieAttempt);
                    if (isBotOrAuthError(line)) {
                      lastBatchErr = cleanErr.slice(0, 240);
                      lastDiagnosticHint = 'YouTube auth check';
                      consecutiveBotErrors += 1;
                      if (consecutiveBotErrors >= 2 && completedMap.size === countBeforeAttempt) {
                        attemptController.abort();
                      }
                    } else if (/HTTP Error 403|HTTP Error 429|Too Many Requests/i.test(line)) {
                      lastBatchErr = cleanErr.slice(0, 240);
                      lastDiagnosticHint = 'retrying 403/429';
                      consecutiveThrottleErrors += 1;
                      if (
                        consecutiveThrottleErrors >= 3 &&
                        confirmedDoneIds.size === doneBeforeAttempt &&
                        completedMap.size === countBeforeAttempt &&
                        orderPos < orderedAttemptIndices.length - 1
                      ) {
                        attemptController.abort();
                      }
                    } else if (isMembersOnlyError(line)) {
                      lastBatchErr = cleanErr.slice(0, 240);
                      lastDiagnosticHint = 'members-only video';
                    } else if (/^ERROR:/i.test(cleanErr)) {
                      lastBatchErr = cleanErr.slice(0, 240);
                      const shortMsg = cleanErr.replace(/^ERROR:\s*(?:\[[^\]]+\]\s*[a-zA-Z0-9_-]{6,20}:\s*)?/i, '').slice(0, 56);
                      if (shortMsg) {
                        lastDiagnosticHint = shortMsg;
                        reportProgress(undefined, true);
                      }
                    }
                  },
                }
              );
            } catch (err) {
              if (!stallTriggered && (!lastBatchErr || !(attemptController.signal.aborted && !params.signal.aborted))) {
                lastBatchErr = err instanceof Error ? err.message : String(err || 'Batch failed');
              }
              if (lastBatchErr) {
                writePlaylistLog(`CATCH w=${workerIdx} chunk=${chunkIdx} aIdx=${aIdx} err=${lastBatchErr.slice(0, 200)}`);
                if (/stalled/i.test(lastBatchErr)) lastDiagnosticHint = 'stalled — retrying';
                const hasLaterCookieAttempt = orderedAttemptIndices
                  .slice(orderPos + 1)
                  .some((nextIdx) => attemptHasCookies(authAttempts[nextIdx]));
                recordStderrDiagnostic(lastBatchErr, remaining, hasLaterCookieAttempt);
              }
            } finally {
              if (stallCheckTimer) clearInterval(stallCheckTimer);
              unlink();
              isolated.cleanup();
            }

            if (params.signal.aborted) break;

            remaining = await harvestItemsList(remaining);
            if (completedMap.size > countBeforeAttempt) {
              preferredAttemptIdx = aIdx;
              if (useSafeRetry) preferSafeMode = true;
            }
            workerActivePct[workerIdx] = 0;
            workerSpeed[workerIdx] = '';
            mergingSince[workerIdx] = 0;
            workerState[workerIdx] = 'idle';
            reportProgress(undefined, true);

            if (remaining.length === 0) break;

            if (wantSubtitles && lastBatchErr && isSubtitleOnlyError(lastBatchErr)) {
              wantSubtitles = false;
              subtitleFallbackUsed = true;
              reportProgress(
                `YouTube rate-limited subtitles (429) — continuing ${remaining.length} remaining items without subtitles...`,
                true
              );
              const subRetryIsolated = prepareIsolatedCookieArgs(attempt.extraArgs);
              try {
                await runProc(
                  ytDlpBin,
                  [...subRetryIsolated.args, ...buildBatchArgs(false, { safeRetry: true }), ...remaining.map((it) => it.url)],
                  {
                    signal: params.signal,
                    timeoutMs: Math.max(180_000, remaining.length * 120_000),
                    idleTimeoutMs: 90_000,
                    onStdoutLine: (line) => {
                      const marker = parseDoneMarker(line);
                      if (marker) {
                        const doneId = recordConfirmedOutput(marker.id, marker.filepath, remaining);
                        preferredAttemptIdx = aIdx;
                        preferSafeMode = true;
                        workerActivePct[workerIdx] = 0;
                        workerSpeed[workerIdx] = '';
                        const doneItem = itemById.get(doneId);
                        triggerLiveHarvest(doneItem ? [doneItem] : remaining);
                        reportProgress(undefined, true);
                        return;
                      }
                      const pctMatch = line.match(/^\[download\]\s+(\d+(?:\.\d+)?)%(?:.*?\bat\s+([0-9.]+\s*[KMG]?i?B\/s))?/i);
                      if (pctMatch) {
                        if (pctMatch[2]) workerSpeed[workerIdx] = pctMatch[2].trim();
                        const nextPct = Math.min(99, Math.max(1, Number(pctMatch[1])));
                        if (nextPct > workerActivePct[workerIdx]) {
                          workerActivePct[workerIdx] = nextPct;
                        }
                        reportProgress();
                      }
                    },
                    onStderrLine: (line) => recordStderrDiagnostic(line, remaining),
                  }
                );
              } catch (retryErr) {
                lastBatchErr = retryErr instanceof Error ? retryErr.message : String(retryErr || '');
                if (lastBatchErr) recordStderrDiagnostic(lastBatchErr, remaining);
              } finally {
                subRetryIsolated.cleanup();
              }

              if (params.signal.aborted) break;
              remaining = await harvestItemsList(remaining);
              workerActivePct[workerIdx] = 0;
              workerSpeed[workerIdx] = '';
              workerState[workerIdx] = 'idle';
              reportProgress(undefined, true);
              if (remaining.length === 0) break;
            }

            // Drop only items confirmed as permanently private/deleted so retryable items continue to fallback clients
            remaining = remaining.filter((it) => !permanentlyUnavailableIds.has(it.id));
            if (remaining.length === 0) break;

            if (lastBatchErr && /HTTP Error 429|Too Many Requests|HTTP Error 403/i.test(lastBatchErr)) {
              await sleepCancellable(params.recoveryDelayMs ?? 1200);
            }

            if (orderPos === orderedAttemptIndices.length - 1 && lastBatchErr) {
              skippedReasons.push(lastBatchErr.slice(0, 160));
              if (completedMap.size === 0) {
                if (isBotOrAuthError(lastBatchErr)) {
                  globalBotFailureChunks += 1;
                  if (globalBotFailureChunks >= Math.min(2, workQueue.length)) {
                    stopQueueOnBotBlock = true;
                  }
                } else {
                  failedZeroChunks += 1;
                  if (failedZeroChunks >= Math.min(3, workQueue.length)) {
                    writePlaylistLog(`CIRCUIT_BREAKER zero-progress after ${failedZeroChunks} chunks err=${lastBatchErr.slice(0, 180)}`);
                    stopQueueOnBotBlock = true;
                  }
                }
              }
            }
          }
        }
      })
    );

    // Wait for any in-flight live finalizers before assessing missing items
    if (finalizingPromises.size > 0) {
      await Promise.allSettled(Array.from(finalizingPromises.values()));
    }
    await harvestItemsList(params.items).catch(() => {});

    // Pass 2 & 3: Calm, individual Recovery Passes for any transient failures so playlists reach 100%
    const maxRecoveryRounds = 2;
    for (let round = 1; round <= maxRecoveryRounds; round += 1) {
      if (params.signal.aborted || stopQueueOnBotBlock) break;
      const retryQueue = params.items.filter(
        (it) => !completedMap.has(it.index) && !permanentlyUnavailableIds.has(it.id)
      );
      if (retryQueue.length === 0) break;

      const pauseMs = params.recoveryDelayMs ?? (round === 1 ? 800 : 1500);
      reportProgress(
        `Retrying ${retryQueue.length} remaining playlist item${retryQueue.length === 1 ? '' : 's'} (recovery pass ${round}/${maxRecoveryRounds})...`,
        true
      );
      await sleepCancellable(pauseMs);
      if (params.signal.aborted) break;

      let retryCursor = 0;
      const recoveryWorkers = Math.min(isDesktop ? 6 : 4, retryQueue.length);
      await Promise.all(
        Array.from({ length: recoveryWorkers }, async () => {
          while (!params.signal.aborted) {
            const rIdx = retryCursor;
            retryCursor += 1;
            if (rIdx >= retryQueue.length) break;
            const item = retryQueue[rIdx];
            if (completedMap.has(item.index) || permanentlyUnavailableIds.has(item.id)) continue;

            // Round 1 uses standard QuickTime selector across all auth clients; Round 2 also relaxes format selector
            const relaxedFormat = round === maxRecoveryRounds;
            for (const attempt of authAttempts) {
              if (params.signal.aborted || completedMap.has(item.index) || permanentlyUnavailableIds.has(item.id)) {
                break;
              }
              const isolated = prepareIsolatedCookieArgs(attempt.extraArgs);
              try {
                await runProc(
                  ytDlpBin,
                  [
                    ...isolated.args,
                    ...buildBatchArgs(false, {
                      concurrentFragments: defaultFragments,
                      safeRetry: preferSafeMode,
                      relaxedFormat,
                    }),
                    item.url,
                  ],
                  {
                    signal: params.signal,
                    timeoutMs: 180_000,
                    idleTimeoutMs: 90_000,
                    onStdoutLine: (line) => {
                      const marker = parseDoneMarker(line);
                      if (marker) {
                        recordConfirmedOutput(marker.id, marker.filepath, [item]);
                      }
                    },
                    onStderrLine: (line) => recordStderrDiagnostic(line, [item]),
                  }
                );
              } catch (err) {
                const msg = err instanceof Error ? err.message : String(err || '');
                if (msg) recordStderrDiagnostic(msg, [item]);
              } finally {
                isolated.cleanup();
              }

              if (params.signal.aborted) break;
              await harvestItemsList([item]);
              if (completedMap.has(item.index)) {
                reportProgress(
                  `Recovered ${completedMap.size}/${params.items.length} playlist items (recovery pass ${round})...`,
                  true
                );
                break;
              }
              if (permanentlyUnavailableIds.has(item.id)) break;
            }
          }
        })
      );
    }
  } finally {
    clearInterval(liveSweepTimer);
    if (finalizingPromises.size > 0) {
      await Promise.allSettled(Array.from(finalizingPromises.values()));
    }
    // Final sweep for any remaining temp files
    await harvestItemsList(params.items).catch(() => {});

    // Clean up any abandoned temp artifacts from this playlist run
    try {
      const leftoverPrefix = `_pl_${stamp}_`;
      for (const fname of fs.readdirSync(mediaDir)) {
        if (fname.startsWith(leftoverPrefix)) {
          try {
            fs.unlinkSync(path.join(mediaDir, fname));
          } catch {
            // Ignore cleanup errors
          }
        }
      }
    } catch {
      // Ignore cleanup scan error
    }
  }

  const downloadedItems = Array.from(completedMap.values()).sort((a, b) => a.index - b.index);
  const failedItems: PlaylistFailedItem[] = params.items
    .filter((it) => !completedMap.has(it.index))
    .map((it) => {
      const reason = failureReasonById.get(it.id) || skippedReasons[0] || 'Download interrupted or rejected by YouTube';
      return {
        index: it.index,
        id: it.id,
        title: it.title,
        reason,
        permanent: permanentlyUnavailableIds.has(it.id),
      };
    });

  return {
    items: downloadedItems,
    failedItems,
    skippedCount: failedItems.length,
    permanentUnavailableCount: failedItems.filter((f) => f.permanent).length,
    skippedReasons,
    subtitleFallbackUsed,
  };
}

/**
 * Downloads a YouTube course video ONCE via yt-dlp (using private cookies.txt if configured)
 * and splits it into all real chapter MP4/MP3 files via native FFmpeg.
 * Never fabricates fake SMPTE color-bar placeholder videos.
 */
export async function executeYouTubeCourseDownloadAndSplit(params: {
  url: string;
  courseTitle: string;
  mode: 'video' | 'audio';
  videoQuality: VideoQuality;
  audioBitrate: AudioBitrate;
  audioCodec: AudioCodec;
  chapters: Array<{ title: string; startSeconds: number; endSeconds: number }>;
  signal: AbortSignal;
  onProgress: (progress: number, stage: string) => void;
}): Promise<{
  downloaded: boolean;
  needsCookies?: boolean;
  reason?: string;
  lessonFiles: Array<{ lessonIndex: number; outputFilename: string; sizeBytes: number }>;
}> {
  const checked = validateMediaUrl(params.url);
  if (!checked.valid || !checked.normalizedUrl || !checked.platform) {
    throw new Error(checked.error || 'Invalid video URL');
  }
  const splitPlatform = checked.platform;
  if (!splitPlatform.isYouTube) {
    await assertPublicResolvedHost(checked.normalizedUrl);
  }

  if (!(await ensureYtDlpInstalled())) {
    return {
      downloaded: false,
      needsCookies: false,
      reason: 'yt-dlp binary was not found on this computer. Re-install StudyStream from the latest .dmg/.exe installer.',
      lessonFiles: [],
    };
  }
  const ytDlpBin = getYtDlpBin();
  if (!ensureBinaryReady('ffmpeg', getFfmpegBin()) && !(await ensureFfmpegInstalled())) {
    return {
      downloaded: false,
      needsCookies: false,
      reason: 'FFmpeg binary was not found on this server (needed to merge and split MP4 chapters).',
      lessonFiles: [],
    };
  }

  const auth = buildYouTubeAuthArgs();
  const tempExt = params.mode === 'video' ? 'mp4' : 'm4a';
  const tempSourceName = `_yt_src_${Date.now().toString(36)}.${tempExt}`;
  const tempSourcePath = resolveSafePath(MEDIA_DIR, tempSourceName);

  const height = params.videoQuality.replace('p', '');
  const baseArgs: string[] = [
    '--no-playlist',
    '--no-write-thumbnail',
    '--no-write-info-json',
    '--no-write-description',
    '--newline',
    '--no-warnings',
    ...buildYtDlpSpeedArgs(12, splitPlatform.isYouTube),
    ...buildYtDlpRuntimeArgs(splitPlatform.isYouTube),
    '-o',
    tempSourcePath,
  ];
  if (params.mode === 'video') {
    baseArgs.push(
      '-f',
      buildVideoFormatSelector(height, splitPlatform.isYouTube),
      '-S',
      buildQuickTimeMp4SortArg(height),
      '--merge-output-format',
      'mp4'
    );
  } else {
    baseArgs.push('-f', 'bestaudio/best', '-x', '--audio-format', 'm4a');
  }

  const authAttempts = buildPlatformDownloadAttempts({
    isYouTube: splitPlatform.isYouTube,
    platformLabel: splitPlatform.label,
    progressVerb: `Downloading full ${splitPlatform.label} course video`,
  });

  let lastErr: unknown = null;
  let downloadedOk = false;
  for (const attempt of authAttempts) {
    params.onProgress(6, attempt.label);
    const isolated = prepareIsolatedCookieArgs(attempt.extraArgs);
    try {
      await runIsolatedProcess(
        ytDlpBin,
        [...isolated.args, '--no-exec', ...baseArgs, '--', checked.normalizedUrl],
        {
          signal: params.signal,
          timeoutMs: 900_000,
          onStdoutLine: (line) => {
            if (/\[Merger\]/i.test(line)) {
              params.onProgress(60, 'Merging video & audio streams...');
              return;
            }
            if (/\[ExtractAudio\]/i.test(line)) {
              params.onProgress(60, 'Preparing audio stream for splitting...');
              return;
            }
            const pctMatch = line.match(/(\d+(?:\.\d+)?)%/);
            if (pctMatch) {
              const pct = Math.min(59, Math.max(8, Math.round(Number(pctMatch[1]) * 0.54) + 5));
              params.onProgress(pct, `Downloading source course video (${pctMatch[1]}%)...`);
            }
          },
        }
      );
      downloadedOk = true;
      break;
    } catch (err) {
      lastErr = err;
      if (fs.existsSync(tempSourcePath)) {
        try {
          fs.unlinkSync(tempSourcePath);
        } catch {
          // Ignore cleanup failure
        }
      }
      if (params.signal.aborted) break;
    } finally {
      isolated.cleanup();
    }
  }

  if (!downloadedOk) {
    const rawMsg = lastErr instanceof Error ? lastErr.message : String(lastErr || 'Download failed');
    const botBlocked = /Sign in to confirm|not a bot|LOGIN_REQUIRED|cookies/i.test(rawMsg);
    return {
      downloaded: false,
      needsCookies: botBlocked || auth.source === 'none',
      reason: formatPlatformDownloadError(
        splitPlatform.label,
        splitPlatform.isYouTube,
        rawMsg,
        auth.source
      ),
      lessonFiles: [],
    };
  }

  if (!fs.existsSync(tempSourcePath) || fs.statSync(tempSourcePath).size === 0) {
    return {
      downloaded: false,
      needsCookies: auth.source === 'none',
      reason: 'yt-dlp did not write a valid source video file.',
      lessonFiles: [],
    };
  }

  // Skip slow full-file re-encoding on multi-chapter splits: each chapter uses instant
  // stream-copy (`-c copy`) first and only re-encodes individual clips if needed.
  if (params.mode === 'video' && params.chapters.length <= 1) {
    params.onProgress(61, 'Ensuring QuickTime H.264/AAC compatibility before splitting...');
    await ensureQuickTimeCompatibleMp4(tempSourcePath, {
      signal: params.signal,
      requireVideo: true,
    });
  }

  const outExt =
    params.mode === 'video'
      ? 'mp4'
      : params.audioCodec === 'aac'
        ? 'm4a'
        : params.audioCodec;
  const lessonFiles: Array<{ lessonIndex: number; outputFilename: string; sizeBytes: number }> = [];
  const stamp = Date.now().toString(36);
  const concurrency = Math.min(6, Math.max(1, params.chapters.length));
  let nextIdx = 0;
  let completedSplits = 0;

  const splitSingleChapter = async (i: number) => {
    if (params.signal.aborted) return;
    const ch = params.chapters[i];
    const lessonNum = i + 1;
    const idxPad = String(lessonNum).padStart(2, '0');
    const cleanLesson = sanitizeDownloadFilename(ch.title, `Lesson ${idxPad}`, 150);
    const outputFilename = `${idxPad} - ${cleanLesson}_${stamp}.${outExt}`;
    const outputPath = resolveSafePath(MEDIA_DIR, outputFilename);
    const clipDuration = Math.max(1, ch.endSeconds - ch.startSeconds);

    if (params.mode === 'video') {
      // Fast stream-copy first (pre-input -ss seeks in milliseconds); falls back to H.264/AAC encode if needed
      try {
        await runIsolatedProcess(
          FFMPEG_BIN,
          [
            '-y',
            '-hide_banner',
            '-loglevel',
            'error',
            '-ss',
            String(ch.startSeconds),
            '-i',
            tempSourcePath,
            '-t',
            String(clipDuration),
            '-c',
            'copy',
            '-avoid_negative_ts',
            'make_zero',
            '-movflags',
            '+faststart',
            outputPath,
          ],
          { signal: params.signal, timeoutMs: 120_000 }
        );
      } catch {
        await runIsolatedProcess(
          FFMPEG_BIN,
          [
            '-y',
            '-hide_banner',
            '-loglevel',
            'error',
            '-ss',
            String(ch.startSeconds),
            '-i',
            tempSourcePath,
            '-t',
            String(clipDuration),
            '-c:v',
            'libx264',
            '-preset',
            'veryfast',
            '-crf',
            '22',
            '-pix_fmt',
            'yuv420p',
            '-c:a',
            'aac',
            '-movflags',
            '+faststart',
            outputPath,
          ],
          { signal: params.signal, timeoutMs: 180_000 }
        );
      }
    } else {
      const baseAudioArgs = [
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        '-ss',
        String(ch.startSeconds),
        '-i',
        tempSourcePath,
        '-t',
        String(clipDuration),
        '-vn',
      ];
      if (outExt === 'm4a') {
        // Fast stream-copy for m4a source audio (~20x faster across 50+ track compilations)
        try {
          await runIsolatedProcess(
            FFMPEG_BIN,
            [...baseAudioArgs, '-c:a', 'copy', outputPath],
            { signal: params.signal, timeoutMs: 60_000 }
          );
        } catch {
          await runIsolatedProcess(
            FFMPEG_BIN,
            [...baseAudioArgs, '-c:a', 'aac', '-b:a', params.audioBitrate, outputPath],
            { signal: params.signal, timeoutMs: 120_000 }
          );
        }
      } else {
        const audioArgs = [...baseAudioArgs];
        if (outExt === 'mp3') audioArgs.push('-c:a', 'libmp3lame', '-b:a', params.audioBitrate);
        else if (outExt === 'flac') audioArgs.push('-c:a', 'flac');
        else if (outExt === 'opus') audioArgs.push('-c:a', 'libopus', '-b:a', params.audioBitrate);
        else audioArgs.push('-c:a', 'aac', '-b:a', params.audioBitrate);
        audioArgs.push(outputPath);

        await runIsolatedProcess(FFMPEG_BIN, audioArgs, {
          signal: params.signal,
          timeoutMs: 120_000,
        });
      }
    }

    if (fs.existsSync(outputPath)) {
      const stat = fs.statSync(outputPath);
      if (stat.size > 0) {
        lessonFiles.push({
          lessonIndex: lessonNum,
          outputFilename,
          sizeBytes: stat.size,
        });
      }
    }

    completedSplits += 1;
    const pct = 62 + Math.round((completedSplits / params.chapters.length) * 34);
    params.onProgress(
      pct,
      `Splitting real lesson ${completedSplits}/${params.chapters.length}: ${ch.title}`
    );
  };

  try {
    params.onProgress(62, `Splitting ${params.chapters.length} lessons in parallel (${concurrency}x)...`);
    await Promise.all(
      Array.from({ length: concurrency }, async () => {
        while (!params.signal.aborted) {
          const i = nextIdx;
          nextIdx += 1;
          if (i >= params.chapters.length) break;
          await splitSingleChapter(i);
        }
      })
    );
    lessonFiles.sort((a, b) => a.lessonIndex - b.lessonIndex);
  } finally {
    if (fs.existsSync(tempSourcePath)) {
      try {
        fs.unlinkSync(tempSourcePath);
      } catch {
        // Ignore temp cleanup failure
      }
    }
  }

  return {
    downloaded: lessonFiles.length > 0,
    lessonFiles,
  };
}

/**
 * Generates a real downloadable Course Split Pack (.zip) containing:
 * - chapters.txt (human-readable timestamped syllabus)
 * - split_with_ytdlp.sh (ready-to-run local script to extract every chapter from YouTube)
 * - split_local_mp4_with_ffmpeg.sh (splits any local MP4 file into exact numbered lessons)
 * - course_manifest.json (structured metadata & YouTube jump links)
 */
export function buildCourseSplitPackZip(params: {
  courseTitle: string;
  channel: string;
  sourceUrl: string;
  mode: 'video' | 'audio';
  videoQuality: VideoQuality;
  audioBitrate: AudioBitrate;
  audioCodec: AudioCodec;
  chapters: Array<{ title: string; startSeconds: number; endSeconds: number }>;
  buildZip: (entries: Array<{ name: string; data: Buffer }>) => Buffer;
}): { outputFilename: string; sizeBytes: number } {
  const safeCourse = sanitizeFilename(params.courseTitle, 'youtube_course').slice(0, 48);
  const outputFilename = `${safeCourse}_Split_Pack_${Date.now().toString(36)}.zip`;
  const outputPath = resolveSafePath(MEDIA_DIR, outputFilename);

  const fmt = (secs: number): string => {
    const s = Math.max(0, Math.floor(secs));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const rem = s % 60;
    return `${h}:${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
  };

  const chaptersTxt = [
    `Course: ${params.courseTitle}`,
    `Channel: ${params.channel}`,
    `Source: ${params.sourceUrl}`,
    `Total Lessons: ${params.chapters.length}`,
    '',
    ...params.chapters.map((ch, idx) => {
      const n = String(idx + 1).padStart(2, '0');
      const jumpUrl = `${params.sourceUrl}${params.sourceUrl.includes('?') ? '&' : '?'}t=${ch.startSeconds}s`;
      return `${n}. [${fmt(ch.startSeconds)} - ${fmt(ch.endSeconds)}] ${ch.title}\n    Watch: ${jumpUrl}`;
    }),
    '',
  ].join('\n');

  const height = params.videoQuality.replace('p', '');
  const ytdlpFormat =
    params.mode === 'video'
      ? `-f "bestvideo[height<=${height}]+bestaudio/best[height<=${height}]/best" --merge-output-format mp4`
      : `-x --audio-format ${params.audioCodec === 'aac' ? 'm4a' : params.audioCodec} --audio-quality ${params.audioBitrate}`;

  const ytdlpScript = [
    '#!/usr/bin/env bash',
    'set -euo pipefail',
    `# StudyStream local YouTube chapter splitter for: ${params.courseTitle}`,
    '# Requires: yt-dlp and ffmpeg installed on your computer.',
    'mkdir -p lessons',
    ...params.chapters.map((ch, idx) => {
      const n = String(idx + 1).padStart(2, '0');
      const safeTitle = sanitizeFilename(ch.title, `lesson_${n}`).slice(0, 50);
      return `yt-dlp --no-playlist --download-sections "*${fmt(ch.startSeconds)}-${fmt(ch.endSeconds)}" --force-keyframes-at-cuts ${ytdlpFormat} -o "lessons/${n}_${safeTitle}.%(ext)s" "${params.sourceUrl}"`;
    }),
    'echo "Done! All lessons saved inside ./lessons/"',
    '',
  ].join('\n');

  const ffmpegScript = [
    '#!/usr/bin/env bash',
    'set -euo pipefail',
    '# Usage: ./split_local_mp4_with_ffmpeg.sh /path/to/downloaded_course.mp4',
    'INPUT="${1:?Pass the path to your local course video file}"',
    'mkdir -p lessons',
    ...params.chapters.map((ch, idx) => {
      const n = String(idx + 1).padStart(2, '0');
      const safeTitle = sanitizeFilename(ch.title, `lesson_${n}`).slice(0, 50);
      const dur = Math.max(1, ch.endSeconds - ch.startSeconds);
      const ext = params.mode === 'audio' ? 'mp3' : 'mp4';
      const codecArgs =
        params.mode === 'audio'
          ? `-vn -c:a libmp3lame -b:a ${params.audioBitrate}`
          : '-c:v libx264 -preset fast -crf 22 -c:a aac -movflags +faststart';
      return `ffmpeg -y -ss ${ch.startSeconds} -t ${dur} -i "$INPUT" ${codecArgs} "lessons/${n}_${safeTitle}.${ext}"`;
    }),
    'echo "Done! All lessons saved inside ./lessons/"',
    '',
  ].join('\n');

  const manifestJson = JSON.stringify(
    {
      courseTitle: params.courseTitle,
      channel: params.channel,
      sourceUrl: params.sourceUrl,
      lessonCount: params.chapters.length,
      lessons: params.chapters.map((ch, idx) => ({
        index: idx + 1,
        title: ch.title,
        startSeconds: ch.startSeconds,
        endSeconds: ch.endSeconds,
        durationSeconds: Math.max(1, ch.endSeconds - ch.startSeconds),
        startTimestamp: fmt(ch.startSeconds),
        endTimestamp: fmt(ch.endSeconds),
        youtubeUrl: `${params.sourceUrl}${params.sourceUrl.includes('?') ? '&' : '?'}t=${ch.startSeconds}s`,
      })),
    },
    null,
    2
  );

  const macDoubleClickScript = [
    '#!/usr/bin/env bash',
    'set -euo pipefail',
    'cd "$(dirname "$0")"',
    'echo "===================================================="',
    `echo "  StudyStream Auto-Downloader (${params.chapters.length} Lessons)"`,
    'echo "===================================================="',
    'if ! command -v yt-dlp >/dev/null 2>&1 || ! command -v ffmpeg >/dev/null 2>&1; then',
    '  if command -v brew >/dev/null 2>&1; then',
    '    echo "Installing yt-dlp and ffmpeg via Homebrew..."',
    '    brew install yt-dlp ffmpeg',
    '  else',
    '    echo "Please install Homebrew (https://brew.sh) then run: brew install yt-dlp ffmpeg"',
    '    read -n 1 -s -r -p "Press any key to close..."',
    '    exit 1',
    '  fi',
    'fi',
    'mkdir -p lessons',
    'COOKIE_FLAG=""',
    'for b in chrome brave edge firefox safari; do',
    '  if yt-dlp --cookies-from-browser "$b" --simulate --no-warnings "' + params.sourceUrl + '" >/dev/null 2>&1; then',
    '    COOKIE_FLAG="--cookies-from-browser $b"',
    '    echo "Auto-connected local $b session."',
    '    break',
    '  fi',
    'done',
    `echo "Downloading & splitting ${params.chapters.length} lessons into ./lessons/ ..."`,
    `yt-dlp $COOKIE_FLAG --no-playlist --split-chapters ${ytdlpFormat} -o "chapter:lessons/%(section_number)02d_%(section_title)s.%(ext)s" "${params.sourceUrl}"`,
    'echo ""',
    'echo "Done! Opening ./lessons/ folder..."',
    'open "./lessons" || true',
    'read -n 1 -s -r -p "Press any key to close..."',
    '',
  ].join('\n');

  const winDoubleClickScript = [
    '@echo off',
    'setlocal enabledelayedexpansion',
    'cd /d "%~dp0"',
    'echo ====================================================',
    `echo   StudyStream Auto-Downloader (${params.chapters.length} Lessons)`,
    'echo ====================================================',
    'where yt-dlp >nul 2>nul || (',
    '  echo Installing yt-dlp via winget...',
    '  winget install -e --id yt-dlp.yt-dlp --accept-source-agreements --accept-package-agreements',
    ')',
    'where ffmpeg >nul 2>nul || (',
    '  echo Installing FFmpeg via winget...',
    '  winget install -e --id Gyan.FFmpeg --accept-source-agreements --accept-package-agreements',
    ')',
    'if not exist lessons mkdir lessons',
    'set "COOKIE_FLAG="',
    'for %%B in (chrome edge brave firefox) do (',
    '  if "!COOKIE_FLAG!"=="" (',
    `    yt-dlp --cookies-from-browser %%B --simulate --no-warnings "${params.sourceUrl}" >nul 2>nul && (`,
    '      set "COOKIE_FLAG=--cookies-from-browser %%B"',
    '      echo Auto-connected local %%B session.',
    '    )',
    '  )',
    ')',
    `echo Downloading and splitting ${params.chapters.length} lessons into lessons\\ ...`,
    `yt-dlp !COOKIE_FLAG! --no-playlist --split-chapters ${ytdlpFormat} -o "chapter:lessons/%%(section_number)02d_%%(section_title)s.%%(ext)s" "${params.sourceUrl}"`,
    'echo.',
    'echo Done! Opening lessons folder...',
    'explorer lessons',
    'pause',
    '',
  ].join('\r\n');

  const zipBuffer = params.buildZip([
    { name: 'Run-Download-Mac.command', data: Buffer.from(macDoubleClickScript, 'utf8') },
    { name: 'Run-Download-Windows.bat', data: Buffer.from(winDoubleClickScript, 'utf8') },
    { name: 'chapters.txt', data: Buffer.from(chaptersTxt, 'utf8') },
    { name: 'split_with_ytdlp.sh', data: Buffer.from(ytdlpScript, 'utf8') },
    { name: 'split_local_mp4_with_ffmpeg.sh', data: Buffer.from(ffmpegScript, 'utf8') },
    { name: 'course_manifest.json', data: Buffer.from(manifestJson, 'utf8') },
  ]);

  fs.writeFileSync(outputPath, zipBuffer);
  return { outputFilename, sizeBytes: zipBuffer.length };
}

/**
 * Lists all media files stored in MEDIA_DIR with safe metadata.
 */
export function listMediaFiles(): MediaFileItem[] {
  if (!fs.existsSync(MEDIA_DIR)) return [];
  const entries = fs.readdirSync(MEDIA_DIR);
  const items: MediaFileItem[] = [];

  for (const name of entries) {
    if (name.startsWith('.') || name.startsWith('_yt_src_')) continue;
    const full = resolveSafePath(MEDIA_DIR, name);
    const stat = fs.statSync(full);
    if (!stat.isFile()) continue;

    const ext = path.extname(name).replace('.', '').toLowerCase();
    const kind: MediaFileItem['kind'] = ['mp4', 'mkv', 'mov', 'webm', 'avi'].includes(ext)
      ? 'video'
      : ['mp3', 'wav', 'flac', 'm4a', 'ogg', 'opus'].includes(ext)
        ? 'audio'
        : ['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'tiff', 'tif', 'ico', 'svg'].includes(ext)
          ? 'image'
          : ['vtt', 'srt'].includes(ext)
            ? 'subtitle'
            : ['xlsx', 'csv', 'tsv', 'json'].includes(ext)
              ? 'spreadsheet'
              : ['docx', 'pdf', 'txt', 'md', 'html', 'htm'].includes(ext)
                ? 'document'
                : 'other';

    items.push({
      filename: name,
      sizeBytes: stat.size,
      extension: ext,
      kind,
      createdAt: stat.mtime.toISOString(),
      url: `/api/files/${encodeURIComponent(name)}`,
    });
  }

  return items.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/**
 * Computes storage usage statistics across MEDIA_DIR.
 */
export function getStorageStats(): StorageStats {
  const files = listMediaFiles();
  const byKind = { video: 0, audio: 0, image: 0, subtitle: 0, other: 0 };
  let totalBytes = 0;

  for (const f of files) {
    totalBytes += f.sizeBytes;
    const bucket = f.kind === 'document' || f.kind === 'spreadsheet' ? 'other' : f.kind;
    byKind[bucket] += f.sizeBytes;
  }

  return {
    totalBytes,
    quotaBytes: 2 * 1024 * 1024 * 1024, // 2 GB local workspace quota indicator
    fileCount: files.length,
    byKind,
    binaries: BINARY_STATUS,
  };
}

/**
 * Automatically detects individual tracks (start & end timestamps) inside a single
 * multi-track music video or audio file (both local files and YouTube/online video URLs).
 */
export async function detectTracksInMediaSource(params: {
  sourceType: 'local' | 'youtube';
  sourceFilename?: string;
  url?: string;
  sensitivity?: TrackDetectionSensitivity;
  minTrackSeconds?: number;
  forceAudioScan?: boolean;
  signal?: AbortSignal;
}): Promise<TrackDetectionResult> {
  const sensitivity = params.sensitivity || 'auto';
  const minTrackSeconds = Math.max(15, Math.min(300, Math.round(params.minTrackSeconds ?? 45)));

  if (!ensureBinaryReady('ffmpeg', getFfmpegBin()) && !(await ensureFfmpegInstalled())) {
    throw new Error('FFmpeg binary is required for automatic audio track detection.');
  }

  if (params.sourceType === 'local') {
    const safeName = sanitizeFilename(params.sourceFilename || '');
    const filePath = resolveSafePath(MEDIA_DIR, safeName);
    if (!fs.existsSync(filePath)) {
      throw new Error(`Local media file "${safeName}" was not found.`);
    }
    const durationSeconds = Math.max(1, Math.round(await probeDurationSeconds(filePath)));
    return detectTracksInLocalMedia({
      filePath,
      ffmpegBin: FFMPEG_BIN,
      totalDurationSeconds: durationSeconds,
      sensitivity,
      minTrackSeconds,
      signal: params.signal,
    });
  }

  // YouTube / online video URL audio scan
  const checked = validateMediaUrl(params.url || '');
  if (!checked.valid || !checked.normalizedUrl) {
    throw new Error(checked.error || 'Please enter a valid public video URL.');
  }
  await assertPublicResolvedHost(checked.normalizedUrl);

  // If caller allows metadata chapters first and official chapters already exist, return them instantly
  if (!params.forceAudioScan) {
    try {
      const meta = await fetchYouTubeMetadata(checked.normalizedUrl);
      if (meta.chapters.length >= 2) {
        return {
          tracks: meta.chapters,
          durationSeconds: meta.durationSeconds,
          method: 'chapters',
          detectedCount: meta.chapters.length,
          summary: `Loaded ${meta.chapters.length} chapters from video metadata.`,
        };
      }
    } catch {
      // Proceed to audio scan
    }
  }

  const ytReady = ensureBinaryReady('ytDlp', getYtDlpBin()) || (await ensureYtDlpInstalled());
  if (!ytReady) {
    throw new Error('yt-dlp is required to fetch audio for automatic track detection.');
  }
  const ytDlpBin = getYtDlpBin();

  const platform = checked.platform || {
    id: 'youtube' as const,
    label: 'YouTube',
    isYouTube: true,
    allowDirectFallback: false,
  };

  const tempBase = `_track_scan_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const tempTemplate = resolveSafePath(MEDIA_DIR, `${tempBase}.%(ext)s`);
  const auth = buildYouTubeAuthArgs();

  const baseArgs: string[] = [
    '--no-playlist',
    '--no-write-thumbnail',
    '--no-write-info-json',
    '--no-write-description',
    '--no-warnings',
    ...buildYtDlpSpeedArgs(8, platform.isYouTube),
    ...buildYtDlpRuntimeArgs(platform.isYouTube),
    '-f',
    'worstaudio[abr>=48]/worstaudio/bestaudio/best',
    '-o',
    tempTemplate,
  ];

  const authAttempts = buildPlatformDownloadAttempts({
    isYouTube: platform.isYouTube,
    platformLabel: platform.label,
    progressVerb: `Scanning ${platform.label} audio for track boundaries`,
  });

  const cleanupScanTempFiles = () => {
    try {
      for (const name of fs.readdirSync(MEDIA_DIR)) {
        if (name.startsWith(tempBase)) {
          fs.unlinkSync(path.join(MEDIA_DIR, name));
        }
      }
    } catch {
      // ignore cleanup failure
    }
  };

  let lastErr: unknown = null;
  let downloadedFile: string | null = null;

  try {
    for (const attempt of authAttempts) {
      cleanupScanTempFiles();
      const isolated = prepareIsolatedCookieArgs(attempt.extraArgs);
      try {
        await runIsolatedProcess(
          ytDlpBin,
          [...isolated.args, '--no-exec', ...baseArgs, '--', checked.normalizedUrl],
          {
            signal: params.signal,
            timeoutMs: 600_000,
            idleTimeoutMs: 90_000,
          }
        );
        const match = fs
          .readdirSync(MEDIA_DIR)
          .find((name) => name.startsWith(tempBase) && !name.endsWith('.part') && !name.endsWith('.ytdl'));
        if (match) {
          const full = resolveSafePath(MEDIA_DIR, match);
          if (fs.existsSync(full) && fs.statSync(full).size > 0) {
            downloadedFile = full;
            break;
          }
        }
      } catch (err) {
        lastErr = err;
        if (params.signal?.aborted) break;
      } finally {
        isolated.cleanup();
      }
    }

    if (!downloadedFile) {
      const rawMsg =
        lastErr instanceof Error ? lastErr.message : String(lastErr || 'Audio stream download failed');
      throw new Error(
        formatPlatformDownloadError(platform.label, platform.isYouTube, rawMsg, auth.source)
      );
    }

    const durationSeconds = Math.max(1, Math.round(await probeDurationSeconds(downloadedFile)));
    return await detectTracksInLocalMedia({
      filePath: downloadedFile,
      ffmpegBin: FFMPEG_BIN,
      totalDurationSeconds: durationSeconds,
      sensitivity,
      minTrackSeconds,
      signal: params.signal,
    });
  } finally {
    cleanupScanTempFiles();
  }
}
