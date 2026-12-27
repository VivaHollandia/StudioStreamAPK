import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Response } from 'express';
import type {
  AudioBitrate,
  AudioCodec,
  ChapterMark,
  DocumentFormat,
  ID3Tags,
  JobType,
  MediaFormat,
  MediaJob,
  QualityPreset,
  VideoQuality,
} from '../src/lib/types';
import {
  buildFixedChapters,
  formatDuration,
  resolveJobCourseId,
} from '../src/lib/media-utils';
import { sanitizeDownloadFilename, sanitizeFilename } from '../src/lib/validation';
import {
  createCourse,
  createLesson,
  createModule,
  deleteJob as dbDeleteJob,
  getJob,
  listCourses,
  listJobs,
  MEDIA_DIR,
  saveJob,
  updateLesson,
} from './db';
import { executeDocumentOrImageConversion } from './document-engine';
import {
  buildCourseSplitPackZip,
  executeExtractThumbnail,
  executeFfmpegConvert,
  executeFfmpegTrim,
  executeYouTubeCourseDownloadAndSplit,
  executeYouTubeDownload,
  executeYouTubePlaylistDownload,
  fetchPlaylistMetadata,
  fetchYouTubeMetadata,
  isMembersOnlyError,
  probeDurationSeconds,
} from './media-engine';
import { resolveSafePath } from './security';
import { buildZipArchive } from './zip-utils';

/**
 * Concurrency-limited background job queue with SQLite persistence,
 * live SSE progress streaming, AbortController cancellation, and retries.
 */
class MediaJobQueue {
  private readonly concurrency = 2;
  private activeCount = 0;
  private pendingIds: string[] = [];
  private controllers = new Map<string, AbortController>();
  private sseClients = new Set<Response>();

  constructor() {
    this.recoverInterruptedJobs();
  }

  private recoverInterruptedJobs(): void {
    // Clean abandoned temporary download artifacts from any previous interrupted run
    try {
      for (const fname of fs.readdirSync(MEDIA_DIR)) {
        if (fname.startsWith('_pl_') || fname.startsWith('_yt_src_')) {
          try {
            fs.unlinkSync(path.join(MEDIA_DIR, fname));
          } catch {
            // Ignore cleanup failure
          }
        }
      }
    } catch {
      // Ignore media dir scan error
    }

    const interrupted = listJobs()
      .filter((j) => j.status === 'running' || j.status === 'queued')
      .reverse();

    if (interrupted.length === 0) return;

    for (const job of interrupted) {
      job.status = 'queued';
      job.stage = 'Resuming interrupted job...';
      job.updatedAt = new Date().toISOString();
      saveJob(job);
      if (!this.pendingIds.includes(job.id)) {
        this.pendingIds.push(job.id);
      }
    }

    const timer = setTimeout(() => this.drain(), 400);
    timer.unref?.();
  }

  addSseClient(res: Response): void {
    this.sseClients.add(res);
    res.on('close', () => {
      this.sseClients.delete(res);
    });
  }

