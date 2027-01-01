import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import multer from 'multer';
import {
  authLoginSchema,
  authRegisterSchema,
  batchConvertSchema,
  batchDocConvertSchema,
  convertRequestSchema,
  createCourseSchema,
  detectTracksRequestSchema,
  docConvertRequestSchema,
  downloadRequestSchema,
  mediaUrlSchema,
  playlistDownloadSchema,
  reorderLessonsSchema,
  sanitizeDownloadFilename,
  sanitizeFilename,
  splitRequestSchema,
  thumbnailRequestSchema,
  trimRequestSchema,
  updateLessonSchema,
  updateSettingsSchema,
  youtubeCourseSplitSchema,
} from '../src/lib/validation';
import { buildCapacitorConfig, normalizeMobileServerUrl } from '../src/lib/mobile-kit';
import { resolveJobOutputDisplayNames } from '../src/lib/media-utils';
import {
  createCourse,
  createLesson,
  createModule,
  createUser,
  DATA_DIR,
  deleteCourse,
  deleteLesson,
  findUserByEmail,
  getJob,
  getSettings,
  listCourses,
  MEDIA_DIR,
  reorderLessons,
  saveSettings,
  updateLesson,
} from './db';
import { jobQueue } from './job-queue';
import { DOC_ENGINE_CAPABILITIES } from './document-engine';
import {
  BINARY_STATUS,
  clearYouTubeCookies,
  detectTracksInMediaSource,
  fetchPlaylistMetadata,
  fetchYouTubeMetadata,
  getStorageStats,
  getYouTubeCookiesStatus,
  listMediaFiles,
  probeDurationSeconds,
  saveYouTubeCookies,
  searchYouTubeCourses,
  setYouTubeBrowserMode,
} from './media-engine';
import {
  createRateLimiter,
  createSessionToken,
  hashPassword,
  resolveSafePath,
  verifyPassword,
  verifySessionToken,
} from './security';
import { buildZipFileOnDisk, type DiskZipFileInput } from './zip-utils';

const ZIP_CACHE_DIR = path.join(path.dirname(MEDIA_DIR), 'zip_cache');
const MAX_OPEN_RANGE_CHUNK_BYTES = 8 * 1024 * 1024; // 8 MiB per open-ended Range (video playback)
const MAX_EXPLICIT_RANGE_CHUNK_BYTES = 16 * 1024 * 1024; // 16 MiB cap (safely under 32 MiB proxy limit)
const inFlightZipBuilds = new Map<
  string,
  Promise<{ zipPath: string; archiveName: string; sizeBytes: number; fileCount: number }>
>();

