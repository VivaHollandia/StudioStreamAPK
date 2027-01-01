import { z } from 'zod';
import type { DocumentFormat, MediaFormat } from './types';

export const ALLOWED_YOUTUBE_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'youtu.be',
  'music.youtube.com',
  'www.youtube-nocookie.com',
]);

export type MediaPlatformId =
  | 'youtube'
  | 'tiktok'
  | 'instagram'
  | 'facebook'
  | 'vimeo'
  | 'snapchat'
  | 'x'
  | 'reddit'
  | 'twitch'
  | 'dailymotion'
  | 'pinterest'
  | 'soundcloud'
  | 'threads'
  | 'linkedin'
  | 'bilibili'
  | 'rumble'
  | 'kick'
  | 'streamable'
  | 'loom'
  | 'other';

export interface MediaPlatformInfo {
  id: MediaPlatformId;
  label: string;
  isYouTube: boolean;
  supportsPlaylist: boolean;
}

export const SUPPORTED_MEDIA_PLATFORMS: ReadonlyArray<{ id: MediaPlatformId; label: string }> = [
  { id: 'youtube', label: 'YouTube' },
  { id: 'tiktok', label: 'TikTok' },
  { id: 'instagram', label: 'Instagram' },
  { id: 'facebook', label: 'Facebook' },
  { id: 'vimeo', label: 'Vimeo' },
  { id: 'snapchat', label: 'Snapchat' },
  { id: 'x', label: 'X / Twitter' },
  { id: 'reddit', label: 'Reddit' },
  { id: 'twitch', label: 'Twitch' },
  { id: 'dailymotion', label: 'Dailymotion' },
  { id: 'pinterest', label: 'Pinterest' },
  { id: 'soundcloud', label: 'SoundCloud' },
  { id: 'threads', label: 'Threads' },
  { id: 'linkedin', label: 'LinkedIn' },
];

const PLATFORM_DOMAIN_RULES: ReadonlyArray<{
  id: MediaPlatformId;
  label: string;
  domains: readonly string[];
  supportsPlaylist: boolean;
}> = [
  {
    id: 'youtube',
    label: 'YouTube',
    domains: ['youtube.com', 'youtu.be', 'youtube-nocookie.com'],
    supportsPlaylist: true,
  },
  {
    id: 'tiktok',
    label: 'TikTok',
    domains: ['tiktok.com'],
    supportsPlaylist: true,
  },
  {
    id: 'instagram',
    label: 'Instagram',
    domains: ['instagram.com', 'instagr.am'],
    supportsPlaylist: true,
  },
  {
    id: 'facebook',
    label: 'Facebook',
    domains: ['facebook.com', 'fb.watch', 'fb.com', 'fb.gg'],
    supportsPlaylist: false,
  },
  {
    id: 'vimeo',
    label: 'Vimeo',
    domains: ['vimeo.com'],
    supportsPlaylist: true,
  },
  {
    id: 'snapchat',
    label: 'Snapchat',
    domains: ['snapchat.com'],
    supportsPlaylist: false,
  },
  {
    id: 'x',
    label: 'X / Twitter',
    domains: ['x.com', 'twitter.com', 'fxtwitter.com', 'vxtwitter.com', 't.co'],
    supportsPlaylist: false,
  },
  {
    id: 'reddit',
    label: 'Reddit',
    domains: ['reddit.com', 'redd.it', 'v.redd.it'],
    supportsPlaylist: false,
  },
  {
    id: 'twitch',
    label: 'Twitch',
    domains: ['twitch.tv'],
    supportsPlaylist: true,
  },
  {
    id: 'dailymotion',
    label: 'Dailymotion',
    domains: ['dailymotion.com', 'dai.ly'],
    supportsPlaylist: true,
  },
  {
    id: 'pinterest',
    label: 'Pinterest',
    domains: ['pinterest.com', 'pin.it'],
    supportsPlaylist: false,
  },
  {
    id: 'soundcloud',
    label: 'SoundCloud',
    domains: ['soundcloud.com'],
    supportsPlaylist: true,
  },
  {
    id: 'threads',
    label: 'Threads',
    domains: ['threads.net', 'threads.com'],
    supportsPlaylist: false,
  },
  {
    id: 'linkedin',
    label: 'LinkedIn',
    domains: ['linkedin.com'],
    supportsPlaylist: false,
  },
  {
    id: 'bilibili',
    label: 'Bilibili',
    domains: ['bilibili.com', 'b23.tv'],
    supportsPlaylist: true,
  },
  {
    id: 'rumble',
    label: 'Rumble',
    domains: ['rumble.com'],
    supportsPlaylist: false,
  },
  {
    id: 'kick',
    label: 'Kick',
    domains: ['kick.com'],
    supportsPlaylist: false,
  },
  {
    id: 'streamable',
    label: 'Streamable',
    domains: ['streamable.com'],
    supportsPlaylist: false,
  },
  {
    id: 'loom',
    label: 'Loom',
    domains: ['loom.com'],
    supportsPlaylist: false,
  },
];

