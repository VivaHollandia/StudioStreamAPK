import { AnimatePresence, motion } from 'framer-motion';
import {
  ArrowDownToLine,
  BookOpen,
  Download,
  FileAudio,
  FileSpreadsheet,
  Keyboard,
  LayoutDashboard,
  ListChecks,
  Loader2,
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
import {
  checkForGitHubReleaseUpdate,
  downloadAndInstallAppUpdate,
  getConfiguredUpdateRepo,
  isNativeAppUpdaterAvailable,
  subscribeUpdateProgress,
  type AndroidUpdateProgressEvent,
  type GitHubUpdateCheckResult,
} from './lib/native-android-updater';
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
  const [availableUpdate, setAvailableUpdate] = useState<GitHubUpdateCheckResult | null>(null);
  const [updateBannerDismissed, setUpdateBannerDismissed] = useState(false);
  const [updatingApk, setUpdatingApk] = useState(false);
  const [updateProgress, setUpdateProgress] = useState<AndroidUpdateProgressEvent | null>(null);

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

  // Android APK & Desktop (Windows / macOS): silently check GitHub Releases for newer versions on launch
  useEffect(() => {
    if (!isNativeAppUpdaterAvailable()) return;
    const repo = getConfiguredUpdateRepo();
    if (!repo) return;

    const unsubProgress = subscribeUpdateProgress((evt) => {
      setUpdateProgress(evt);
      if (evt.status === 'installing' || evt.status === 'error') {
        setUpdatingApk(false);
      }
    });

    const timer = window.setTimeout(() => {
      void checkForGitHubReleaseUpdate(repo)
        .then((res) => {
          if (res.updateAvailable && (res.assetUrl || res.apkUrl)) {
            setAvailableUpdate(res);
          }
        })
        .catch(() => {
          // Silent background check — never disturb user on offline launch
        });
    }, 2500);

    return () => {
      window.clearTimeout(timer);
      unsubProgress();
    };
  }, []);

  async function handleBannerInstallUpdate() {
    const downloadUrl = availableUpdate?.assetUrl || availableUpdate?.apkUrl;
    if (!downloadUrl) return;
    setUpdatingApk(true);
    setUpdateProgress({
      status: 'downloading',
      progress: 5,
      downloadedBytes: 0,
      totalBytes: availableUpdate?.assetSize || availableUpdate?.apkSize || 0,
      message: t.updateDownloading,
    });
    try {
      const res = await downloadAndInstallAppUpdate(
        downloadUrl,
        availableUpdate?.assetName || availableUpdate?.apkName
      );
      if (res.status === 'permission_required') {
        setUpdatingApk(false);
        setUpdateProgress(null);
        notify(
          res.message ||
            'Allow StudyStream to install updates in Android Settings, then tap Update Now again.'
        );
      } else if (res.status === 'signature_mismatch') {
        setUpdatingApk(false);
        setUpdateProgress(null);
        notify(
          res.message ||
            'Signing key changed — the new APK was saved to Downloads. Uninstall the old app once, then install from Downloads.',
          'error'
        );
      } else if (res.status === 'opened_installer') {
        setUpdatingApk(false);
        setUpdateProgress(null);
        notify(
          res.message ||
            'Opened the StudyStream installer — drag StudyStream into Applications and relaunch.'
        );
      } else if (res.status === 'installing' && res.message) {
        notify(res.message);
      }
    } catch (err) {
      setUpdatingApk(false);
      notify(err instanceof Error ? err.message : 'Could not download update.', 'error');
    }
  }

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
    <div className="min-h-screen w-full overflow-x-clip bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex">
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
        <header className="sticky top-0 z-20 pt-[env(safe-area-inset-top)] bg-slate-50/90 dark:bg-slate-950/90 backdrop-blur-md border-b border-slate-200/80 dark:border-slate-800">
          <div className="h-13 sm:h-14 px-4 sm:px-8 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <nav aria-label="Breadcrumb" className="text-xs text-slate-500 dark:text-slate-400 truncate flex items-center gap-1.5">
              <img src="/apple-touch-icon.png" alt="" className="w-5 h-5 rounded-md shrink-0 shadow-xs" />
              <span className="font-display font-bold text-slate-900 dark:text-white tracking-tight">StudyStream</span>
              <span className="mx-0.5 text-slate-400" aria-hidden="true">
                /
              </span>
              <span className="font-semibold text-blue-600 dark:text-blue-400 truncate">
                {navLabelById[currentNav.id]}
              </span>
            </nav>
          </div>

          <div className="flex items-center gap-2 shrink-0">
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
              className="lg:hidden min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-200/60 dark:hover:bg-slate-800 cursor-pointer"
            >
              {settings.theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>

            <button
              type="button"
              aria-label={user ? user.displayName : t.signInSignUp}
              onClick={() => {
                setActiveTab('settings');
                setFocusAccountToken((n) => n + 1);
              }}
              className="inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 min-h-[36px] text-xs font-semibold rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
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
        <main className="flex-1 min-w-0 max-w-6xl w-full mx-auto px-4 sm:px-8 pt-6 sm:pt-8 pb-[calc(6rem+env(safe-area-inset-bottom))] lg:pb-8">
          {availableUpdate?.updateAvailable && !updateBannerDismissed && (
            <div className="mb-5 rounded-2xl bg-blue-50/90 dark:bg-blue-950/50 border border-blue-200 dark:border-blue-800/80 p-4 space-y-2.5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex items-start gap-2.5 min-w-0">
                  <ArrowDownToLine
                    className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0 mt-0.5"
                    aria-hidden="true"
                  />
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-slate-900 dark:text-white">
                      {t.updateAvailableTitle} — v{availableUpdate.latestVersion}
                    </p>
                    <p className="text-[11px] text-slate-600 dark:text-slate-300">
                      Current: v{availableUpdate.currentVersion}
                      {availableUpdate.apkSize ? ` · ${formatBytes(availableUpdate.apkSize)}` : ''}
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    disabled={updatingApk}
                    onClick={() => void handleBannerInstallUpdate()}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-xl bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50 transition-colors cursor-pointer"
                  >
                    {updatingApk ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                    ) : (
                      <ArrowDownToLine className="w-3.5 h-3.5" aria-hidden="true" />
                    )}
                    {updatingApk ? `${updateProgress?.progress ?? 0}%` : t.updateNowBtn}
                  </button>
                  {!updatingApk && (
                    <button
                      type="button"
                      aria-label={t.close}
                      onClick={() => setUpdateBannerDismissed(true)}
                      className="p-1.5 rounded-lg text-slate-500 hover:bg-blue-100 dark:hover:bg-blue-900/60 cursor-pointer"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  )}
                </div>
              </div>
              {updatingApk && updateProgress && (
                <div className="h-1.5 rounded-full bg-blue-200/80 dark:bg-blue-900 overflow-hidden">
                  <div
                    className="h-full bg-blue-600 dark:bg-blue-400 rounded-full transition-all duration-200"
                    style={{ width: `${Math.max(4, Math.min(100, updateProgress.progress))}%` }}
                  />
                </div>
              )}
            </div>
          )}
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

      {/* Modern Floating 3D Glassy Blue Mobile Bottom Navigation Bar */}
      <nav
        aria-label="Mobile bottom navigation"
        className="fixed inset-x-0 bottom-0 z-30 lg:hidden px-3 pb-[max(0.7rem,env(safe-area-inset-bottom))] pt-1 pointer-events-none"
      >
        <div className="pointer-events-auto max-w-md mx-auto rounded-2xl bg-gradient-to-b from-blue-500/85 via-blue-700/88 to-indigo-900/92 dark:from-blue-800/82 dark:via-blue-950/88 dark:to-slate-950/94 backdrop-blur-2xl border-t border-x border-white/40 dark:border-blue-300/25 border-b border-blue-950/45 shadow-[0_18px_36px_-8px_rgba(15,23,42,0.52),0_8px_20px_-4px_rgba(37,99,235,0.48),inset_0_1.5px_0_rgba(255,255,255,0.45),inset_0_-3px_6px_rgba(15,23,42,0.35)] px-1.5 py-1.5 grid grid-cols-5 items-end">
          {/* 1. Overview */}
          <button
            type="button"
            onClick={() => {
              setActiveTab('overview');
              setMobileMenuOpen(false);
            }}
            aria-current={activeTab === 'overview' && !mobileMenuOpen ? 'page' : undefined}
            className="relative flex flex-col items-center justify-center min-h-[48px] py-1 px-1 rounded-xl transition-colors cursor-pointer"
          >
            {activeTab === 'overview' && !mobileMenuOpen && (
              <motion.span
                layoutId="mobileBottomNavPill"
                transition={{ type: 'spring', stiffness: 420, damping: 32 }}
                className="absolute inset-x-1 inset-y-0.5 rounded-xl bg-white/22 border border-white/35 shadow-[inset_0_1px_1px_rgba(255,255,255,0.45),0_4px_12px_rgba(15,23,42,0.22)]"
              />
            )}
            <LayoutDashboard
              className={`relative z-10 w-5 h-5 transition-transform ${
                activeTab === 'overview' && !mobileMenuOpen
                  ? 'text-white scale-105 drop-shadow-xs'
                  : 'text-blue-100/80'
              }`}
              aria-hidden="true"
            />
            <span
              className={`relative z-10 mt-1 text-[10px] font-semibold tracking-tight truncate max-w-full ${
                activeTab === 'overview' && !mobileMenuOpen
                  ? 'text-white'
                  : 'text-blue-100/80'
              }`}
            >
              {t.navOverview}
            </span>
          </button>

          {/* 2. Course Library */}
          <button
            type="button"
            onClick={() => {
              setActiveTab('courses');
              setMobileMenuOpen(false);
            }}
            aria-current={activeTab === 'courses' && !mobileMenuOpen ? 'page' : undefined}
            className="relative flex flex-col items-center justify-center min-h-[48px] py-1 px-1 rounded-xl transition-colors cursor-pointer"
          >
            {activeTab === 'courses' && !mobileMenuOpen && (
              <motion.span
                layoutId="mobileBottomNavPill"
                transition={{ type: 'spring', stiffness: 420, damping: 32 }}
                className="absolute inset-x-1 inset-y-0.5 rounded-xl bg-white/22 border border-white/35 shadow-[inset_0_1px_1px_rgba(255,255,255,0.45),0_4px_12px_rgba(15,23,42,0.22)]"
              />
            )}
            <BookOpen
              className={`relative z-10 w-5 h-5 transition-transform ${
                activeTab === 'courses' && !mobileMenuOpen
                  ? 'text-white scale-105 drop-shadow-xs'
                  : 'text-blue-100/80'
              }`}
              aria-hidden="true"
            />
            <span
              className={`relative z-10 mt-1 text-[10px] font-semibold tracking-tight truncate max-w-full ${
                activeTab === 'courses' && !mobileMenuOpen
                  ? 'text-white'
                  : 'text-blue-100/80'
              }`}
            >
              {t.navCourses}
            </span>
          </button>

          {/* 3. Elevated Center 3D Primary Action: Downloader */}
          <button
            type="button"
            onClick={() => {
              setActiveTab('download');
              setMobileMenuOpen(false);
            }}
            aria-current={activeTab === 'download' && !mobileMenuOpen ? 'page' : undefined}
            className="relative flex flex-col items-center justify-end min-h-[48px] pb-1 px-1 cursor-pointer group"
          >
            <span
              className={`-mt-6 w-12 h-12 rounded-2xl flex items-center justify-center bg-gradient-to-b from-white via-blue-50 to-blue-200 text-blue-700 border border-white/90 transition-transform active:scale-95 ${
                activeTab === 'download' && !mobileMenuOpen
                  ? 'scale-105 ring-4 ring-white/40 shadow-[0_12px_24px_-4px_rgba(15,23,42,0.58),inset_0_2px_2px_rgba(255,255,255,1),inset_0_-3px_6px_rgba(37,99,235,0.28)]'
                  : 'ring-4 ring-blue-600/35 dark:ring-blue-950/75 shadow-[0_10px_20px_-4px_rgba(15,23,42,0.5),inset_0_2px_2px_rgba(255,255,255,0.95),inset_0_-3px_5px_rgba(37,99,235,0.22)] group-hover:scale-105'
              }`}
            >
              <Download className="w-5 h-5" aria-hidden="true" />
            </span>
            <span
              className={`mt-1 text-[10px] font-semibold tracking-tight truncate max-w-full ${
                activeTab === 'download' && !mobileMenuOpen
                  ? 'text-white'
                  : 'text-blue-100/90'
              }`}
            >
              {t.phoneDownloadShort}
            </span>
          </button>

          {/* 4. Queue & History */}
          <button
            type="button"
            onClick={() => {
              setActiveTab('queue');
              setMobileMenuOpen(false);
            }}
            aria-current={activeTab === 'queue' && !mobileMenuOpen ? 'page' : undefined}
            className="relative flex flex-col items-center justify-center min-h-[48px] py-1 px-1 rounded-xl transition-colors cursor-pointer"
          >
            {activeTab === 'queue' && !mobileMenuOpen && (
              <motion.span
                layoutId="mobileBottomNavPill"
                transition={{ type: 'spring', stiffness: 420, damping: 32 }}
                className="absolute inset-x-1 inset-y-0.5 rounded-xl bg-white/22 border border-white/35 shadow-[inset_0_1px_1px_rgba(255,255,255,0.45),0_4px_12px_rgba(15,23,42,0.22)]"
              />
            )}
            <span className="relative z-10">
              <ListChecks
                className={`w-5 h-5 transition-transform ${
                  activeTab === 'queue' && !mobileMenuOpen
                    ? 'text-white scale-105 drop-shadow-xs'
                    : 'text-blue-100/80'
                }`}
                aria-hidden="true"
              />
              {activeJobsCount > 0 && (
                <span className="absolute -top-1.5 -end-2.5 min-w-[16px] h-4 px-1 rounded-full bg-white text-blue-700 text-[9px] font-mono font-bold flex items-center justify-center tabular-nums shadow-sm">
                  {activeJobsCount}
                </span>
              )}
            </span>
            <span
              className={`relative z-10 mt-1 text-[10px] font-semibold tracking-tight truncate max-w-full ${
                activeTab === 'queue' && !mobileMenuOpen
                  ? 'text-white'
                  : 'text-blue-100/80'
              }`}
            >
              {t.navQueue}
            </span>
          </button>

          {/* 5. Hamburger Menu (opens modern slide-up tool sheet) */}
          <button
            type="button"
            aria-label={mobileMenuOpen ? t.close : t.navMenu}
            aria-expanded={mobileMenuOpen}
            onClick={() => setMobileMenuOpen((open) => !open)}
            className="relative flex flex-col items-center justify-center min-h-[48px] py-1 px-1 rounded-xl transition-colors cursor-pointer"
          >
            {mobileMenuOpen && (
              <motion.span
                layoutId="mobileBottomNavPill"
                transition={{ type: 'spring', stiffness: 420, damping: 32 }}
                className="absolute inset-x-1 inset-y-0.5 rounded-xl bg-white/22 border border-white/35 shadow-[inset_0_1px_1px_rgba(255,255,255,0.45),0_4px_12px_rgba(15,23,42,0.22)]"
              />
            )}
            {mobileMenuOpen ? (
              <X
                className="relative z-10 w-5 h-5 text-white drop-shadow-xs"
                aria-hidden="true"
              />
            ) : (
              <Menu
                className={`relative z-10 w-5 h-5 ${
                  ['convert', 'docs', 'trim', 'search', 'settings'].includes(activeTab)
                    ? 'text-white drop-shadow-xs'
                    : 'text-blue-100/80'
                }`}
                aria-hidden="true"
              />
            )}
            <span
              className={`relative z-10 mt-1 text-[10px] font-semibold tracking-tight truncate max-w-full ${
                mobileMenuOpen || ['convert', 'docs', 'trim', 'search', 'settings'].includes(activeTab)
                  ? 'text-white'
                  : 'text-blue-100/80'
              }`}
            >
              {t.navMenu}
            </span>
          </button>
        </div>
      </nav>

      {/* Modern Slide-Up Navigation Sheet (triggered from Bottom Nav Bar Hamburger) */}
      <AnimatePresence>
        {mobileMenuOpen && (
          <div className="fixed inset-0 z-40 lg:hidden flex flex-col justify-end">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.16 }}
              className="fixed inset-0 bg-slate-950/40 backdrop-blur-sm"
              onClick={() => setMobileMenuOpen(false)}
            />
            <motion.div
              role="dialog"
              aria-modal="true"
              aria-label="StudyStream tools menu"
              initial={{ y: '100%' }}
              animate={{ y: 0 }}
              exit={{ y: '100%' }}
              transition={{ type: 'spring', stiffness: 360, damping: 34 }}
              className="relative z-10 w-full max-w-lg mx-auto rounded-t-3xl bg-gradient-to-b from-blue-600/80 via-blue-700/82 to-indigo-900/88 dark:from-blue-900/78 dark:via-blue-950/84 dark:to-slate-950/90 backdrop-blur-2xl border-t border-white/30 dark:border-blue-300/20 px-5 pt-3 pb-[calc(1.25rem+env(safe-area-inset-bottom))] shadow-[0_-16px_48px_rgba(30,64,175,0.42)] space-y-5"
            >
              <div className="w-10 h-1.5 rounded-full bg-white/40 mx-auto" />

              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2.5">
                  <img
                    src="/apple-touch-icon.png"
                    alt="StudyStream logo"
                    className="w-7 h-7 rounded-lg ring-1 ring-white/30 shadow-sm"
                  />
                  <span className="font-display text-base font-bold text-white tracking-tight">
                    StudyStream
                  </span>
                </div>
                <button
                  type="button"
                  aria-label="Close navigation menu"
                  onClick={() => setMobileMenuOpen(false)}
                  className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl bg-white/15 hover:bg-white/25 border border-white/20 text-white transition-colors cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <nav aria-label="All StudyStream tools" className="grid grid-cols-3 gap-2.5">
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
                      className={`flex flex-col items-center justify-center gap-2 p-3 min-h-[76px] rounded-2xl border text-center transition-all active:scale-[0.97] backdrop-blur-md cursor-pointer ${
                        active
                          ? 'bg-white/95 border-white text-blue-700 shadow-lg shadow-blue-950/30'
                          : 'bg-white/12 hover:bg-white/22 border-white/20 text-white'
                      }`}
                    >
                      <span
                        className={`w-9 h-9 rounded-xl flex items-center justify-center ${
                          active
                            ? 'bg-blue-600/12 text-blue-600'
                            : 'bg-white/18 text-white'
                        }`}
                      >
                        <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
                      </span>
                      <span className="text-[11px] font-semibold leading-tight line-clamp-1">
                        {navLabelById[item.id]}
                      </span>
                    </button>
                  );
                })}
              </nav>

              <div className="pt-3 border-t border-white/20 flex items-center justify-between gap-3">
                {storage ? (
                  <div className="text-xs text-blue-100 tabular-nums">
                    <span>{t.localStorage}:</span>{' '}
                    <span className="font-mono font-semibold text-white">
                      {formatBytes(storage.totalBytes)}
                    </span>
                  </div>
                ) : (
                  <span className="text-xs text-blue-100">StudyStream</span>
                )}
                <button
                  type="button"
                  onClick={() =>
                    void handleUpdateSettings({
                      theme: settings.theme === 'dark' ? 'light' : 'dark',
                    })
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-xl bg-white/15 hover:bg-white/25 border border-white/25 text-white transition-colors cursor-pointer"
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
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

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
          className={`fixed bottom-[calc(5.75rem+env(safe-area-inset-bottom))] lg:bottom-5 end-4 sm:end-5 z-50 max-w-sm px-4 py-3 rounded-xl text-xs font-medium shadow-lg border ${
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
