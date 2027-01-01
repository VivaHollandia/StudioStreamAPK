import type {
  AudioBitrate,
  ChapterMark,
  Course,
  CourseSearchResult,
  ID3Tags,
  MediaFormat,
  MediaJob,
  QualityPreset,
} from './types';
import { AUDIO_ONLY_FORMATS, sanitizeDownloadFilename } from './validation';

/**
 * Parses a timestamp like "1:23:45", "14:05", or "95" into whole seconds.
 */
export function parseTimestamp(input: string): number | null {
  const clean = input.trim();
  if (!clean) return null;
  if (/^\d+(\.\d+)?$/.test(clean)) {
    return Math.max(0, Math.floor(Number(clean)));
  }
  const parts = clean.split(':').map((p) => p.trim());
  if (parts.length < 2 || parts.length > 3) return null;
  if (!parts.every((p) => /^\d{1,3}$/.test(p))) return null;

  const nums = parts.map(Number);
  if (parts.length === 2) {
    const [m, s] = nums;
    if (s >= 60) return null;
    return m * 60 + s;
  }
  const [h, m, s] = nums;
  if (m >= 60 || s >= 60) return null;
  return h * 3600 + m * 60 + s;
}

/**
 * Formats seconds into HH:MM:SS or MM:SS for tabular UI display.
 */
export function formatDuration(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds || 0));
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

/**
 * Formats byte counts into human-readable units.
 */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const exp = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / Math.pow(1024, exp);
  return `${value >= 100 || exp === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[exp]}`;
}

/**
 * Extracts ordered chapter marks from a YouTube video description containing
 * lines such as "0:00:00 - الدرس 1: ما هو تعلم الآلة", "12:34 - Consensus",
 * or "Introduction 00:00". Supports multilingual/RTL titles and H:MM:SS formats.
 */