function hostnameMatchesDomain(hostname: string, domain: string): boolean {
  const h = hostname.toLowerCase().replace(/\.$/, '');
  return h === domain || h.endsWith(`.${domain}`);
}

export function detectMediaPlatform(hostname: string): MediaPlatformInfo {
  const h = hostname.toLowerCase().replace(/\.$/, '');
  for (const rule of PLATFORM_DOMAIN_RULES) {
    if (rule.domains.some((d) => hostnameMatchesDomain(h, d))) {
      return {
        id: rule.id,
        label: rule.label,
        isYouTube: rule.id === 'youtube',
        supportsPlaylist: rule.supportsPlaylist,
      };
    }
  }
  return {
    id: 'other',
    label: h.replace(/^www\./, '') || 'Web Video',
    isYouTube: false,
    supportsPlaylist: true,
  };
}

/**
 * Blocks loopback, private, link-local, metadata, single-label intranet hosts,
 * and raw IP literals (including IPv6 brackets and hex/decimal/octal encodings).
 */
export function isBlockedMediaHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/\.$/, '').trim();
  if (!h) return true;
  if (h.startsWith('[') || h.includes(':')) return true; // Block raw IPv6 literals
  if (!h.includes('.')) return true; // Block single-label hosts like localhost, redis, metadata
  if (
    h === 'localhost' ||
    h.endsWith('.localhost') ||
    h.endsWith('.local') ||
    h.endsWith('.internal') ||
    h.endsWith('.home.arpa') ||
    h.endsWith('.localdomain') ||
    h === 'metadata.google.internal' ||
    h === 'metadata.goog'
  ) {
    return true;
  }
  // Block raw IPv4 literals (standard dotted-quad or numeric/hex/octal obfuscated forms)
  if (/^\d+$/.test(h) || /^0x[0-9a-f]+$/i.test(h)) return true;
  const parts = h.split('.');
  if (parts.length === 4 && parts.every((p) => /^(0x[0-9a-f]+|\d+)$/i.test(p))) {
    return true;
  }
  // Require valid public domain labels with an alphabetic TLD
  const tld = parts[parts.length - 1];
  if (!/^[a-z]{2,24}$/.test(tld)) return true;
  if (!/^[a-z0-9.-]+$/.test(h)) return true;
  return false;
}

export const SUPPORTED_FORMATS: MediaFormat[] = [
  'mp4',
  'mkv',
  'mov',
  'webm',
  'avi',
  'mp3',
  'wav',
  'flac',
  'm4a',
  'ogg',
  'opus',
  'gif',
];

export const AUDIO_ONLY_FORMATS = new Set<MediaFormat>([
  'mp3',
  'wav',
  'flac',
  'm4a',
  'ogg',
  'opus',
]);

