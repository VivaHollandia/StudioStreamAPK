import {
  CheckCircle2,
  Download,
  ExternalLink,
  FolderOpen,
  HardDrive,
  Keyboard,
  KeyRound,
  Languages,
  Laptop,
  LogOut,
  Moon,
  ShieldCheck,
  Sun,
  Trash2,
  Upload,
  User,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api, setAuthToken } from '../lib/api';
import { downloadFileSafely } from '../lib/download';
import { useI18n } from '../lib/i18n';
import { formatBytes } from '../lib/media-utils';
import type { LanguagePreference } from '../lib/native-android-locale';
import { AndroidUpdatesCard } from './AndroidUpdatesCard';
import { MobileInstallCard } from './MobileInstallCard';
import type {
  AudioBitrate,
  AudioCodec,
  AuthUser,
  CookieBrowser,
  MediaFileItem,
  StorageStats,
  UserSettings,
  VideoQuality,
  YouTubeCookiesStatus,
} from '../lib/types';

interface SettingsAccountViewProps {
  settings: UserSettings;
  storage: StorageStats | null;
  files: MediaFileItem[];
  user: AuthUser | null;
  focusAccountToken?: number;
  onUpdateSettings: (patch: Partial<UserSettings>) => Promise<void>;
  onAuthChange: (user: AuthUser | null, newSettings?: UserSettings) => void;
  onRefreshStorage: () => Promise<void>;
  onNotify: (msg: string, tone?: 'info' | 'error') => void;
}

