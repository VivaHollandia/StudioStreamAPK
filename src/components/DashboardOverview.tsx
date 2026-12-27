import {
  AlertCircle,
  ArrowRight,
  BookOpen,
  CheckCircle2,
  Download,
  FileAudio,
  FileSpreadsheet,
  HardDrive,
  ListChecks,
  RotateCcw,
  Scissors,
  X,
} from 'lucide-react';
import { useI18n } from '../lib/i18n';
import type { Course, MediaJob, StorageStats, UserSettings } from '../lib/types';
import {
  computeCourseProgress,
  formatBytes,
  getJobDisplayProgress,
  getPlaylistMissingCount,
} from '../lib/media-utils';
import { MediaImage } from './MediaImage';

interface DashboardOverviewProps {
  courses: Course[];
  jobs: MediaJob[];
  storage: StorageStats | null;
  settings: UserSettings;
  onNavigate: (tab: string) => void;
  onDismissOnboarding: () => void;
}

export function DashboardOverview({
  courses,
  jobs,
  storage,
  settings,
  onNavigate,
  onDismissOnboarding,
}: DashboardOverviewProps) {
  const { t } = useI18n();
  const totalLessons = courses.reduce(
    (sum, c) => sum + c.modules.reduce((mSum, m) => mSum + m.lessons.length, 0),
    0
  );
  const completedLessons = courses.reduce(
    (sum, c) =>
      sum +
      c.modules.reduce(
        (mSum, m) => mSum + m.lessons.filter((l) => l.completed).length,
        0
      ),
    0
  );
  const activeJobs = jobs.filter((j) => j.status === 'running' || j.status === 'queued').length;
  const storagePct = storage
    ? Math.min(100, Math.max(1, Math.round((storage.totalBytes / storage.quotaBytes) * 100)))
    : 0;

  return (
    <div className="space-y-8">
      {/* Header row */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-white">
            {t.overviewTitle}
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            {t.overviewSubtitle}
          </p>
        </div>
        <button
          type="button"
          onClick={() => onNavigate('download')}
          className="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-semibold rounded-xl bg-blue-600 text-white hover:bg-blue-700 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          <Download className="w-4 h-4" aria-hidden="true" />
          {t.newDownload}
        </button>
      </div>

      {/* Onboarding hint for first-time users */}
      {!settings.onboardingDismissed && (
        <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 p-6">
          <div className="flex items-start justify-between gap-4">
            <div>
              <h2 className="font-display text-base font-semibold text-slate-900 dark:text-white">
                {t.quickStartGuide}
              </h2>
              <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
                Try the four core StudyStream pipelines in under two minutes. Press{' '}
                <kbd className="px-1.5 py-0.5 text-xs font-mono rounded border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800">
                  ?
                </kbd>{' '}
                anytime for keyboard shortcuts.
              </p>
            </div>
            <button
              type="button"
              onClick={onDismissOnboarding}
              aria-label="Dismiss quick start guide"
              className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="mt-5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {[
              {
                title: '1. Review Rights Notice',
                desc: 'Confirm personal-use & permissive license terms in Settings or Downloader.',
                tab: 'settings',
              },
              {
                title: '2. Capture or Import',
                desc: 'Fetch YouTube metadata, pick resolution, or pull an entire playlist.',
                tab: 'download',
              },
              {
                title: '3. Convert & Split',
                desc: 'Convert MP4 to MP3 or turn description timestamps into numbered lessons.',
                tab: 'trim',
              },
              {
                title: '4. Read or Watch',
                desc: 'Study with synced clickable transcripts, notes, and drag-and-drop modules.',
                tab: 'courses',
              },
            ].map((step) => (
              <button
                key={step.title}
                type="button"
                onClick={() => onNavigate(step.tab)}
                className="text-left p-4 rounded-xl border border-slate-200/70 dark:border-slate-800 hover:border-blue-500/50 hover:bg-slate-50 dark:hover:bg-slate-800/60 transition-colors cursor-pointer"
              >
                <p className="text-sm font-semibold text-slate-900 dark:text-white">{step.title}</p>
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                  {step.desc}
                </p>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* 4-column Tabular Metric Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
        <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 p-5">
          <div className="flex items-center justify-between text-slate-500 dark:text-slate-400 text-xs font-medium">
            <span>Courses in Library</span>
            <BookOpen className="w-4 h-4" aria-hidden="true" />
          </div>
          <p className="mt-3 font-display text-2xl font-bold text-slate-900 dark:text-white tabular-nums">
            {courses.length}
          </p>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
            {completedLessons} of {totalLessons} lessons completed
          </p>
        </div>

        <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 p-5">
          <div className="flex items-center justify-between text-slate-500 dark:text-slate-400 text-xs font-medium">
            <span>Processing Queue</span>
            <ListChecks className="w-4 h-4" aria-hidden="true" />
          </div>
          <p className="mt-3 font-display text-2xl font-bold text-slate-900 dark:text-white tabular-nums">
            {activeJobs} Active
          </p>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
            {jobs.length} total recorded jobs
          </p>
        </div>

        <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 p-5">
          <div className="flex items-center justify-between text-slate-500 dark:text-slate-400 text-xs font-medium">
            <span>Local Media Storage</span>
            <HardDrive className="w-4 h-4" aria-hidden="true" />
          </div>
          <p className="mt-3 font-display text-2xl font-bold text-slate-900 dark:text-white tabular-nums">
            {storage ? formatBytes(storage.totalBytes) : '—'}
          </p>
          <div className="mt-2 h-1.5 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
            <div
              className="h-full bg-blue-600 dark:bg-blue-500 rounded-full"
              style={{ width: `${storagePct}%` }}
            />
          </div>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
            {storage ? `${storage.fileCount} files · ${formatBytes(storage.quotaBytes)} cap` : 'Calculating...'}
          </p>
        </div>

        <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 p-5">
          <div className="flex items-center justify-between text-slate-500 dark:text-slate-400 text-xs font-medium">
            <span>FFmpeg Pipeline</span>
            <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
          </div>
          <p className="mt-3 font-display text-2xl font-bold text-slate-900 dark:text-white">
            {storage?.binaries.ffmpeg ? 'Ready' : 'Checking'}
          </p>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            {storage?.binaries.ytDlp ? 'FFmpeg + yt-dlp native' : 'FFmpeg native · Studio metadata'}
          </p>
        </div>
      </div>

      {/* Quick Tools Row */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {[
          {
            label: 'YouTube & Playlist',
            sub: 'Video, audio & Music Mode',
            icon: Download,
            tab: 'download',
          },
          {
            label: 'Audio & Video Converter',
            sub: 'MP4 → MP3 & 12 formats',
            icon: FileAudio,
            tab: 'convert',
          },
          {
            label: 'Docs, Excel & Images',
            sub: 'XLSX, Word, PDF, Text & IMG',
            icon: FileSpreadsheet,
            tab: 'docs',
          },
          {
            label: 'Trim & Lesson Split',
            sub: 'Chapters, GIFs & frames',
            icon: Scissors,
            tab: 'trim',
          },
        ].map((tool) => {
          const Icon = tool.icon;
          return (
            <button
              key={tool.tab}
              type="button"
              onClick={() => onNavigate(tool.tab)}
              className="flex items-center justify-between gap-3 p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 hover:border-blue-500/60 transition-colors text-left cursor-pointer"
            >
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-9 h-9 rounded-lg bg-slate-100 dark:bg-slate-800 flex items-center justify-center text-blue-600 dark:text-blue-400 shrink-0">
                  <Icon className="w-4 h-4" aria-hidden="true" />
                </div>
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                    {tool.label}
                  </p>
                  <p className="text-xs text-slate-500 dark:text-slate-400 truncate">{tool.sub}</p>
                </div>
              </div>
              <ArrowRight className="w-4 h-4 text-slate-400 shrink-0" aria-hidden="true" />
            </button>
          );
        })}
      </div>

      {/* Active Courses & Recent Activity Split */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-7 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 p-6">
          <div className="flex items-center justify-between mb-5">
            <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-white">
              Continue Studying
            </h2>
            <button
              type="button"
              onClick={() => onNavigate('courses')}
              className="text-xs font-semibold text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
            >
              View All Courses
            </button>
          </div>
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {courses.slice(0, 4).map((course) => {
              const stats = computeCourseProgress(course);
              return (
                <button
                  key={course.id}
                  type="button"
                  onClick={() => onNavigate('courses')}
                  className="w-full py-3.5 first:pt-0 last:pb-0 flex items-center gap-4 text-left group cursor-pointer"
                >
                  <div className="w-24 aspect-video rounded-lg overflow-hidden shrink-0 bg-slate-100 dark:bg-slate-800">
                    <MediaImage
                      src={course.thumbnailUrl}
                      alt={course.title}
                      className="w-full h-full object-cover"
                    />
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-semibold text-slate-900 dark:text-white truncate group-hover:text-blue-600 dark:group-hover:text-blue-400 transition-colors">
                      {course.title}
                    </p>
                    <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400 truncate">
                      {course.instructor} · {stats.completedLessons}/{stats.totalLessons} lessons
                    </p>
                    <div className="mt-2 flex items-center gap-3">
                      <div className="flex-1 h-1.5 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                        <div
                          className="h-full bg-blue-600 dark:bg-blue-500 rounded-full"
                          style={{ width: `${stats.percent}%` }}
                        />
                      </div>
                      <span className="text-xs font-mono text-slate-500 dark:text-slate-400 tabular-nums">
                        {stats.percent}%
                      </span>
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        <div className="lg:col-span-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 p-6">
          <div className="flex items-center justify-between mb-5">
            <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-white">
              Recent Queue Activity
            </h2>
            <button
              type="button"
              onClick={() => onNavigate('queue')}
              className="text-xs font-semibold text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
            >
              Open Queue
            </button>
          </div>
          {jobs.length === 0 ? (
            <div className="py-10 text-center">
              <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
                No recent jobs yet
              </p>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                Downloads, FFmpeg conversions, and chapter splits will stream progress here.
              </p>
              <button
                type="button"
                onClick={() => onNavigate('convert')}
                className="mt-4 px-4 py-2 text-xs font-semibold rounded-lg bg-slate-900 dark:bg-white text-white dark:text-slate-900 cursor-pointer"
              >
                Try MP4 to MP3 Converter
              </button>
            </div>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {jobs.slice(0, 5).map((job) => {
                const missingCount = getPlaylistMissingCount(job);
                const displayProgress = getJobDisplayProgress(job);
                return (
                  <div key={job.id} className="py-3 first:pt-0 last:pb-0">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 min-w-0">
                        {missingCount > 0 && (
                          <AlertCircle
                            className="w-3.5 h-3.5 text-amber-500 dark:text-amber-400 shrink-0"
                            aria-hidden="true"
                          />
                        )}
                        <p className="text-sm font-medium text-slate-900 dark:text-white truncate">
                          {job.title}
                        </p>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        {missingCount > 0 && (
                          <button
                            type="button"
                            onClick={() => onNavigate('queue')}
                            className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-semibold rounded-md bg-amber-600 text-white hover:bg-amber-700 cursor-pointer"
                          >
                            <RotateCcw className="w-3 h-3" aria-hidden="true" />
                            Resume ({missingCount})
                          </button>
                        )}
                        <span className="text-xs font-mono text-slate-500 dark:text-slate-400 tabular-nums">
                          {displayProgress}%
                        </span>
                      </div>
                    </div>
                    <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                      {missingCount > 0 && job.status === 'completed' ? 'partial' : job.status} · {job.stage}
                    </p>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