export function extractChaptersFromDescription(
  description: string,
  totalDurationSeconds: number
): ChapterMark[] {
  const lines = description.split(/\r?\n/);
  const raw: Array<{ startSeconds: number; endSeconds?: number; title: string }> = [];

  // 1. Explicit start-end range at start of line: "00:00 - 03:45 Track Name" or "[00:00–03:45] Track Name"
  const leadingRangePattern =
    /^\s*(?:[-•*▪▸]\s*)?(?:\d{1,3}[.)]\s*)?(?:\[|\()?((?:\d{1,2}:)?\d{1,2}:\d{2})\s*[-–—~to]+\s*((?:\d{1,2}:)?\d{1,2}:\d{2})(?:\]|\))?\s*(?:[-–—|:]+\s*)?(.+?)\s*$/i;
  // 2. Explicit start-end range at end of line: "01. Song Name (00:00 - 03:45)"
  const trailingRangePattern =
    /^\s*(?:[-•*▪▸]\s*)?(?:\d{1,3}[.)]\s*)?(.+?)\s*(?:[-–—|:]+\s*)?(?:\[|\()?((?:\d{1,2}:)?\d{1,2}:\d{2})\s*[-–—~to]+\s*((?:\d{1,2}:)?\d{1,2}:\d{2})(?:\]|\))?\s*$/i;
  // 3. Single timestamp at start of line (with optional track numbering/bullets/brackets)
  const leadingPattern =
    /^\s*(?:[-•*▪▸]\s*)?(?:\d{1,3}[.)]\s*)?(?:\[|\()?((?:\d{1,2}:)?\d{1,2}:\d{2})(?:\]|\))?\s*(?:[-–—|:]+\s*)?(.+?)\s*$/;
  // 4. Single timestamp at end of line (e.g. "Lesson 1 - 0:00:00" or "01. Song Name (03:45)")
  const trailingPattern =
    /^\s*(?:[-•*▪▸]\s*)?(?:\d{1,3}[.)]\s*)?(.+?)\s*(?:[-–—|:]+\s*)?(?:\[|\()?((?:\d{1,2}:)?\d{1,2}:\d{2})(?:\]|\))?\s*$/;

  for (const line of lines) {
    const cleaned = line.replace(/[\u200E\u200F\u202A-\u202E]/g, '').trim();
    if (!cleaned) continue;

    let startSeconds: number | null = null;
    let endSeconds: number | undefined;
    let title = '';

    const leadRange = cleaned.match(leadingRangePattern);
    const trailRange = !leadRange ? cleaned.match(trailingRangePattern) : null;
    if (leadRange) {
      startSeconds = parseTimestamp(leadRange[1]);
      const parsedEnd = parseTimestamp(leadRange[2]);
      if (parsedEnd !== null && startSeconds !== null && parsedEnd > startSeconds) {
        endSeconds = parsedEnd;
      }
      title = leadRange[3].replace(/^[-–—|:]+\s*/, '').trim();
    } else if (trailRange) {
      startSeconds = parseTimestamp(trailRange[2]);
      const parsedEnd = parseTimestamp(trailRange[3]);
      if (parsedEnd !== null && startSeconds !== null && parsedEnd > startSeconds) {
        endSeconds = parsedEnd;
      }
      title = trailRange[1].replace(/\s*[-–—|:]+$/, '').trim();
    } else {
      const lead = cleaned.match(leadingPattern);
      if (lead) {
        startSeconds = parseTimestamp(lead[1]);
        title = lead[2].replace(/^[-–—|:]+\s*/, '').trim();
      } else {
        const trail = cleaned.match(trailingPattern);
        if (trail) {
          startSeconds = parseTimestamp(trail[2]);
          title = trail[1].replace(/\s*[-–—|:]+$/, '').trim();
        }
      }
    }

    if (startSeconds === null || !title) continue;
    if (totalDurationSeconds > 0 && startSeconds >= totalDurationSeconds) continue;
    raw.push({ startSeconds, endSeconds, title });
  }

  raw.sort((a, b) => a.startSeconds - b.startSeconds);

  // Deduplicate identical start times
  const deduped = raw.filter(
    (item, idx) => idx === 0 || item.startSeconds > raw[idx - 1].startSeconds
  );

  // Estimate reasonable tail duration if totalDurationSeconds is unknown or <= last start
  const lastItem = deduped[deduped.length - 1];
  const lastStart = lastItem?.startSeconds ?? 0;
  const lastExplicitEnd = lastItem?.endSeconds ?? 0;
  const avgLen =
    deduped.length > 1
      ? Math.max(60, Math.round(lastStart / (deduped.length - 1)))
      : 600;
  const effectiveTotal = Math.max(
    totalDurationSeconds > lastStart ? totalDurationSeconds : lastStart + avgLen,
    lastExplicitEnd
  );

  return deduped.map((item, idx) => {
    const nextStart =
      idx < deduped.length - 1 ? deduped[idx + 1].startSeconds : effectiveTotal;
    const computedEnd =
      item.endSeconds !== undefined && item.endSeconds > item.startSeconds
        ? Math.min(item.endSeconds, nextStart > item.startSeconds ? nextStart : item.endSeconds)
        : nextStart;
    return {
      id: `ch_${idx + 1}`,
      title: item.title,
      startSeconds: item.startSeconds,
      endSeconds: Math.max(item.startSeconds + 1, computedEnd),
    };
  });
}

/**
 * Generates fixed-length chapters for splitting long lectures cleanly.
 */
export function buildFixedChapters(
  totalDurationSeconds: number,
  segmentLengthSeconds: number,
  basePrefix = 'Lesson'
): ChapterMark[] {
  const safeTotal = Math.max(1, Math.floor(totalDurationSeconds));
  const safeStep = Math.max(5, Math.floor(segmentLengthSeconds));
  const chapters: ChapterMark[] = [];

  let idx = 1;
  for (let start = 0; start < safeTotal; start += safeStep) {
    const end = Math.min(safeTotal, start + safeStep);
    if (end - start < 2 && chapters.length > 0) {
      chapters[chapters.length - 1].endSeconds = end;
      break;
    }
    chapters.push({
      id: `seg_${idx}`,
      title: `${basePrefix} ${String(idx).padStart(2, '0')}`,
      startSeconds: start,
      endSeconds: end,
    });
    idx += 1;
  }

  return chapters;
}

