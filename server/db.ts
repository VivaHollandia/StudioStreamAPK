import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type {
  AuthUser,
  Course,
  CourseModule,
  Lesson,
  MediaJob,
  TranscriptSegment,
  UserSettings,
} from '../src/lib/types';

export const DATA_DIR = path.resolve(process.cwd(), process.env.DATA_DIR || 'data');
export const MEDIA_DIR = path.join(DATA_DIR, 'media');
export const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
const DB_PATH = path.join(DATA_DIR, 'studystream.db');

fs.mkdirSync(MEDIA_DIR, { recursive: true });
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

export const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    email TEXT UNIQUE NOT NULL,
    display_name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS settings (
    id TEXT PRIMARY KEY,
    user_id TEXT,
    data_json TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS courses (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    instructor TEXT NOT NULL,
    description TEXT NOT NULL,
    thumbnail_url TEXT NOT NULL,
    tags_json TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS modules (
    id TEXT PRIMARY KEY,
    course_id TEXT NOT NULL,
    title TEXT NOT NULL,
    order_index INTEGER NOT NULL,
    FOREIGN KEY (course_id) REFERENCES courses(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS lessons (
    id TEXT PRIMARY KEY,
    module_id TEXT NOT NULL,
    course_id TEXT NOT NULL,
    title TEXT NOT NULL,
    order_index INTEGER NOT NULL,
    duration_seconds INTEGER NOT NULL DEFAULT 0,
    media_filename TEXT,
    subtitle_filename TEXT,
    thumbnail_url TEXT,
    source_url TEXT,
    notes TEXT NOT NULL DEFAULT '',
    tags_json TEXT NOT NULL DEFAULT '[]',
    completed INTEGER NOT NULL DEFAULT 0,
    progress_seconds INTEGER NOT NULL DEFAULT 0,
    transcript_json TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL,
    FOREIGN KEY (module_id) REFERENCES modules(id) ON DELETE CASCADE,
    FOREIGN KEY (course_id) REFERENCES courses(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS jobs (
    id TEXT PRIMARY KEY,
    type TEXT NOT NULL,
    title TEXT NOT NULL,
    status TEXT NOT NULL,
    progress INTEGER NOT NULL DEFAULT 0,
    stage TEXT NOT NULL DEFAULT 'Queued',
    source TEXT NOT NULL,
    output_filename TEXT,
    output_files_json TEXT,
    output_size_bytes INTEGER,
    subtitle_filename TEXT,
    thumbnail_filename TEXT,
    payload_json TEXT NOT NULL,
    error TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    completed_at TEXT
  );
`);

export const DEFAULT_SETTINGS: UserSettings = {
  theme: 'light',
  defaultVideoQuality: '1080p',
  defaultAudioBitrate: '192k',
  defaultAudioCodec: 'mp3',
  musicNormalizeLoudness: true,
  embedSubtitles: false,
  extractThumbnails: true,
  complianceAcknowledged: false,
  onboardingDismissed: false,
};

export function getSettings(userId?: string): UserSettings {
  const key = userId ? `user:${userId}` : 'global';
  const row = db.prepare('SELECT data_json FROM settings WHERE id = ?').get(key) as
    | { data_json: string }
    | undefined;
  if (!row) {
    return { ...DEFAULT_SETTINGS };
  }
  try {
    return { ...DEFAULT_SETTINGS, ...JSON.parse(row.data_json) };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(patch: Partial<UserSettings>, userId?: string): UserSettings {
  const key = userId ? `user:${userId}` : 'global';
  const current = getSettings(userId);
  const next: UserSettings = {
    ...current,
    ...patch,
    complianceAcknowledgedAt:
      patch.complianceAcknowledged === true && !current.complianceAcknowledgedAt
        ? new Date().toISOString()
        : current.complianceAcknowledgedAt,
  };
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO settings (id, user_id, data_json, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET data_json = excluded.data_json, updated_at = excluded.updated_at`
  ).run(key, userId ?? null, JSON.stringify(next), now);
  return next;
}

export function listCourses(): Course[] {
  const courseRows = db
    .prepare('SELECT * FROM courses ORDER BY created_at DESC')
    .all() as Array<{
    id: string;
    title: string;
    instructor: string;
    description: string;
    thumbnail_url: string;
    tags_json: string;
    created_at: string;
  }>;

  const moduleRows = db
    .prepare('SELECT * FROM modules ORDER BY order_index ASC')
    .all() as Array<{
    id: string;
    course_id: string;
    title: string;
    order_index: number;
  }>;

  const lessonRows = db
    .prepare('SELECT * FROM lessons ORDER BY order_index ASC')
    .all() as Array<{
    id: string;
    module_id: string;
    course_id: string;
    title: string;
    order_index: number;
    duration_seconds: number;
    media_filename: string | null;
    subtitle_filename: string | null;
    thumbnail_url: string | null;
    source_url: string | null;
    notes: string;
    tags_json: string;
    completed: number;
    progress_seconds: number;
    transcript_json: string;
    created_at: string;
  }>;

  const lessonsByModule = new Map<string, Lesson[]>();
  for (const row of lessonRows) {
    const lesson: Lesson = {
      id: row.id,
      moduleId: row.module_id,
      courseId: row.course_id,
      title: row.title,
      orderIndex: row.order_index,
      durationSeconds: row.duration_seconds,
      mediaFilename: row.media_filename ?? undefined,
      subtitleFilename: row.subtitle_filename ?? undefined,
      thumbnailUrl: row.thumbnail_url ?? undefined,
      sourceUrl: row.source_url ?? undefined,
      notes: row.notes,
      tags: safeJsonParse<string[]>(row.tags_json, []),
      completed: row.completed === 1,
      progressSeconds: row.progress_seconds,
      transcript: safeJsonParse<TranscriptSegment[]>(row.transcript_json, []),
      createdAt: row.created_at,
    };
    const arr = lessonsByModule.get(row.module_id) || [];
    arr.push(lesson);
    lessonsByModule.set(row.module_id, arr);
  }

  const modulesByCourse = new Map<string, CourseModule[]>();
  for (const mod of moduleRows) {
    const item: CourseModule = {
      id: mod.id,
      courseId: mod.course_id,
      title: mod.title,
      orderIndex: mod.order_index,
      lessons: lessonsByModule.get(mod.id) || [],
    };
    const arr = modulesByCourse.get(mod.course_id) || [];
    arr.push(item);
    modulesByCourse.set(mod.course_id, arr);
  }

  return courseRows.map((c) => ({
    id: c.id,
    title: c.title,
    instructor: c.instructor,
    description: c.description,
    thumbnailUrl: c.thumbnail_url,
    tags: safeJsonParse<string[]>(c.tags_json, []),
    createdAt: c.created_at,
    modules: modulesByCourse.get(c.id) || [],
  }));
}

export function createCourse(input: {
  id: string;
  title: string;
  instructor: string;
  description: string;
  thumbnailUrl: string;
  tags: string[];
}): Course {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO courses (id, title, instructor, description, thumbnail_url, tags_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(
    input.id,
    input.title,
    input.instructor,
    input.description,
    input.thumbnailUrl,
    JSON.stringify(input.tags),
    now
  );

  const defaultModuleId = `mod_${input.id}_1`;
  db.prepare(
    `INSERT INTO modules (id, course_id, title, order_index) VALUES (?, ?, ?, ?)`
  ).run(defaultModuleId, input.id, 'Module 1: Core Lectures', 0);

  return {
    ...input,
    createdAt: now,
    modules: [
      {
        id: defaultModuleId,
        courseId: input.id,
        title: 'Module 1: Core Lectures',
        orderIndex: 0,
        lessons: [],
      },
    ],
  };
}

export function createModule(courseId: string, id: string, title: string): CourseModule {
  const maxRow = db
    .prepare('SELECT COALESCE(MAX(order_index), -1) as max_idx FROM modules WHERE course_id = ?')
    .get(courseId) as { max_idx: number };
  const orderIndex = (maxRow?.max_idx ?? -1) + 1;
  db.prepare('INSERT INTO modules (id, course_id, title, order_index) VALUES (?, ?, ?, ?)').run(
    id,
    courseId,
    title,
    orderIndex
  );
  return { id, courseId, title, orderIndex, lessons: [] };
}

export function createLesson(input: Omit<Lesson, 'createdAt'>): Lesson {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO lessons (
      id, module_id, course_id, title, order_index, duration_seconds,
      media_filename, subtitle_filename, thumbnail_url, source_url,
      notes, tags_json, completed, progress_seconds, transcript_json, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    input.id,
    input.moduleId,
    input.courseId,
    input.title,
    input.orderIndex,
    input.durationSeconds,
    input.mediaFilename ?? null,
    input.subtitleFilename ?? null,
    input.thumbnailUrl ?? null,
    input.sourceUrl ?? null,
    input.notes,
    JSON.stringify(input.tags),
    input.completed ? 1 : 0,
    input.progressSeconds,
    JSON.stringify(input.transcript),
    now
  );
  return { ...input, createdAt: now };
}

export function updateLesson(
  lessonId: string,
  patch: Partial<{
    title: string;
    notes: string;
    tags: string[];
    completed: boolean;
    progressSeconds: number;
    moduleId: string;
    orderIndex: number;
    mediaFilename: string;
    transcript: TranscriptSegment[];
  }>
): boolean {
  const existing = db.prepare('SELECT * FROM lessons WHERE id = ?').get(lessonId) as
    | Record<string, unknown>
    | undefined;
  if (!existing) return false;

  db.prepare(
    `UPDATE lessons SET
      title = ?,
      notes = ?,
      tags_json = ?,
      completed = ?,
      progress_seconds = ?,
      module_id = ?,
      order_index = ?,
      media_filename = ?,
      transcript_json = ?
     WHERE id = ?`
  ).run(
    patch.title ?? (existing.title as string),
    patch.notes ?? (existing.notes as string),
    patch.tags ? JSON.stringify(patch.tags) : (existing.tags_json as string),
    patch.completed !== undefined ? (patch.completed ? 1 : 0) : (existing.completed as number),
    patch.progressSeconds ?? (existing.progress_seconds as number),
    patch.moduleId ?? (existing.module_id as string),
    patch.orderIndex ?? (existing.order_index as number),
    patch.mediaFilename ?? (existing.media_filename as string | null),
    patch.transcript ? JSON.stringify(patch.transcript) : (existing.transcript_json as string),
    lessonId
  );
  return true;
}

export function reorderLessons(
  updates: Array<{ lessonId: string; moduleId: string; orderIndex: number }>
): void {
  const stmt = db.prepare('UPDATE lessons SET module_id = ?, order_index = ? WHERE id = ?');
  db.exec('BEGIN');
  try {
    for (const u of updates) {
      stmt.run(u.moduleId, u.orderIndex, u.lessonId);
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function deleteCourse(courseId: string): boolean {
  const res = db.prepare('DELETE FROM courses WHERE id = ?').run(courseId);
  return res.changes > 0;
}

export function deleteLesson(lessonId: string): boolean {
  const res = db.prepare('DELETE FROM lessons WHERE id = ?').run(lessonId);
  return res.changes > 0;
}

export function saveJob(job: MediaJob): void {
  db.prepare(
    `INSERT INTO jobs (
      id, type, title, status, progress, stage, source,
      output_filename, output_files_json, output_size_bytes,
      subtitle_filename, thumbnail_filename, payload_json, error,
      created_at, updated_at, completed_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      status = excluded.status,
      progress = excluded.progress,
      stage = excluded.stage,
      output_filename = excluded.output_filename,
      output_files_json = excluded.output_files_json,
      output_size_bytes = excluded.output_size_bytes,
      subtitle_filename = excluded.subtitle_filename,
      thumbnail_filename = excluded.thumbnail_filename,
      payload_json = excluded.payload_json,
      error = excluded.error,
      updated_at = excluded.updated_at,
      completed_at = excluded.completed_at`
  ).run(
    job.id,
    job.type,
    job.title,
    job.status,
    job.progress,
    job.stage,
    job.source,
    job.outputFilename ?? null,
    job.outputFiles ? JSON.stringify(job.outputFiles) : null,
    job.outputSizeBytes ?? null,
    job.subtitleFilename ?? null,
    job.thumbnailFilename ?? null,
    JSON.stringify(job.payload),
    job.error ?? null,
    job.createdAt,
    job.updatedAt,
    job.completedAt ?? null
  );
}

export function listJobs(): MediaJob[] {
  const rows = db
    .prepare('SELECT * FROM jobs ORDER BY created_at DESC LIMIT 120')
    .all() as Array<Record<string, unknown>>;
  return rows.map(rowToJob);
}

export function getJob(id: string): MediaJob | null {
  const row = db.prepare('SELECT * FROM jobs WHERE id = ?').get(id) as
    | Record<string, unknown>
    | undefined;
  return row ? rowToJob(row) : null;
}

export function deleteJob(id: string): boolean {
  const res = db.prepare('DELETE FROM jobs WHERE id = ?').run(id);
  return res.changes > 0;
}

function rowToJob(row: Record<string, unknown>): MediaJob {
  return {
    id: String(row.id),
    type: row.type as MediaJob['type'],
    title: String(row.title),
    status: row.status as MediaJob['status'],
    progress: Number(row.progress || 0),
    stage: String(row.stage || ''),
    source: String(row.source || ''),
    outputFilename: row.output_filename ? String(row.output_filename) : undefined,
    outputFiles: row.output_files_json
      ? safeJsonParse<string[]>(String(row.output_files_json), [])
      : undefined,
    outputSizeBytes:
      row.output_size_bytes !== null && row.output_size_bytes !== undefined
        ? Number(row.output_size_bytes)
        : undefined,
    subtitleFilename: row.subtitle_filename ? String(row.subtitle_filename) : undefined,
    thumbnailFilename: row.thumbnail_filename ? String(row.thumbnail_filename) : undefined,
    payload: safeJsonParse<Record<string, unknown>>(String(row.payload_json || '{}'), {}),
    error: row.error ? String(row.error) : undefined,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    completedAt: row.completed_at ? String(row.completed_at) : undefined,
  };
}

export function findUserByEmail(
  email: string
): (AuthUser & { passwordHash: string }) | null {
  const row = db
    .prepare('SELECT id, email, display_name, password_hash, created_at FROM users WHERE email = ?')
    .get(email.toLowerCase()) as
    | {
        id: string;
        email: string;
        display_name: string;
        password_hash: string;
        created_at: string;
      }
    | undefined;
  if (!row) return null;
  return {
    id: row.id,
    email: row.email,
    displayName: row.display_name,
    passwordHash: row.password_hash,
    createdAt: row.created_at,
  };
}

export function createUser(input: {
  id: string;
  email: string;
  displayName: string;
  passwordHash: string;
}): AuthUser {
  const now = new Date().toISOString();
  db.prepare(
    'INSERT INTO users (id, email, display_name, password_hash, created_at) VALUES (?, ?, ?, ?, ?)'
  ).run(input.id, input.email.toLowerCase(), input.displayName, input.passwordHash, now);
  return {
    id: input.id,
    email: input.email.toLowerCase(),
    displayName: input.displayName,
    createdAt: now,
  };
}

function safeJsonParse<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

/**
 * Seeds deterministic OpenCourseWare courses, modules, lessons, transcripts,
 * and initial job history on first boot so the studio is immediately rich and interactive.
 */
export function seedInitialData(): void {
  const countRow = db.prepare('SELECT COUNT(*) as c FROM courses').get() as { c: number };
  if (countRow.c > 0) return;

  const now = new Date().toISOString();

  // Course 1: Distributed Systems Engineering
  db.prepare(
    `INSERT INTO courses (id, title, instructor, description, thumbnail_url, tags_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(
    'course_dist_sys',
    'Distributed Systems Engineering',
    'MIT OpenCourseWare · 6.824',
    'Fault-tolerant replication, Raft consensus, MapReduce pipelines, and linearizable storage architecture.',
    '/src/assets/images/course_thumb_systems_1798019905565.jpg',
    JSON.stringify(['Distributed Systems', 'Consensus', 'Backend']),
    now
  );

  db.prepare('INSERT INTO modules (id, course_id, title, order_index) VALUES (?, ?, ?, ?)').run(
    'mod_dist_1',
    'course_dist_sys',
    'Module 1: Replication & Fault Tolerance',
    0
  );
  db.prepare('INSERT INTO modules (id, course_id, title, order_index) VALUES (?, ?, ?, ?)').run(
    'mod_dist_2',
    'course_dist_sys',
    'Module 2: Consensus Protocols',
    1
  );

  const distTranscript1: TranscriptSegment[] = [
    {
      id: 't1',
      startSeconds: 0,
      endSeconds: 4,
      text: 'Welcome to Lecture 1 on distributed storage systems and fault-tolerant coordination.',
    },
    {
      id: 't2',
      startSeconds: 4,
      endSeconds: 8,
      text: 'We begin by defining partial failure: why network partitions separate distributed nodes from single-machine assumptions.',
    },
    {
      id: 't3',
      startSeconds: 8,
      endSeconds: 12,
      text: 'Primary-backup replication guarantees durability only when state transitions are committed across a quorum before acknowledgement.',
    },
    {
      id: 't4',
      startSeconds: 12,
      endSeconds: 16,
      text: 'Next, we inspect log shipping latency and how deterministic state machines simplify recovery after crash-restart cycles.',
    },
  ];

  const distTranscript2: TranscriptSegment[] = [
    {
      id: 't2_1',
      startSeconds: 0,
      endSeconds: 5,
      text: 'In Raft, every node operates in one of three states: Leader, Follower, or Candidate.',
    },
    {
      id: 't2_2',
      startSeconds: 5,
      endSeconds: 10,
      text: 'Randomized election timeouts prevent split votes and ensure a single leader emerges for each monotonically increasing term.',
    },
    {
      id: 't2_3',
      startSeconds: 10,
      endSeconds: 16,
      text: 'Log matching guarantees that if two logs contain an entry with the same index and term, all preceding entries are identical.',
    },
  ];

  createLesson({
    id: 'les_dist_1',
    moduleId: 'mod_dist_1',
    courseId: 'course_dist_sys',
    title: '01. Partial Failure & Quorum Replication',
    orderIndex: 0,
    durationSeconds: 16,
    mediaFilename: 'sample_distributed_systems.mp4',
    subtitleFilename: 'sample_distributed_systems.vtt',
    thumbnailUrl: '/src/assets/images/course_thumb_systems_1798019905565.jpg',
    sourceUrl: 'https://www.youtube.com/watch?v=cQP8WApzIQQ',
    notes:
      'Key takeaway: distinguish fail-stop from network partition.\n- Quorum size: floor(N/2) + 1\n- Linearizability requires real-time ordering across read/write operations.',
    tags: ['Quorum', 'Lecture 01'],
    completed: true,
    progressSeconds: 16,
    transcript: distTranscript1,
  });

  createLesson({
    id: 'les_dist_2',
    moduleId: 'mod_dist_1',
    courseId: 'course_dist_sys',
    title: '02. Deterministic State Machine Recovery',
    orderIndex: 1,
    durationSeconds: 16,
    mediaFilename: 'sample_distributed_systems.mp4',
    thumbnailUrl: '/src/assets/images/course_thumb_systems_1798019905565.jpg',
    sourceUrl: 'https://www.youtube.com/watch?v=4r8Mz3MMivY',
    notes: 'Compare VM-level replication vs replicated state machines (RSM).',
    tags: ['RSM', 'Durability'],
    completed: false,
    progressSeconds: 6,
    transcript: distTranscript1,
  });

  createLesson({
    id: 'les_dist_3',
    moduleId: 'mod_dist_2',
    courseId: 'course_dist_sys',
    title: '03. Raft Leader Election & Log Safety',
    orderIndex: 0,
    durationSeconds: 16,
    mediaFilename: 'sample_raft_consensus.mp4',
    thumbnailUrl: '/src/assets/images/course_thumb_systems_1798019905565.jpg',
    sourceUrl: 'https://www.youtube.com/watch?v=64Zp3tzNbxU',
    notes: 'Review Figure 2 from the Raft paper: RequestVote and AppendEntries RPC invariants.',
    tags: ['Raft', 'Consensus'],
    completed: false,
    progressSeconds: 0,
    transcript: distTranscript2,
  });

  // Course 2: Linear Algebra & Neural Foundations
  db.prepare(
    `INSERT INTO courses (id, title, instructor, description, thumbnail_url, tags_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(
    'course_ml_math',
    'Linear Algebra & Deep Learning Foundations',
    'Stanford Online · CS229 / 3B1B',
    'Visual intuition for eigenvectors, singular value decomposition, matrix calculus, and attention layers.',
    '/src/assets/images/course_thumb_ml_1798019906797.jpg',
    JSON.stringify(['Machine Learning', 'Linear Algebra', 'Math']),
    now
  );

  db.prepare('INSERT INTO modules (id, course_id, title, order_index) VALUES (?, ?, ?, ?)').run(
    'mod_ml_1',
    'course_ml_math',
    'Module 1: Matrix Decompositions',
    0
  );

  createLesson({
    id: 'les_ml_1',
    moduleId: 'mod_ml_1',
    courseId: 'course_ml_math',
    title: '01. Geometric Intuition of Eigenvalues & SVD',
    orderIndex: 0,
    durationSeconds: 16,
    mediaFilename: 'sample_linear_algebra.mp4',
    thumbnailUrl: '/src/assets/images/course_thumb_ml_1798019906797.jpg',
    sourceUrl: 'https://www.youtube.com/watch?v=PFDu9oVAE-g',
    notes: 'SVD factors any matrix into rotation (V^T), axis scaling (Sigma), and final rotation (U).',
    tags: ['SVD', 'Geometry'],
    completed: true,
    progressSeconds: 16,
    transcript: [
      {
        id: 'ml_1',
        startSeconds: 0,
        endSeconds: 5,
        text: 'Every linear transformation can be visualized by watching where the basis vectors i-hat and j-hat land.',
      },
      {
        id: 'ml_2',
        startSeconds: 5,
        endSeconds: 11,
        text: 'Eigenvectors remain on their original span during transformation, scaled strictly by their corresponding eigenvalue.',
      },
      {
        id: 'ml_3',
        startSeconds: 11,
        endSeconds: 16,
        text: 'In dimensionality reduction, retaining the top singular values preserves the highest-variance subspace.',
      },
    ],
  });

  // Course 3: Acoustic Focus & Audio Study Notes
  db.prepare(
    `INSERT INTO courses (id, title, instructor, description, thumbnail_url, tags_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(
    'course_design_audio',
    'Systems Typography & Study Audio Archive',
    'Editorial Design Studio · Open Archive',
    'Grid ratios, optical spacing, and loudness-normalized audio study sessions ready for offline playback.',
    '/src/assets/images/course_thumb_design_1798019906450.jpg',
    JSON.stringify(['Design Systems', 'Audio Notes', 'Typography']),
    now
  );

  db.prepare('INSERT INTO modules (id, course_id, title, order_index) VALUES (?, ?, ?, ?)').run(
    'mod_des_1',
    'course_design_audio',
    'Module 1: Audio Lectures & Focus Tracks',
    0
  );

  createLesson({
    id: 'les_des_1',
    moduleId: 'mod_des_1',
    courseId: 'course_design_audio',
    title: '01. Typographic Hierarchy & Study Audio (320 kbps)',
    orderIndex: 0,
    durationSeconds: 12,
    mediaFilename: 'sample_study_focus.mp3',
    thumbnailUrl: '/src/assets/images/course_thumb_design_1798019906450.jpg',
    notes: 'Normalized to -16 LUFS using FFmpeg loudnorm filter with embedded ID3 tags.',
    tags: ['Audio', 'MP3 320k'],
    completed: false,
    progressSeconds: 0,
    transcript: [
      {
        id: 'des_1',
        startSeconds: 0,
        endSeconds: 6,
        text: 'Clear typographic hierarchy establishes reading order before a learner reads the first paragraph.',
      },
      {
        id: 'des_2',
        startSeconds: 6,
        endSeconds: 12,
        text: 'Pairing tabular numerals with restrained neutral surfaces eliminates visual fatigue during multi-hour study sessions.',
      },
    ],
  });
}