export const SPREADSHEET_FORMATS: DocumentFormat[] = ['xlsx', 'csv', 'tsv', 'json'];
export const TEXT_DOCUMENT_FORMATS: DocumentFormat[] = ['docx', 'pdf', 'txt', 'md', 'html'];
export const IMAGE_FORMATS: DocumentFormat[] = ['png', 'jpg', 'webp', 'bmp', 'tiff', 'gif', 'ico', 'svg'];
export const ALL_DOCUMENT_FORMATS: DocumentFormat[] = [
  ...SPREADSHEET_FORMATS,
  ...TEXT_DOCUMENT_FORMATS,
  ...IMAGE_FORMATS,
];

/**
 * Validates that a supplied URL is a safe public YouTube video or playlist URL.
 * Rejects non-HTTP(S) schemes, credentials, loopback/private IPs, and non-YouTube hosts.
 */
export function validateYouTubeUrl(rawUrl: string): {
  valid: boolean;
  normalizedUrl?: string;
  videoId?: string;
  playlistId?: string;
  isPlaylist?: boolean;
  error?: string;
} {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { valid: false, error: 'Please paste a YouTube video or playlist URL.' };
  }
  if (trimmed.length > 500) {
    return { valid: false, error: 'URL exceeds maximum allowed length.' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, error: 'Enter a valid URL starting with https://youtube.com or https://youtu.be.' };
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { valid: false, error: 'Only http:// and https:// URLs are permitted.' };
  }

  if (parsed.username || parsed.password) {
    return { valid: false, error: 'URLs containing embedded credentials are not allowed.' };
  }

  const host = parsed.hostname.toLowerCase();
  if (!ALLOWED_YOUTUBE_HOSTS.has(host)) {
    return {
      valid: false,
      error: 'Only public YouTube URLs (youtube.com, youtu.be, music.youtube.com) are supported.',
    };
  }

  let videoId: string | undefined;
  let playlistId: string | undefined;

  const listParam = parsed.searchParams.get('list');
  if (listParam && /^[a-zA-Z0-9_-]{8,64}$/.test(listParam)) {
    playlistId = listParam;
  }

  if (host === 'youtu.be') {
    const seg = parsed.pathname.replace(/^\/+/, '').split('/')[0];
    if (seg && /^[a-zA-Z0-9_-]{6,20}$/.test(seg)) {
      videoId = seg;
    }
  } else {
    const vParam = parsed.searchParams.get('v');
    if (vParam && /^[a-zA-Z0-9_-]{6,20}$/.test(vParam)) {
      videoId = vParam;
    } else if (parsed.pathname.startsWith('/shorts/') || parsed.pathname.startsWith('/embed/') || parsed.pathname.startsWith('/live/')) {
      const seg = parsed.pathname.split('/')[2];
      if (seg && /^[a-zA-Z0-9_-]{6,20}$/.test(seg)) {
        videoId = seg;
      }
    }
  }

  if (!videoId && !playlistId) {
    return {
      valid: false,
      error: 'Could not find a valid YouTube video ID or playlist ID in this URL.',
    };
  }

  const isPlaylist = Boolean(playlistId && (!videoId || parsed.pathname === '/playlist'));
  const normalizedUrl = isPlaylist
    ? `https://www.youtube.com/playlist?list=${playlistId}`
    : videoId && playlistId
      ? `https://www.youtube.com/watch?v=${videoId}&list=${playlistId}`
      : `https://www.youtube.com/watch?v=${videoId}`;

  return { valid: true, normalizedUrl, videoId, playlistId, isPlaylist };
}

/**
 * Validates any public video/social media URL supported by yt-dlp (YouTube, TikTok,
 * Instagram, Facebook, Vimeo, Snapchat, X/Twitter, Reddit, Twitch, Dailymotion, Pinterest,
 * SoundCloud, Threads, LinkedIn, and other public web video pages).
 * Strictly rejects non-HTTP(S) schemes, credentials, control characters, private/local IPs,
 * single-label hosts, and malformed domains to prevent SSRF and CLI option injection.
 */