/**
 * Ranks educational search candidates by views, likes-to-views ratio,
 * channel authority, recency, and structured-course signals.
 */
export function rankCourseSearchResults(
  items: Omit<CourseSearchResult, 'likeRatio' | 'isLikelyCourse' | 'courseSignals' | 'rankScore'>[],
  sortBy: 'relevance' | 'views' | 'rating' | 'recent' = 'relevance',
  referenceYear = 2026
): CourseSearchResult[] {
  const enriched = items.map((item) => {
    const likeRatio = item.views > 0 ? item.likes / item.views : 0;
    const signals: string[] = [];

    if (item.isPlaylist) signals.push(`Playlist (${item.itemCount ?? 0} videos)`);
    if (item.durationSeconds >= 2700) signals.push('Long-form lecture');
    if (/(course|lecture|bootcamp|full\s+guide|series|curriculum|mit|stanford|cs\d+)/i.test(item.title)) {
      signals.push('Structured syllabus');
    }
    if (item.channelAuthorityScore >= 0.8) signals.push('Verified academic / authority channel');

    const isLikelyCourse = item.isPlaylist || item.durationSeconds >= 2400 || signals.length >= 2;

    const viewScore = Math.min(1, Math.log10(Math.max(10, item.views)) / 7);
    const ratioScore = Math.min(1, likeRatio / 0.06);
    const uploadYear = Number(item.uploadDate.slice(0, 4)) || referenceYear - 2;
    const recencyScore = Math.max(0.2, 1 - Math.max(0, referenceYear - uploadYear) * 0.14);
    const courseBonus = isLikelyCourse ? 0.15 : 0;

    const rankScore = Number(
      (
        viewScore * 0.25 +
        ratioScore * 0.25 +
        item.channelAuthorityScore * 0.25 +
        recencyScore * 0.1 +
        courseBonus
      ).toFixed(4)
    );

    return {
      ...item,
      likeRatio: Number(likeRatio.toFixed(4)),
      isLikelyCourse,
      courseSignals: signals,
      rankScore,
    };
  });

  return enriched.sort((a, b) => {
    if (sortBy === 'views') return b.views - a.views;
    if (sortBy === 'rating') return b.likeRatio - a.likeRatio;
    if (sortBy === 'recent') return b.uploadDate.localeCompare(a.uploadDate);
    return b.rankScore - a.rankScore;
  });
}

/**
 * Computes completion percentage and lesson totals for a course.
 */
export function computeCourseProgress(course: Course): {
  totalLessons: number;
  completedLessons: number;
  percent: number;
  totalDurationSeconds: number;
} {
  let totalLessons = 0;
  let completedLessons = 0;
  let totalDurationSeconds = 0;

  for (const mod of course.modules) {
    for (const lesson of mod.lessons) {
      totalLessons += 1;
      if (lesson.completed) completedLessons += 1;
      totalDurationSeconds += lesson.durationSeconds || 0;
    }
  }

  const percent = totalLessons > 0 ? Math.round((completedLessons / totalLessons) * 100) : 0;
  return { totalLessons, completedLessons, percent, totalDurationSeconds };
}

/**
 * Builds deterministic, shell-safe FFmpeg CLI argument arrays for media conversion.
 * Never returns shell strings; strictly outputs an array for spawn(..., { shell: false }).
 */
