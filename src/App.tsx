import { AnimatePresence, motion } from 'framer-motion';
import {
  BookOpen,
  Download,
  FileAudio,
  FileSpreadsheet,
  Keyboard,
  LayoutDashboard,
  ListChecks,
  Menu,
  Moon,
  Scissors,
  Search,
  Settings,
  Sun,
  User,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { ConverterView } from './components/ConverterView';
import { CourseLibraryView } from './components/CourseLibraryView';
import { CourseSearchView } from './components/CourseSearchView';
import { DashboardOverview } from './components/DashboardOverview';
import { DocsImagesConverterView } from './components/DocsImagesConverterView';
import { DownloaderView } from './components/DownloaderView';
import { LandingPage } from './components/LandingPage';
import { OnPhoneDownloadModal } from './components/OnPhoneDownloadModal';
import { QueueHistoryView } from './components/QueueHistoryView';
import { SettingsAccountView } from './components/SettingsAccountView';
import { TrimSplitView } from './components/TrimSplitView';
import { api, resolveApiUrl } from './lib/api';
import { useI18n } from './lib/i18n';
import { formatBytes } from './lib/media-utils';
import {
  consumePendingSharedUrl,
  isNativeAndroidDownloaderAvailable,
  subscribeSharedUrl,
} from './lib/native-android-downloader';
import type {
  AuthUser,
  ChapterMark,
  Course,
  MediaFileItem,
  MediaJob,
  StorageStats,
  UserSettings,
  YouTubeMetadata,
} from './lib/types';

type TabId =
  | 'overview'
  | 'download'
  | 'convert'
  | 'docs'
  | 'trim'
  | 'courses'
  | 'search'
  | 'queue'
  | 'settings';

const NAV_ITEMS: Array<{ id: TabId; label: string; icon: typeof LayoutDashboard; keyHint: string }> = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard, keyHint: '1' },
  { id: 'download', label: 'Downloader', icon: Download, keyHint: '2' },
  { id: 'convert', label: 'Converter', icon: FileAudio, keyHint: '3' },
  { id: 'docs', label: 'Docs & Images', icon: FileSpreadsheet, keyHint: '4' },
  { id: 'trim', label: 'Trim & Split', icon: Scissors, keyHint: '5' },
  { id: 'courses', label: 'Course Library', icon: BookOpen, keyHint: '6' },
  { id: 'search', label: 'Course Search', icon: Search, keyHint: '7' },
  { id: 'queue', label: 'Queue & History', icon: ListChecks, keyHint: '8' },
  { id: 'settings', label: 'Settings', icon: Settings, keyHint: '9' },
];