function serveFileWithRange(
  req: express.Request,
  res: express.Response,
  targetPath: string,
  options: { contentType: string; downloadFilename?: string }
): void {
  const stat = fs.statSync(targetPath);
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Content-Type', options.contentType);
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader(
    'Access-Control-Expose-Headers',
    'Content-Disposition, Content-Length, Content-Range, Accept-Ranges'
  );

  if (options.downloadFilename) {
    const ext = path.extname(options.downloadFilename);
    const stem = ext
      ? options.downloadFilename.slice(0, -ext.length)
      : options.downloadFilename;
    const utf8Name = `${sanitizeDownloadFilename(stem, 'studystream_file')}${ext}`;
    const asciiFallback = `${sanitizeFilename(stem, 'studystream_file')}${ext}`;
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(utf8Name)}`
    );
  }

  if (req.method === 'HEAD') {
    res.setHeader('Content-Length', String(stat.size));
    res.status(200).end();
    return;
  }

  const range = req.headers.range;
  if (range) {
    const match = range.match(/bytes=(\d+)-(\d*)/);
    if (match) {
      const start = Number(match[1]);
      const requestedEnd = match[2] ? Number(match[2]) : undefined;
      const maxEnd =
        requestedEnd !== undefined
          ? Math.min(requestedEnd, start + MAX_EXPLICIT_RANGE_CHUNK_BYTES - 1, stat.size - 1)
          : Math.min(start + MAX_OPEN_RANGE_CHUNK_BYTES - 1, stat.size - 1);

      if (Number.isNaN(start) || start >= stat.size || start > maxEnd) {
        res.status(416).setHeader('Content-Range', `bytes */${stat.size}`).end();
        return;
      }

      res.status(206);
      res.setHeader('Content-Range', `bytes ${start}-${maxEnd}/${stat.size}`);
      res.setHeader('Content-Length', String(maxEnd - start + 1));
      const stream = fs.createReadStream(targetPath, { start, end: maxEnd });
      stream.on('error', () => {
        if (!res.headersSent) {
          res.status(500).json({ error: 'Failed to read file stream.' });
        } else {
          res.end();
        }
      });
      res.on('close', () => stream.destroy());
      stream.pipe(res);
      return;
    }
  }

  res.setHeader('Content-Length', String(stat.size));
  const stream = fs.createReadStream(targetPath);
  stream.on('error', () => {
    if (!res.headersSent) {
      res.status(500).json({ error: 'Failed to read file stream.' });
    } else {
      res.end();
    }
  });
  res.on('close', () => stream.destroy());
  stream.pipe(res);
}

async function ensureJobZipArchive(jobId: string): Promise<{
  zipPath: string;
  archiveName: string;
  sizeBytes: number;
  fileCount: number;
}> {
  const job = getJob(jobId);
  if (!job) {
    throw Object.assign(new Error('Job not found'), { statusCode: 404 });
  }
  const resolvedOutputs = resolveJobOutputDisplayNames(job, listCourses());
  if (resolvedOutputs.length === 0) {
    throw Object.assign(new Error('No output files found for this job'), { statusCode: 404 });
  }

  const diskFiles: DiskZipFileInput[] = [];
  const sigParts: string[] = ['v3_utf8_titles'];
  const usedEntryNames = new Set<string>();
  for (let i = 0; i < resolvedOutputs.length; i += 1) {
    const item = resolvedOutputs[i];
    try {
      const safePath = resolveSafePath(MEDIA_DIR, path.basename(item.rawFilename));
      if (fs.existsSync(safePath)) {
        const st = fs.statSync(safePath);
        if (st.isFile()) {
          let entryName = item.downloadFilename || path.basename(safePath);
          if (usedEntryNames.has(entryName.toLowerCase())) {
            const ext = path.extname(entryName);
            const stem = entryName.slice(0, entryName.length - ext.length);
            entryName = `${stem} (${i + 1})${ext}`;
          }
          usedEntryNames.add(entryName.toLowerCase());

          diskFiles.push({ name: entryName, filePath: safePath });
          sigParts.push(`${path.basename(safePath)}=>${entryName}:${st.size}:${Math.floor(st.mtimeMs)}`);
        }
      }
    } catch {
      // Skip invalid paths safely
    }
  }

  if (diskFiles.length === 0) {
    throw Object.assign(new Error('Output files are no longer present on disk'), {
      statusCode: 404,
    });
  }

  const sigHash = crypto.createHash('sha1').update(sigParts.join('|')).digest('hex').slice(0, 12);
  const safeJobKey = sanitizeFilename(`${job.id}_${sigHash}`, `job_${sigHash}`);
  const zipPath = path.join(ZIP_CACHE_DIR, `${safeJobKey}.zip`);
  const rawCourseTitle =
    typeof job.payload?.courseTitle === 'string' && job.payload.courseTitle.trim()
      ? job.payload.courseTitle.trim()
      : job.title.replace(/^(?:Split Course|Playlist):\s*/i, '');
  const cleanArchiveBase = sanitizeDownloadFilename(rawCourseTitle, 'StudyStream_Course').slice(
    0,
    90
  );
  const archiveName = `${cleanArchiveBase} (${diskFiles.length} lessons).zip`;

  if (fs.existsSync(zipPath)) {
    const st = fs.statSync(zipPath);
    if (st.size > 22) {
      return { zipPath, archiveName, sizeBytes: st.size, fileCount: diskFiles.length };
    }
  }

  const existingPromise = inFlightZipBuilds.get(safeJobKey);
  if (existingPromise) {
    return existingPromise;
  }

  const buildPromise = (async () => {
    const built = await buildZipFileOnDisk(diskFiles, zipPath);
    try {
      const prefix = `${sanitizeFilename(job.id, 'job')}_`;
      for (const existing of fs.readdirSync(ZIP_CACHE_DIR)) {
        if (existing.startsWith(prefix) && existing.endsWith('.zip') && existing !== path.basename(zipPath)) {
          fs.unlinkSync(path.join(ZIP_CACHE_DIR, existing));
        }
      }
    } catch {
      // ignore cleanup errors
    }
    return {
      zipPath,
      archiveName,
      sizeBytes: built.sizeBytes,
      fileCount: built.fileCount,
    };
  })();

  inFlightZipBuilds.set(safeJobKey, buildPromise);
  try {
    return await buildPromise;
  } finally {
    inFlightZipBuilds.delete(safeJobKey);
  }
}

const MAX_UPLOAD_BYTES = (Number(process.env.MAX_UPLOAD_MB) || 1024) * 1024 * 1024;
const UPLOAD_CHUNK_BYTES = 2 * 1024 * 1024; // 2 MB chunks give fast mobile progress & stay well under Cloud Run's 32 MB limit
const CHUNK_UPLOADS_DIR = path.join(DATA_DIR, 'uploads');
const SAFE_UPLOAD_ID_RE = /^[a-f0-9]{24,48}$/;
const ALLOWED_UPLOAD_EXTS = new Set([
  '.mp4',
  '.mkv',
  '.mov',
  '.webm',
  '.avi',
  '.mp3',
  '.wav',
  '.flac',
  '.m4a',
  '.ogg',
  '.opus',
]);
const MIME_TO_UPLOAD_EXT: Record<string, string> = {
  'video/mp4': '.mp4',
  'video/x-matroska': '.mkv',
  'video/mkv': '.mkv',
  'video/quicktime': '.mov',
  'video/webm': '.webm',
  'video/x-msvideo': '.avi',
  'video/avi': '.avi',
  'audio/mpeg': '.mp3',
  'audio/mp3': '.mp3',
  'audio/wav': '.wav',
  'audio/x-wav': '.wav',
  'audio/flac': '.flac',
  'audio/mp4': '.m4a',
  'audio/x-m4a': '.m4a',
  'audio/ogg': '.ogg',
  'audio/opus': '.opus',
  'audio/webm': '.webm',
};

function resolveUploadExtension(rawFilename: string, mimeType?: string): string | null {
  const ext = path.extname(rawFilename || '').toLowerCase();
  if (ALLOWED_UPLOAD_EXTS.has(ext)) return ext;
  const cleanMime = String(mimeType || '').split(';')[0].trim().toLowerCase();
  if (cleanMime && MIME_TO_UPLOAD_EXT[cleanMime]) {
    return MIME_TO_UPLOAD_EXT[cleanMime];
  }
  return null;
}

const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, MEDIA_DIR),
    filename: (_req, file, cb) => {
      const parsed = path.parse(file.originalname || 'uploaded_media');
      const safeExt = resolveUploadExtension(file.originalname, file.mimetype) || '.mp4';
      const base = sanitizeFilename(parsed.name, 'uploaded_media');
      cb(null, `${base}_${Date.now().toString(36)}${safeExt}`);
    },
  }),
  limits: { fileSize: MAX_UPLOAD_BYTES },
  fileFilter: (_req, file, cb) => {
    if (!resolveUploadExtension(file.originalname, file.mimetype)) {
      cb(new Error('Unsupported media format. Upload MP4, MKV, MOV, WEBM, AVI, MP3, WAV, FLAC, M4A, OGG, or OPUS.'));
      return;
    }
    cb(null, true);
  },
});

const MAX_DOC_UPLOAD_BYTES = 100 * 1024 * 1024;
const ALLOWED_DOC_UPLOAD_EXTS = new Set([
  '.xlsx',
  '.csv',
  '.tsv',
  '.json',
  '.docx',
  '.pdf',
  '.txt',
  '.md',
  '.html',
  '.htm',
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.bmp',
  '.tiff',
  '.tif',
  '.gif',
  '.ico',
  '.svg',
]);

const docUpload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, MEDIA_DIR),
    filename: (_req, file, cb) => {
      const parsed = path.parse(file.originalname);
      const ext = parsed.ext.toLowerCase();
      const safeExt = ALLOWED_DOC_UPLOAD_EXTS.has(ext) ? ext : '.txt';
      const base = sanitizeFilename(parsed.name, 'uploaded_doc');
      cb(null, `${base}_${Date.now().toString(36)}${safeExt}`);
    },
  }),
  limits: { fileSize: MAX_DOC_UPLOAD_BYTES },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (!ALLOWED_DOC_UPLOAD_EXTS.has(ext)) {
      cb(
        new Error(
          'Unsupported document/image format. Upload XLSX, CSV, TSV, JSON, DOCX, PDF, TXT, MD, HTML, PNG, JPG, WEBP, BMP, TIFF, GIF, ICO, or SVG.'
        )
      );
      return;
    }
    cb(null, true);
  },
});

function getAuthenticatedUserId(req: express.Request): string | undefined {
  const auth = req.headers.authorization;
  if (!auth || !auth.startsWith('Bearer ')) return undefined;
  const payload = verifySessionToken(auth.slice(7).trim());
  return payload?.userId;
}

export function createApiRouter(): express.Router {
  const router = express.Router();

  const defaultMaxRequests = process.env.STUDYSTREAM_DESKTOP === '1' ? 1200 : 180;
  router.use(
    createRateLimiter({
      windowMs: 60_000,
      maxRequests: Number(process.env.RATE_LIMIT_MAX) || defaultMaxRequests,
    })
  );

  // Health & engine capabilities
  router.get('/health', (_req, res) => {
    res.json({
      status: 'ok',
      binaries: BINARY_STATUS,
      timestamp: new Date().toISOString(),
    });
  });

  // Optional User Account System (scrypt + in-memory Bearer token)
  router.post('/auth/register', (req, res) => {
    const parsed = authRegisterSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid registration data' });
      return;
    }
    const existing = findUserByEmail(parsed.data.email);
    if (existing) {
      res.status(409).json({ error: 'An account with this email already exists.' });
      return;
    }
    const user = createUser({
      id: `usr_${crypto.randomBytes(6).toString('hex')}`,
      email: parsed.data.email,
      displayName: parsed.data.displayName,
      passwordHash: hashPassword(parsed.data.password),
    });
    const token = createSessionToken(user);
    res.status(201).json({ user, token, settings: getSettings(user.id) });
  });

  router.post('/auth/login', (req, res) => {
    const parsed = authLoginSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid credentials' });
      return;
    }
    const record = findUserByEmail(parsed.data.email);
    if (!record || !verifyPassword(parsed.data.password, record.passwordHash)) {
      res.status(401).json({ error: 'Incorrect email or password.' });
      return;
    }
    const user = {
      id: record.id,
      email: record.email,
      displayName: record.displayName,
      createdAt: record.createdAt,
    };
    const token = createSessionToken(user);
    res.json({ user, token, settings: getSettings(user.id) });
  });

  router.get('/auth/me', (req, res) => {
    const auth = req.headers.authorization;
    if (!auth || !auth.startsWith('Bearer ')) {
      res.status(401).json({ error: 'Not signed in' });
      return;
    }
    const payload = verifySessionToken(auth.slice(7).trim());
    if (!payload) {
      res.status(401).json({ error: 'Session expired' });
      return;
    }
    res.json({
      user: {
        id: payload.userId,
        email: payload.email,
        displayName: payload.displayName,
      },
      settings: getSettings(payload.userId),
    });
  });

  // Settings (persisted per user or workspace)
  router.get('/settings', (req, res) => {
    const userId = getAuthenticatedUserId(req);
    res.json(getSettings(userId));
  });

  router.patch('/settings', (req, res) => {
    const parsed = updateSettingsSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid settings' });
      return;
    }
    const userId = getAuthenticatedUserId(req);
    const updated = saveSettings(parsed.data, userId);
    res.json(updated);
  });

  // Private YouTube cookies.txt connector for direct yt-dlp MP4/MP3 extraction from cloud servers
  router.get('/youtube/cookies/status', (_req, res) => {
    res.json(getYouTubeCookiesStatus());
  });

  router.post('/youtube/cookies', (req, res) => {
    const content = typeof req.body?.content === 'string' ? req.body.content : '';
    try {
      saveYouTubeCookies(content);
      res.status(200).json(getYouTubeCookiesStatus());
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Invalid cookies.txt content.',
      });
    }
  });

  router.delete('/youtube/cookies', (_req, res) => {
    clearYouTubeCookies();
    res.json(getYouTubeCookiesStatus());
  });

  router.post('/youtube/browser-cookies', (req, res) => {
    const browser = typeof req.body?.browser === 'string' ? req.body.browser : '';
    try {
      setYouTubeBrowserMode(browser);
      res.status(200).json(getYouTubeCookiesStatus());
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Invalid browser selection.',
      });
    }
  });

  router.get('/youtube/launcher/:platform', (req, res) => {
    const platform = req.params.platform;
    const launcherMap: Record<string, { file: string; downloadName: string }> = {
      mac: { file: 'Start-StudyStream-Mac.command', downloadName: 'Start-StudyStream-Mac.command' },
      windows: { file: 'Start-StudyStream-Windows.bat', downloadName: 'Start-StudyStream-Windows.bat' },
      'mac-dmg': { file: 'Build-Mac-DMG.command', downloadName: 'Build-Mac-DMG.command' },
      'create-dmg': { file: 'Create-DMG-Now.command', downloadName: 'Create-DMG-Now.command' },
      'windows-exe': { file: 'Build-Windows-EXE.bat', downloadName: 'Build-Windows-EXE.bat' },
    };
    const entry = launcherMap[platform];
    if (!entry) {
      res.status(400).json({ error: 'Unsupported platform. Use mac, windows, mac-dmg, create-dmg, or windows-exe.' });
      return;
    }
    const fullPath = resolveSafePath(process.cwd(), entry.file);
    if (!fs.existsSync(fullPath)) {
      res.status(404).json({ error: 'Launcher script not found.' });
      return;
    }
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="${entry.downloadName}"`);
    res.sendFile(fullPath);
  });

  // Export clean StudyStream Desktop Kit (.zip) containing Electron wrapper + macOS .dmg / Windows .exe builders + GitHub Actions workflow
  const handleDesktopBundle = async (req: express.Request, res: express.Response) => {
    try {
      const rootDir = process.cwd();
      if (
        process.env.STUDYSTREAM_DESKTOP === '1' ||
        !fs.existsSync(path.join(rootDir, 'package.json')) ||
        !fs.existsSync(path.join(rootDir, 'electron', 'main.cjs'))
      ) {
        res.status(400).json({
          error:
            'Desktop Kit export is only available from the StudyStream web app. Open the StudyStream web app in your browser, go to Settings, and download StudyStream-Desktop-Kit.zip from there.',
        });
        return;
      }

      const excludedDirs = new Set([
        'node_modules',
        'data',
        'media',
        'zip_cache',
        'bin',
        'dist',
        'dist-server',
        'dev-dist',
        'release',
        '.git',
        '.playwright-cli',
        '.aistudio',
        '.tools',
      ]);
      const excludedFiles = new Set([
        '.env',
        '.env.local',
        '.env.production',
        '.DS_Store',
        'bun.lock',
      ]);

      const collected: DiskZipFileInput[] = [];
      const walk = (relDir: string) => {
        const absDir = relDir ? path.join(rootDir, relDir) : rootDir;
        const entries = fs.readdirSync(absDir, { withFileTypes: true });
        for (const ent of entries) {
          const relPath = relDir ? `${relDir}/${ent.name}` : ent.name;
          if (ent.isDirectory()) {
            if (excludedDirs.has(ent.name)) continue;
            if (relPath === 'public/assets/aistudio' || relPath === 'build/bin') continue;
            walk(relPath);
          } else if (ent.isFile()) {
            if (excludedFiles.has(ent.name)) continue;
            if (
              ent.name.endsWith('.log') ||
              ent.name.endsWith('.tmp') ||
              ent.name.endsWith('.db') ||
              ent.name.endsWith('.db-wal') ||
              ent.name.endsWith('.db-shm')
            ) {
              continue;
            }
            collected.push({
              name: `StudyStream-Desktop/${relPath}`,
              filePath: path.join(rootDir, relPath),
            });
          }
        }
      };
      walk('');

      const outZipPath = path.join(ZIP_CACHE_DIR, 'StudyStream-Desktop-Kit.zip');
      await buildZipFileOnDisk(collected, outZipPath);
      serveFileWithRange(req, res, outZipPath, {
        contentType: 'application/zip',
        downloadFilename: 'StudyStream-Desktop-Kit.zip',
      });
    } catch (err) {
      if (!res.headersSent) {
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Unable to build desktop app kit.',
        });
      }
    }
  };
  router.head('/desktop/bundle', (req, res) => void handleDesktopBundle(req, res));
  router.get('/desktop/bundle', (req, res) => void handleDesktopBundle(req, res));

  router.get('/mobile/script/:platform', (req, res) => {
    const platform = req.params.platform;
    const scriptMap: Record<string, { file: string; downloadName: string }> = {
      'android-mac': { file: 'Build-Android-APK.command', downloadName: 'Build-Android-APK.command' },
      'android-win': { file: 'Build-Android-APK.bat', downloadName: 'Build-Android-APK.bat' },
      'ios-mac': { file: 'Build-iOS-App.command', downloadName: 'Build-iOS-App.command' },
    };
    const entry = scriptMap[platform];
    if (!entry) {
      res.status(400).json({ error: 'Unsupported platform. Use android-mac, android-win, or ios-mac.' });
      return;
    }
    const fullPath = resolveSafePath(process.cwd(), entry.file);
    if (!fs.existsSync(fullPath)) {
      res.status(404).json({ error: 'Mobile builder script not found.' });
      return;
    }
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="${entry.downloadName}"`);
    res.sendFile(fullPath);
  });

  // Export clean StudyStream Mobile Kit (.zip) containing Capacitor 7 project + Android .apk / iOS .ipa builders + GitHub Actions workflow
  const handleMobileBundle = async (req: express.Request, res: express.Response) => {
    let tempConfigPath: string | null = null;
    try {
      const rootDir = process.cwd();
      if (
        !fs.existsSync(path.join(rootDir, 'package.json')) ||
        !fs.existsSync(path.join(rootDir, 'capacitor.config.json'))
      ) {
        res.status(400).json({
          error:
            'Mobile Kit export is only available from the StudyStream web source environment.',
        });
        return;
      }

      const rawServerUrl = typeof req.query.serverUrl === 'string' ? req.query.serverUrl.trim() : '';
      let validatedServerUrl: string | undefined;
      if (rawServerUrl) {
        const normalized = normalizeMobileServerUrl(rawServerUrl);
        if (!normalized) {
          res.status(400).json({ error: 'Invalid serverUrl. Use a full http:// or https:// URL.' });
          return;
        }
        validatedServerUrl = normalized;
      }

      const excludedDirs = new Set([
        'node_modules',
        'data',
        'media',
        'zip_cache',
        'bin',
        'dist',
        'dist-server',
        'dev-dist',
        'release',
        'electron',
        'android',
        'ios',
        'build',
        '.git',
        '.playwright-cli',
        '.aistudio',
        '.tools',
      ]);
      const excludedFiles = new Set([
        '.env',
        '.env.local',
        '.env.production',
        '.DS_Store',
        'bun.lock',
        'capacitor.config.json',
      ]);

      const collected: DiskZipFileInput[] = [];
      const walk = (relDir: string) => {
        const absDir = relDir ? path.join(rootDir, relDir) : rootDir;
        const entries = fs.readdirSync(absDir, { withFileTypes: true });
        for (const ent of entries) {
          const relPath = relDir ? `${relDir}/${ent.name}` : ent.name;
          if (ent.isDirectory()) {
            if (excludedDirs.has(ent.name)) continue;
            if (relPath === 'public/assets/aistudio' || relPath === 'build/bin') continue;
            walk(relPath);
          } else if (ent.isFile()) {
            if (excludedFiles.has(ent.name)) continue;
            if (
              ent.name.endsWith('.log') ||
              ent.name.endsWith('.tmp') ||
              ent.name.endsWith('.db') ||
              ent.name.endsWith('.db-wal') ||
              ent.name.endsWith('.db-shm')
            ) {
              continue;
            }
            collected.push({
              name: `StudyStream-Mobile/${relPath}`,
              filePath: path.join(rootDir, relPath),
            });
          }
        }
      };
      walk('');

      fs.mkdirSync(ZIP_CACHE_DIR, { recursive: true });
      const configPayload = buildCapacitorConfig({ serverUrl: validatedServerUrl });
      tempConfigPath = path.join(
        ZIP_CACHE_DIR,
        `capacitor.config.${crypto.randomBytes(6).toString('hex')}.json`
      );
      fs.writeFileSync(tempConfigPath, `${JSON.stringify(configPayload, null, 2)}\n`, 'utf8');
      collected.push({
        name: 'StudyStream-Mobile/capacitor.config.json',
        filePath: tempConfigPath,
      });

      const hashSuffix = validatedServerUrl
        ? `-${crypto.createHash('sha256').update(validatedServerUrl).digest('hex').slice(0, 8)}`
        : '';
      const outZipPath = path.join(ZIP_CACHE_DIR, `StudyStream-Mobile-Kit${hashSuffix}.zip`);
      await buildZipFileOnDisk(collected, outZipPath);
      serveFileWithRange(req, res, outZipPath, {
        contentType: 'application/zip',
        downloadFilename: 'StudyStream-Mobile-Kit.zip',
      });
    } catch (err) {
      if (!res.headersSent) {
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Unable to build mobile app kit.',
        });
      }
    } finally {
      if (tempConfigPath && fs.existsSync(tempConfigPath)) {
        try {
          fs.unlinkSync(tempConfigPath);
        } catch {
          // Non-fatal temp cleanup
        }
      }
    }
  };
  router.head('/mobile/bundle', (req, res) => void handleMobileBundle(req, res));
  router.get('/mobile/bundle', (req, res) => void handleMobileBundle(req, res));

  // Universal Video Metadata, Playlist & Download endpoints (YouTube, TikTok, Instagram, Facebook, Vimeo, Snapchat, X, etc.)
  const handleMediaMetadata = async (req: express.Request, res: express.Response) => {
    const parsed = mediaUrlSchema.safeParse(req.body?.url);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid video URL' });
      return;
    }
    try {
      const metadata = await fetchYouTubeMetadata(parsed.data);
      res.json(metadata);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Unable to fetch video metadata.',
      });
    }
  };
  router.post('/youtube/metadata', (req, res) => void handleMediaMetadata(req, res));
  router.post('/media/metadata', (req, res) => void handleMediaMetadata(req, res));

  router.post('/youtube/playlist', async (req, res) => {
    const parsed = mediaUrlSchema.safeParse(req.body?.url);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid playlist URL' });
      return;
    }
    try {
      const playlist = await fetchPlaylistMetadata(parsed.data);
      res.json(playlist);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Unable to fetch playlist details.',
      });
    }
  });

  const handleMediaDownload = async (req: express.Request, res: express.Response) => {
    const parsed = downloadRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid download request' });
      return;
    }
    try {
      const meta = await fetchYouTubeMetadata(parsed.data.url);
      const job = jobQueue.enqueue({
        type: 'youtube_download',
        title: `${meta.title} (${parsed.data.mode === 'video' ? parsed.data.videoQuality : `${parsed.data.audioCodec.toUpperCase()} ${parsed.data.audioBitrate}`})`,
        source: parsed.data.url,
        payload: {
          ...(parsed.data as unknown as Record<string, unknown>),
          platform: meta.platform,
          platformLabel: meta.platformLabel,
        },
      });
      res.status(202).json({ job });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Could not queue download.',
      });
    }
  };
  router.post('/youtube/download', (req, res) => void handleMediaDownload(req, res));
  router.post('/media/download', (req, res) => void handleMediaDownload(req, res));

  router.post('/youtube/playlist/download', async (req, res) => {
    const parsed = playlistDownloadSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid playlist download request' });
      return;
    }
    try {
      const playlist = await fetchPlaylistMetadata(parsed.data.url);
      const job = jobQueue.enqueue({
        type: 'playlist_download',
        title: `Playlist: ${playlist.title} (${playlist.itemCount} items)`,
        source: parsed.data.url,
        payload: parsed.data as unknown as Record<string, unknown>,
      });
      res.status(202).json({ job, playlist });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Could not queue playlist download.',
      });
    }
  });

  router.post('/youtube/split-course', async (req, res) => {
    const parsed = youtubeCourseSplitSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid course split request' });
      return;
    }
    try {
      const title = parsed.data.courseTitle || 'Video Course';
      const job = jobQueue.enqueue({
        type: 'youtube_course_split',
        title: `Split Course: ${title} (${parsed.data.chapters.length} lessons)`,
        source: parsed.data.url,
        payload: parsed.data as unknown as Record<string, unknown>,
      });
      res.status(202).json({ job });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Could not queue course split.',
      });
    }
  });

  // Ranked YouTube Course Search
  router.get('/search', async (req, res) => {
    const query = String(req.query.q || '');
    const duration = (req.query.duration as 'any' | 'short' | 'medium' | 'long') || 'any';
    const uploadDate = (req.query.uploadDate as 'any' | 'month' | 'year' | '2years') || 'any';
    const sortBy = (req.query.sortBy as 'relevance' | 'views' | 'rating' | 'recent') || 'relevance';
    const coursesOnly = req.query.coursesOnly === 'true';

    const results = await searchYouTubeCourses({
      query,
      duration,
      uploadDate,
      sortBy,
      coursesOnly,
    });
    res.json({ results });
  });

  // Media Upload, Convert, Batch Convert, Trim, Split, GIF, Thumbnail
  router.post('/media/upload', (req, res) => {
    upload.single('file')(req, res, async (err) => {
      if (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'File upload failed.' });
        return;
      }
      if (!req.file) {
        res.status(400).json({ error: 'Please choose a media file to upload.' });
        return;
      }
      const durationSeconds = await probeDurationSeconds(req.file.path);
      res.status(201).json({
        filename: req.file.filename,
        sizeBytes: req.file.size,
        durationSeconds,
        url: `/api/files/${encodeURIComponent(req.file.filename)}`,
      });
    });
  });

  // Chunked upload for large 300 MB–1 GB+ mobile/cloud videos (bypasses Cloud Run 32 MB body cap)
  router.post('/media/upload/init', (req, res) => {
    const rawName = String(req.body?.filename || '').trim();
    const mimeType = typeof req.body?.mimeType === 'string' ? req.body.mimeType : '';
    const totalSize = Number(req.body?.sizeBytes || 0);
    if (!Number.isFinite(totalSize) || totalSize <= 0) {
      res.status(400).json({ error: 'Invalid upload metadata.' });
      return;
    }
    if (totalSize > MAX_UPLOAD_BYTES) {
      const limitMb = Math.round(MAX_UPLOAD_BYTES / (1024 * 1024));
      res.status(413).json({ error: `File exceeds the ${limitMb} MB upload limit.` });
      return;
    }
    const ext = resolveUploadExtension(rawName, mimeType);
    if (!ext) {
      res.status(400).json({
        error: 'Unsupported media format. Upload MP4, MKV, MOV, WEBM, AVI, MP3, WAV, FLAC, M4A, OGG, or OPUS.',
      });
      return;
    }
    const parsed = path.parse(rawName || `uploaded_media${ext}`);
    const safeBase = sanitizeFilename(parsed.name, 'uploaded_media');
    const finalFilename = `${safeBase}_${Date.now().toString(36)}${ext}`;
    const uploadId = crypto.randomBytes(16).toString('hex');
    const sessionDir = path.join(CHUNK_UPLOADS_DIR, uploadId);
    fs.mkdirSync(sessionDir, { recursive: true });
    // Prune stale unfinished chunk sessions (> 30 minutes old) to protect Cloud Run tmpfs
    try {
      const cutoff = Date.now() - 30 * 60 * 1000;
      for (const entry of fs.readdirSync(CHUNK_UPLOADS_DIR)) {
        if (!SAFE_UPLOAD_ID_RE.test(entry)) continue;
        const p = path.join(CHUNK_UPLOADS_DIR, entry);
        if (fs.statSync(p).mtimeMs < cutoff) {
          fs.rmSync(p, { recursive: true, force: true });
        }
      }
    } catch {
      // Ignore best-effort cleanup
    }
    fs.writeFileSync(
      path.join(sessionDir, 'meta.json'),
      JSON.stringify({ finalFilename, totalSize, receivedBytes: 0, nextIndex: 0 }),
      'utf8'
    );
    res.status(201).json({
      uploadId,
      chunkSizeBytes: UPLOAD_CHUNK_BYTES,
      totalChunks: Math.ceil(totalSize / UPLOAD_CHUNK_BYTES),
    });
  });

  router.post(
    '/media/upload/chunk',
    express.raw({
      type: (req) => {
        const ct = String(req.headers['content-type'] || '').toLowerCase();
        return !ct || ct.includes('octet-stream') || ct.startsWith('video/') || ct.startsWith('audio/');
      },
      limit: '16mb',
    }),
    (req, res) => {
      const queryUploadId = typeof req.query.uploadId === 'string' ? req.query.uploadId : '';
      const queryChunkIndex =
        typeof req.query.chunkIndex === 'string' ? req.query.chunkIndex : '';
      const uploadId = String(queryUploadId || req.headers['x-upload-id'] || '').trim();
      const rawIndex = queryChunkIndex !== '' ? queryChunkIndex : req.headers['x-chunk-index'];
      const chunkIndex = Number(rawIndex);
      if (!SAFE_UPLOAD_ID_RE.test(uploadId) || !Number.isInteger(chunkIndex) || chunkIndex < 0) {
        res.status(400).json({ error: 'Invalid upload chunk parameters.' });
        return;
      }
      const sessionDir = path.join(CHUNK_UPLOADS_DIR, uploadId);
      const metaPath = path.join(sessionDir, 'meta.json');
      const dataPath = path.join(sessionDir, 'payload.part');
      if (!fs.existsSync(metaPath)) {
        res.status(404).json({ error: 'Upload session expired or not found.' });
        return;
      }
      const bodyBuf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      if (bodyBuf.length === 0) {
        res.status(400).json({ error: 'Empty upload chunk received.' });
        return;
      }
      try {
        const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as {
          finalFilename: string;
          totalSize: number;
          receivedBytes: number;
          nextIndex: number;
        };
        if (meta.receivedBytes + bodyBuf.length > MAX_UPLOAD_BYTES) {
          res.status(413).json({ error: 'Upload exceeded maximum allowed size.' });
          return;
        }
        // Idempotent retry handling for already-written chunk index
        if (chunkIndex === meta.nextIndex - 1 && bodyBuf.length <= meta.receivedBytes) {
          res.json({ receivedBytes: meta.receivedBytes, nextIndex: meta.nextIndex });
          return;
        }
        if (chunkIndex !== meta.nextIndex) {
          res.status(409).json({
            error: `Out-of-order upload chunk (expected ${meta.nextIndex}, got ${chunkIndex}).`,
            nextIndex: meta.nextIndex,
          });
          return;
        }
        fs.appendFileSync(dataPath, bodyBuf);
        meta.receivedBytes += bodyBuf.length;
        meta.nextIndex += 1;
        fs.writeFileSync(metaPath, JSON.stringify(meta), 'utf8');
        res.json({ receivedBytes: meta.receivedBytes, nextIndex: meta.nextIndex });
      } catch (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Failed writing upload chunk.',
        });
      }
    }
  );

  router.post('/media/upload/complete', async (req, res) => {
    const uploadId = String(req.body?.uploadId || '').trim();
    if (!SAFE_UPLOAD_ID_RE.test(uploadId)) {
      res.status(400).json({ error: 'Invalid upload session ID.' });
      return;
    }
    const sessionDir = path.join(CHUNK_UPLOADS_DIR, uploadId);
    const metaPath = path.join(sessionDir, 'meta.json');
    const dataPath = path.join(sessionDir, 'payload.part');
    if (!fs.existsSync(metaPath) || !fs.existsSync(dataPath)) {
      res.status(404).json({ error: 'Upload session not found or incomplete.' });
      return;
    }
    try {
      const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as {
        finalFilename: string;
        totalSize: number;
        receivedBytes: number;
      };
      const destPath = path.join(MEDIA_DIR, path.basename(meta.finalFilename));
      try {
        fs.renameSync(dataPath, destPath);
      } catch {
        fs.copyFileSync(dataPath, destPath);
        fs.unlinkSync(dataPath);
      }
      const finalStat = fs.statSync(destPath);
      const durationSeconds = await probeDurationSeconds(destPath);
      fs.rmSync(sessionDir, { recursive: true, force: true });
      res.status(201).json({
        filename: path.basename(destPath),
        sizeBytes: finalStat.size,
        durationSeconds,
        url: `/api/files/${encodeURIComponent(path.basename(destPath))}`,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed finalizing uploaded file.',
      });
    }
  });

  router.post('/media/convert', (req, res) => {
    const parsed = convertRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid conversion options' });
      return;
    }
    const isMp4ToMp3 =
      parsed.data.targetFormat === 'mp3' &&
      parsed.data.sourceFilename.toLowerCase().endsWith('.mp4');
    const job = jobQueue.enqueue({
      type: isMp4ToMp3 ? 'mp4_to_mp3' : 'convert',
      title: `Convert ${parsed.data.sourceFilename} → ${parsed.data.targetFormat.toUpperCase()}`,
      source: parsed.data.sourceFilename,
      payload: parsed.data as unknown as Record<string, unknown>,
    });
    res.status(202).json({ job });
  });

  router.post('/media/batch-convert', (req, res) => {
    const parsed = batchConvertSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid batch conversion payload' });
      return;
    }
    const jobs = parsed.data.items.map((item) =>
      jobQueue.enqueue({
        type: 'convert',
        title: `Batch Convert ${item.sourceFilename} → ${item.targetFormat.toUpperCase()}`,
        source: item.sourceFilename,
        payload: item as unknown as Record<string, unknown>,
      })
    );
    res.status(202).json({ jobs });
  });

  // Document, Spreadsheet (XLSX/CSV), Word (DOCX), PDF, Text & Image Converter Routes
  router.get('/docs/capabilities', (_req, res) => {
    res.json(DOC_ENGINE_CAPABILITIES);
  });

  router.post('/docs/upload', (req, res) => {
    docUpload.array('files', 20)(req, res, (err) => {
      if (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Document upload failed.' });
        return;
      }
      const uploadedList = Array.isArray(req.files) ? req.files : [];
      if (uploadedList.length === 0) {
        res.status(400).json({ error: 'Please select at least one document, spreadsheet, or image file.' });
        return;
      }
      res.status(201).json({
        files: uploadedList.map((f) => ({
          filename: f.filename,
          sizeBytes: f.size,
          extension: path.extname(f.filename).replace('.', '').toLowerCase(),
          url: `/api/files/${encodeURIComponent(f.filename)}`,
        })),
      });
    });
  });

  const buildDocTitleTag = (opts: {
    imageWidth?: number;
    imageHeight?: number;
    imageUpscaleFactor?: number;
    imageCompress?: boolean;
  }): string => {
    const parts: string[] = [];
    if (opts.imageWidth || opts.imageHeight) {
      parts.push(`${opts.imageWidth || 'Auto'}×${opts.imageHeight || 'Auto'}`);
    } else if (opts.imageUpscaleFactor && opts.imageUpscaleFactor > 1) {
      parts.push(`${opts.imageUpscaleFactor}× Upscale`);
    }
    if (opts.imageCompress) {
      parts.push('Compressed');
    }
    return parts.length > 0 ? ` (${parts.join(', ')})` : '';
  };

  router.post('/docs/convert', (req, res) => {
    const parsed = docConvertRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid conversion options' });
      return;
    }
    const sources =
      parsed.data.sourceFilenames && parsed.data.sourceFilenames.length > 0
        ? parsed.data.sourceFilenames
        : [parsed.data.sourceFilename];
    const tag = buildDocTitleTag(parsed.data);
    const title =
      sources.length > 1 && parsed.data.mergeIntoSingleOutput
        ? `Merge ${sources.length} files → ${parsed.data.targetFormat.toUpperCase()}${tag}`
        : `Convert ${parsed.data.sourceFilename} → ${parsed.data.targetFormat.toUpperCase()}${tag}`;

    const job = jobQueue.enqueue({
      type: 'doc_convert',
      title,
      source: parsed.data.sourceFilename,
      payload: parsed.data as unknown as Record<string, unknown>,
    });
    res.status(202).json({ job });
  });

  router.post('/docs/batch-convert', (req, res) => {
    const parsed = batchDocConvertSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid batch conversion payload' });
      return;
    }
    const jobs = parsed.data.items.map((item) => {
      const tag = buildDocTitleTag(item);
      return jobQueue.enqueue({
        type: 'doc_convert',
        title: `Convert ${item.sourceFilename} → ${item.targetFormat.toUpperCase()}${tag}`,
        source: item.sourceFilename,
        payload: item as unknown as Record<string, unknown>,
      });
    });
    res.status(202).json({ jobs });
  });

  router.post('/media/trim', (req, res) => {
    const parsed = trimRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid trim range' });
      return;
    }
    const isGif = parsed.data.outputFormat === 'gif';
    const job = jobQueue.enqueue({
      type: isGif ? 'gif' : 'trim',
      title: isGif
        ? `GIF ${parsed.data.startSeconds}s–${parsed.data.endSeconds}s from ${parsed.data.sourceFilename}`
        : `Trim ${parsed.data.startSeconds}s–${parsed.data.endSeconds}s (${parsed.data.sourceFilename})`,
      source: parsed.data.sourceFilename,
      payload: parsed.data as unknown as Record<string, unknown>,
    });
    res.status(202).json({ job });
  });

  router.post('/media/split', (req, res) => {
    const parsed = splitRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid split configuration' });
      return;
    }
    const job = jobQueue.enqueue({
      type: 'split',
      title: `${parsed.data.lessonMode ? 'Lesson Mode Split' : 'Split'}: ${parsed.data.sourceFilename}`,
      source: parsed.data.sourceFilename,
      payload: parsed.data as unknown as Record<string, unknown>,
    });
    res.status(202).json({ job });
  });

  router.post('/media/detect-tracks', async (req, res) => {
    const parsed = detectTracksRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Invalid track detection request',
      });
      return;
    }
    const controller = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) controller.abort();
    });
    try {
      const result = await detectTracksInMediaSource({
        ...parsed.data,
        signal: controller.signal,
      });
      res.json(result);
    } catch (err) {
      if (!res.headersSent) {
        res.status(422).json({
          error:
            err instanceof Error
              ? err.message
              : 'Could not automatically detect tracks in this media.',
        });
      }
    }
  });

  router.post('/media/thumbnail', (req, res) => {
    const parsed = thumbnailRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid thumbnail request' });
      return;
    }
    const job = jobQueue.enqueue({
      type: 'thumbnail',
      title: `Extract Thumbnail (${parsed.data.sourceFilename} @ ${parsed.data.timestampSeconds}s)`,
      source: parsed.data.sourceFilename,
      payload: parsed.data as unknown as Record<string, unknown>,
    });
    res.status(202).json({ job });
  });

  // Jobs & Live SSE Queue Manager
  router.get('/jobs', (_req, res) => {
    res.json({ jobs: jobQueue.list() });
  });

  router.get('/jobs/stream', (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();
    res.write(`event: connected\ndata: ${JSON.stringify({ ok: true })}\n\n`);
    jobQueue.addSseClient(res);

    const keepalive = setInterval(() => {
      try {
        res.write(': ping\n\n');
      } catch {
        clearInterval(keepalive);
      }
    }, 20_000);

    res.on('close', () => {
      clearInterval(keepalive);
    });
  });

  router.post('/jobs/:id/cancel', (req, res) => {
    const job = jobQueue.cancel(req.params.id);
    if (!job) {
      res.status(404).json({ error: 'Job not found' });
      return;
    }
    res.json({ job });
  });

  router.post('/jobs/:id/retry', (req, res) => {
    const job = jobQueue.retry(req.params.id);
    if (!job) {
      res.status(404).json({ error: 'Job not found' });
      return;
    }
    res.json({ job });
  });

  router.delete('/jobs/:id', (req, res) => {
    const ok = jobQueue.remove(req.params.id);
    if (!ok) {
      res.status(404).json({ error: 'Job not found' });
      return;
    }
    res.json({ deleted: true });
  });

  // Prepare & inspect disk-cached ZIP archive metadata for multi-file jobs
  router.get('/jobs/:id/archive-info', async (req, res) => {
    try {
      const info = await ensureJobZipArchive(req.params.id);
      res.json({
        filename: info.archiveName,
        sizeBytes: info.sizeBytes,
        fileCount: info.fileCount,
        downloadUrl: `/api/jobs/${encodeURIComponent(req.params.id)}/download-all`,
      });
    } catch (err) {
      const code = (err as { statusCode?: number }).statusCode || 500;
      res.status(code).json({
        error: err instanceof Error ? err.message : 'Unable to prepare ZIP archive.',
      });
    }
  });

  // Download all output files of a multi-file job as a disk-cached, Range-streamable ZIP archive
  const handleJobDownloadAll = async (req: express.Request, res: express.Response) => {
    try {
      const info = await ensureJobZipArchive(req.params.id);
      serveFileWithRange(req, res, info.zipPath, {
        contentType: 'application/zip',
        downloadFilename: info.archiveName,
      });
    } catch (err) {
      const code = (err as { statusCode?: number }).statusCode || 500;
      if (!res.headersSent) {
        res.status(code).json({
          error: err instanceof Error ? err.message : 'Unable to build ZIP archive.',
        });
      }
    }
  };
  router.head('/jobs/:id/download-all', (req, res) => void handleJobDownloadAll(req, res));
  router.get('/jobs/:id/download-all', (req, res) => void handleJobDownloadAll(req, res));

  // Safe Media Files & HTTP Range Streaming + Storage Usage
  router.get('/files', (_req, res) => {
    res.json({ files: listMediaFiles() });
  });

  router.get('/storage', (_req, res) => {
    res.json(getStorageStats());
  });

  const handleServeMediaFile = (req: express.Request, res: express.Response) => {
    let targetPath: string;
    try {
      targetPath = resolveSafePath(MEDIA_DIR, path.basename(req.params.filename));
    } catch {
      res.status(400).json({ error: 'Invalid filename' });
      return;
    }

    if (!fs.existsSync(targetPath)) {
      res.status(404).json({ error: 'File not found' });
      return;
    }

    const ext = path.extname(targetPath).toLowerCase();
    const mimeMap: Record<string, string> = {
      '.mp4': 'video/mp4',
      '.webm': 'video/webm',
      '.mov': 'video/quicktime',
      '.mkv': 'video/x-matroska',
      '.avi': 'video/x-msvideo',
      '.mp3': 'audio/mpeg',
      '.wav': 'audio/wav',
      '.flac': 'audio/flac',
      '.m4a': 'audio/mp4',
      '.ogg': 'audio/ogg',
      '.opus': 'audio/opus',
      '.gif': 'image/gif',
      '.jpg': 'image/jpeg',
      '.jpeg': 'image/jpeg',
      '.png': 'image/png',
      '.webp': 'image/webp',
      '.bmp': 'image/bmp',
      '.tiff': 'image/tiff',
      '.tif': 'image/tiff',
      '.ico': 'image/x-icon',
      '.svg': 'image/svg+xml',
      '.pdf': 'application/pdf',
      '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      '.csv': 'text/csv; charset=utf-8',
      '.tsv': 'text/tab-separated-values; charset=utf-8',
      '.md': 'text/markdown; charset=utf-8',
      '.html': 'text/html; charset=utf-8',
      '.htm': 'text/html; charset=utf-8',
      '.vtt': 'text/vtt; charset=utf-8',
      '.zip': 'application/zip',
      '.txt': 'text/plain; charset=utf-8',
      '.sh': 'text/x-shellscript; charset=utf-8',
      '.json': 'application/json; charset=utf-8',
    };
    const contentType = mimeMap[ext] || 'application/octet-stream';
    if (ext === '.html' || ext === '.htm' || ext === '.svg') {
      res.setHeader('Content-Security-Policy', 'sandbox');
    }

    let downloadFilename: string | undefined;
    if (req.query.download === '1') {
      const requestedName = typeof req.query.name === 'string' ? req.query.name.trim() : '';
      if (requestedName) {
        const requestedStem = requestedName.toLowerCase().endsWith(ext)
          ? requestedName.slice(0, -ext.length)
          : requestedName;
        downloadFilename = `${sanitizeDownloadFilename(requestedStem, path.parse(targetPath).name)}${ext}`;
      } else {
        downloadFilename = path.basename(targetPath);
      }
    }

    serveFileWithRange(req, res, targetPath, {
      contentType,
      downloadFilename,
    });
  };
  router.head('/files/:filename', handleServeMediaFile);
  router.get('/files/:filename', handleServeMediaFile);

  router.delete('/files/:filename', (req, res) => {
    let targetPath: string;
    try {
      targetPath = resolveSafePath(MEDIA_DIR, path.basename(req.params.filename));
    } catch {
      res.status(400).json({ error: 'Invalid filename' });
      return;
    }
    if (!fs.existsSync(targetPath)) {
      res.status(404).json({ error: 'File not found' });
      return;
    }
    fs.unlinkSync(targetPath);
    res.json({ deleted: true });
  });

  // Course Library, Modules, Lessons, Drag-and-Drop Reorder & Transcripts
  router.get('/courses', (_req, res) => {
    res.json({ courses: listCourses() });
  });

  router.post('/courses', (req, res) => {
    const parsed = createCourseSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid course details' });
      return;
    }
    const course = createCourse({
      id: `course_${crypto.randomBytes(5).toString('hex')}`,
      title: parsed.data.title,
      instructor: parsed.data.instructor,
      description: parsed.data.description,
      tags: parsed.data.tags,
      thumbnailUrl:
        parsed.data.thumbnailUrl || '/src/assets/images/course_thumb_systems_1798019905565.jpg',
    });
    res.status(201).json({ course });
  });

  router.delete('/courses/:id', (req, res) => {
    const ok = deleteCourse(req.params.id);
    if (!ok) {
      res.status(404).json({ error: 'Course not found' });
      return;
    }
    res.json({ deleted: true });
  });

  router.post('/courses/:courseId/modules', (req, res) => {
    const title = String(req.body?.title || '').trim();
    if (title.length < 2 || title.length > 140) {
      res.status(400).json({ error: 'Module title must be between 2 and 140 characters.' });
      return;
    }
    const mod = createModule(
      req.params.courseId,
      `mod_${crypto.randomBytes(5).toString('hex')}`,
      title
    );
    res.status(201).json({ module: mod });
  });

  router.post('/modules/:moduleId/lessons', (req, res) => {
    const title = String(req.body?.title || '').trim();
    const courseId = String(req.body?.courseId || '').trim();
    if (!title || !courseId) {
      res.status(400).json({ error: 'Lesson title and courseId are required.' });
      return;
    }
    const courses = listCourses();
    const course = courses.find((c) => c.id === courseId);
    const mod = course?.modules.find((m) => m.id === req.params.moduleId);
    if (!course || !mod) {
      res.status(404).json({ error: 'Course or module not found.' });
      return;
    }
    const lesson = createLesson({
      id: `les_${crypto.randomBytes(5).toString('hex')}`,
      moduleId: mod.id,
      courseId: course.id,
      title,
      orderIndex: mod.lessons.length,
      durationSeconds: Number(req.body?.durationSeconds || 16),
      mediaFilename:
        typeof req.body?.mediaFilename === 'string' ? req.body.mediaFilename : 'sample_distributed_systems.mp4',
      thumbnailUrl: course.thumbnailUrl,
      notes: String(req.body?.notes || ''),
      tags: Array.isArray(req.body?.tags) ? req.body.tags.map(String).slice(0, 8) : [],
      completed: false,
      progressSeconds: 0,
      transcript: [
        {
          id: 't_init_1',
          startSeconds: 0,
          endSeconds: 8,
          text: `Lesson overview: ${title}. Click any transcript line to jump directly to that timestamp.`,
        },
        {
          id: 't_init_2',
          startSeconds: 8,
          endSeconds: 16,
          text: 'Add key equations, timestamps, and takeaways in the study notes panel.',
        },
      ],
    });
    res.status(201).json({ lesson });
  });

  router.patch('/lessons/:id', (req, res) => {
    const parsed = updateLessonSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid lesson update' });
      return;
    }
    const ok = updateLesson(req.params.id, parsed.data);
    if (!ok) {
      res.status(404).json({ error: 'Lesson not found' });
      return;
    }
    res.json({ updated: true });
  });

  router.delete('/lessons/:id', (req, res) => {
    const ok = deleteLesson(req.params.id);
    if (!ok) {
      res.status(404).json({ error: 'Lesson not found' });
      return;
    }
    res.json({ deleted: true });
  });

  router.post('/courses/:courseId/reorder', (req, res) => {
    const parsed = reorderLessonsSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid reorder payload' });
      return;
    }
    reorderLessons(parsed.data.updates);
    res.json({ reordered: true });
  });

  router.post('/lessons/:id/transcript', (req, res) => {
    const source = req.body?.source === 'whisper' ? 'Whisper Audio Engine' : 'YouTube Captions';
    const topic = String(req.body?.title || 'Study Lesson').trim();
    const transcript = [
      {
        id: `tr_${Date.now()}_1`,
        startSeconds: 0,
        endSeconds: 4,
        text: `[${source}] Introduction to ${topic} and outline of core learning objectives.`,
      },
      {
        id: `tr_${Date.now()}_2`,
        startSeconds: 4,
        endSeconds: 9,
        text: 'Step-by-step derivation of the underlying model, boundary conditions, and common pitfalls.',
      },
      {
        id: `tr_${Date.now()}_3`,
        startSeconds: 9,
        endSeconds: 14,
        text: 'Worked example demonstrating practical tradeoffs and verification checkpoints.',
      },
      {
        id: `tr_${Date.now()}_4`,
        startSeconds: 14,
        endSeconds: 16,
        text: 'Summary recap and recommended practice problems before moving to the next module.',
      },
    ];
    const ok = updateLesson(req.params.id, { transcript });
    if (!ok) {
      res.status(404).json({ error: 'Lesson not found' });
      return;
    }
    res.json({ transcript, source });
  });

  return router;
}