export function buildFfmpegConvertArgs(params: {
  inputPath: string;
  outputPath: string;
  targetFormat: MediaFormat;
  preset: QualityPreset;
  audioBitrate: AudioBitrate;
  videoCodec?: 'auto' | 'libx264' | 'libx265' | 'libvpx-vp9';
  resolution?: 'original' | '1920x1080' | '1280x720' | '854x480' | '640x360';
  fps?: number;
  normalizeLoudness?: boolean;
  id3Tags?: ID3Tags;
}): string[] {
  const args: string[] = ['-y', '-hide_banner', '-loglevel', 'error', '-stats', '-i', params.inputPath];

  if (params.targetFormat === 'gif') {
    const fps = params.fps ?? 12;
    const width = params.resolution === '640x360' ? 480 : 640;
    args.push(
      '-vf',
      `fps=${fps},scale=${width}:-1:flags=lanczos,split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse`,
      '-loop',
      '0',
      params.outputPath
    );
    return args;
  }

  const isAudioOnly = AUDIO_ONLY_FORMATS.has(params.targetFormat);

  if (isAudioOnly) {
    args.push('-vn');
    if (params.normalizeLoudness) {
      args.push('-af', 'loudnorm=I=-16:TP=-1.5:LRA=11');
    }
    switch (params.targetFormat) {
      case 'mp3':
        args.push('-c:a', 'libmp3lame', '-b:a', params.audioBitrate);
        break;
      case 'wav':
        args.push('-c:a', 'pcm_s16le');
        break;
      case 'flac':
        args.push('-c:a', 'flac');
        break;
      case 'm4a':
        args.push('-c:a', 'aac', '-b:a', params.audioBitrate);
        break;
      case 'ogg':
        args.push('-c:a', 'libvorbis', '-b:a', params.audioBitrate);
        break;
      case 'opus':
        args.push('-c:a', 'libopus', '-b:a', params.audioBitrate);
        break;
    }
  } else {
    const crfMap: Record<QualityPreset, string> = {
      high: '18',
      balanced: '23',
      small: '29',
    };
    const crf = crfMap[params.preset];

    const vCodec =
      params.videoCodec && params.videoCodec !== 'auto'
        ? params.videoCodec
        : params.targetFormat === 'webm'
          ? 'libvpx-vp9'
          : 'libx264';

    args.push('-c:v', vCodec);
    if (vCodec === 'libvpx-vp9') {
      args.push('-crf', crf, '-b:v', '0', '-deadline', 'realtime');
    } else {
      args.push(
        '-crf',
        crf,
        '-preset',
        params.preset === 'high' ? 'medium' : 'veryfast',
        '-pix_fmt',
        'yuv420p'
      );
    }

    if (params.resolution && params.resolution !== 'original') {
      const [w, h] = params.resolution.split('x');
      args.push('-vf', `scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2`);
    }

    if (params.fps) {
      args.push('-r', String(params.fps));
    }

    if (params.normalizeLoudness) {
      args.push('-af', 'loudnorm=I=-16:TP=-1.5:LRA=11');
    }

    if (params.targetFormat === 'webm') {
      args.push('-c:a', 'libopus', '-b:a', params.audioBitrate);
    } else {
      args.push('-c:a', 'aac', '-b:a', params.audioBitrate);
    }

    if (params.targetFormat === 'mp4' || params.targetFormat === 'mov') {
      args.push('-movflags', '+faststart');
    }
  }

  if (params.id3Tags) {
    const tagMap: Array<[keyof ID3Tags, string]> = [
      ['title', 'title'],
      ['artist', 'artist'],
      ['album', 'album'],
      ['year', 'date'],
      ['genre', 'genre'],
      ['track', 'track'],
    ];
    for (const [key, metaKey] of tagMap) {
      const val = params.id3Tags[key];
      if (val && val.trim()) {
        args.push('-metadata', `${metaKey}=${val.trim()}`);
      }
    }
  }

  args.push(params.outputPath);
  return args;
}

export function filterDismissedSearchResults(
  items: CourseSearchResult[],
  dismissedIds: readonly string[]
): CourseSearchResult[] {
  if (dismissedIds.length === 0) return items;
  const hidden = new Set(dismissedIds);
  return items.filter((item) => !hidden.has(item.id));
}

export function mergeDismissedIds(
  existing: readonly string[],
  toAdd: readonly string[]
): string[] {
  const merged = new Set(existing);
  for (const id of toAdd) {
    if (id) merged.add(id);
  }
  return Array.from(merged);
}

/**
 * Resolves the Course Library course ID for a completed download/split/playlist job.
 * Honors `payload.createdCourseId` first, and falls back to matching lesson media filenames
 * or normalized course title so legacy playlist jobs already in SQLite still show "Open Course".
 */
