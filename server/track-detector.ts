import { spawn } from 'node:child_process';
import type { ChapterMark } from '../src/lib/types';

export type TrackDetectionSensitivity = 'auto' | 'clear' | 'continuous';

export interface SilenceInterval {
  start: number;
  end: number;
  duration: number;
}

export interface AudioFeatureFrame {
  second: number;
  rmsDb: number;
  zcr: number;
  bassRatio: number;
}

export interface DetectedTracksResult {
  tracks: ChapterMark[];
  durationSeconds: number;
  method: 'silence' | 'energy-transition' | 'single-track';
  summary: string;
  detectedCount: number;
}

/**
 * Parses FFmpeg `silencedetect` stderr lines into ordered silence intervals.
 */
export function parseSilenceDetectOutput(
  stderr: string,
  totalDurationSeconds?: number
): SilenceInterval[] {
  const intervals: SilenceInterval[] = [];
  let pendingStart: number | null = null;

  for (const line of stderr.split(/\r?\n/)) {
    const startMatch = line.match(/silence_start:\s*(-?\d+(?:\.\d+)?)/);
    if (startMatch) {
      pendingStart = Math.max(0, Number.parseFloat(startMatch[1]));
      continue;
    }
    const endMatch = line.match(
      /silence_end:\s*(-?\d+(?:\.\d+)?)(?:\s*\|\s*silence_duration:\s*(-?\d+(?:\.\d+)?))?/
    );
    if (endMatch) {
      const end = Math.max(0, Number.parseFloat(endMatch[1]));
      const parsedDur = endMatch[2] ? Number.parseFloat(endMatch[2]) : NaN;
      const start =
        pendingStart !== null
          ? pendingStart
          : Number.isFinite(parsedDur)
            ? Math.max(0, end - parsedDur)
            : end;
      const duration = Number.isFinite(parsedDur) ? Math.max(0, parsedDur) : Math.max(0, end - start);
      if (end > start && duration > 0) {
        intervals.push({ start, end, duration });
      }
      pendingStart = null;
    }
  }

  // Handle silence continuing all the way to EOF
  if (
    pendingStart !== null &&
    typeof totalDurationSeconds === 'number' &&
    totalDurationSeconds > pendingStart + 0.25
  ) {
    intervals.push({
      start: pendingStart,
      end: totalDurationSeconds,
      duration: totalDurationSeconds - pendingStart,
    });
  }

  intervals.sort((a, b) => a.start - b.start);
  return intervals;
}

/**
 * Converts detected silence gaps into clean track start/end boundaries.
 * Trims leading/trailing dead air and merges micro-gaps that would produce
 * fragments shorter than `minTrackSeconds`.
 */