export function SettingsAccountView({
  settings,
  storage,
  files,
  user,
  focusAccountToken,
  onUpdateSettings,
  onAuthChange,
  onRefreshStorage,
  onNotify,
}: SettingsAccountViewProps) {
  const {
    language,
    preference,
    source: languageSource,
    nativeLocaleAvailable,
    detectedSystemTag,
    t,
    languages,
    setPreference,
    openPhoneLanguageSettings,
  } = useI18n();
  const [authMode, setAuthMode] = useState<'login' | 'register'>('register');
  const [email, setEmail] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [authBusy, setAuthBusy] = useState(false);

  const [cookiesStatus, setCookiesStatus] = useState<YouTubeCookiesStatus | null>(null);
  const [cookiesDraft, setCookiesDraft] = useState('');
  const [cookiesBusy, setCookiesBusy] = useState(false);
  const [desktopBundleBusy, setDesktopBundleBusy] = useState(false);
  const desktopBridge =
    typeof window !== 'undefined'
      ? (
          window as Window & {
            studystreamDesktop?: {
              isDesktop?: boolean;
              platform?: string;
              openMediaFolder?: () => Promise<string>;
            };
          }
        ).studystreamDesktop
      : undefined;
  const isDesktopApp = Boolean(desktopBridge?.isDesktop);
  const cookiesFileRef = useRef<HTMLInputElement | null>(null);
  const accountSectionRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    api
      .getYouTubeCookiesStatus()
      .then(setCookiesStatus)
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!focusAccountToken) return;
    accountSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    const timer = window.setTimeout(() => {
      const target =
        document.getElementById('auth-name') || document.getElementById('auth-email');
      target?.focus();
    }, 180);
    return () => window.clearTimeout(timer);
  }, [focusAccountToken]);

  async function handleSaveCookiesText(raw: string) {
    setCookiesBusy(true);
    try {
      const updated = await api.saveYouTubeCookies(raw);
      setCookiesStatus(updated);
      setCookiesDraft('');
      onNotify(`Saved YouTube cookies.txt (${updated.cookieCount} entries). Direct MP4 downloads are now enabled.`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not save cookies.txt.', 'error');
    } finally {
      setCookiesBusy(false);
    }
  }

  async function handleClearCookies() {
    setCookiesBusy(true);
    try {
      const updated = await api.clearYouTubeCookies();
      setCookiesStatus(updated);
      onNotify('Removed saved YouTube cookies.txt.');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not remove cookies.', 'error');
    } finally {
      setCookiesBusy(false);
    }
  }

  async function handleBrowserModeChange(browser: CookieBrowser) {
    setCookiesBusy(true);
    try {
      const updated = await api.setYouTubeBrowserMode(browser);
      setCookiesStatus(updated);
      onNotify(
        browser === 'none'
          ? 'Disabled automatic local browser cookie detection.'
          : `Set local browser auto-cookies to "${browser}".`
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not update browser mode.', 'error');
    } finally {
      setCookiesBusy(false);
    }
  }

  async function handleAuthSubmit(e: React.FormEvent) {
    e.preventDefault();
    setAuthBusy(true);
    try {
      if (authMode === 'register') {
        const res = await api.register({ email, displayName, password });
        setAuthToken(res.token);
        onAuthChange(res.user, res.settings);
        onNotify(`Signed in as ${res.user.displayName}. Your settings now sync to your account.`);
      } else {
        const res = await api.login({ email, password });
        setAuthToken(res.token);
        onAuthChange(res.user, res.settings);
        onNotify(`Welcome back, ${res.user.displayName}.`);
      }
      setPassword('');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Authentication failed.', 'error');
    } finally {
      setAuthBusy(false);
    }
  }

  function handleLogout() {
    setAuthToken(null);
    onAuthChange(null);
    onNotify('Signed out. Workspace remains usable in local mode.');
  }

  async function handleDeleteFile(filename: string) {
    try {
      await api.deleteFile(filename);
      await onRefreshStorage();
      onNotify(`Deleted ${filename}`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not delete file.', 'error');
    }
  }

  const activeLangMeta = languages.find((l) => l.code === language) || languages[0];
  const languageSourceLabel =
    languageSource === 'app_settings'
      ? t.languageSourcePhoneApp
      : languageSource === 'manual'
        ? t.languageSourceManual
        : t.languageSourceSystem;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-white">
          {t.settingsTitle}
        </h1>
        <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
          {t.settingsSubtitle}
        </p>
      </div>

      {/* Top Row: App Language + Student Account (Sign In / Create Account) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* App Language (Auto Phone System Language + Android Per-App Language Settings) */}
        <section className="lg:col-span-7 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 p-6 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
            <div className="flex items-start gap-3">
              <Languages
                className="w-5 h-5 text-blue-600 dark:text-blue-400 shrink-0 mt-0.5"
                aria-hidden="true"
              />
              <div className="space-y-1">
                <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-white">
                  {t.languageSectionTitle}
                </h2>
                <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed max-w-2xl">
                  {t.languageSectionDesc}
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  <span className="font-semibold text-slate-700 dark:text-slate-200">
                    {t.languageCurrentLabel}:
                  </span>{' '}
                  {activeLangMeta.nativeName} ({activeLangMeta.englishName}) · {languageSourceLabel}
                  {detectedSystemTag ? ` (${detectedSystemTag})` : ''}
                </p>
              </div>
            </div>

            {nativeLocaleAvailable && (
              <button
                type="button"
                onClick={() => {
                  void openPhoneLanguageSettings().then((opened) => {
                    if (opened) {
                      onNotify(t.languageSettingsOpenedToast);
                    }
                  });
                }}
                className="inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-semibold rounded-xl bg-blue-600 text-white hover:bg-blue-700 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                {t.languageOpenPhoneSettings}
              </button>
            )}
          </div>

          <div className="flex flex-col sm:flex-row sm:items-center gap-3 pt-1">
            <label
              htmlFor="app-language-select"
              className="text-xs font-semibold text-slate-700 dark:text-slate-300 whitespace-nowrap"
            >
              {t.languageManualLabel}
            </label>
            <select
              id="app-language-select"
              value={languageSource === 'app_settings' ? language : preference}
              onChange={(e) => {
                setPreference(e.target.value as LanguagePreference);
                onNotify(t.languageChangedToast);
              }}
              className="w-full sm:w-72 px-3.5 py-2 text-sm rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-600 disabled:opacity-60"
            >
              <option value="auto">{t.languageFollowSystem}</option>
              {languages.map((lang) => (
                <option key={lang.code} value={lang.code}>
                  {lang.nativeName} ({lang.englishName})
                </option>
              ))}
            </select>
            <span className="text-xs text-slate-500 dark:text-slate-400">
              {t.languagePhoneSettingsHint}
            </span>
          </div>
        </section>

        {/* Optional Student Account (Sign Up / Sign In) */}
        <section
          id="student-account-section"
          ref={accountSectionRef}
          className="lg:col-span-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 p-6 space-y-4"
        >
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <User className="w-4 h-4 text-blue-600 dark:text-blue-400" aria-hidden="true" />
              <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-white">
                Student Account
              </h2>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Optional — create an account or sign in to save your study preferences.
            </p>
          </div>

          {user ? (
            <div className="space-y-4">
              <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200/70 dark:border-slate-800">
                <p className="text-sm font-semibold text-slate-900 dark:text-white">
                  {user.displayName}
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400">{user.email}</p>
                <p className="mt-2 text-xs text-emerald-700 dark:text-emerald-400">
                  Signed in · Preferences saved to your profile
                </p>
              </div>
              <button
                type="button"
                onClick={handleLogout}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-xl border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
              >
                <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
                Sign Out
              </button>
            </div>
          ) : (
            <form onSubmit={handleAuthSubmit} className="space-y-3">
              <div className="flex items-center gap-4 text-xs font-semibold">
                <button
                  type="button"
                  onClick={() => setAuthMode('register')}
                  className={`cursor-pointer ${
                    authMode === 'register'
                      ? 'text-blue-600 dark:text-blue-400 underline'
                      : 'text-slate-500'
                  }`}
                >
                  Create Account
                </button>
                <button
                  type="button"
                  onClick={() => setAuthMode('login')}
                  className={`cursor-pointer ${
                    authMode === 'login'
                      ? 'text-blue-600 dark:text-blue-400 underline'
                      : 'text-slate-500'
                  }`}
                >
                  Sign In
                </button>
              </div>

              {authMode === 'register' && (
                <div>
                  <label htmlFor="auth-name" className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                    Display Name
                  </label>
                  <input
                    id="auth-name"
                    type="text"
                    required
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    placeholder="Alex Rivera"
                    className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
                  />
                </div>
              )}

              <div>
                <label htmlFor="auth-email" className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                  Email
                </label>
                <input
                  id="auth-email"
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="learner@university.edu"
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
                />
              </div>

              <div>
                <label htmlFor="auth-pass" className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                  Password (min 8 chars)
                </label>
                <input
                  id="auth-pass"
                  type="password"
                  required
                  minLength={8}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
                />
              </div>

              <button
                type="submit"
                disabled={authBusy}
                className="w-full py-2 text-sm font-semibold rounded-xl bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50 cursor-pointer"
              >
                {authBusy
                  ? 'Please wait...'
                  : authMode === 'register'
                    ? 'Create Local Account'
                    : 'Sign In'}
              </button>
            </form>
          )}
        </section>
      </div>

      {/* Android GitHub Releases Auto-Updates */}
      <AndroidUpdatesCard onNotify={onNotify} />

      {/* Mandatory Compliance Guardrail Settings Notice */}
      <section className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 p-6 space-y-4">
        <div className="flex items-start gap-3">
          <ShieldCheck
            className="w-5 h-5 text-blue-600 dark:text-blue-400 shrink-0 mt-0.5"
            aria-hidden="true"
          />
          <div className="space-y-2">
            <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-white">
              YouTube &amp; Media Compliance Notice
            </h2>
            <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
              You may only download content that you own, content published under a permissive
              license (such as Creative Commons or OpenCourseWare), or content for which you hold
              explicit permission to download. Always respect YouTube&apos;s Terms of Service and
              robots rules. StudyStream does not include features that bypass DRM, paywalls, or
              access controls.
            </p>
          </div>
        </div>
        <label className="inline-flex items-center gap-2.5 text-sm font-medium text-slate-800 dark:text-slate-200 cursor-pointer">
          <input
            type="checkbox"
            checked={settings.complianceAcknowledged}
            onChange={(e) =>
              void onUpdateSettings({ complianceAcknowledged: e.target.checked })
            }
            className="w-4 h-4 rounded border-slate-300 text-blue-600"
          />
          <span>I have read and agree to follow the responsible-use and licensing notice</span>
        </label>
      </section>

      {/* Desktop App Installers (.dmg & .exe) & Local Auto-Browser Session */}
      <section className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 p-6 space-y-5">
        <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
          <div className="flex items-start gap-3">
            <Laptop
              className="w-5 h-5 text-blue-600 dark:text-blue-400 shrink-0 mt-0.5"
              aria-hidden="true"
            />
            <div className="space-y-1">
              <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-white">
                Desktop App Installers (macOS .dmg &amp; Windows .exe)
              </h2>
              <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed max-w-2xl">
                Package StudyStream as a native macOS <code className="font-mono">.dmg</code> or Windows{' '}
                <code className="font-mono">.exe</code> desktop app (Electron + embedded backend). Running locally
                downloads and splits public YouTube courses directly at full speed with zero{' '}
                <code className="font-mono">cookies.txt</code> uploads required.
              </p>
              {isDesktopApp && (
                <p className="text-xs text-blue-700 dark:text-blue-300 leading-relaxed max-w-2xl pt-1">
                  You are currently running the installed Desktop App. Remote updates from GitHub Releases are checked automatically on launch — or click{' '}
                  <strong className="font-semibold">Check for Updates</strong> in the{' '}
                  <strong className="font-semibold">App Updates</strong> card above to download and install the latest Windows <code className="font-mono">.exe</code> or macOS <code className="font-mono">.dmg</code>.
                </p>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {isDesktopApp && desktopBridge?.openMediaFolder ? (
              <button
                type="button"
                onClick={() => {
                  void desktopBridge
                    .openMediaFolder?.()
                    .then((dir) => onNotify(`Opened local media folder: ${dir}`))
                    .catch(() => onNotify('Could not open local media folder.', 'error'));
                }}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-xl bg-blue-600 text-white hover:bg-blue-700 whitespace-nowrap cursor-pointer"
              >
                <FolderOpen className="w-3.5 h-3.5" aria-hidden="true" />
                Open Saved Media Folder
              </button>
            ) : (
              <button
                type="button"
                disabled={desktopBundleBusy}
                onClick={() => {
                  setDesktopBundleBusy(true);
                  void downloadFileSafely(
                    '/api/desktop/bundle',
                    'StudyStream-Desktop-Kit.zip'
                  )
                    .then((res) =>
                      onNotify(
                        `Downloaded ${res.filename} (${formatBytes(res.sizeBytes)}). Unzip and double-click Build-Mac-DMG.command or Build-Windows-EXE.bat.`
                      )
                    )
                    .catch((err) =>
                      onNotify(
                        err instanceof Error ? err.message : 'Could not download Desktop Kit.',
                        'error'
                      )
                    )
                    .finally(() => setDesktopBundleBusy(false));
                }}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-xl bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-60 whitespace-nowrap cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" aria-hidden="true" />
                {desktopBundleBusy ? 'Packaging Desktop Kit...' : 'Download Desktop App Kit (.zip)'}
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                void downloadFileSafely(
                  '/api/youtube/launcher/mac-dmg',
                  'Build-Mac-DMG.command'
                )
                  .then(() => onNotify('Downloaded Mac Installer Builder (Build-Mac-DMG.command).'))
                  .catch((err) =>
                    onNotify(
                      err instanceof Error ? err.message : 'Could not download Mac installer script.',
                      'error'
                    )
                  );
              }}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-xl border border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" aria-hidden="true" />
              Mac .dmg Script
            </button>
            <button
              type="button"
              onClick={() => {
                void downloadFileSafely(
                  '/api/youtube/launcher/windows-exe',
                  'Build-Windows-EXE.bat'
                )
                  .then(() =>
                    onNotify('Downloaded Windows Installer Builder (Build-Windows-EXE.bat).')
                  )
                  .catch((err) =>
                    onNotify(
                      err instanceof Error ? err.message : 'Could not download Windows installer script.',
                      'error'
                    )
                  );
              }}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-xl border border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" aria-hidden="true" />
              Windows .exe Script
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
          <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200/80 dark:border-slate-800 space-y-1.5">
            <p className="font-semibold text-slate-900 dark:text-white">
              Option 1: Build Standalone .dmg / .exe Locally (Double-Click)
            </p>
            <p className="text-slate-600 dark:text-slate-400 leading-relaxed">
              Download <strong className="font-semibold">StudyStream-Desktop-Kit.zip</strong>, unzip it, and double-click{' '}
              <code className="font-mono">Build-Mac-DMG.command</code> on macOS or{' '}
              <code className="font-mono">Build-Windows-EXE.bat</code> on Windows. It builds the standalone installer inside{' '}
              <code className="font-mono">release/</code> and automatically opens the <code className="font-mono">.dmg</code> so you can drag StudyStream into Applications.
            </p>
          </div>
          <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200/80 dark:border-slate-800 space-y-1.5">
            <p className="font-semibold text-slate-900 dark:text-white">
              Option 2: Cloud Auto-Build Both (.dmg + .exe via GitHub)
            </p>
            <p className="text-slate-600 dark:text-slate-400 leading-relaxed">
              Push this project to GitHub and open the <strong className="font-semibold">Actions</strong> tab →{' '}
              <strong className="font-semibold">Build StudyStream Desktop Installers</strong> →{' '}
              <strong className="font-semibold">Run workflow</strong>. When finished, open the completed run and scroll down to the{' '}
              <strong className="font-semibold">Artifacts</strong> section at the bottom of the page to download{' '}
              <code className="font-mono">StudyStream-macOS-DMG</code>. (The <code className="font-mono">release/</code> folder is generated during build time on GitHub or your local Mac, so it will not appear as a static folder in your GitHub repository’s file browser).
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-center p-4 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200/80 dark:border-slate-800">
          <div className="space-y-1">
            <label
              htmlFor="settings-browser-cookies"
              className="block text-xs font-semibold text-slate-800 dark:text-slate-200"
            >
              Automatic Browser Cookie Source (Local Desktop Mode)
            </label>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {cookiesStatus?.directDownloadReady && !cookiesStatus.isCloudEnvironment
                ? 'Active on your machine: public YouTube videos download directly with zero cookies.txt required (browser/cookies are only used if a video requires login).'
                : cookiesStatus?.isCloudEnvironment
                  ? 'Running in cloud preview (no local desktop connection). Download the StudyStream Desktop App Kit above to run natively on Mac/Windows without uploading cookies.txt.'
                  : 'Select Auto-detect to connect without Keychain prompts.'}
            </p>
          </div>
          <div className="flex items-center md:justify-end gap-2">
            <select
              id="settings-browser-cookies"
              disabled={cookiesBusy}
              value={cookiesStatus?.browserMode || 'auto'}
              onChange={(e) => void handleBrowserModeChange(e.target.value as CookieBrowser)}
              className="w-full md:w-72 px-3 py-2 text-xs font-medium rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
            >
              <option value="auto">Auto (Direct Speed + Browser Fallback)</option>
              <option value="chrome">Google Chrome</option>
              <option value="edge">Microsoft Edge</option>
              <option value="brave">Brave Browser</option>
              <option value="firefox">Mozilla Firefox</option>
              <option value="safari">Apple Safari (macOS)</option>
              <option value="vivaldi">Vivaldi</option>
              <option value="opera">Opera</option>
              <option value="none">Direct No-Cookies Only</option>
            </select>
          </div>
        </div>

        {/* Cloud-mode manual cookies.txt fallback */}
        <div className="pt-4 border-t border-slate-100 dark:border-slate-800 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
            <div className="flex items-start gap-2.5">
              <KeyRound
                className="w-4 h-4 text-slate-500 dark:text-slate-400 shrink-0 mt-0.5"
                aria-hidden="true"
              />
              <div className="space-y-0.5">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                  Optional: Manual YouTube cookies.txt
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed max-w-2xl">
                  Only needed in cloud preview or for age-restricted / private videos. Not required for public videos when running the Mac or Windows desktop app.
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <input
                ref={cookiesFileRef}
                type="file"
                accept=".txt,text/plain"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (!file) return;
                  const reader = new FileReader();
                  reader.onload = () => {
                    if (typeof reader.result === 'string') {
                      void handleSaveCookiesText(reader.result);
                    }
                  };
                  reader.readAsText(file);
                  e.target.value = '';
                }}
              />
              <button
                type="button"
                disabled={cookiesBusy}
                onClick={() => cookiesFileRef.current?.click()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-xl bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50 cursor-pointer whitespace-nowrap"
              >
                <Upload className="w-3.5 h-3.5" aria-hidden="true" />
                Upload cookies.txt
              </button>
              {cookiesStatus?.configured && cookiesStatus.source === 'uploaded' && (
                <button
                  type="button"
                  disabled={cookiesBusy}
                  onClick={() => void handleClearCookies()}
                  className="px-3 py-2 text-xs font-semibold rounded-xl border border-red-300 dark:border-red-800 text-red-700 dark:text-red-300 hover:bg-red-50 dark:hover:bg-red-950/40 cursor-pointer whitespace-nowrap"
                >
                  Remove
                </button>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3 text-xs">
            {cookiesStatus?.configured || cookiesStatus?.directDownloadReady ? (
              <span className="inline-flex items-center gap-1.5 font-semibold text-emerald-700 dark:text-emerald-400">
                <CheckCircle2 className="w-4 h-4" aria-hidden="true" />
                {cookiesStatus.source === 'uploaded' || cookiesStatus.source === 'env'
                  ? `Connected (${cookiesStatus.cookieCount} cookie entries · yt-dlp ready)`
                  : 'Desktop Direct Speed Mode ready · No cookies.txt upload needed'}
              </span>
            ) : (
              <span className="text-slate-500 dark:text-slate-400">
                No cloud cookies.txt uploaded · Engine:{' '}
                {cookiesStatus?.ytDlpAvailable ? 'yt-dlp ready' : 'yt-dlp unavailable'}
              </span>
            )}
          </div>

          <div className="space-y-2">
            <label
              htmlFor="settings-cookies-paste"
              className="block text-xs font-medium text-slate-600 dark:text-slate-400"
            >
              Or paste Netscape cookies.txt contents directly
            </label>
            <textarea
              id="settings-cookies-paste"
              rows={3}
              value={cookiesDraft}
              onChange={(e) => setCookiesDraft(e.target.value)}
              placeholder="# Netscape HTTP Cookie File&#10;.youtube.com&#9;TRUE&#9;/&#9;TRUE&#9;..."
              className="w-full p-3 text-xs font-mono rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white"
            />
            {cookiesDraft.trim() && (
              <button
                type="button"
                disabled={cookiesBusy}
                onClick={() => void handleSaveCookiesText(cookiesDraft)}
                className="px-4 py-2 text-xs font-semibold rounded-lg bg-slate-900 dark:bg-white text-white dark:text-slate-900 cursor-pointer"
              >
                {cookiesBusy ? 'Saving...' : 'Save Pasted Cookies'}
              </button>
            )}
          </div>
        </div>
      </section>

      {/* Mobile App Installers (Android .apk & iOS .ipa) */}
      <MobileInstallCard isDesktopApp={isDesktopApp} onNotify={onNotify} />

      {/* Appearance & Default Media Preferences */}
      <section className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 p-6 space-y-5">
          <div className="flex items-center justify-between gap-4">
            <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-white">
              Preferences &amp; Theme
            </h2>
            <div className="inline-flex p-1 rounded-xl bg-slate-100 dark:bg-slate-800">
              <button
                type="button"
                onClick={() => void onUpdateSettings({ theme: 'light' })}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg cursor-pointer ${
                  settings.theme === 'light'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-500 dark:text-slate-400'
                }`}
              >
                <Sun className="w-3.5 h-3.5" aria-hidden="true" />
                Light
              </button>
              <button
                type="button"
                onClick={() => void onUpdateSettings({ theme: 'dark' })}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg cursor-pointer ${
                  settings.theme === 'dark'
                    ? 'bg-slate-950 text-white shadow-xs'
                    : 'text-slate-500 dark:text-slate-400'
                }`}
              >
                <Moon className="w-3.5 h-3.5" aria-hidden="true" />
                Dark
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <label htmlFor="pref-vq" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                Default Video Quality
              </label>
              <select
                id="pref-vq"
                value={settings.defaultVideoQuality}
                onChange={(e) =>
                  void onUpdateSettings({ defaultVideoQuality: e.target.value as VideoQuality })
                }
                className="w-full px-3 py-2 text-sm rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
              >
                {(['2160p', '1440p', '1080p', '720p', '480p', '360p'] as VideoQuality[]).map((q) => (
                  <option key={q} value={q}>
                    {q}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="pref-ab" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                Default Audio Bitrate
              </label>
              <select
                id="pref-ab"
                value={settings.defaultAudioBitrate}
                onChange={(e) =>
                  void onUpdateSettings({ defaultAudioBitrate: e.target.value as AudioBitrate })
                }
                className="w-full px-3 py-2 text-sm rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
              >
                {(['128k', '192k', '256k', '320k'] as AudioBitrate[]).map((b) => (
                  <option key={b} value={b}>
                    {b.replace('k', ' kbps')}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="pref-ac" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                Default Audio Codec
              </label>
              <select
                id="pref-ac"
                value={settings.defaultAudioCodec}
                onChange={(e) =>
                  void onUpdateSettings({ defaultAudioCodec: e.target.value as AudioCodec })
                }
                className="w-full px-3 py-2 text-sm rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
              >
                {(['mp3', 'aac', 'opus', 'flac'] as AudioCodec[]).map((c) => (
                  <option key={c} value={c}>
                    {c.toUpperCase()}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="space-y-2.5 pt-2 text-xs text-slate-700 dark:text-slate-300">
            <label className="flex items-center gap-2.5 cursor-pointer">
              <input
                type="checkbox"
                checked={settings.musicNormalizeLoudness}
                onChange={(e) =>
                  void onUpdateSettings({ musicNormalizeLoudness: e.target.checked })
                }
                className="rounded border-slate-300 text-blue-600"
              />
              <span>Enable -16 LUFS loudness normalization in Music Mode by default</span>
            </label>
            <label className="flex items-center gap-2.5 cursor-pointer">
              <input
                type="checkbox"
                checked={settings.embedSubtitles}
                onChange={(e) => void onUpdateSettings({ embedSubtitles: e.target.checked })}
                className="rounded border-slate-300 text-blue-600"
              />
              <span>Embed downloaded subtitles inside video containers by default</span>
            </label>
            <label className="flex items-center gap-2.5 cursor-pointer">
              <input
                type="checkbox"
                checked={settings.extractThumbnails}
                onChange={(e) => void onUpdateSettings({ extractThumbnails: e.target.checked })}
                className="rounded border-slate-300 text-blue-600"
              />
              <span>Automatically extract JPEG cover thumbnails on video downloads</span>
            </label>
          </div>
      </section>

      {/* Storage Usage Display & File Management */}
      <section className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <HardDrive className="w-4 h-4 text-blue-600 dark:text-blue-400" aria-hidden="true" />
            <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-white">
              Storage Usage &amp; Media Files
            </h2>
          </div>
          {storage && (
            <span className="font-mono text-xs text-slate-500 dark:text-slate-400 tabular-nums">
              {formatBytes(storage.totalBytes)} used of {formatBytes(storage.quotaBytes)} ({storage.fileCount} files)
            </span>
          )}
        </div>

        {storage && (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 text-xs">
            <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200/60 dark:border-slate-800">
              <p className="text-slate-500 dark:text-slate-400">Video</p>
              <p className="mt-1 font-mono font-semibold text-slate-900 dark:text-white tabular-nums">
                {formatBytes(storage.byKind.video)}
              </p>
            </div>
            <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200/60 dark:border-slate-800">
              <p className="text-slate-500 dark:text-slate-400">Audio</p>
              <p className="mt-1 font-mono font-semibold text-slate-900 dark:text-white tabular-nums">
                {formatBytes(storage.byKind.audio)}
              </p>
            </div>
            <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200/60 dark:border-slate-800">
              <p className="text-slate-500 dark:text-slate-400">GIFs &amp; Thumbnails</p>
              <p className="mt-1 font-mono font-semibold text-slate-900 dark:text-white tabular-nums">
                {formatBytes(storage.byKind.image)}
              </p>
            </div>
            <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200/60 dark:border-slate-800">
              <p className="text-slate-500 dark:text-slate-400">Subtitles</p>
              <p className="mt-1 font-mono font-semibold text-slate-900 dark:text-white tabular-nums">
                {formatBytes(storage.byKind.subtitle)}
              </p>
            </div>
          </div>
        )}

        <div className="divide-y divide-slate-100 dark:divide-slate-800 max-h-[260px] overflow-y-auto">
          {files.map((f) => (
            <div key={f.filename} className="py-2.5 flex items-center justify-between gap-4">
              <div className="min-w-0">
                <p className="text-xs font-medium text-slate-900 dark:text-white truncate">
                  {f.filename}
                </p>
                <p className="text-[11px] font-mono text-slate-500 dark:text-slate-400 tabular-nums">
                  {f.extension.toUpperCase()} · {formatBytes(f.sizeBytes)}
                </p>
              </div>
              <div className="flex items-center gap-3 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    void downloadFileSafely(`${f.url}?download=1`, f.filename).catch((err) => {
                      onNotify(
                        err instanceof Error ? err.message : 'Download failed.',
                        'error'
                      );
                    });
                  }}
                  className="text-xs font-semibold text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                >
                  Download
                </button>
                {!f.filename.startsWith('sample_') && (
                  <button
                    type="button"
                    aria-label={`Delete file ${f.filename}`}
                    onClick={() => void handleDeleteFile(f.filename)}
                    className="p-1 text-slate-400 hover:text-red-600 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* Keyboard Shortcuts Reference */}
      <section className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 p-6">
        <div className="flex items-center gap-2 mb-4">
          <Keyboard className="w-4 h-4 text-blue-600 dark:text-blue-400" aria-hidden="true" />
          <h2 className="font-display text-base font-semibold text-slate-900 dark:text-white">
            Keyboard Shortcuts
          </h2>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
          {[
            ['1', 'Overview'],
            ['2', 'Universal Downloader'],
            ['3', 'Media Converter'],
            ['4', 'Docs & Images'],
            ['5', 'Trim & Lesson Studio'],
            ['6', 'Course Library'],
            ['7', 'Course Search'],
            ['8', 'Queue & History'],
            ['9', 'Settings'],
            ['T / ?', 'Toggle Theme / Shortcuts'],
          ].map(([key, label]) => (
            <div
              key={key}
              className="flex items-center justify-between p-2.5 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200/60 dark:border-slate-800"
            >
              <span className="text-slate-600 dark:text-slate-300">{label}</span>
              <kbd className="px-2 py-0.5 font-mono text-[11px] rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900">
                {key}
              </kbd>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