const DEFAULT_SETTINGS: UserSettings = {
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

export default function App() {
  const { t } = useI18n();
  const [view, setView] = useState<'landing' | 'studio'>(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get('autostart') === '1' ? 'studio' : 'landing';
  });
  const [activeTab, setActiveTab] = useState<TabId>('overview');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);

  const [settings, setSettings] = useState<UserSettings>(DEFAULT_SETTINGS);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [focusAccountToken, setFocusAccountToken] = useState(0);
  const [courses, setCourses] = useState<Course[]>([]);
  const [jobs, setJobs] = useState<MediaJob[]>([]);
  const [files, setFiles] = useState<MediaFileItem[]>([]);
  const [storage, setStorage] = useState<StorageStats | null>(null);
  const [prefillDownloadUrl, setPrefillDownloadUrl] = useState<string | undefined>(undefined);
  const [prefillCourseSplit, setPrefillCourseSplit] = useState<{
    metadata: YouTubeMetadata;
    chapters: ChapterMark[];
  } | null>(null);
  const [selectedCourseId, setSelectedCourseId] = useState<string | null>(null);
  const [onPhoneModalOpen, setOnPhoneModalOpen] = useState(false);
  const [onPhoneModalUrl, setOnPhoneModalUrl] = useState<string | undefined>(undefined);
  const [nativeAndroidReady, setNativeAndroidReady] = useState(() =>
    isNativeAndroidDownloaderAvailable()
  );

  const [toast, setToast] = useState<{ id: number; message: string; tone: 'info' | 'error' } | null>(
    null
  );

  const notify = useCallback((message: string, tone: 'info' | 'error' = 'info') => {
    const id = Date.now();
    setToast({ id, message, tone });
    setTimeout(() => {
      setToast((curr) => (curr?.id === id ? null : curr));
    }, 4000);
  }, []);

  const refreshCourses = useCallback(async () => {
    const res = await api.getCourses();
    setCourses(res.courses);
  }, []);

  const upsertJob = useCallback((job: MediaJob) => {
    setJobs((prev) => {
      const idx = prev.findIndex((j) => j.id === job.id);
      if (idx === -1) return [job, ...prev];
      const next = [...prev];
      next[idx] = job;
      return next;
    });
  }, []);

  const refreshJobs = useCallback(async () => {
    const res = await api.getJobs();
    setJobs(res.jobs);
  }, []);

  const refreshFilesAndStorage = useCallback(async () => {
    const [filesRes, storageRes] = await Promise.all([api.getFiles(), api.getStorage()]);
    setFiles(filesRes.files);
    setStorage(storageRes);
  }, []);

  // Initial data load
  useEffect(() => {
    Promise.all([
      api.getSettings().then(setSettings),
      refreshCourses(),
      refreshJobs(),
      refreshFilesAndStorage(),
    ]).catch(() => {
      // Non-fatal initial load guard
    });
  }, [refreshCourses, refreshJobs, refreshFilesAndStorage]);

  // Android APK: detect native on-phone downloader plugin & handle YouTube Share menu intents
  useEffect(() => {
    const available = isNativeAndroidDownloaderAvailable();
    setNativeAndroidReady(available);
    if (!available) return;

    const openWithSharedUrl = (sharedUrl: string) => {
      setView('studio');
      setActiveTab('download');
      setPrefillDownloadUrl(sharedUrl);
      setOnPhoneModalUrl(sharedUrl);
      setOnPhoneModalOpen(true);
    };

    void consumePendingSharedUrl().then((pending) => {
      if (pending) openWithSharedUrl(pending);
    });

    return subscribeSharedUrl(openWithSharedUrl);
  }, []);

  // Apply Tailwind v4 `.dark` class cleanly on <html>
  useEffect(() => {
    const root = document.documentElement;
    if (settings.theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
  }, [settings.theme]);

  // Live SSE job progress & library sync
  useEffect(() => {
    const es = new EventSource(resolveApiUrl('/api/jobs/stream'));
    es.addEventListener('job_update', (evt) => {
      try {
        const updated = JSON.parse((evt as MessageEvent).data) as MediaJob;
        upsertJob(updated);
        if (updated.status === 'completed') {
          void refreshFilesAndStorage();
        }
      } catch {
        // Ignore malformed SSE chunks
      }
    });

    es.addEventListener('library_updated', () => {
      void refreshCourses();
      void refreshFilesAndStorage();
    });

    es.addEventListener('job_deleted', (evt) => {
      try {
        const { id } = JSON.parse((evt as MessageEvent).data) as { id: string };
        setJobs((prev) => prev.filter((j) => j.id !== id));
      } catch {
        // Ignore
      }
    });

    return () => {
      es.close();
    };
  }, [refreshCourses, refreshFilesAndStorage, upsertJob]);

  // Lightweight fallback poll only while jobs are actively running/queued (guards against dropped SSE in Electron/Chromium)
  const hasActiveJobs = jobs.some((j) => j.status === 'running' || j.status === 'queued');
  useEffect(() => {
    if (!hasActiveJobs) return;
    const id = setInterval(() => {
      void refreshJobs().catch(() => {});
    }, 3000);
    return () => clearInterval(id);
  }, [hasActiveJobs, refreshJobs]);

  const handleUpdateSettings = useCallback(async (patch: Partial<UserSettings>) => {
    setSettings((prev) => ({ ...prev, ...patch }));
    try {
      const saved = await api.updateSettings(patch);
      setSettings(saved);
    } catch {
      // Local state still updated
    }
  }, []);

  const handleDeleteJob = useCallback(
    async (jobId: string) => {
      try {
        await api.deleteJob(jobId);
        setJobs((prev) => prev.filter((j) => j.id !== jobId));
        notify('Removed item from download list.');
      } catch (err) {
        notify(err instanceof Error ? err.message : 'Failed to delete item.', 'error');
      }
    },
    [notify]
  );

  // Global keyboard shortcuts when not typing in an input
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;

      if (e.key === '?') {
        e.preventDefault();
        setShortcutsOpen((v) => !v);
        return;
      }
      if (e.key === 'Escape') {
        setShortcutsOpen(false);
        setMobileMenuOpen(false);
        return;
      }
      if (view !== 'studio') return;

      if (e.key === 't' || e.key === 'T') {
        void handleUpdateSettings({ theme: settings.theme === 'dark' ? 'light' : 'dark' });
        return;
      }
      const match = NAV_ITEMS.find((item) => item.keyHint === e.key);
      if (match) {
        setActiveTab(match.id);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [view, settings.theme, handleUpdateSettings]);

  const activeJobsCount = jobs.filter(
    (j) => j.status === 'running' || j.status === 'queued'
  ).length;

  function openStudio(tab?: string) {
    if (tab && NAV_ITEMS.some((i) => i.id === tab)) {
      setActiveTab(tab as TabId);
    }
    setView('studio');
  }

  function handleAnalyzeFromLanding(url: string) {
    setPrefillDownloadUrl(url);
    setActiveTab('download');
    setView('studio');
  }

  function handleOpenCourse(courseId: string) {
    setSelectedCourseId(courseId);
    setActiveTab('courses');
    void refreshCourses();
  }

  if (view === 'landing') {
    return (
      <LandingPage
        onOpenStudio={openStudio}
        onAnalyzeUrl={handleAnalyzeFromLanding}
      />
    );
  }

  const navLabelById: Record<TabId, string> = {
    overview: t.navOverview,
    download: t.navDownloader,
    convert: t.navConverter,
    docs: t.navDocs,
    trim: t.navTrim,
    courses: t.navCourses,
    search: t.navSearch,
    queue: t.navQueue,
    settings: t.navSettings,
  };
  const currentNav = NAV_ITEMS.find((n) => n.id === activeTab) || NAV_ITEMS[0];

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:flex-col lg:w-64 lg:fixed lg:inset-y-0 lg:start-0 bg-white dark:bg-slate-900 border-e border-slate-200/80 dark:border-slate-800">
        <div className="h-16 px-6 flex items-center justify-between border-b border-slate-100 dark:border-slate-800">
          <button
            type="button"
            onClick={() => setView('landing')}
            className="flex items-center gap-2.5 font-display text-lg font-bold tracking-tight text-slate-900 dark:text-white cursor-pointer"
          >
            <img src="/apple-touch-icon.png" alt="StudyStream logo" className="w-7 h-7 rounded-lg shadow-xs" />
            <span>StudyStream</span>
          </button>
        </div>

        <nav aria-label="Workspace navigation" className="flex-1 px-3 py-4 space-y-1 overflow-y-auto">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`w-full flex items-center justify-between px-3 py-2.5 text-sm font-medium rounded-xl transition-colors cursor-pointer ${
                  active
                    ? 'bg-blue-600 text-white'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <span className="flex items-center gap-3 whitespace-nowrap">
                  <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>{navLabelById[item.id]}</span>
                </span>
                {item.id === 'queue' && activeJobsCount > 0 ? (
                  <span className="font-mono text-xs tabular-nums">{activeJobsCount}</span>
                ) : (
                  <span
                    className={`font-mono text-[11px] ${
                      active ? 'text-blue-100' : 'text-slate-400 dark:text-slate-500'
                    }`}
                  >
                    {item.keyHint}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        {/* Quiet Sidebar Footer: Storage summary + Theme toggle */}
        <div className="p-4 border-t border-slate-100 dark:border-slate-800 space-y-3">
          {storage && (
            <div className="text-xs">
              <div className="flex items-center justify-between text-slate-500 dark:text-slate-400 tabular-nums">
                <span>{t.localStorage}</span>
                <span className="font-mono">{formatBytes(storage.totalBytes)}</span>
              </div>
              <div className="mt-1.5 h-1.5 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                <div
                  className="h-full bg-blue-600 dark:bg-blue-500 rounded-full"
                  style={{
                    width: `${Math.min(100, Math.max(2, Math.round((storage.totalBytes / storage.quotaBytes) * 100)))}%`,
                  }}
                />
              </div>
            </div>
          )}

          <div className="flex items-center justify-between gap-2 pt-1">
            <button
              type="button"
              aria-label="Toggle color theme"
              onClick={() =>
                void handleUpdateSettings({
                  theme: settings.theme === 'dark' ? 'light' : 'dark',
                })
              }
              className="inline-flex items-center gap-2 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
            >
              {settings.theme === 'dark' ? (
                <>
                  <Sun className="w-3.5 h-3.5" aria-hidden="true" />
                  {t.lightMode}
                </>
              ) : (
                <>
                  <Moon className="w-3.5 h-3.5" aria-hidden="true" />
                  {t.darkMode}
                </>
              )}
            </button>
            <button
              type="button"
              aria-label="Show keyboard shortcuts"
              onClick={() => setShortcutsOpen(true)}
              className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              <Keyboard className="w-4 h-4" />
            </button>
          </div>
        </div>
      </aside>

      {/* Main Content Shell */}
      <div className="flex-1 lg:ps-64 flex flex-col min-w-0">
        {/* Compact Top Header (safe-area aware for Android status bar & iOS notch) */}
        <header className="sticky top-0 z-20 pt-[env(safe-area-inset-top)] bg-slate-50/95 dark:bg-slate-950/95 backdrop-blur border-b border-slate-200/80 dark:border-slate-800">
          <div className="h-14 px-4 sm:px-8 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              aria-label="Open navigation menu"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-2 -ms-2 rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-200/60 dark:hover:bg-slate-800 cursor-pointer"
            >
              <Menu className="w-5 h-5" />
            </button>
            <nav aria-label="Breadcrumb" className="text-xs text-slate-500 dark:text-slate-400 truncate flex items-center gap-1.5">
              <img src="/apple-touch-icon.png" alt="" className="w-4 h-4 rounded-xs shrink-0" />
              <span>StudyStream</span>
              <span className="mx-1" aria-hidden="true">
                /
              </span>
              <span className="font-semibold text-slate-900 dark:text-white">
                {navLabelById[currentNav.id]}
              </span>
            </nav>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            {nativeAndroidReady && (
              <button
                type="button"
                onClick={() => {
                  setOnPhoneModalUrl(prefillDownloadUrl);
                  setOnPhoneModalOpen(true);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg bg-blue-600 text-white hover:bg-blue-700 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" aria-hidden="true" />
                {t.phoneDownloadShort}
              </button>
            )}
            <button
              type="button"
              aria-label="Toggle theme"
              onClick={() =>
                void handleUpdateSettings({
                  theme: settings.theme === 'dark' ? 'light' : 'dark',
                })
              }
              className="lg:hidden p-2 rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-200/60 dark:hover:bg-slate-800 cursor-pointer"
            >
              {settings.theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>

            <button
              type="button"
              onClick={() => {
                setActiveTab('settings');
                setFocusAccountToken((n) => n + 1);
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <User className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" aria-hidden="true" />
              <span className="hidden sm:inline">
                {user ? user.displayName : t.signInSignUp}
              </span>
            </button>
          </div>
          </div>
        </header>

        {/* Active Tab Viewport */}
        <main className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-8 pt-8 pb-[max(2rem,env(safe-area-inset-bottom))]">
          <AnimatePresence mode="wait">
            <motion.div
              key={activeTab}
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
            >
              {activeTab === 'overview' && (
                <DashboardOverview
                  courses={courses}
                  jobs={jobs}
                  storage={storage}
                  settings={settings}
                  onNavigate={(tab) => setActiveTab(tab as TabId)}
                  onDismissOnboarding={() => void handleUpdateSettings({ onboardingDismissed: true })}
                />
              )}

              {activeTab === 'download' && (
                <DownloaderView
                  courses={courses}
                  settings={settings}
                  jobs={jobs}
                  prefillUrl={prefillDownloadUrl}
                  onJobQueued={upsertJob}
                  onDeleteJob={handleDeleteJob}
                  onUpdateSettings={handleUpdateSettings}
                  onSendToTrimSplit={(metadata, chapters) => {
                    setPrefillCourseSplit({ metadata, chapters });
                    setActiveTab('trim');
                    notify(`Loaded ${chapters.length} chapters into Trim & Split Studio.`);
                  }}
                  onOpenCourse={handleOpenCourse}
                  onNotify={notify}
                  onOpenQueue={() => setActiveTab('queue')}
                  onOpenOnPhoneDownloader={
                    nativeAndroidReady
                      ? (targetUrl) => {
                          setOnPhoneModalUrl(targetUrl || undefined);
                          setOnPhoneModalOpen(true);
                        }
                      : undefined
                  }
                />
              )}

              {activeTab === 'convert' && (
                <ConverterView
                  files={files}
                  jobs={jobs}
                  onJobQueued={upsertJob}
                  onDeleteJob={handleDeleteJob}
                  onRefreshFiles={() => void refreshFilesAndStorage()}
                  onOpenDocsConverter={() => setActiveTab('docs')}
                  onNotify={notify}
                />
              )}

              {activeTab === 'docs' && (
                <DocsImagesConverterView
                  files={files}
                  jobs={jobs}
                  onJobQueued={upsertJob}
                  onDeleteJob={handleDeleteJob}
                  onRefreshFiles={() => void refreshFilesAndStorage()}
                  onOpenMediaConverter={() => setActiveTab('convert')}
                  onNotify={notify}
                />
              )}

              {activeTab === 'trim' && (
                <TrimSplitView
                  files={files}
                  courses={courses}
                  settings={settings}
                  jobs={jobs}
                  prefillCourseSplit={prefillCourseSplit}
                  onJobQueued={upsertJob}
                  onRefreshFiles={() => void refreshFilesAndStorage()}
                  onUpdateSettings={handleUpdateSettings}
                  onOpenCourse={handleOpenCourse}
                  onNotify={notify}
                />
              )}

              {activeTab === 'courses' && (
                <CourseLibraryView
                  courses={courses}
                  files={files}
                  selectedCourseIdOverride={selectedCourseId}
                  onRefreshCourses={refreshCourses}
                  onNotify={notify}
                />
              )}

              {activeTab === 'search' && (
                <CourseSearchView
                  onImportUrl={(url) => {
                    setPrefillDownloadUrl(url);
                    setActiveTab('download');
                    notify('Analyzing course video and chapters...');
                  }}
                />
              )}

              {activeTab === 'queue' && (
                <QueueHistoryView
                  jobs={jobs}
                  files={files}
                  courses={courses}
                  onJobQueued={upsertJob}
                  onRefreshJobs={refreshJobs}
                  onOpenCourse={handleOpenCourse}
                  onNotify={notify}
                />
              )}

              {activeTab === 'settings' && (
                <SettingsAccountView
                  settings={settings}
                  storage={storage}
                  files={files}
                  user={user}
                  focusAccountToken={focusAccountToken}
                  onUpdateSettings={handleUpdateSettings}
                  onAuthChange={(nextUser, nextSettings) => {
                    setUser(nextUser);
                    if (nextSettings) setSettings(nextSettings);
                  }}
                  onRefreshStorage={refreshFilesAndStorage}
                  onNotify={notify}
                />
              )}
            </motion.div>
          </AnimatePresence>
        </main>
      </div>

      {/* Mobile Navigation Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-40 lg:hidden flex">
          <div
            className="fixed inset-0 bg-slate-950/50 backdrop-blur-xs"
            onClick={() => setMobileMenuOpen(false)}
          />
          <div className="relative z-10 w-72 max-w-[85vw] bg-white dark:bg-slate-900 h-full px-4 pt-[max(1rem,env(safe-area-inset-top))] pb-[max(1rem,env(safe-area-inset-bottom))] flex flex-col border-e border-slate-200 dark:border-slate-800">
            <div className="flex items-center justify-between pb-4 border-b border-slate-100 dark:border-slate-800">
              <span className="flex items-center gap-2 font-display text-lg font-bold text-slate-900 dark:text-white">
                <img src="/apple-touch-icon.png" alt="StudyStream logo" className="w-6 h-6 rounded-md shadow-xs" />
                StudyStream
              </span>
              <button
                type="button"
                aria-label="Close navigation menu"
                onClick={() => setMobileMenuOpen(false)}
                className="p-2 rounded-lg text-slate-500 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <nav className="mt-4 space-y-1 flex-1">
              {NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                const active = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setActiveTab(item.id);
                      setMobileMenuOpen(false);
                    }}
                    className={`w-full flex items-center gap-3 px-3 py-3 text-sm font-medium rounded-xl cursor-pointer ${
                      active
                        ? 'bg-blue-600 text-white'
                        : 'text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                    }`}
                  >
                    <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
                    <span>{navLabelById[item.id]}</span>
                  </button>
                );
              })}
            </nav>
          </div>
        </div>
      )}

      {/* Keyboard Shortcuts Modal */}
      {shortcutsOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Keyboard shortcuts"
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/50 backdrop-blur-xs"
          onClick={() => setShortcutsOpen(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-6 space-y-4 shadow-xl"
          >
            <div className="flex items-center justify-between">
              <h2 className="font-display text-lg font-bold text-slate-900 dark:text-white">
                {t.keyboardShortcuts}
              </h2>
              <button
                type="button"
                aria-label="Close shortcuts dialog"
                onClick={() => setShortcutsOpen(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="divide-y divide-slate-100 dark:divide-slate-800 text-sm">
              {NAV_ITEMS.map((item) => (
                <div key={item.id} className="py-2 flex items-center justify-between">
                  <span className="text-slate-600 dark:text-slate-300">{navLabelById[item.id]}</span>
                  <kbd className="px-2 py-0.5 font-mono text-xs rounded border border-slate-300 dark:border-slate-700">
                    {item.keyHint}
                  </kbd>
                </div>
              ))}
              <div className="py-2 flex items-center justify-between">
                <span className="text-slate-600 dark:text-slate-300">{t.toggleThemeShortcut}</span>
                <kbd className="px-2 py-0.5 font-mono text-xs rounded border border-slate-300 dark:border-slate-700">
                  T
                </kbd>
              </div>
              <div className="py-2 flex items-center justify-between">
                <span className="text-slate-600 dark:text-slate-300">{t.openShortcuts}</span>
                <kbd className="px-2 py-0.5 font-mono text-xs rounded border border-slate-300 dark:border-slate-700">
                  ?
                </kbd>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Native Android On-Phone YouTube Downloader Modal */}
      {nativeAndroidReady && (
        <OnPhoneDownloadModal
          open={onPhoneModalOpen}
          initialUrl={onPhoneModalUrl}
          onClose={() => setOnPhoneModalOpen(false)}
          onNotify={notify}
        />
      )}

      {/* Accessible Toast Notification */}
      {toast && (
        <div
          role="status"
          aria-live="polite"
          className={`fixed bottom-[max(1.25rem,env(safe-area-inset-bottom))] right-5 z-50 max-w-sm px-4 py-3 rounded-xl text-xs font-medium shadow-lg border ${
            toast.tone === 'error'
              ? 'bg-red-600 text-white border-red-700'
              : 'bg-slate-900 dark:bg-white text-white dark:text-slate-900 border-slate-800 dark:border-slate-200'
          }`}
        >
          {toast.message}
        </div>
      )}
    </div>
  );
}