export function buildTracksFromSilenceIntervals(params: {
  silences: SilenceInterval[];
  totalDurationSeconds: number;
  minTrackSeconds?: number;
  trimMarginSeconds?: number;
  titlePrefix?: string;
}): ChapterMark[] {
  const total = Math.max(1, Math.round(params.totalDurationSeconds));
  const minTrack = Math.max(10, Math.round(params.minTrackSeconds ?? 35));
  const margin = Math.max(0, Math.min(1, params.trimMarginSeconds ?? 0.25));
  const prefix = params.titlePrefix || 'Track';

  const sorted = [...params.silences]
    .filter((s) => Number.isFinite(s.start) && Number.isFinite(s.end) && s.end > s.start)
    .sort((a, b) => a.start - b.start);

  let effectiveStart = 0;
  let effectiveEnd = total;
  const internalGaps: SilenceInterval[] = [];

  for (const gap of sorted) {
    // Leading silence before track 1 starts
    if (gap.start <= 2 && gap.end < total - minTrack) {
      if (gap.end > 2) {
        effectiveStart = Math.max(0, Math.floor(gap.end - margin));
      }
      continue;
    }
    // Trailing silence at the very end of the file
    if (gap.end >= total - 2 && gap.start > effectiveStart + minTrack) {
      effectiveEnd = Math.min(total, Math.ceil(gap.start + margin));
      continue;
    }
    internalGaps.push(gap);
  }

  // Greedily pick strongest silence gaps that respect `minTrack` spacing.
  // If multiple gaps sit within `minTrack` of each other, keep the longest (clearest) gap.
  const chosenGaps: SilenceInterval[] = [];
  for (const gap of internalGaps) {
    const gapMid = (gap.start + gap.end) / 2;
    if (gapMid - effectiveStart < minTrack) continue;
    if (effectiveEnd - gapMid < minTrack) continue;

    const prev = chosenGaps[chosenGaps.length - 1];
    if (prev) {
      const prevMid = (prev.start + prev.end) / 2;
      if (gapMid - prevMid < minTrack) {
        // Keep the longer/clearer silence pause in this neighborhood
        if (gap.duration > prev.duration) {
          chosenGaps[chosenGaps.length - 1] = gap;
        }
        continue;
      }
    }
    chosenGaps.push(gap);
  }

  if (chosenGaps.length === 0) {
    return [
      {
        id: 'trk_1',
        title: `${prefix} 01`,
        startSeconds: effectiveStart,
        endSeconds: Math.max(effectiveStart + 1, effectiveEnd),
      },
    ];
  }

  const tracks: ChapterMark[] = [];
  let cursorStart = effectiveStart;

  for (let i = 0; i < chosenGaps.length; i += 1) {
    const gap = chosenGaps[i];
    const trackEnd = Math.min(
      effectiveEnd,
      Math.max(cursorStart + 1, Math.round(gap.start + margin))
    );
    tracks.push({
      id: `trk_${tracks.length + 1}`,
      title: `${prefix} ${String(tracks.length + 1).padStart(2, '0')}`,
      startSeconds: cursorStart,
      endSeconds: trackEnd,
    });
    const nextStart = Math.max(trackEnd, Math.floor(gap.end - margin));
    cursorStart = Math.min(effectiveEnd - 1, nextStart);
  }

  if (effectiveEnd - cursorStart >= 2) {
    tracks.push({
      id: `trk_${tracks.length + 1}`,
      title: `${prefix} ${String(tracks.length + 1).padStart(2, '0')}`,
      startSeconds: cursorStart,
      endSeconds: effectiveEnd,
    });
  }

  return tracks;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function mean(values: number[]): number {
  if (values.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < values.length; i += 1) sum += values[i];
  return sum / values.length;
}

/**
 * Fallback detector for continuous/crossfaded music mixes without full silence gaps.
 * Combines local energy-dip valleys (fade-out/fade-in) with spectral/timbre shifts
 * (zero-crossing rate + low-band bass ratio change between before/after windows).
 */
export function detectTracksFromPcmFrames(params: {
  frames: AudioFeatureFrame[];
  totalDurationSeconds: number;
  minTrackSeconds?: number;
  sensitivity?: TrackDetectionSensitivity;
  titlePrefix?: string;
}): ChapterMark[] {
  const frames = params.frames;
  const total = Math.max(1, Math.round(params.totalDurationSeconds || frames.length));
  const minTrack = Math.max(15, Math.round(params.minTrackSeconds ?? 45));
  const sensitivity = params.sensitivity || 'auto';
  const prefix = params.titlePrefix || 'Track';

  if (frames.length < minTrack * 2) {
    return [
      {
        id: 'trk_1',
        title: `${prefix} 01`,
        startSeconds: 0,
        endSeconds: total,
      },
    ];
  }

  const win = Math.min(12, Math.max(5, Math.floor(minTrack / 4)));
  const n = frames.length;
  const dipScores = new Float64Array(n);
  const timbreScores = new Float64Array(n);

  for (let t = win + 2; t < n - win - 2; t += 1) {
    // 1. Local energy dip: minimum loudness in a 3s window vs surrounding 2*win median
    const localMinDb = Math.min(frames[t - 1].rmsDb, frames[t].rmsDb, frames[t + 1].rmsDb);
    const contextDb: number[] = [];
    for (let k = Math.max(0, t - win - 4); k <= Math.min(n - 1, t + win + 4); k += 1) {
      if (Math.abs(k - t) >= 3) contextDb.push(frames[k].rmsDb);
    }
    const ctxMedianDb = median(contextDb);
    const dbDrop = Math.max(0, ctxMedianDb - localMinDb);
    // Require a meaningful loudness dip (>= 4 dB) to contribute strongly
    dipScores[t] = dbDrop >= 4 ? dbDrop : dbDrop * 0.25;

    // 2. Spectral / timbre change between [t-win-2 .. t-2] and [t+2 .. t+win+2]
    const zcrBefore: number[] = [];
    const zcrAfter: number[] = [];
    const bassBefore: number[] = [];
    const bassAfter: number[] = [];
    const dbBefore: number[] = [];
    const dbAfter: number[] = [];

    for (let k = t - win - 2; k < t - 2; k += 1) {
      zcrBefore.push(frames[k].zcr);
      bassBefore.push(frames[k].bassRatio);
      dbBefore.push(frames[k].rmsDb);
    }
    for (let k = t + 2; k < t + win + 2; k += 1) {
      zcrAfter.push(frames[k].zcr);
      bassAfter.push(frames[k].bassRatio);
      dbAfter.push(frames[k].rmsDb);
    }

    const zcrDiff = Math.abs(mean(zcrAfter) - mean(zcrBefore));
    const bassDiff = Math.abs(mean(bassAfter) - mean(bassBefore));
    const levelDiff = Math.abs(mean(dbAfter) - mean(dbBefore));

    // Weighted timbre transition novelty score
    timbreScores[t] = zcrDiff * 18 + bassDiff * 14 + Math.min(12, levelDiff * 0.45);
  }

  // Normalize & combine dip + timbre novelty into a single transition score
  const combined = new Float64Array(n);
  const activeVals: number[] = [];
  for (let t = win + 2; t < n - win - 2; t += 1) {
    // Dips paired with a timbre change score highest (classic crossfade between two different songs)
    const dip = dipScores[t];
    const timbre = timbreScores[t];
    const score = dip * 0.9 + timbre * 1.15 + (dip >= 4 && timbre >= 1.8 ? 4.0 : 0);
    combined[t] = score;
    activeVals.push(score);
  }

  if (activeVals.length === 0) {
    return [{ id: 'trk_1', title: `${prefix} 01`, startSeconds: 0, endSeconds: total }];
  }

  const avgScore = mean(activeVals);
  let varianceSum = 0;
  for (const v of activeVals) {
    const d = v - avgScore;
    varianceSum += d * d;
  }
  const stdScore = Math.sqrt(varianceSum / activeVals.length);

  const zMultiplier = sensitivity === 'continuous' ? 1.35 : sensitivity === 'clear' ? 2.1 : 1.65;
  const minAbsoluteThreshold = sensitivity === 'continuous' ? 3.2 : 4.2;
  const threshold = Math.max(minAbsoluteThreshold, avgScore + zMultiplier * stdScore);

  // Find local maxima exceeding threshold
  const candidates: Array<{ second: number; score: number }> = [];
  const localRadius = Math.max(4, Math.floor(minTrack / 5));

  for (let t = Math.max(minTrack, win + 2); t < Math.min(n - minTrack, n - win - 2); t += 1) {
    const s = combined[t];
    if (s < threshold) continue;
    let isPeak = true;
    for (let k = Math.max(0, t - localRadius); k <= Math.min(n - 1, t + localRadius); k += 1) {
      if (k !== t && combined[k] > s) {
        isPeak = false;
        break;
      }
    }
    if (isPeak) {
      // Snap split point to the quietest second within ±3s of the peak (cleanest cut between tracks)
      let bestCut = t;
      let lowestDb = frames[t].rmsDb;
      for (let k = Math.max(minTrack, t - 3); k <= Math.min(n - minTrack, t + 3); k += 1) {
        if (frames[k].rmsDb < lowestDb) {
          lowestDb = frames[k].rmsDb;
          bestCut = k;
        }
      }
      candidates.push({ second: bestCut, score: s });
    }
  }

  // Non-maximum suppression enforcing `minTrack` spacing (keep strongest transition peaks)
  candidates.sort((a, b) => b.score - a.score);
  const chosenSplits: number[] = [];
  const maxAllowedTracks = Math.max(2, Math.min(150, Math.floor(total / minTrack)));

  for (const cand of candidates) {
    if (chosenSplits.length >= maxAllowedTracks - 1) break;
    const tooClose = chosenSplits.some((s) => Math.abs(s - cand.second) < minTrack);
    if (!tooClose) {
      chosenSplits.push(cand.second);
    }
  }

  chosenSplits.sort((a, b) => a - b);

  if (chosenSplits.length === 0) {
    return [{ id: 'trk_1', title: `${prefix} 01`, startSeconds: 0, endSeconds: total }];
  }

  const boundaries = [0, ...chosenSplits, total];
  const tracks: ChapterMark[] = [];
  for (let i = 0; i < boundaries.length - 1; i += 1) {
    const startSeconds = boundaries[i];
    const endSeconds = Math.max(startSeconds + 1, boundaries[i + 1]);
    tracks.push({
      id: `trk_${i + 1}`,
      title: `${prefix} ${String(i + 1).padStart(2, '0')}`,
      startSeconds,
      endSeconds,
    });
  }
  return tracks;
}

function runFfmpegSilencePass(params: {
  filePath: string;
  ffmpegBin: string;
  noiseDb: number;
  minSilenceSeconds: number;
  signal?: AbortSignal;
}): Promise<string> {
  return new Promise((resolve, reject) => {
    const args = [
      '-hide_banner',
      '-nostats',
      '-i',
      params.filePath,
      '-vn',
      '-af',
      `silencedetect=noise=${params.noiseDb}dB:d=${params.minSilenceSeconds}`,
      '-f',
      'null',
      '-',
    ];
    const child = spawn(params.ffmpegBin, args, {
      stdio: ['ignore', 'ignore', 'pipe'],
      shell: false,
    });

    let stderr = '';
    child.stderr.on('data', (chunk: Buffer) => {
      if (stderr.length < 2 * 1024 * 1024) {
        stderr += chunk.toString('utf8');
      }
    });

    const timeout = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error('Audio silence scan timed out.'));
    }, 600_000);

    const onAbort = () => {
      child.kill('SIGKILL');
      reject(new Error('Audio scan cancelled.'));
    };
    params.signal?.addEventListener('abort', onAbort, { once: true });

    child.on('error', (err) => {
      clearTimeout(timeout);
      params.signal?.removeEventListener('abort', onAbort);
      reject(err);
    });

    child.on('close', (code) => {
      clearTimeout(timeout);
      params.signal?.removeEventListener('abort', onAbort);
      if (code === 0) {
        resolve(stderr);
      } else {
        reject(new Error(`FFmpeg silence analysis failed (exit ${code}): ${stderr.slice(-300)}`));
      }
    });
  });
}