export function validateMediaUrl(rawUrl: string): {
  valid: boolean;
  normalizedUrl?: string;
  platform?: MediaPlatformInfo;
  videoId?: string;
  playlistId?: string;
  isPlaylist?: boolean;
  error?: string;
} {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return {
      valid: false,
      error: 'Please paste a public video URL (YouTube, TikTok, Instagram, Facebook, Vimeo, Snapchat, etc.).',
    };
  }
  if (trimmed.length > 2000) {
    return { valid: false, error: 'URL exceeds maximum allowed length.' };
  }
  if (/[\u0000-\u001f\u007f\s]/.test(trimmed)) {
    return { valid: false, error: 'URL contains invalid whitespace or control characters.' };
  }
  if (trimmed.startsWith('-')) {
    return { valid: false, error: 'Enter a valid URL starting with https:// or http://.' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      valid: false,
      error: 'Enter a valid URL starting with https:// (e.g. YouTube, TikTok, Instagram, Facebook, Vimeo, Snapchat).',
    };
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { valid: false, error: 'Only http:// and https:// URLs are permitted.' };
  }
  if (parsed.username || parsed.password) {
    return { valid: false, error: 'URLs containing embedded credentials are not allowed.' };
  }
  if (parsed.port && parsed.port !== '80' && parsed.port !== '443') {
    return { valid: false, error: 'Non-standard network ports are not allowed.' };
  }

  const host = parsed.hostname.toLowerCase();
  if (isBlockedMediaHost(host)) {
    return {
      valid: false,
      error: 'Private, local, or IP-address URLs are blocked. Please paste a public video link.',
    };
  }

  const platform = detectMediaPlatform(host);
  if (platform.isYouTube) {
    const yt = validateYouTubeUrl(trimmed);
    if (!yt.valid) return yt;
    return {
      ...yt,
      platform,
    };
  }

  // Normalize without fragment while keeping meaningful query params (Facebook watch?v=..., Vimeo hash, etc.)
  parsed.hash = '';
  const pathLower = parsed.pathname.toLowerCase();
  const isPlaylist =
    (platform.id === 'vimeo' && /\/(showcase|album|channels)\//.test(pathLower)) ||
    (platform.id === 'soundcloud' && /\/sets\//.test(pathLower)) ||
    (platform.id === 'dailymotion' && /\/playlist\//.test(pathLower)) ||
    (platform.id === 'tiktok' && /^\/@[^/]+\/?$/.test(pathLower)) ||
    (platform.id === 'bilibili' && /\/(lists|favlist|collection)\//.test(pathLower)) ||
    /\/playlists?\//.test(pathLower);

  const segMatch = parsed.pathname
    .split('/')
    .map((s) => s.trim())
    .filter(Boolean)
    .pop();
  const videoId =
    parsed.searchParams.get('v') ||
    (segMatch && /^[a-zA-Z0-9_-]{4,80}$/.test(segMatch) ? segMatch : undefined);

  return {
    valid: true,
    normalizedUrl: parsed.toString(),
    platform,
    videoId,
    isPlaylist,
  };
}

/**
 * Sanitizes a user-supplied filename or folder segment to prevent path traversal,
 * hidden dotfiles, shell metacharacters, and OS-reserved characters.
 */
export function sanitizeFilename(input: string, fallback = 'studystream_media'): string {
  const base = input
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[\\/]/g, '_')
    .replace(/\.\.+/g, '.')
    .replace(/[^a-zA-Z0-9._ -]/g, '')
    .replace(/\s+/g, '_')
    .replace(/^[_.-]+/, '')
    .replace(/[_.-]+$/, '')
    .slice(0, 96);

  return base.length > 0 ? base : fallback;
}

/**
 * Preserves readable Unicode titles (Arabic, English, etc.) for user-facing ZIP entries
 * and downloaded filenames while stripping path traversal, control chars, and OS-forbidden
 * characters (\\ / : * ? " < > |). Replaces colons with " - " for clean Finder/Explorer names
 * and enforces a UTF-8 byte cap so multi-byte Unicode never exceeds filesystem limits.
 */
export function sanitizeDownloadFilename(
  input: string,
  fallback = 'studystream_media',
  maxBytes = 180
): string {
  const cleaned = input
    .normalize('NFC')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/\s*:\s*/g, ' - ')
    .replace(/[\\/*?"<>|]/g, ' ')
    .replace(/\.\.+/g, '.')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[.\s-]+/, '')
    .replace(/[.\s-]+$/, '')
    .slice(0, 150)
    .trim();

  if (!cleaned) return fallback;

  const encoder = new TextEncoder();
  let byteCount = 0;
  let cutIdx = 0;
  for (const ch of cleaned) {
    const chBytes = encoder.encode(ch).length;
    if (byteCount + chBytes > maxBytes) break;
    byteCount += chBytes;
    cutIdx += ch.length;
  }
  const bounded = cleaned.slice(0, cutIdx).replace(/[.\s-]+$/, '').trim();
  return bounded.length > 0 ? bounded : fallback;
}

export const youtubeUrlSchema = z
  .string()
  .trim()
  .min(1, 'Please enter a YouTube URL')
  .max(500)
  .refine((val) => validateYouTubeUrl(val).valid, {
    message: 'Enter a valid public YouTube video or playlist URL',
  });

export const mediaUrlSchema = z
  .string()
  .trim()
  .min(1, 'Please enter a public video URL')
  .max(2000)
  .refine((val) => validateMediaUrl(val).valid, {
    message:
      'Enter a valid public video URL (YouTube, TikTok, Instagram, Facebook, Vimeo, Snapchat, X, etc.)',
  });

export const id3TagsSchema = z
  .object({
    title: z.string().trim().max(140).optional(),
    artist: z.string().trim().max(140).optional(),
    album: z.string().trim().max(140).optional(),
    year: z.string().trim().regex(/^(\d{4})?$/, 'Year must be 4 digits').optional(),
    genre: z.string().trim().max(60).optional(),
    track: z.string().trim().max(12).optional(),
  })
  .optional();

export const downloadRequestSchema = z.object({
  url: mediaUrlSchema,
  mode: z.enum(['video', 'audio', 'music']).default('video'),
  videoQuality: z.enum(['2160p', '1440p', '1080p', '720p', '480p', '360p', '240p', '144p']).default('1080p'),
  audioBitrate: z.enum(['128k', '192k', '256k', '320k']).default('192k'),
  audioCodec: z.enum(['mp3', 'aac', 'opus', 'flac']).default('mp3'),
  downloadSubtitles: z.boolean().default(false),
  embedSubtitles: z.boolean().default(false),
  extractThumbnail: z.boolean().default(false),
  normalizeLoudness: z.boolean().default(false),
  id3Tags: id3TagsSchema,
  courseId: z.string().trim().max(80).optional(),
  moduleId: z.string().trim().max(80).optional(),
  personalUseConfirmed: z.literal(true, {
    message: 'Please confirm personal-use & content rights compliance before downloading.',
  }),
});

export const playlistDownloadSchema = z.object({
  url: mediaUrlSchema,
  mode: z.enum(['video', 'audio', 'music']).default('video'),
  videoQuality: z.enum(['2160p', '1440p', '1080p', '720p', '480p', '360p', '240p', '144p']).default('720p'),
  audioBitrate: z.enum(['128k', '192k', '256k', '320k']).default('192k'),
  audioCodec: z.enum(['mp3', 'aac', 'opus', 'flac']).default('mp3'),
  downloadSubtitles: z.boolean().default(false),
  createCourse: z.boolean().default(true),
  folderName: z.string().trim().max(100).optional(),
  personalUseConfirmed: z.literal(true, {
    message: 'Please confirm personal-use & content rights compliance before downloading.',
  }),
});

export const youtubeCourseSplitSchema = z.object({
  url: mediaUrlSchema,
  mode: z.enum(['video', 'audio']).default('video'),
  videoQuality: z.enum(['2160p', '1440p', '1080p', '720p', '480p', '360p', '240p', '144p']).default('720p'),
  audioBitrate: z.enum(['128k', '192k', '256k', '320k']).default('192k'),
  audioCodec: z.enum(['mp3', 'aac', 'opus', 'flac']).default('mp3'),
  courseTitle: z.string().trim().min(2).max(180).optional(),
  moduleTitle: z.string().trim().min(2).max(140).optional(),
  courseId: z.string().trim().max(80).optional(),
  chapters: z
    .array(
      z.object({
        title: z.string().trim().min(1).max(200),
        startSeconds: z.number().min(0).max(86400),
        endSeconds: z.number().min(1).max(86400),
      })
    )
    .min(1, 'Select at least one chapter/lesson to split')
    .max(60),
  personalUseConfirmed: z.literal(true, {
    message: 'Please confirm personal-use & content rights compliance before splitting.',
  }),
});

export const convertRequestSchema = z.object({
  sourceFilename: z.string().trim().min(1).max(180),
  targetFormat: z.enum(['mp4', 'mkv', 'mov', 'webm', 'avi', 'mp3', 'wav', 'flac', 'm4a', 'ogg', 'opus', 'gif']),
  preset: z.enum(['high', 'balanced', 'small']).default('balanced'),
  audioBitrate: z.enum(['128k', '192k', '256k', '320k']).default('192k'),
  videoCodec: z.enum(['auto', 'libx264', 'libx265', 'libvpx-vp9']).default('auto'),
  resolution: z.enum(['original', '1920x1080', '1280x720', '854x480', '640x360']).default('original'),
  fps: z.number().int().min(5).max(60).optional(),
  normalizeLoudness: z.boolean().default(false),
  id3Tags: id3TagsSchema,
  outputBaseName: z.string().trim().max(120).optional(),
});

export const batchConvertSchema = z.object({
  items: z.array(convertRequestSchema).min(1).max(20),
});

export const documentFormatEnum = z.enum([
  'xlsx',
  'csv',
  'tsv',
  'json',
  'docx',
  'pdf',
  'txt',
  'md',
  'html',
  'png',
  'jpg',
  'webp',
  'bmp',
  'tiff',
  'gif',
  'ico',
  'svg',
]);

export const docConvertRequestSchema = z.object({
  sourceFilename: z.string().trim().min(1).max(180),
  sourceFilenames: z.array(z.string().trim().min(1).max(180)).max(25).optional(),
  targetFormat: documentFormatEnum,
  imageQuality: z.number().int().min(10).max(100).default(90),
  imageWidth: z.number().int().min(16).max(8000).optional(),
  imageHeight: z.number().int().min(16).max(8000).optional(),
  imageUpscaleFactor: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]).default(1),
  imageEnhanceSharpness: z.boolean().default(false),
  imageCompress: z.boolean().default(false),
  imageStripMetadata: z.boolean().default(true),
  pdfOrientation: z.enum(['auto', 'portrait', 'landscape']).default('auto'),
  mergeIntoSingleOutput: z.boolean().default(false),
  outputBaseName: z.string().trim().max(120).optional(),
});

export const batchDocConvertSchema = z.object({
  items: z.array(docConvertRequestSchema).min(1).max(25),
});

export const trimRequestSchema = z
  .object({
    sourceFilename: z.string().trim().min(1).max(180),
    startSeconds: z.number().min(0).max(86400),
    endSeconds: z.number().min(1).max(86400),
    outputFormat: z.enum(['mp4', 'mp3', 'webm', 'gif']).default('mp4'),
    outputBaseName: z.string().trim().max(120).optional(),
    fps: z.number().int().min(5).max(30).optional(),
    width: z.number().int().min(160).max(1920).optional(),
  })
  .refine((data) => data.endSeconds > data.startSeconds, {
    message: 'End time must be greater than start time.',
    path: ['endSeconds'],
  });

export const splitRequestSchema = z.object({
  sourceFilename: z.string().trim().min(1).max(180),
  mode: z.enum(['chapters', 'fixed']),
  chapters: z
    .array(
      z.object({
        title: z.string().trim().min(1).max(140),
        startSeconds: z.number().min(0),
        endSeconds: z.number().min(1),
      })
    )
    .optional(),
  segmentLengthSeconds: z.number().int().min(5).max(7200).optional(),
  lessonMode: z.boolean().default(true),
  courseId: z.string().trim().max(80).optional(),
  courseTitle: z.string().trim().max(140).optional(),
  moduleTitle: z.string().trim().max(140).optional(),
});

export const detectTracksRequestSchema = z
  .object({
    sourceType: z.enum(['local', 'youtube']),
    sourceFilename: z.string().trim().min(1).max(180).optional(),
    url: z.string().trim().min(4).max(1200).optional(),
    sensitivity: z.enum(['auto', 'clear', 'continuous']).default('auto'),
    minTrackSeconds: z.number().int().min(15).max(300).default(45),
    forceAudioScan: z.boolean().default(true),
  })
  .refine(
    (data) => (data.sourceType === 'local' ? Boolean(data.sourceFilename) : Boolean(data.url)),
    {
      message: 'Provide a local media filename or a valid public video URL to scan.',
      path: ['sourceType'],
    }
  );

export const thumbnailRequestSchema = z.object({
  sourceFilename: z.string().trim().min(1).max(180),
  timestampSeconds: z.number().min(0).max(86400).default(2),
});

export const createCourseSchema = z.object({
  title: z.string().trim().min(2, 'Course title must be at least 2 characters').max(140),
  instructor: z.string().trim().max(120).default('Self-Paced Study'),
  description: z.string().trim().max(1000).default(''),
  tags: z.array(z.string().trim().max(160)).max(20).default([]),
  thumbnailUrl: z.string().trim().max(300).optional(),
});

export const updateLessonSchema = z.object({
  title: z.string().trim().min(1).max(160).optional(),
  notes: z.string().max(25000).optional(),
  tags: z.array(z.string().trim().max(160)).max(20).optional(),
  completed: z.boolean().optional(),
  progressSeconds: z.number().min(0).max(86400).optional(),
  moduleId: z.string().trim().max(80).optional(),
  orderIndex: z.number().int().min(0).max(1000).optional(),
});

export const reorderLessonsSchema = z.object({
  updates: z
    .array(
      z.object({
        lessonId: z.string().trim().min(1).max(80),
        moduleId: z.string().trim().min(1).max(80),
        orderIndex: z.number().int().min(0).max(1000),
      })
    )
    .min(1)
    .max(500),
});

export const authRegisterSchema = z.object({
  email: z.string().trim().email('Enter a valid email address').max(160),
  displayName: z.string().trim().min(2, 'Name must be at least 2 characters').max(80),
  password: z.string().min(8, 'Password must be at least 8 characters').max(128),
});

export const authLoginSchema = z.object({
  email: z.string().trim().email('Enter a valid email address').max(160),
  password: z.string().min(1, 'Password is required').max(128),
});

export const updateSettingsSchema = z.object({
  theme: z.enum(['light', 'dark']).optional(),
  defaultVideoQuality: z.enum(['2160p', '1440p', '1080p', '720p', '480p', '360p', '240p', '144p']).optional(),
  defaultAudioBitrate: z.enum(['128k', '192k', '256k', '320k']).optional(),
  defaultAudioCodec: z.enum(['mp3', 'aac', 'opus', 'flac']).optional(),
  musicNormalizeLoudness: z.boolean().optional(),
  embedSubtitles: z.boolean().optional(),
  extractThumbnails: z.boolean().optional(),
  complianceAcknowledged: z.boolean().optional(),
  onboardingDismissed: z.boolean().optional(),
});