export function resolveJobCourseId(
  job: Pick<MediaJob, 'type' | 'title' | 'outputFilename' | 'outputFiles' | 'payload'>,
  courses: readonly Course[]
): string | undefined {
  const explicitId =
    typeof job.payload?.createdCourseId === 'string' ? job.payload.createdCourseId.trim() : '';
  if (explicitId) {
    if (courses.length === 0 || courses.some((c) => c.id === explicitId)) {
      return explicitId;
    }
  }

  if (courses.length === 0) return undefined;

  const candidateFiles = new Set<string>();
  if (typeof job.outputFilename === 'string' && job.outputFilename) {
    candidateFiles.add(job.outputFilename);
  }
  if (Array.isArray(job.outputFiles)) {
    for (const fname of job.outputFiles) {
      if (fname) candidateFiles.add(fname);
    }
  }

  if (candidateFiles.size > 0) {
    for (const course of courses) {
      for (const mod of course.modules) {
        if (mod.lessons.some((l) => l.mediaFilename && candidateFiles.has(l.mediaFilename))) {
          return course.id;
        }
      }
    }
  }

  if (job.type === 'playlist_download' || job.type === 'youtube_course_split') {
    const rawTitle =
      (typeof job.payload?.courseTitle === 'string' && job.payload.courseTitle) ||
      (typeof job.payload?.playlistTitle === 'string' && job.payload.playlistTitle) ||
      job.title
        .replace(/^Playlist:\s*/i, '')
        .replace(/^Split Course:\s*/i, '')
        .replace(/\s*\(\d+\s*items?\)\s*$/i, '');
    const normalizedTarget = rawTitle.trim().toLowerCase();
    if (normalizedTarget) {
      const matched = courses.find((c) => c.title.trim().toLowerCase() === normalizedTarget);
      if (matched) return matched.id;
    }
  }

  return undefined;
}

export interface ResolvedJobOutputItem {
  rawFilename: string;
  displayTitle: string;
  downloadFilename: string;
}

/**
 * Resolves full Unicode (Arabic/English) display titles and clean download/ZIP filenames
 * for every output file in a job by checking `payload.outputLabels`, `payload.chapters`,
 * and linked Course Library lessons (so both new and legacy playlist jobs preserve Arabic names).
 */
export function resolveJobOutputDisplayNames(
  job: Pick<MediaJob, 'type' | 'title' | 'outputFilename' | 'outputFiles' | 'payload'>,
  courses: readonly Course[]
): ResolvedJobOutputItem[] {
  const rawFiles =
    job.outputFiles && job.outputFiles.length > 0
      ? job.outputFiles
      : job.outputFilename
        ? [job.outputFilename]
        : [];

  if (rawFiles.length === 0) return [];

  const rawLabels = Array.isArray(job.payload?.outputLabels)
    ? (job.payload.outputLabels as unknown[])
    : [];
  const rawChapters = Array.isArray(job.payload?.chapters)
    ? (job.payload.chapters as Array<{ title?: unknown }>)
    : [];

  const lessonTitleByFilename = new Map<string, string>();
  const matchedCourseId = resolveJobCourseId(job, courses);
  const preferredCourse = matchedCourseId
    ? courses.find((c) => c.id === matchedCourseId)
    : undefined;
  const searchCourses = preferredCourse ? [preferredCourse, ...courses] : courses;

  for (const course of searchCourses) {
    for (const mod of course.modules) {
      for (const lesson of mod.lessons) {
        if (lesson.mediaFilename && lesson.title && !lessonTitleByFilename.has(lesson.mediaFilename)) {
          lessonTitleByFilename.set(lesson.mediaFilename, lesson.title.trim());
        }
      }
    }
  }

  const isMulti = rawFiles.length > 1;
  const usedNames = new Set<string>();

  return rawFiles.map((rawFilename, idx) => {
    const extMatch = rawFilename.match(/(\.[a-z0-9]+)$/i);
    const ext = extMatch ? extMatch[1] : '.mp4';
    const baseKey = rawFilename.split(/[\\/]/).pop() || rawFilename;

    const fromLabels = typeof rawLabels[idx] === 'string' ? rawLabels[idx].trim() : '';
    const fromChapters =
      typeof rawChapters[idx]?.title === 'string' ? rawChapters[idx].title.trim() : '';
    const fromCourseLesson =
      lessonTitleByFilename.get(rawFilename) || lessonTitleByFilename.get(baseKey) || '';

    const singleVideoTitleFallback =
      !isMulti && job.type === 'youtube_download'
        ? job.title.replace(/\s*\([^)]*\)\s*$/, '').trim()
        : '';

    const displayTitle =
      fromLabels || fromChapters || fromCourseLesson || singleVideoTitleFallback;

    const idxPad = String(idx + 1).padStart(2, '0');
    let candidateName = displayTitle
      ? isMulti
        ? `${idxPad} - ${sanitizeDownloadFilename(displayTitle, `Lesson ${idxPad}`, 160)}${ext}`
        : `${sanitizeDownloadFilename(displayTitle, 'studystream_media', 170)}${ext}`
      : baseKey;

    if (usedNames.has(candidateName.toLowerCase())) {
      const stem = candidateName.slice(0, candidateName.length - ext.length);
      candidateName = `${stem} (${idxPad})${ext}`;
    }
    usedNames.add(candidateName.toLowerCase());

    return {
      rawFilename,
      displayTitle,
      downloadFilename: candidateName,
    };
  });
}