  private broadcast(event: string, data: unknown): void {
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const client of this.sseClients) {
      try {
        client.write(payload);
      } catch {
        this.sseClients.delete(client);
      }
    }
  }

  enqueue(input: {
    type: JobType;
    title: string;
    source: string;
    payload: Record<string, unknown>;
  }): MediaJob {
    const now = new Date().toISOString();
    const job: MediaJob = {
      id: `job_${crypto.randomBytes(6).toString('hex')}`,
      type: input.type,
      title: input.title,
      status: 'queued',
      progress: 0,
      stage: 'Waiting in queue',
      source: input.source,
      payload: input.payload,
      createdAt: now,
      updatedAt: now,
    };
    saveJob(job);
    this.broadcast('job_update', job);
    this.pendingIds.push(job.id);
    this.drain();
    return job;
  }

  cancel(jobId: string): MediaJob | null {
    const job = getJob(jobId);
    if (!job) return null;

    this.pendingIds = this.pendingIds.filter((id) => id !== jobId);
    const controller = this.controllers.get(jobId);
    if (controller) {
      controller.abort();
      this.controllers.delete(jobId);
    }

    if (job.status === 'queued' || job.status === 'running') {
      job.status = 'cancelled';
      job.stage = 'Cancelled by user';
      job.updatedAt = new Date().toISOString();
      saveJob(job);
      this.broadcast('job_update', job);
    }
    return job;
  }

  retry(jobId: string): MediaJob | null {
    const job = getJob(jobId);
    if (!job) return null;
    if (job.status === 'running' || job.status === 'queued') return job;

    const hasSavedPlaylistItems =
      job.type === 'playlist_download' &&
      ((Array.isArray(job.payload?.savedItems) && job.payload.savedItems.length > 0) ||
        (Array.isArray(job.outputFiles) && job.outputFiles.length > 0));

    job.status = 'queued';
    job.progress = 0;
    job.stage = hasSavedPlaylistItems ? 'Resuming missing playlist videos...' : 'Retrying job...';
    job.error = undefined;
    job.completedAt = undefined;
    job.updatedAt = new Date().toISOString();
    saveJob(job);
    this.broadcast('job_update', job);
    this.pendingIds.push(job.id);
    this.drain();
    return job;
  }

  remove(jobId: string): boolean {
    this.cancel(jobId);
    const deleted = dbDeleteJob(jobId);
    if (deleted) {
      this.broadcast('job_deleted', { id: jobId });
    }
    return deleted;
  }

  list(): MediaJob[] {
    return listJobs();
  }

  private drain(): void {
    while (this.activeCount < this.concurrency && this.pendingIds.length > 0) {
      const nextId = this.pendingIds.shift();
      if (!nextId) break;
      void this.runJob(nextId);
    }
  }

  private updateJob(job: MediaJob, patch: Partial<MediaJob>): MediaJob {
    Object.assign(job, patch, { updatedAt: new Date().toISOString() });
    saveJob(job);
    this.broadcast('job_update', job);
    return job;
  }

  private async runJob(jobId: string): Promise<void> {
    const job = getJob(jobId);
    if (!job || job.status === 'cancelled') return;

    const controller = new AbortController();
    this.controllers.set(jobId, controller);
    this.activeCount += 1;

    this.updateJob(job, {
      status: 'running',
      progress: 5,
      stage: 'Starting worker...',
      error: undefined,
    });

    let lastProgress = 5;
    let lastStage = 'Starting worker...';
    let lastEmitAt = Date.now();

    const onProgress = (progress: number, stage: string) => {
      if (controller.signal.aborted) return;
      const now = Date.now();
      const monotonicProgress = Math.max(lastProgress, Math.min(100, Math.round(progress)));
      const stageChanged = stage !== lastStage;
      const pctChanged = monotonicProgress !== lastProgress;
      if (!stageChanged && !pctChanged) return;
      if (!stageChanged && now - lastEmitAt < 250 && monotonicProgress - lastProgress < 2) return;
      lastProgress = monotonicProgress;
      lastStage = stage;
      lastEmitAt = now;
      this.updateJob(job, { progress: monotonicProgress, stage });
    };

    try {
      const p = job.payload;

      if (job.type === 'youtube_download') {
        const meta = await fetchYouTubeMetadata(String(p.url));
        const res = await executeYouTubeDownload({
          url: String(p.url),
          title: meta.title,
          channel: meta.channel,
          mode: (p.mode as 'video' | 'audio' | 'music') || 'video',
          videoQuality: (p.videoQuality as VideoQuality) || '1080p',
          audioBitrate: (p.audioBitrate as AudioBitrate) || '192k',
          audioCodec: (p.audioCodec as AudioCodec) || 'mp3',
          downloadSubtitles: Boolean(p.downloadSubtitles),
          embedSubtitles: Boolean(p.embedSubtitles),
          extractThumbnail: Boolean(p.extractThumbnail),
          normalizeLoudness: Boolean(p.normalizeLoudness),
          id3Tags: p.id3Tags as ID3Tags | undefined,
          signal: controller.signal,
          onProgress,
        });

        // Optionally attach to a course module
        let attachedCourseId: string | undefined;
        if (typeof p.courseId === 'string' && p.courseId) {
          const courses = listCourses();
          const course = courses.find((c) => c.id === p.courseId);
          if (course && course.modules.length > 0) {
            attachedCourseId = course.id;
            const targetMod =
              course.modules.find((m) => m.id === p.moduleId) || course.modules[0];
            createLesson({
              id: `les_${crypto.randomBytes(5).toString('hex')}`,
              moduleId: targetMod.id,
              courseId: course.id,
              title: meta.title,
              orderIndex: targetMod.lessons.length,
              durationSeconds: Math.min(meta.durationSeconds, 14),
              mediaFilename: res.outputFilename,
              subtitleFilename: res.subtitleFilename,
              thumbnailUrl: res.thumbnailFilename
                ? `/api/files/${encodeURIComponent(res.thumbnailFilename)}`
                : meta.thumbnail,
              sourceUrl: meta.url,
              notes: `Imported from ${meta.channel}.`,
              tags: [String(p.mode || 'video'), String(p.videoQuality || '1080p')],
              completed: false,
              progressSeconds: 0,
              transcript: [
                {
                  id: 'tr_1',
                  startSeconds: 0,
                  endSeconds: 5,
                  text: `Imported lecture: ${meta.title} by ${meta.channel}.`,
                },
                {
                  id: 'tr_2',
                  startSeconds: 5,
                  endSeconds: 10,
                  text: 'Core concepts, architecture tradeoffs, and worked examples.',
                },
                {
                  id: 'tr_3',
                  startSeconds: 10,
                  endSeconds: 14,
                  text: 'Summary notes and suggested study exercises.',
                },
              ],
            });
            this.broadcast('library_updated', { courseId: course.id });
          }
        }

        this.updateJob(job, {
          status: 'completed',
          progress: 100,
          stage: 'Completed',
          outputFilename: res.outputFilename,
          outputSizeBytes: res.sizeBytes,
          subtitleFilename: res.subtitleFilename,
          thumbnailFilename: res.thumbnailFilename,
          ...(attachedCourseId
            ? {
                payload: {
                  ...job.payload,
                  createdCourseId: attachedCourseId,
                },
              }
            : {}),
          completedAt: new Date().toISOString(),
        });
      } else if (job.type === 'youtube_course_split') {
        const meta = await fetchYouTubeMetadata(String(p.url));
        const chapters =
          (p.chapters as Array<{ title: string; startSeconds: number; endSeconds: number }>) ||
          meta.chapters;

        const courseTitle = String(p.courseTitle || meta.title);
        const moduleTitle = String(p.moduleTitle || `Course Lessons (${chapters.length} Parts)`);
        const mode = p.mode === 'audio' ? 'audio' : 'video';

        const existingCourses = listCourses();
        const priorCreatedCourseId =
          typeof p.createdCourseId === 'string' && p.createdCourseId
            ? p.createdCourseId
            : undefined;
        const reusedCourse = priorCreatedCourseId
          ? existingCourses.find((c) => c.id === priorCreatedCourseId)
          : undefined;

        let targetCourseId = typeof p.courseId === 'string' && p.courseId ? p.courseId : undefined;
        let targetModuleId: string;
        let existingLessonsToUpdate: Array<{ id: string; orderIndex: number }> | null = null;

        if (reusedCourse && reusedCourse.modules.length > 0) {
          targetCourseId = reusedCourse.id;
          const reusedMod = reusedCourse.modules[reusedCourse.modules.length - 1];
          targetModuleId = reusedMod.id;
          existingLessonsToUpdate = reusedMod.lessons.map((l) => ({
            id: l.id,
            orderIndex: l.orderIndex,
          }));
        } else {
          const existing = targetCourseId
            ? existingCourses.find((c) => c.id === targetCourseId)
            : undefined;

          if (existing) {
            const mod = createModule(
              existing.id,
              `mod_${crypto.randomBytes(4).toString('hex')}`,
              moduleTitle
            );
            targetCourseId = existing.id;
            targetModuleId = mod.id;
          } else {
            const created = createCourse({
              id: `course_${crypto.randomBytes(5).toString('hex')}`,
              title: courseTitle,
              instructor: meta.channel,
              description: `Split directly from YouTube video timestamps into ${chapters.length} structured lessons.`,
              thumbnailUrl:
                meta.thumbnail || '/src/assets/images/course_thumb_ml_1798019906797.jpg',
              tags: [
                'Course Split',
                `${chapters.length} Lessons`,
                mode === 'audio' ? 'Audio' : String(p.videoQuality || '720p'),
              ],
            });
            targetCourseId = created.id;
            targetModuleId = created.modules[0].id;
          }
        }

        const splitResult = await executeYouTubeCourseDownloadAndSplit({
          url: String(p.url),
          courseTitle,
          mode,
          videoQuality: (p.videoQuality as VideoQuality) || '720p',
          audioBitrate: (p.audioBitrate as AudioBitrate) || '192k',
          audioCodec: (p.audioCodec as AudioCodec) || 'mp3',
          chapters,
          signal: controller.signal,
          onProgress,
        });

        const fileByIndex = new Map<number, { outputFilename: string; sizeBytes: number }>();
        const outputs: string[] = [];
        let totalSize = 0;

        for (const lf of splitResult.lessonFiles) {
          fileByIndex.set(lf.lessonIndex, lf);
          outputs.push(lf.outputFilename);
          totalSize += lf.sizeBytes;
        }

        if (existingLessonsToUpdate && existingLessonsToUpdate.length > 0) {
          for (let i = 0; i < existingLessonsToUpdate.length; i += 1) {
            const realFile = fileByIndex.get(i + 1);
            if (realFile) {
              updateLesson(existingLessonsToUpdate[i].id, {
                mediaFilename: realFile.outputFilename,
              });
            }
          }
        } else {
          for (let i = 0; i < chapters.length; i += 1) {
            const ch = chapters[i];
            const lessonNum = i + 1;
            const realFile = fileByIndex.get(lessonNum);
            const chapterDuration = Math.max(1, ch.endSeconds - ch.startSeconds);
            const timestampRange = `${formatDuration(ch.startSeconds)} – ${formatDuration(ch.endSeconds)}`;
            const jumpUrl = `${meta.url}${meta.url.includes('?') ? '&' : '?'}t=${ch.startSeconds}s`;

            createLesson({
              id: `les_${crypto.randomBytes(5).toString('hex')}`,
              moduleId: targetModuleId,
              courseId: targetCourseId,
              title: ch.title,
              orderIndex: i,
              durationSeconds: chapterDuration,
              mediaFilename: realFile?.outputFilename,
              thumbnailUrl: meta.thumbnail,
              sourceUrl: jumpUrl,
              notes: `Source timestamp: ${timestampRange}\nChannel: ${meta.channel}\nOriginal lecture jump link: ${jumpUrl}`,
              tags: [`Lesson ${lessonNum}`, timestampRange],
              completed: false,
              progressSeconds: 0,
              transcript: [
                {
                  id: `yc_${i}_1`,
                  startSeconds: 0,
                  endSeconds: chapterDuration,
                  text: `${ch.title} (${timestampRange}) — ${meta.channel}`,
                },
              ],
            });
          }
        }

        if (splitResult.downloaded && outputs.length > 0) {
          this.broadcast('library_updated', { courseId: targetCourseId });
          this.updateJob(job, {
            status: 'completed',
            progress: 100,
            stage: `Downloaded & split ${outputs.length} real ${mode === 'audio' ? 'audio' : 'MP4 video'} lesson files`,
            outputFilename: outputs[0],
            outputFiles: outputs,
            outputSizeBytes: totalSize,
            payload: {
              ...job.payload,
              createdCourseId: targetCourseId,
              playbackMode: 'local-files',
              packKind: 'real-media',
              needsCookies: false,
              downloadNotice: undefined,
            },
            completedAt: new Date().toISOString(),
          });
        } else {
          onProgress(95, 'Creating course chapters & local split scripts (.zip — scripts only)...');
          const pack = buildCourseSplitPackZip({
            courseTitle,
            channel: meta.channel,
            sourceUrl: meta.url,
            mode,
            videoQuality: (p.videoQuality as VideoQuality) || '720p',
            audioBitrate: (p.audioBitrate as AudioBitrate) || '192k',
            audioCodec: (p.audioCodec as AudioCodec) || 'mp3',
            chapters,
            buildZip: buildZipArchive,
          });

          const fallbackNotice = splitResult.reason
            ? `No MP4 videos are inside this small ZIP. Reason: ${splitResult.reason}`
            : 'No MP4 videos are inside this small ZIP (it contains chapters.txt, manifest, and local yt-dlp/ffmpeg scripts). Upload your YouTube cookies.txt in Downloader/Settings, OR upload the course MP4 file directly in Downloader to split it into real downloadable MP4 lesson files.';

          this.broadcast('library_updated', { courseId: targetCourseId });
          this.updateJob(job, {
            status: 'completed',
            progress: 100,
            stage: splitResult.needsCookies
              ? `Course ready (${chapters.length} playable YouTube chapters) · MP4 export needs cookies.txt or local video`
              : `Course ready (${chapters.length} playable YouTube chapters) · MP4 export skipped (${splitResult.reason ? splitResult.reason.slice(0, 90) : 'scripts pack created'})`,
            outputFilename: pack.outputFilename,
            outputFiles: [pack.outputFilename],
            outputSizeBytes: pack.sizeBytes,
            payload: {
              ...job.payload,
              createdCourseId: targetCourseId,
              playbackMode: 'youtube-embed',
              packKind: 'scripts-only',
              needsCookies: Boolean(splitResult.needsCookies),
              downloadNotice: fallbackNotice,
              fallbackReason: splitResult.reason,
            },
            completedAt: new Date().toISOString(),
          });
        }
      } else if (job.type === 'playlist_download') {
        const playlist = await fetchPlaylistMetadata(String(p.url));
        const folderName = sanitizeDownloadFilename(
          String(p.folderName || playlist.folderName || playlist.title),
          'playlist_course',
          80
        );

        // Incremental resume/retry: reuse any valid playlist files already saved on disk for this job
        const existingByVideoId = new Map<
          string,
          { outputFilename: string; sizeBytes: number; subtitleFilename?: string }
        >();
        const existingCourses = listCourses();
        const linkedCourseId = resolveJobCourseId(job, existingCourses);
        const linkedCourse = linkedCourseId
          ? existingCourses.find((c) => c.id === linkedCourseId)
          : undefined;

        const savedRecords = Array.isArray(p.savedItems)
          ? (p.savedItems as Array<{
              id?: string;
              outputFilename?: string;
              subtitleFilename?: string;
            }>)
          : [];
        for (const rec of savedRecords) {
          if (typeof rec?.id === 'string' && typeof rec?.outputFilename === 'string') {
            try {
              const full = resolveSafePath(MEDIA_DIR, path.basename(rec.outputFilename));
              if (fs.existsSync(full)) {
                const st = fs.statSync(full);
                if (st.isFile() && st.size > 0) {
                  existingByVideoId.set(rec.id, {
                    outputFilename: path.basename(rec.outputFilename),
                    sizeBytes: st.size,
                    subtitleFilename:
                      typeof rec.subtitleFilename === 'string' ? rec.subtitleFilename : undefined,
                  });
                }
              }
            } catch {
              // Ignore missing/invalid prior path
            }
          }
        }

        // Also match legacy completed playlist jobs against their Course Library lessons
        if (existingByVideoId.size === 0 && linkedCourse) {
          for (const mod of linkedCourse.modules) {
            for (const lesson of mod.lessons) {
              if (!lesson.mediaFilename || !lesson.sourceUrl) continue;
              const vidMatch = lesson.sourceUrl.match(/[?&]v=([a-zA-Z0-9_-]{6,20})/);
              if (!vidMatch) continue;
              try {
                const full = resolveSafePath(MEDIA_DIR, path.basename(lesson.mediaFilename));
                if (fs.existsSync(full)) {
                  const st = fs.statSync(full);
                  if (st.isFile() && st.size > 0) {
                    existingByVideoId.set(vidMatch[1], {
                      outputFilename: path.basename(lesson.mediaFilename),
                      sizeBytes: st.size,
                      subtitleFilename: lesson.subtitleFilename,
                    });
                  }
                }
              } catch {
                // Ignore
              }
            }
          }
        }

        const itemsToDownload = playlist.items.filter((it) => !existingByVideoId.has(it.id));
        const priorSavedCount = playlist.items.length - itemsToDownload.length;

        const liveSavedById = new Map<
          string,
          {
            id: string;
            index: number;
            title: string;
            outputFilename: string;
            sizeBytes: number;
            subtitleFilename?: string;
          }
        >();
        for (const it of playlist.items) {
          const prev = existingByVideoId.get(it.id);
          if (prev) {
            liveSavedById.set(it.id, {
              id: it.id,
              index: it.index,
              title: it.title,
              outputFilename: prev.outputFilename,
              sizeBytes: prev.sizeBytes,
              subtitleFilename: prev.subtitleFilename,
            });
          }
        }

        const persistLivePlaylistSnapshot = () => {
          const ordered = playlist.items
            .map((it) => liveSavedById.get(it.id))
            .filter((it): it is NonNullable<typeof it> => Boolean(it));
          const liveOutputs = ordered.map((it) => it.outputFilename);
          const liveSize = ordered.reduce((acc, it) => acc + it.sizeBytes, 0);
          const liveMissing = Math.max(0, playlist.items.length - liveOutputs.length);
          job.outputFilename = liveOutputs[0] || job.outputFilename;
          job.outputFiles = liveOutputs.length > 0 ? liveOutputs : job.outputFiles;
          job.outputSizeBytes = liveSize > 0 ? liveSize : job.outputSizeBytes;
          job.payload = {
            ...job.payload,
            playlistTitle: playlist.title,
            totalPlaylistItems: playlist.items.length,
            missingCount: liveMissing,
            outputLabels: ordered.map((it) => it.title),
            savedItems: ordered.map((it) => ({
              id: it.id,
              index: it.index,
              outputFilename: it.outputFilename,
              subtitleFilename: it.subtitleFilename,
            })),
          };
          job.updatedAt = new Date().toISOString();
          saveJob(job);
        };

        // Immediately record playlist total & any already-preserved files so cancelling/failing mid-run supports instant Resume Missing
        persistLivePlaylistSnapshot();

        let newlyDownloaded: Awaited<ReturnType<typeof executeYouTubePlaylistDownload>> = {
          items: [],
          failedItems: [],
          skippedCount: 0,
          permanentUnavailableCount: 0,
          skippedReasons: [],
          subtitleFallbackUsed: false,
        };

        if (itemsToDownload.length > 0) {
          newlyDownloaded = await executeYouTubePlaylistDownload({
            items: itemsToDownload,
            folderPrefix: folderName,
            mode: (p.mode as 'video' | 'audio' | 'music') || 'video',
            videoQuality: (p.videoQuality as VideoQuality) || '720p',
            audioBitrate: (p.audioBitrate as AudioBitrate) || '192k',
            audioCodec: (p.audioCodec as AudioCodec) || 'mp3',
            downloadSubtitles: Boolean(p.downloadSubtitles),
            signal: controller.signal,
            onItemSaved: (savedItem) => {
              liveSavedById.set(savedItem.id, {
                id: savedItem.id,
                index: savedItem.index,
                title: savedItem.title,
                outputFilename: savedItem.outputFilename,
                sizeBytes: savedItem.sizeBytes,
                subtitleFilename: savedItem.subtitleFilename,
              });
              persistLivePlaylistSnapshot();
            },
            onProgress: (subPct, subStage) => {
              if (priorSavedCount > 0) {
                const baseRatio = priorSavedCount / playlist.items.length;
                const remRatio = itemsToDownload.length / playlist.items.length;
                const combinedPct = Math.min(
                  98,
                  Math.max(5, Math.round((baseRatio + (subPct / 100) * remRatio) * 100))
                );
                onProgress(
                  combinedPct,
                  `Resuming ${itemsToDownload.length} missing items (${priorSavedCount} kept) · ${subStage}`
                );
              } else {
                onProgress(subPct, subStage);
              }
            },
          });
        }

        const newlyById = new Map(newlyDownloaded.items.map((it) => [it.id, it]));
        const mergedItems = playlist.items
          .map((it) => {
            const fresh = newlyById.get(it.id);
            if (fresh) return fresh;
            const prev = existingByVideoId.get(it.id);
            if (prev) {
              return {
                ...it,
                outputFilename: prev.outputFilename,
                sizeBytes: prev.sizeBytes,
                subtitleFilename: prev.subtitleFilename,
              };
            }
            const live = liveSavedById.get(it.id);
            if (live) {
              return {
                ...it,
                outputFilename: live.outputFilename,
                sizeBytes: live.sizeBytes,
                subtitleFilename: live.subtitleFilename,
              };
            }
            return null;
          })
          .filter((it): it is NonNullable<typeof it> => it !== null);

        // If cancelled mid-download, preserve every downloaded video so clicking Resume Missing picks up where it left off
        if (controller.signal.aborted) {
          const savedOutputs = mergedItems.map((it) => it.outputFilename);
          const savedSize = mergedItems.reduce((acc, it) => acc + it.sizeBytes, 0);
          const remainingMissing = Math.max(0, playlist.items.length - savedOutputs.length);
          const partialPct =
            playlist.items.length > 0
              ? Math.min(99, Math.round((savedOutputs.length / playlist.items.length) * 100))
              : 0;
          this.updateJob(job, {
            status: 'cancelled',
            progress: partialPct,
            stage:
              savedOutputs.length > 0 && remainingMissing > 0
                ? `Cancelled — saved ${savedOutputs.length}/${playlist.items.length} playlist items (${remainingMissing} missing — click Resume Missing)`
                : 'Cancelled by user',
            outputFilename: savedOutputs[0] || job.outputFilename,
            outputFiles: savedOutputs.length > 0 ? savedOutputs : job.outputFiles,
            outputSizeBytes: savedSize > 0 ? savedSize : job.outputSizeBytes,
            payload: {
              ...job.payload,
              playlistTitle: playlist.title,
              totalPlaylistItems: playlist.items.length,
              missingCount: remainingMissing,
              outputLabels: mergedItems.map((it) => it.title),
              savedItems: mergedItems.map((it) => ({
                id: it.id,
                index: it.index,
                outputFilename: it.outputFilename,
                subtitleFilename: it.subtitleFilename,
              })),
            },
          });
          return;
        }

        if (mergedItems.length === 0) {
          const detail =
            newlyDownloaded.skippedReasons[0] ||
            newlyDownloaded.failedItems[0]?.reason ||
            'YouTube did not return playable stream files.';
          if (
            isMembersOnlyError(detail) ||
            newlyDownloaded.failedItems.some((f) => isMembersOnlyError(f.reason))
          ) {
            throw new Error(
              'This playlist contains YouTube Channel Members-Only videos. You must be a paid member of this channel and connect your signed-in YouTube browser session or cookies.txt in Settings to download it.'
            );
          }
          if (/Sign in to confirm|not a bot|LOGIN_REQUIRED|cookies/i.test(detail)) {
            throw new Error(
              'YouTube blocked this server session ("Sign in to confirm you’re not a bot"). Export fresh YouTube cookies.txt in Downloader/Settings, OR use the local Mac/Windows app (no cookies needed).'
            );
          }
          throw new Error(`Playlist download failed: ${detail}`);
        }

        const outputs: string[] = [];
        let totalSize = 0;

        let createdCourseId: string | undefined = linkedCourse?.id;
        let createdModuleId: string | undefined = linkedCourse?.modules[0]?.id;
        const existingLessonFiles = new Set<string>();
        if (linkedCourse) {
          for (const mod of linkedCourse.modules) {
            for (const les of mod.lessons) {
              if (les.mediaFilename) existingLessonFiles.add(les.mediaFilename);
            }
          }
        } else if (p.createCourse !== false) {
          const courseId = `course_${crypto.randomBytes(5).toString('hex')}`;
          const course = createCourse({
            id: courseId,
            title: playlist.title,
            instructor: playlist.channel,
            description: `One-click playlist archive (${mergedItems.length}/${playlist.items.length} items) saved in folder "${folderName}".`,
            thumbnailUrl:
              playlist.items[0]?.thumbnail ||
              '/src/assets/images/course_thumb_systems_1798019905565.jpg',
            tags: ['Playlist Import', String(p.videoQuality || '720p')],
          });
          createdCourseId = course.id;
          createdModuleId = course.modules[0].id;
        }

        for (let i = 0; i < mergedItems.length; i += 1) {
          const item = mergedItems[i];
          outputs.push(item.outputFilename);
          totalSize += item.sizeBytes;

          if (createdCourseId && createdModuleId && !existingLessonFiles.has(item.outputFilename)) {
            createLesson({
              id: `les_${crypto.randomBytes(5).toString('hex')}`,
              moduleId: createdModuleId,
              courseId: createdCourseId,
              title: item.title,
              orderIndex: item.index - 1,
              durationSeconds: Math.max(1, item.durationSeconds),
              mediaFilename: item.outputFilename,
              subtitleFilename: item.subtitleFilename,
              thumbnailUrl: item.thumbnail,
              sourceUrl: item.url,
              notes: `Playlist item ${item.index} of ${playlist.items.length} (${folderName}/).`,
              tags: [`Part ${item.index}`, folderName.slice(0, 120)],
              completed: false,
              progressSeconds: 0,
              transcript: [
                {
                  id: `pt_${item.index}_1`,
                  startSeconds: 0,
                  endSeconds: 7,
                  text: `Playlist lesson ${item.index}: ${item.title}.`,
                },
                {
                  id: `pt_${item.index}_2`,
                  startSeconds: 7,
                  endSeconds: 14,
                  text: 'Review the core ideas and continue to the next sequential lecture.',
                },
              ],
            });
          }
        }

        if (createdCourseId) {
          this.broadcast('library_updated', { courseId: createdCourseId });
        }

        const missingCount = Math.max(0, playlist.items.length - outputs.length);
        const permanentUnavailableCount = newlyDownloaded.permanentUnavailableCount;
        const retryableMissingCount = Math.max(0, missingCount - permanentUnavailableCount);
        const honestProgress =
          missingCount === 0
            ? 100
            : Math.min(99, Math.max(1, Math.round((outputs.length / playlist.items.length) * 100)));

        const stageSummary =
          missingCount > 0
            ? retryableMissingCount > 0
              ? `Saved ${outputs.length}/${playlist.items.length} playlist items to ${folderName}/ (${retryableMissingCount} missed — click Resume Missing${permanentUnavailableCount > 0 ? `, ${permanentUnavailableCount} unavailable on YouTube` : ''})`
              : `Saved ${outputs.length}/${playlist.items.length} playlist items to ${folderName}/ (${permanentUnavailableCount} private/unavailable on YouTube)`
            : newlyDownloaded.subtitleFallbackUsed
              ? `Saved all ${outputs.length}/${playlist.items.length} playlist items to ${folderName}/ (subtitles skipped after YouTube 429)`
              : `Saved all ${outputs.length}/${playlist.items.length} playlist items to ${folderName}/`;

        this.updateJob(job, {
          status: 'completed',
          progress: honestProgress,
          stage: stageSummary,
          outputFilename: outputs[0],
          outputFiles: outputs,
          outputSizeBytes: totalSize,
          payload: {
            ...job.payload,
            ...(createdCourseId ? { createdCourseId } : {}),
            playlistTitle: playlist.title,
            totalPlaylistItems: playlist.items.length,
            missingCount,
            permanentUnavailableCount,
            outputLabels: mergedItems.map((it) => it.title),
            savedItems: mergedItems.map((it) => ({
              id: it.id,
              index: it.index,
              outputFilename: it.outputFilename,
              subtitleFilename: it.subtitleFilename,
            })),
            failedItems: newlyDownloaded.failedItems,
          },
          completedAt: new Date().toISOString(),
        });
      } else if (job.type === 'mp4_to_mp3' || job.type === 'convert') {
        const res = await executeFfmpegConvert({
          sourceFilename: String(p.sourceFilename),
          targetFormat: (p.targetFormat as MediaFormat) || 'mp3',
          preset: (p.preset as QualityPreset) || 'balanced',
          audioBitrate: (p.audioBitrate as AudioBitrate) || '192k',
          videoCodec: p.videoCodec as 'auto' | 'libx264' | 'libx265' | 'libvpx-vp9' | undefined,
          resolution: p.resolution as
            | 'original'
            | '1920x1080'
            | '1280x720'
            | '854x480'
            | '640x360'
            | undefined,
          fps: typeof p.fps === 'number' ? p.fps : undefined,
          normalizeLoudness: Boolean(p.normalizeLoudness),
          id3Tags: p.id3Tags as ID3Tags | undefined,
          outputBaseName: typeof p.outputBaseName === 'string' ? p.outputBaseName : undefined,
          signal: controller.signal,
          onProgress,
        });

        this.updateJob(job, {
          status: 'completed',
          progress: 100,
          stage: 'Completed',
          outputFilename: res.outputFilename,
          outputSizeBytes: res.sizeBytes,
          completedAt: new Date().toISOString(),
        });
      } else if (job.type === 'doc_convert') {
        const res = await executeDocumentOrImageConversion({
          sourceFilename: String(p.sourceFilename),
          sourceFilenames: Array.isArray(p.sourceFilenames)
            ? p.sourceFilenames.map(String)
            : undefined,
          targetFormat: (p.targetFormat as DocumentFormat) || 'pdf',
          imageQuality: typeof p.imageQuality === 'number' ? p.imageQuality : 90,
          imageWidth: typeof p.imageWidth === 'number' ? p.imageWidth : undefined,
          imageHeight: typeof p.imageHeight === 'number' ? p.imageHeight : undefined,
          imageUpscaleFactor:
            p.imageUpscaleFactor === 2 || p.imageUpscaleFactor === 3 || p.imageUpscaleFactor === 4
              ? p.imageUpscaleFactor
              : 1,
          imageEnhanceSharpness: Boolean(p.imageEnhanceSharpness),
          imageCompress: Boolean(p.imageCompress),
          imageStripMetadata: p.imageStripMetadata !== false,
          pdfOrientation:
            p.pdfOrientation === 'portrait' || p.pdfOrientation === 'landscape'
              ? p.pdfOrientation
              : 'auto',
          mergeIntoSingleOutput: Boolean(p.mergeIntoSingleOutput),
          outputBaseName: typeof p.outputBaseName === 'string' ? p.outputBaseName : undefined,
          onProgress,
        });

        this.updateJob(job, {
          status: 'completed',
          progress: 100,
          stage: res.summary || 'Completed',
          outputFilename: res.outputFilename,
          outputFiles: res.outputFiles.length > 1 ? res.outputFiles : undefined,
          outputSizeBytes: res.sizeBytes,
          completedAt: new Date().toISOString(),
        });
      } else if (job.type === 'trim' || job.type === 'gif') {
        const res = await executeFfmpegTrim({
          sourceFilename: String(p.sourceFilename),
          startSeconds: Number(p.startSeconds || 0),
          endSeconds: Number(p.endSeconds || 6),
          outputFormat:
            job.type === 'gif'
              ? 'gif'
              : ((p.outputFormat as 'mp4' | 'mp3' | 'webm' | 'gif') || 'mp4'),
          outputBaseName: typeof p.outputBaseName === 'string' ? p.outputBaseName : undefined,
          fps: typeof p.fps === 'number' ? p.fps : undefined,
          width: typeof p.width === 'number' ? p.width : undefined,
          signal: controller.signal,
          onProgress,
        });

        this.updateJob(job, {
          status: 'completed',
          progress: 100,
          stage: job.type === 'gif' ? 'GIF ready' : 'Trim completed',
          outputFilename: res.outputFilename,
          outputSizeBytes: res.sizeBytes,
          completedAt: new Date().toISOString(),
        });
      } else if (job.type === 'thumbnail') {
        onProgress(35, 'Extracting high-resolution frame...');
        const res = await executeExtractThumbnail({
          sourceFilename: String(p.sourceFilename),
          timestampSeconds: Number(p.timestampSeconds || 2),
          signal: controller.signal,
        });
        this.updateJob(job, {
          status: 'completed',
          progress: 100,
          stage: 'Thumbnail extracted',
          outputFilename: res.outputFilename,
          thumbnailFilename: res.outputFilename,
          outputSizeBytes: res.sizeBytes,
          completedAt: new Date().toISOString(),
        });
      } else if (job.type === 'split') {
        const sourceFilename = String(p.sourceFilename);
        const inputPath = resolveSafePath(MEDIA_DIR, sourceFilename);
        const totalDuration = await probeDurationSeconds(inputPath);
        const mode = p.mode === 'fixed' ? 'fixed' : 'chapters';
        const chapters: ChapterMark[] =
          mode === 'fixed'
            ? buildFixedChapters(totalDuration, Number(p.segmentLengthSeconds || 5), 'Lesson')
            : Array.isArray(p.chapters) && p.chapters.length > 0
              ? (p.chapters as Array<{ title: string; startSeconds: number; endSeconds: number }>).map(
                  (c, idx) => ({
                    id: `ch_${idx + 1}`,
                    title: c.title,
                    startSeconds: Math.min(c.startSeconds, Math.max(0, totalDuration - 1)),
                    endSeconds: Math.min(Math.max(c.endSeconds, c.startSeconds + 1), totalDuration),
                  })
                )
              : buildFixedChapters(totalDuration, Math.max(4, Math.floor(totalDuration / 3)), 'Lesson');

        const outputs: string[] = [];
        let totalSize = 0;

        let targetCourseId = typeof p.courseId === 'string' && p.courseId ? p.courseId : undefined;
        let targetModuleId: string | undefined;

        if (Boolean(p.lessonMode)) {
          const courses = listCourses();
          const existing = targetCourseId ? courses.find((c) => c.id === targetCourseId) : undefined;
          if (existing) {
            const mod = createModule(
              existing.id,
              `mod_${crypto.randomBytes(4).toString('hex')}`,
              String(p.moduleTitle || 'Split Lessons')
            );
            targetCourseId = existing.id;
            targetModuleId = mod.id;
          } else {
            const newCourse = createCourse({
              id: `course_${crypto.randomBytes(5).toString('hex')}`,
              title: String(p.courseTitle || `Lessons from ${sourceFilename}`),
              instructor: 'StudyStream Lesson Mode',
              description: `Auto-split into ${chapters.length} ordered lessons from ${sourceFilename}.`,
              thumbnailUrl: '/src/assets/images/course_thumb_ml_1798019906797.jpg',
              tags: ['Lesson Mode', 'Split Course'],
            });
            targetCourseId = newCourse.id;
            targetModuleId = newCourse.modules[0].id;
          }
        }

        for (let i = 0; i < chapters.length; i += 1) {
          const ch = chapters[i];
          const pct = Math.round((i / chapters.length) * 85) + 10;
          onProgress(pct, `Splitting lesson ${i + 1}/${chapters.length}: ${ch.title}`);

          const seg = await executeFfmpegTrim({
            sourceFilename,
            startSeconds: ch.startSeconds,
            endSeconds: Math.max(ch.startSeconds + 1, ch.endSeconds),
            outputFormat: 'mp4',
            outputBaseName: `${String(i + 1).padStart(2, '0')}_${ch.title}`,
            signal: controller.signal,
            onProgress: () => {},
          });

          outputs.push(seg.outputFilename);
          totalSize += seg.sizeBytes;

          if (targetCourseId && targetModuleId) {
            createLesson({
              id: `les_${crypto.randomBytes(5).toString('hex')}`,
              moduleId: targetModuleId,
              courseId: targetCourseId,
              title: `${String(i + 1).padStart(2, '0')}. ${ch.title}`,
              orderIndex: i,
              durationSeconds: Math.max(1, ch.endSeconds - ch.startSeconds),
              mediaFilename: seg.outputFilename,
              thumbnailUrl: '/src/assets/images/course_thumb_ml_1798019906797.jpg',
              notes: `Split segment (${ch.startSeconds}s – ${ch.endSeconds}s) from ${sourceFilename}.`,
              tags: ['Lesson Mode', `Part ${i + 1}`],
              completed: false,
              progressSeconds: 0,
              transcript: [
                {
                  id: `sp_${i}_1`,
                  startSeconds: 0,
                  endSeconds: Math.max(1, ch.endSeconds - ch.startSeconds),
                  text: `Lesson ${i + 1}: ${ch.title}. Generated via StudyStream Lesson Mode.`,
                },
              ],
            });
          }
        }

        if (targetCourseId) {
          this.broadcast('library_updated', { courseId: targetCourseId });
        }

        this.updateJob(job, {
          status: 'completed',
          progress: 100,
          stage: `Split into ${outputs.length} real MP4 lesson files${targetCourseId ? ' and saved to Course Library' : ''}`,
          outputFilename: outputs[0],
          outputFiles: outputs,
          outputSizeBytes: totalSize,
          payload: {
            ...job.payload,
            ...(targetCourseId ? { createdCourseId: targetCourseId } : {}),
            packKind: 'real-media',
          },
          completedAt: new Date().toISOString(),
        });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unexpected media processing error';
      if (controller.signal.aborted || msg.includes('cancelled')) {
        this.updateJob(job, {
          status: 'cancelled',
          stage: 'Cancelled by user',
        });
      } else {
        this.updateJob(job, {
          status: 'failed',
          stage: 'Failed',
          error: msg,
        });
      }
    } finally {
      this.controllers.delete(jobId);
      this.activeCount = Math.max(0, this.activeCount - 1);
      this.drain();
    }
  }
}

export const jobQueue = new MediaJobQueue();