/**
 * Streams 4kHz mono 16-bit PCM from FFmpeg and computes compact 1-second audio feature frames
 * in O(1) memory (works effortlessly even on multi-hour music mixes).
 */
export function extractAudioFeatureFrames(params: {
  filePath: string;
  ffmpegBin: string;
  signal?: AbortSignal;
}): Promise<AudioFeatureFrame[]> {
  return new Promise((resolve, reject) => {
    const sampleRate = 4000;
    const args = [
      '-hide_banner',
      '-v',
      'error',
      '-i',
      params.filePath,
      '-vn',
      '-ac',
      '1',
      '-ar',
      String(sampleRate),
      '-f',
      's16le',
      'pipe:1',
    ];
    const child = spawn(params.ffmpegBin, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: false,
    });

    const frames: AudioFeatureFrame[] = [];
    let leftover: Buffer = Buffer.alloc(0);
    let sampleCount = 0;
    let sumSq = 0;
    let bassSumSq = 0;
    let zcrCount = 0;
    let prevSample = 0;
    let lpState = 0;
    const lpAlpha = 0.32; // ~300 Hz low-pass at 4kHz sample rate
    let stderr = '';

    child.stderr.on('data', (chunk: Buffer) => {
      if (stderr.length < 32_768) stderr += chunk.toString('utf8');
    });

    child.stdout.on('data', (chunk: Buffer) => {
      const buf = leftover.length > 0 ? Buffer.concat([leftover, chunk]) : chunk;
      const usableBytes = buf.length - (buf.length % 2);
      leftover = usableBytes < buf.length ? buf.subarray(usableBytes) : Buffer.alloc(0);

      for (let off = 0; off < usableBytes; off += 2) {
        const sample = buf.readInt16LE(off) / 32768;
        sumSq += sample * sample;
        lpState = lpState + lpAlpha * (sample - lpState);
        bassSumSq += lpState * lpState;
        if ((sample >= 0 && prevSample < 0) || (sample < 0 && prevSample >= 0)) {
          zcrCount += 1;
        }
        prevSample = sample;
        sampleCount += 1;

        if (sampleCount >= sampleRate) {
          const rms = Math.sqrt(sumSq / sampleCount);
          const rmsDb = rms > 1e-6 ? 20 * Math.log10(rms) : -96;
          const bassRatio = sumSq > 1e-9 ? Math.min(1, bassSumSq / sumSq) : 0;
          const zcr = zcrCount / sampleCount;
          frames.push({
            second: frames.length,
            rmsDb,
            zcr,
            bassRatio,
          });
          sampleCount = 0;
          sumSq = 0;
          bassSumSq = 0;
          zcrCount = 0;
        }
      }
    });

    const timeout = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error('Audio transition scan timed out.'));
    }, 600_000);

    const onAbort = () => {
      child.kill('SIGKILL');
      reject(new Error('Audio transition scan cancelled.'));
    };
    params.signal?.addEventListener('abort', onAbort, { once: true });

    child.on('error', (err) => {
      clearTimeout(timeout);
      params.signal?.removeEventListener('abort', onAbort);
      reject(err);
    });

    child.on('close', (code) => {
      clearTimeout(timeout);
      params.signal?.removeEventListener('abort', onAbort);
      if (sampleCount >= sampleRate / 4) {
        const rms = Math.sqrt(sumSq / sampleCount);
        const rmsDb = rms > 1e-6 ? 20 * Math.log10(rms) : -96;
        const bassRatio = sumSq > 1e-9 ? Math.min(1, bassSumSq / sumSq) : 0;
        frames.push({
          second: frames.length,
          rmsDb,
          zcr: zcrCount / sampleCount,
          bassRatio,
        });
      }
      if (code === 0) {
        resolve(frames);
      } else {
        reject(new Error(`FFmpeg audio feature scan failed (exit ${code}): ${stderr.slice(-300)}`));
      }
    });
  });
}