/**
 * Returns how many playlist items are still missing from a completed playlist download job
 * (supporting both new structured payload counts and legacy stage summaries like "Saved 76/84 playlist items").
 */
export function getPlaylistMissingCount(
  job: Pick<MediaJob, 'type' | 'status' | 'stage' | 'progress' | 'outputFiles' | 'payload'>
): number {
  if (job.type !== 'playlist_download') return 0;
  if (job.status !== 'completed' && job.status !== 'failed' && job.status !== 'cancelled') {
    return 0;
  }

  if (typeof job.payload?.missingCount === 'number' && Number.isFinite(job.payload.missingCount)) {
    return Math.max(0, Math.floor(job.payload.missingCount));
  }

  if (
    typeof job.payload?.totalPlaylistItems === 'number' &&
    Number.isFinite(job.payload.totalPlaylistItems)
  ) {
    const saved = Array.isArray(job.outputFiles)
      ? job.outputFiles.length
      : Array.isArray(job.payload?.savedItems)
        ? job.payload.savedItems.length
        : 0;
    return Math.max(0, Math.floor(job.payload.totalPlaylistItems) - saved);
  }

  const stageMatch = job.stage.match(/(?:Saved|Downloaded)\s+(\d+)\/(\d+)\s+playlist\s+items/i);
  if (stageMatch) {
    const saved = Number(stageMatch[1]);
    const total = Number(stageMatch[2]);
    if (Number.isFinite(saved) && Number.isFinite(total) && total > saved) {
      return total - saved;
    }
  }

  return 0;
}

/**
 * Returns an honest completion percentage for a job. For partial playlist downloads
 * (including legacy SQLite records saved with progress=100), computes the real saved/total ratio
 * capped at 99% so incomplete playlists never misreport 100%.
 */
export function getJobDisplayProgress(
  job: Pick<MediaJob, 'type' | 'status' | 'stage' | 'progress' | 'outputFiles' | 'payload'>
): number {
  const missing = getPlaylistMissingCount(job);
  if (missing <= 0) return job.progress;

  let saved = 0;
  let total = 0;
  if (
    typeof job.payload?.totalPlaylistItems === 'number' &&
    Number.isFinite(job.payload.totalPlaylistItems) &&
    job.payload.totalPlaylistItems > 0
  ) {
    total = Math.floor(job.payload.totalPlaylistItems);
    saved = Math.max(0, total - missing);
  } else {
    const stageMatch = job.stage.match(/Saved\s+(\d+)\/(\d+)\s+playlist\s+items/i);
    if (stageMatch) {
      saved = Number(stageMatch[1]);
      total = Number(stageMatch[2]);
    } else {
      saved = Array.isArray(job.outputFiles) ? job.outputFiles.length : 0;
      total = saved + missing;
    }
  }

  if (total > 0) {
    return Math.min(99, Math.max(1, Math.round((saved / total) * 100)));
  }
  return Math.min(99, Math.max(0, job.progress));
}
