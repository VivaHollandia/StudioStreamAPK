import {
  ArrowDown,
  ArrowUp,
  BookOpen,
  CheckCircle2,
  Circle,
  ExternalLink,
  FileText,
  GripVertical,
  Plus,
  Save,
  Search,
  Trash2,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import { downloadFileSafely, type DownloadProgress } from '../lib/download';
import { computeCourseProgress, formatBytes, formatDuration } from '../lib/media-utils';
import type { Course, Lesson, MediaFileItem } from '../lib/types';
import { sanitizeDownloadFilename } from '../lib/validation';
import { MediaImage } from './MediaImage';

interface CourseLibraryViewProps {
  courses: Course[];
  files: MediaFileItem[];
  selectedCourseIdOverride?: string | null;
  onRefreshCourses: () => Promise<void>;
  onNotify: (msg: string, tone?: 'info' | 'error') => void;
}

export function CourseLibraryView({
  courses,
  files,
  selectedCourseIdOverride,
  onRefreshCourses,
  onNotify,
}: CourseLibraryViewProps) {
  const [selectedCourseId, setSelectedCourseId] = useState<string>(
    selectedCourseIdOverride || courses[0]?.id || ''
  );
  const [selectedLessonId, setSelectedLessonId] = useState<string>(
    courses[0]?.modules[0]?.lessons[0]?.id || ''
  );

  // Create course / module / lesson inline forms
  const [showNewCourse, setShowNewCourse] = useState(false);
  const [newCourseTitle, setNewCourseTitle] = useState('');
  const [newCourseInstructor, setNewCourseInstructor] = useState('');
  const [newCourseTags, setNewCourseTags] = useState('');
  const [confirmDeleteCourseId, setConfirmDeleteCourseId] = useState<string | null>(null);

  const [newModuleTitle, setNewModuleTitle] = useState('');
  const [addingLessonModId, setAddingLessonModId] = useState<string | null>(null);
  const [newLessonTitle, setNewLessonTitle] = useState('');
  const [newLessonFile, setNewLessonFile] = useState(
    files[0]?.filename || 'sample_distributed_systems.mp4'
  );

  // Read-or-Watch Player & Transcript state
  const mediaRef = useRef<HTMLVideoElement | HTMLAudioElement | null>(null);
  const [currentTime, setCurrentTime] = useState(0);
  const [transcriptQuery, setTranscriptQuery] = useState('');
  const [notesDraft, setNotesDraft] = useState('');
  const [tagsDraft, setTagsDraft] = useState('');
  const [savingNotes, setSavingNotes] = useState(false);
  const [generatingTranscript, setGeneratingTranscript] = useState(false);
  const [lessonDownloadProg, setLessonDownloadProg] = useState<DownloadProgress | null>(null);

  // Drag & Drop state
  const [dragLessonId, setDragLessonId] = useState<string | null>(null);

  // Honor external course selection (e.g. "Open Course in Library" after splitting a YouTube course)
  useEffect(() => {
    if (selectedCourseIdOverride) {
      const match = courses.find((c) => c.id === selectedCourseIdOverride);
      if (match) {
        setSelectedCourseId(match.id);
        const firstLesson = match.modules[0]?.lessons[0];
        if (firstLesson) setSelectedLessonId(firstLesson.id);
      }
    }
  }, [selectedCourseIdOverride, courses]);

  const activeCourse = courses.find((c) => c.id === selectedCourseId) || courses[0] || null;

  const allLessons: Lesson[] = activeCourse
    ? activeCourse.modules.flatMap((m) => m.lessons)
    : [];
  const activeLesson =
    allLessons.find((l) => l.id === selectedLessonId) || allLessons[0] || null;

  useEffect(() => {
    if (activeCourse && activeCourse.id !== selectedCourseId) {
      setSelectedCourseId(activeCourse.id);
    }
  }, [activeCourse, selectedCourseId]);

  useEffect(() => {
    if (activeLesson) {
      setNotesDraft(activeLesson.notes);
      setTagsDraft(activeLesson.tags.join(', '));
      setCurrentTime(0);
    }
  }, [activeLesson?.id]);

  async function handleCreateCourse(e: React.FormEvent) {
    e.preventDefault();
    if (newCourseTitle.trim().length < 2) return;
    try {
      const res = await api.createCourse({
        title: newCourseTitle.trim(),
        instructor: newCourseInstructor.trim() || 'Self-Paced Study',
        description: 'Custom course organized in StudyStream.',
        tags: newCourseTags
          .split(',')
          .map((t) => t.trim())
          .filter(Boolean),
      });
      await onRefreshCourses();
      setSelectedCourseId(res.course.id);
      setShowNewCourse(false);
      setNewCourseTitle('');
      setNewCourseInstructor('');
      setNewCourseTags('');
      onNotify(`Created course "${res.course.title}".`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to create course.', 'error');
    }
  }

  async function handleDeleteCourse(courseId: string) {
    try {
      await api.deleteCourse(courseId);
      setConfirmDeleteCourseId(null);
      await onRefreshCourses();
      onNotify('Course deleted.');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not delete course.', 'error');
    }
  }

  async function handleAddModule(e: React.FormEvent) {
    e.preventDefault();
    if (!activeCourse || newModuleTitle.trim().length < 2) return;
    try {
      await api.createModule(activeCourse.id, newModuleTitle.trim());
      setNewModuleTitle('');
      await onRefreshCourses();
      onNotify('Added new course module.');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not add module.', 'error');
    }
  }

  async function handleAddLesson(moduleId: string) {
    if (!activeCourse || !newLessonTitle.trim()) return;
    try {
      const res = await api.createLesson(moduleId, {
        courseId: activeCourse.id,
        title: newLessonTitle.trim(),
        mediaFilename: newLessonFile || undefined,
      });
      setAddingLessonModId(null);
      setNewLessonTitle('');
      await onRefreshCourses();
      setSelectedLessonId(res.lesson.id);
      onNotify(`Added lesson "${res.lesson.title}".`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not add lesson.', 'error');
    }
  }

  async function handleToggleComplete(lesson: Lesson) {
    try {
      await api.updateLesson(lesson.id, { completed: !lesson.completed });
      await onRefreshCourses();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not update lesson status.', 'error');
    }
  }

  async function handleSaveNotesAndTags() {
    if (!activeLesson) return;
    setSavingNotes(true);
    try {
      const parsedTags = tagsDraft
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean);
      await api.updateLesson(activeLesson.id, {
        notes: notesDraft,
        tags: parsedTags,
      });
      await onRefreshCourses();
      onNotify('Saved study notes and tags.');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to save notes.', 'error');
    } finally {
      setSavingNotes(false);
    }
  }

  async function handleGenerateTranscript(source: 'youtube' | 'whisper') {
    if (!activeLesson) return;
    setGeneratingTranscript(true);
    try {
      await api.generateTranscript(activeLesson.id, source, activeLesson.title);
      await onRefreshCourses();
      onNotify(
        source === 'whisper'
          ? 'Generated synced transcript via Whisper pipeline.'
          : 'Imported YouTube captions into Read-or-Watch pane.'
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Transcript request failed.', 'error');
    } finally {
      setGeneratingTranscript(false);
    }
  }

  async function handleReorderDrop(targetModuleId: string, targetLessonId?: string) {
    if (!activeCourse || !dragLessonId || dragLessonId === targetLessonId) {
      setDragLessonId(null);
      return;
    }

    const updatedModules = activeCourse.modules.map((m) => ({
      ...m,
      lessons: [...m.lessons],
    }));

    let moved: Lesson | undefined;
    for (const m of updatedModules) {
      const idx = m.lessons.findIndex((l) => l.id === dragLessonId);
      if (idx !== -1) {
        [moved] = m.lessons.splice(idx, 1);
        break;
      }
    }
    if (!moved) {
      setDragLessonId(null);
      return;
    }

    const destMod = updatedModules.find((m) => m.id === targetModuleId);
    if (!destMod) {
      setDragLessonId(null);
      return;
    }

    const targetIdx = targetLessonId
      ? destMod.lessons.findIndex((l) => l.id === targetLessonId)
      : destMod.lessons.length;

    destMod.lessons.splice(targetIdx >= 0 ? targetIdx : destMod.lessons.length, 0, {
      ...moved,
      moduleId: targetModuleId,
    });

    const updates = updatedModules.flatMap((m) =>
      m.lessons.map((l, idx) => ({
        lessonId: l.id,
        moduleId: m.id,
        orderIndex: idx,
      }))
    );

    setDragLessonId(null);
    try {
      await api.reorderLessons(activeCourse.id, updates);
      await onRefreshCourses();
      onNotify('Lesson order updated.');
    } catch {
      onNotify('Could not save lesson order.', 'error');
    }
  }

  async function handleMoveLessonKeyboard(moduleId: string, lessonId: string, delta: -1 | 1) {
    if (!activeCourse) return;
    const mod = activeCourse.modules.find((m) => m.id === moduleId);
    if (!mod) return;
    const idx = mod.lessons.findIndex((l) => l.id === lessonId);
    const nextIdx = idx + delta;
    if (idx === -1 || nextIdx < 0 || nextIdx >= mod.lessons.length) return;

    const copy = [...mod.lessons];
    const [item] = copy.splice(idx, 1);
    copy.splice(nextIdx, 0, item);

    const updates = copy.map((l, i) => ({
      lessonId: l.id,
      moduleId: mod.id,
      orderIndex: i,
    }));
    await api.reorderLessons(activeCourse.id, updates);
    await onRefreshCourses();
  }

  function seekTo(seconds: number) {
    if (mediaRef.current) {
      mediaRef.current.currentTime = seconds;
      void mediaRef.current.play().catch(() => {});
    }
  }

  const isAudioLesson = Boolean(
    activeLesson?.mediaFilename &&
      /\.(mp3|wav|flac|m4a|ogg|opus)$/i.test(activeLesson.mediaFilename)
  );

  const safeExternalUrl =
    activeLesson?.sourceUrl && /^https:\/\/(www\.)?youtube\.com\//i.test(activeLesson.sourceUrl)
      ? activeLesson.sourceUrl
      : null;

  const youtubeEmbed = (() => {
    if (!safeExternalUrl || !activeLesson) return null;
    try {
      const u = new URL(safeExternalUrl);
      const vid = u.searchParams.get('v');
      if (!vid || !/^[A-Za-z0-9_-]{6,20}$/.test(vid)) return null;
      const tRaw = (u.searchParams.get('t') || '0').replace(/s$/i, '');
      const start = Math.max(0, Number.parseInt(tRaw, 10) || 0);
      const end = start + Math.max(1, Math.round(activeLesson.durationSeconds));
      return {
        videoId: vid,
        start,
        end,
        embedUrl: `https://www.youtube-nocookie.com/embed/${encodeURIComponent(vid)}?start=${start}&end=${end}&rel=0`,
      };
    } catch {
      return null;
    }
  })();

  const filteredTranscript = (activeLesson?.transcript || []).filter((seg) =>
    transcriptQuery.trim()
      ? seg.text.toLowerCase().includes(transcriptQuery.trim().toLowerCase())
      : true
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-white">
            Course Library &amp; Read-or-Watch Studio
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            Organize modules and lessons with drag-and-drop ordering, track progress, and study
            alongside synced clickable transcripts.
          </p>
        </div>

        <button
          type="button"
          onClick={() => setShowNewCourse((v) => !v)}
          className="inline-flex items-center gap-1.5 px-4 py-2.5 text-sm font-semibold rounded-xl bg-blue-600 text-white hover:bg-blue-700 whitespace-nowrap shrink-0 cursor-pointer"
        >
          <Plus className="w-4 h-4" aria-hidden="true" />
          New Course
        </button>
      </div>

      {showNewCourse && (
        <form
          onSubmit={(e) => void handleCreateCourse(e)}
          className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 p-5 grid grid-cols-1 sm:grid-cols-4 gap-3 items-end"
        >
          <div>
            <label
              htmlFor="nc-title"
              className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1"
            >
              Course Title
            </label>
            <input
              id="nc-title"
              type="text"
              dir="auto"
              required
              value={newCourseTitle}
              onChange={(e) => setNewCourseTitle(e.target.value)}
              placeholder="e.g. Operating Systems 101"
              className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
            />
          </div>
          <div>
            <label
              htmlFor="nc-inst"
              className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1"
            >
              Instructor / Source
            </label>
            <input
              id="nc-inst"
              type="text"
              dir="auto"
              value={newCourseInstructor}
              onChange={(e) => setNewCourseInstructor(e.target.value)}
              placeholder="e.g. MIT OpenCourseWare"
              className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
            />
          </div>
          <div>
            <label
              htmlFor="nc-tags"
              className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1"
            >
              Tags (comma separated)
            </label>
            <input
              id="nc-tags"
              type="text"
              value={newCourseTags}
              onChange={(e) => setNewCourseTags(e.target.value)}
              placeholder="Systems, Kernel, C"
              className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
            />
          </div>
          <div className="flex gap-2">
            <button
              type="submit"
              className="flex-1 px-4 py-2 text-sm font-semibold rounded-lg bg-slate-900 dark:bg-white text-white dark:text-slate-900 cursor-pointer"
            >
              Create
            </button>
            <button
              type="button"
              onClick={() => setShowNewCourse(false)}
              className="px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 cursor-pointer"
            >
              Cancel
            </button>
          </div>
        </form>
      )}

      {/* Horizontal Course Picker Row */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        {courses.map((course) => {
          const stats = computeCourseProgress(course);
          const selected = activeCourse?.id === course.id;
          return (
            <button
              key={course.id}
              type="button"
              onClick={() => {
                setSelectedCourseId(course.id);
                const firstLesson = course.modules[0]?.lessons[0];
                if (firstLesson) setSelectedLessonId(firstLesson.id);
              }}
              className={`text-left rounded-2xl p-4 bg-white dark:bg-slate-900 border transition-colors flex items-center gap-4 cursor-pointer ${
                selected
                  ? 'border-blue-600 dark:border-blue-500 ring-1 ring-blue-600/20'
                  : 'border-slate-200/80 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700'
              }`}
            >
              <div className="w-20 aspect-video rounded-lg overflow-hidden shrink-0 bg-slate-100 dark:bg-slate-800">
                <MediaImage
                  src={course.thumbnailUrl}
                  alt={course.title}
                  className="w-full h-full object-cover"
                />
              </div>
              <div className="min-w-0 flex-1">
                <p
                  dir="auto"
                  className="text-sm font-semibold text-slate-900 dark:text-white truncate"
                >
                  {course.title}
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400 truncate mt-0.5 tabular-nums">
                  {course.instructor} · {stats.totalLessons} lessons ({stats.completedLessons} done)
                </p>
                <div className="mt-2 h-1.5 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                  <div
                    className="h-full bg-blue-600 dark:bg-blue-500 rounded-full"
                    style={{ width: `${stats.percent}%` }}
                  />
                </div>
              </div>
            </button>
          );
        })}
      </div>

      {activeCourse && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Left Column: Modules & Drag-and-Drop Lessons */}
          <div className="lg:col-span-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 p-5 space-y-4">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <h2
                  dir="auto"
                  className="font-display text-base font-bold text-slate-900 dark:text-white leading-snug"
                >
                  {activeCourse.title}
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
                  {allLessons.length} lessons ·{' '}
                  {activeCourse.tags.join(' · ') || 'Drag lessons or use arrows to reorder'}
                </p>
              </div>
              {confirmDeleteCourseId === activeCourse.id ? (
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => void handleDeleteCourse(activeCourse.id)}
                    className="px-2 py-1 text-[11px] font-semibold rounded-md bg-red-600 text-white cursor-pointer"
                  >
                    Confirm
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmDeleteCourseId(null)}
                    className="px-2 py-1 text-[11px] rounded-md border border-slate-300 dark:border-slate-700 cursor-pointer"
                  >
                    Cancel
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  aria-label={`Delete course ${activeCourse.title}`}
                  onClick={() => setConfirmDeleteCourseId(activeCourse.id)}
                  className="p-1.5 rounded-lg text-slate-400 hover:text-red-600 cursor-pointer shrink-0"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              )}
            </div>

            <div className="space-y-4 max-h-[600px] overflow-y-auto pr-1">
              {activeCourse.modules.map((mod) => (
                <div
                  key={mod.id}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={() => void handleReorderDrop(mod.id)}
                  className="space-y-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <h3
                      dir="auto"
                      className="text-xs font-semibold text-slate-700 dark:text-slate-300 truncate"
                    >
                      {mod.title}
                    </h3>
                    <button
                      type="button"
                      onClick={() =>
                        setAddingLessonModId(addingLessonModId === mod.id ? null : mod.id)
                      }
                      className="text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      + Lesson
                    </button>
                  </div>

                  {addingLessonModId === mod.id && (
                    <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-2">
                      <input
                        type="text"
                        dir="auto"
                        placeholder="Lesson title"
                        value={newLessonTitle}
                        onChange={(e) => setNewLessonTitle(e.target.value)}
                        className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                      />
                      <select
                        aria-label="Lesson media file"
                        value={newLessonFile}
                        onChange={(e) => setNewLessonFile(e.target.value)}
                        className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                      >
                        {files
                          .filter((f) => f.kind === 'video' || f.kind === 'audio')
                          .map((f) => (
                            <option key={f.filename} value={f.filename}>
                              {f.filename}
                            </option>
                          ))}
                      </select>
                      <button
                        type="button"
                        onClick={() => void handleAddLesson(mod.id)}
                        className="w-full py-1.5 text-xs font-semibold rounded-lg bg-blue-600 text-white cursor-pointer"
                      >
                        Save Lesson
                      </button>
                    </div>
                  )}

                  <div className="space-y-1.5" data-testid="course-lessons-list">
                    {mod.lessons.map((lesson, idx) => {
                      const isSelected = activeLesson?.id === lesson.id;
                      return (
                        <div
                          key={lesson.id}
                          draggable
                          onDragStart={() => setDragLessonId(lesson.id)}
                          onDragOver={(e) => e.preventDefault()}
                          onDrop={(e) => {
                            e.stopPropagation();
                            void handleReorderDrop(mod.id, lesson.id);
                          }}
                          className={`group p-2.5 rounded-xl border transition-colors flex items-center gap-2 ${
                            isSelected
                              ? 'bg-blue-50/70 dark:bg-blue-950/30 border-blue-500/40'
                              : 'border-slate-200/70 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800/50'
                          }`}
                        >
                          <GripVertical
                            className="w-3.5 h-3.5 text-slate-400 cursor-grab shrink-0"
                            aria-hidden="true"
                          />
                          <button
                            type="button"
                            aria-label={
                              lesson.completed
                                ? `Mark "${lesson.title}" incomplete`
                                : `Mark "${lesson.title}" complete`
                            }
                            onClick={() => void handleToggleComplete(lesson)}
                            className="shrink-0 text-slate-400 hover:text-emerald-600 cursor-pointer"
                          >
                            {lesson.completed ? (
                              <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                            ) : (
                              <Circle className="w-4 h-4" />
                            )}
                          </button>

                          <button
                            type="button"
                            onClick={() => setSelectedLessonId(lesson.id)}
                            className="flex-1 min-w-0 text-left cursor-pointer"
                          >
                            <p
                              dir="auto"
                              className="text-xs font-semibold text-slate-900 dark:text-white truncate"
                            >
                              {lesson.title}
                            </p>
                            <p className="text-[11px] font-mono text-slate-500 dark:text-slate-400 tabular-nums truncate">
                              {formatDuration(lesson.durationSeconds)}
                              {lesson.tags.length > 0 ? ` · ${lesson.tags.join(' · ')}` : ''}
                            </p>
                          </button>

                          <div className="flex items-center gap-0.5 opacity-60 group-hover:opacity-100 shrink-0">
                            <button
                              type="button"
                              aria-label={`Move "${lesson.title}" up`}
                              disabled={idx === 0}
                              onClick={() => void handleMoveLessonKeyboard(mod.id, lesson.id, -1)}
                              className="p-1 rounded hover:bg-slate-200 dark:hover:bg-slate-700 disabled:opacity-30 cursor-pointer"
                            >
                              <ArrowUp className="w-3 h-3" />
                            </button>
                            <button
                              type="button"
                              aria-label={`Move "${lesson.title}" down`}
                              disabled={idx === mod.lessons.length - 1}
                              onClick={() => void handleMoveLessonKeyboard(mod.id, lesson.id, 1)}
                              className="p-1 rounded hover:bg-slate-200 dark:hover:bg-slate-700 disabled:opacity-30 cursor-pointer"
                            >
                              <ArrowDown className="w-3 h-3" />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                    {mod.lessons.length === 0 && (
                      <p className="text-xs text-slate-400 py-2">
                        Empty module — drag a lesson here or click + Lesson.
                      </p>
                    )}
                  </div>
                </div>
              ))}
            </div>

            {/* Add Module Form */}
            <form
              onSubmit={(e) => void handleAddModule(e)}
              className="pt-4 border-t border-slate-100 dark:border-slate-800 flex gap-2"
            >
              <input
                type="text"
                dir="auto"
                aria-label="New module title"
                placeholder="Add module..."
                value={newModuleTitle}
                onChange={(e) => setNewModuleTitle(e.target.value)}
                className="flex-1 px-3 py-1.5 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
              />
              <button
                type="submit"
                className="px-3 py-1.5 text-xs font-semibold rounded-lg bg-slate-900 dark:bg-white text-white dark:text-slate-900 cursor-pointer"
              >
                Add
              </button>
            </form>
          </div>

          {/* Right Column: Read-or-Watch Player + Synced Transcript + Study Notes */}
          <div className="lg:col-span-8 space-y-6">
            {activeLesson ? (
              <>
                <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 overflow-hidden">
                  <div className="p-5 border-b border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <h2
                        dir="auto"
                        className="font-display text-lg font-bold text-slate-900 dark:text-white leading-snug"
                      >
                        {activeLesson.title}
                      </h2>
                      <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
                        Read or Watch View · Lesson Duration {formatDuration(activeLesson.durationSeconds)} ·{' '}
                        {activeLesson.completed ? 'Completed' : 'In Progress'}
                      </p>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => void handleToggleComplete(activeLesson)}
                        className="px-3.5 py-2 text-xs font-semibold rounded-lg border border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                      >
                        {activeLesson.completed ? 'Completed ✓' : 'Mark Complete'}
                      </button>
                      <button
                        type="button"
                        aria-label={`Delete lesson ${activeLesson.title}`}
                        onClick={async () => {
                          await api.deleteLesson(activeLesson.id);
                          await onRefreshCourses();
                          onNotify('Lesson removed.');
                        }}
                        className="p-2 rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/40 cursor-pointer"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>

                  {/* Read or Watch Split Grid */}
                  <div className="grid grid-cols-1 xl:grid-cols-12 divide-y xl:divide-y-0 xl:divide-x divide-slate-100 dark:divide-slate-800">
                    {/* Media Player */}
                    <div className="xl:col-span-7 p-5 space-y-4">
                      {activeLesson.mediaFilename ? (
                        isAudioLesson ? (
                          <div className="rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200/70 dark:border-slate-800 p-6 space-y-4">
                            <div className="aspect-video rounded-lg overflow-hidden bg-slate-200 dark:bg-slate-800">
                              <MediaImage
                                src={activeLesson.thumbnailUrl || activeCourse.thumbnailUrl}
                                alt={activeLesson.title}
                                className="w-full h-full object-cover"
                              />
                            </div>
                            <audio
                              ref={mediaRef as React.RefObject<HTMLAudioElement>}
                              controls
                              src={`/api/files/${encodeURIComponent(activeLesson.mediaFilename)}`}
                              onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
                              className="w-full"
                            />
                          </div>
                        ) : (
                          <div className="aspect-video rounded-xl overflow-hidden bg-slate-950">
                            <video
                              key={activeLesson.id}
                              ref={mediaRef as React.RefObject<HTMLVideoElement>}
                              controls
                              src={`/api/files/${encodeURIComponent(activeLesson.mediaFilename)}`}
                              onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
                              className="w-full h-full object-contain"
                            >
                              {activeLesson.subtitleFilename && (
                                <track
                                  kind="captions"
                                  src={`/api/files/${encodeURIComponent(activeLesson.subtitleFilename)}`}
                                  srcLang="en"
                                  label="English"
                                  default
                                />
                              )}
                            </video>
                          </div>
                        )
                      ) : youtubeEmbed ? (
                        <div className="aspect-video rounded-xl overflow-hidden bg-slate-950">
                          <iframe
                            key={activeLesson.id}
                            title={activeLesson.title}
                            src={youtubeEmbed.embedUrl}
                            referrerPolicy="strict-origin-when-cross-origin"
                            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
                            allowFullScreen
                            className="w-full h-full border-0"
                          />
                        </div>
                      ) : (
                        <div className="aspect-video rounded-xl bg-slate-100 dark:bg-slate-800 flex items-center justify-center text-sm text-slate-500">
                          No media file linked to this lesson yet.
                        </div>
                      )}

                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
                        <span className="font-mono tabular-nums">
                          {activeLesson.mediaFilename
                            ? `Playback: ${formatDuration(currentTime)}`
                            : youtubeEmbed
                              ? `YouTube Chapter: ${formatDuration(youtubeEmbed.start)} – ${formatDuration(youtubeEmbed.end)}`
                              : 'Ready'}
                        </span>
                        <div className="flex items-center gap-4">
                          {safeExternalUrl && (
                            <a
                              href={safeExternalUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 font-medium text-slate-700 dark:text-slate-300 hover:text-blue-600 dark:hover:text-blue-400"
                            >
                              Open timestamp on YouTube
                              <ExternalLink className="w-3 h-3" aria-hidden="true" />
                            </a>
                          )}
                          {activeLesson.mediaFilename && (
                            <button
                              type="button"
                              disabled={Boolean(lessonDownloadProg)}
                              onClick={() => {
                                if (lessonDownloadProg || !activeLesson.mediaFilename) return;
                                const fname = activeLesson.mediaFilename;
                                const extMatch = fname.match(/(\.[a-z0-9]+)$/i);
                                const ext = extMatch ? extMatch[1] : '.mp4';
                                const idxPad = String(activeLesson.orderIndex + 1).padStart(2, '0');
                                const cleanName = `${idxPad} - ${sanitizeDownloadFilename(activeLesson.title, `Lesson ${idxPad}`)}${ext}`;
                                void (async () => {
                                  try {
                                    const res = await downloadFileSafely(
                                      `/api/files/${encodeURIComponent(fname)}?download=1&name=${encodeURIComponent(cleanName)}`,
                                      cleanName,
                                      setLessonDownloadProg
                                    );
                                    onNotify(
                                      `Saved ${res.filename} (${formatBytes(res.sizeBytes)}).`
                                    );
                                  } catch (err) {
                                    onNotify(
                                      err instanceof Error ? err.message : 'Download failed.',
                                      'error'
                                    );
                                  } finally {
                                    setLessonDownloadProg(null);
                                  }
                                })();
                              }}
                              className="font-semibold text-blue-600 dark:text-blue-400 hover:underline cursor-pointer disabled:opacity-60"
                            >
                              {lessonDownloadProg
                                ? lessonDownloadProg.phase === 'downloading'
                                  ? `Downloading ${lessonDownloadProg.percent}%...`
                                  : 'Saving...'
                                : 'Download file'}
                            </button>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* Synced Transcript Pane */}
                    <div className="xl:col-span-5 p-5 flex flex-col max-h-[380px]">
                      <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                        <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-900 dark:text-white whitespace-nowrap shrink-0">
                          <FileText
                            className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400"
                            aria-hidden="true"
                          />
                          <span>Transcript</span>
                        </div>
                        <div className="flex items-center gap-2 text-[11px] whitespace-nowrap shrink-0">
                          <button
                            type="button"
                            disabled={generatingTranscript}
                            onClick={() => void handleGenerateTranscript('youtube')}
                            className="text-blue-600 dark:text-blue-400 hover:underline whitespace-nowrap shrink-0 cursor-pointer"
                          >
                            YT Captions
                          </button>
                          <span className="text-slate-300 dark:text-slate-700">/</span>
                          <button
                            type="button"
                            disabled={generatingTranscript}
                            onClick={() => void handleGenerateTranscript('whisper')}
                            className="text-blue-600 dark:text-blue-400 hover:underline whitespace-nowrap shrink-0 cursor-pointer"
                          >
                            Whisper
                          </button>
                        </div>
                      </div>

                      <div className="relative mb-3">
                        <Search
                          className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2"
                          aria-hidden="true"
                        />
                        <input
                          type="search"
                          aria-label="Filter transcript"
                          value={transcriptQuery}
                          onChange={(e) => setTranscriptQuery(e.target.value)}
                          placeholder="Search transcript..."
                          className="w-full pl-8 pr-3 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
                        />
                      </div>

                      <div className="flex-1 overflow-y-auto space-y-2 pr-1">
                        {filteredTranscript.map((seg) => {
                          const isCurrent =
                            currentTime >= seg.startSeconds && currentTime < seg.endSeconds;
                          return (
                            <button
                              key={seg.id}
                              type="button"
                              onClick={() => seekTo(seg.startSeconds)}
                              className={`w-full text-left p-2.5 rounded-xl transition-colors cursor-pointer ${
                                isCurrent
                                  ? 'bg-blue-50 dark:bg-blue-950/40 text-slate-900 dark:text-white'
                                  : 'hover:bg-slate-50 dark:hover:bg-slate-800/60 text-slate-600 dark:text-slate-300'
                              }`}
                            >
                              <span className="font-mono text-[11px] font-semibold text-blue-600 dark:text-blue-400 tabular-nums block mb-0.5">
                                {formatDuration(seg.startSeconds)}
                              </span>
                              <span dir="auto" className="text-xs leading-relaxed block">
                                {seg.text}
                              </span>
                            </button>
                          );
                        })}
                        {filteredTranscript.length === 0 && (
                          <p className="text-xs text-slate-400 py-4 text-center">
                            No transcript lines match your search.
                          </p>
                        )}
                      </div>
                    </div>
                  </div>
                </div>

                {/* Study Notes & Tags Editor */}
                <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 p-6 space-y-4">
                  <div className="flex items-center justify-between gap-3">
                    <h3 className="font-display text-base font-semibold text-slate-900 dark:text-white">
                      Lesson Notes &amp; Tags
                    </h3>
                    <button
                      type="button"
                      disabled={savingNotes}
                      onClick={() => void handleSaveNotesAndTags()}
                      className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg bg-slate-900 dark:bg-white text-white dark:text-slate-900 hover:opacity-90 cursor-pointer"
                    >
                      <Save className="w-3.5 h-3.5" aria-hidden="true" />
                      {savingNotes ? 'Saving...' : 'Save Notes'}
                    </button>
                  </div>

                  <div>
                    <label
                      htmlFor="lesson-tags-input"
                      className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1"
                    >
                      Tags (comma separated)
                    </label>
                    <input
                      id="lesson-tags-input"
                      type="text"
                      dir="auto"
                      value={tagsDraft}
                      onChange={(e) => setTagsDraft(e.target.value)}
                      placeholder="Consensus, Exam Review, Key Formula"
                      className="w-full px-3 py-2 text-xs rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="lesson-notes-area"
                      className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1"
                    >
                      Study Notes
                    </label>
                    <textarea
                      id="lesson-notes-area"
                      dir="auto"
                      rows={5}
                      value={notesDraft}
                      onChange={(e) => setNotesDraft(e.target.value)}
                      placeholder="Write takeaways, formulas, or timestamped questions..."
                      className="w-full p-3.5 text-sm rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white leading-relaxed"
                    />
                  </div>
                </div>
              </>
            ) : (
              <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 p-12 text-center space-y-3">
                <BookOpen className="w-8 h-8 text-slate-400 mx-auto" aria-hidden="true" />
                <p className="text-base font-semibold text-slate-900 dark:text-white">
                  Select or add a lesson to start studying
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Add a lesson to any module on the left, or split a YouTube course into lessons.
                </p>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