/**
 * Multi-pass automatic track boundary detector for music compilations, albums, and mixes.
 * Pass 1: Adaptive silence/fade-out gap detection via FFmpeg `silencedetect`.
 * Pass 2: Streaming PCM energy-dip & spectral/timbre transition detection for nonstop crossfaded mixes.
 */
export async function detectTracksInLocalMedia(params: {
  filePath: string;
  ffmpegBin: string;
  totalDurationSeconds: number;
  sensitivity?: TrackDetectionSensitivity;
  minTrackSeconds?: number;
  signal?: AbortSignal;
}): Promise<DetectedTracksResult> {
  const sensitivity = params.sensitivity || 'auto';
  const minTrackSeconds = Math.max(15, Math.min(300, Math.round(params.minTrackSeconds ?? 45)));
  const totalDurationSeconds = Math.max(1, Math.round(params.totalDurationSeconds));

  const silencePasses: Array<{ noiseDb: number; minSilenceSeconds: number }> =
    sensitivity === 'clear'
      ? [
          { noiseDb: -38, minSilenceSeconds: 1.2 },
          { noiseDb: -32, minSilenceSeconds: 0.9 },
        ]
      : sensitivity === 'continuous'
        ? []
        : [
            { noiseDb: -32, minSilenceSeconds: 1.0 },
            { noiseDb: -26, minSilenceSeconds: 0.8 },
            { noiseDb: -22, minSilenceSeconds: 0.6 },
          ];

  for (const pass of silencePasses) {
    const stderr = await runFfmpegSilencePass({
      filePath: params.filePath,
      ffmpegBin: params.ffmpegBin,
      noiseDb: pass.noiseDb,
      minSilenceSeconds: pass.minSilenceSeconds,
      signal: params.signal,
    });
    const silences = parseSilenceDetectOutput(stderr, totalDurationSeconds);
    const tracks = buildTracksFromSilenceIntervals({
      silences,
      totalDurationSeconds,
      minTrackSeconds,
      titlePrefix: 'Track',
    });
    if (tracks.length >= 2) {
      return {
        tracks,
        durationSeconds: totalDurationSeconds,
        method: 'silence',
        detectedCount: tracks.length,
        summary: `Detected ${tracks.length} tracks via silence/fade gaps (${pass.noiseDb} dB, min ${pass.minSilenceSeconds}s gap).`,
      };
    }
  }

  // Pass 2: Nonstop mix / crossfade energy-dip & timbre-shift analysis
  if (sensitivity !== 'clear') {
    const frames = await extractAudioFeatureFrames({
      filePath: params.filePath,
      ffmpegBin: params.ffmpegBin,
      signal: params.signal,
    });
    const effectiveDur = Math.max(totalDurationSeconds, frames.length);
    const tracks = detectTracksFromPcmFrames({
      frames,
      totalDurationSeconds: effectiveDur,
      minTrackSeconds,
      sensitivity,
      titlePrefix: 'Track',
    });
    if (tracks.length >= 2) {
      return {
        tracks,
        durationSeconds: effectiveDur,
        method: 'energy-transition',
        detectedCount: tracks.length,
        summary: `Detected ${tracks.length} tracks via continuous audio energy & timbre transitions.`,
      };
    }
  }

  return {
    tracks: [
      {
        id: 'trk_1',
        title: 'Track 01',
        startSeconds: 0,
        endSeconds: totalDurationSeconds,
      },
    ],
    durationSeconds: totalDurationSeconds,
    method: 'single-track',
    detectedCount: 1,
    summary:
      'Only 1 continuous track detected at the current threshold. Try "Continuous Mix / Crossfade" mode or a shorter minimum track length.',
  };
}
