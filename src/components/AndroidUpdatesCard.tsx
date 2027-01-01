import {
  AlertCircle,
  ArrowDownToLine,
  CheckCircle2,
  Loader2,
  RefreshCw,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { useI18n } from '../lib/i18n';
import { formatBytes } from '../lib/media-utils';
import {
  checkForGitHubReleaseUpdate,
  downloadAndInstallAppUpdate,
  getBuiltAppVersion,
  getConfiguredUpdateRepo,
  getDefaultGitHubRepo,
  getDesktopUpdaterPlatform,
  getInstalledAppVersion,
  isDesktopUpdaterAvailable,
  isNativeAndroidUpdaterAvailable,
  parseGitHubRepo,
  setConfiguredUpdateRepo,
  subscribeUpdateProgress,
  type AndroidUpdateProgressEvent,
  type GitHubUpdateCheckResult,
} from '../lib/native-android-updater';

interface AndroidUpdatesCardProps {
  onNotify: (msg: string, tone?: 'info' | 'error') => void;
}

export function AndroidUpdatesCard({ onNotify }: AndroidUpdatesCardProps) {
  const { t } = useI18n();
  const nativeAndroidUpdater = isNativeAndroidUpdaterAvailable();
  const desktopUpdater = isDesktopUpdaterAvailable();
  const desktopPlatform = getDesktopUpdaterPlatform();
  const updaterStatusLabel = nativeAndroidUpdater
    ? 'In-app Android APK installer ready'
    : desktopUpdater
      ? desktopPlatform === 'win32'
        ? 'In-app Windows (.exe) auto-updater ready'
        : desktopPlatform === 'darwin'
          ? 'In-app macOS (.dmg) updater ready'
          : 'In-app Desktop auto-updater ready'
      : 'GitHub Releases check ready';
  const updaterDescription = desktopUpdater
    ? desktopPlatform === 'win32'
      ? 'StudyStream checks your GitHub Releases for new Windows (.exe) builds and downloads & launches upgrades directly on your PC.'
      : desktopPlatform === 'darwin'
        ? 'StudyStream checks your GitHub Releases for new macOS (.dmg) builds and downloads & opens the installer directly on your Mac.'
        : 'StudyStream checks your GitHub Releases for new desktop builds and downloads updates directly on your computer.'
    : t.updateSectionDesc;
  const [installedVersion, setInstalledVersion] = useState<string>(() => getBuiltAppVersion());
  const [repoInput, setRepoInput] = useState<string>(() => getConfiguredUpdateRepo());
  const [checking, setChecking] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [progress, setProgress] = useState<AndroidUpdateProgressEvent | null>(null);
  const [result, setResult] = useState<GitHubUpdateCheckResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void getInstalledAppVersion().then((info) => {
      if (info?.versionName) setInstalledVersion(info.versionName);
    });
    return subscribeUpdateProgress((evt) => {
      setProgress(evt);
      if (evt.status === 'installing' || evt.status === 'error') {
        setInstalling(false);
      }
    });
  }, []);

  async function handleCheck() {
    const candidate = repoInput.trim() || getDefaultGitHubRepo();
    const parsed = parseGitHubRepo(candidate);
    if (!parsed) {
      setError('Enter your GitHub repository as owner/repo (for example: VivaHollandia/StudioStreamAPK).');
      return;
    }
    setConfiguredUpdateRepo(parsed);
    setRepoInput(parsed);
    setError(null);
    setChecking(true);
    try {
      const check = await checkForGitHubReleaseUpdate(parsed);
      setResult(check);
      if (check.updateAvailable) {
        onNotify(`${t.updateAvailableTitle}: v${check.latestVersion}`);
      } else if (check.repoNotAccessible) {
        const msg =
          'GitHub repo is Private or not found. Switch the repository to Public on GitHub (Settings → General → Danger Zone → Make public) so StudyStream can check for updates.';
        setError(msg);
        onNotify(msg, 'error');
      } else if (check.noReleasesYet) {
        onNotify(
          desktopUpdater
            ? 'No GitHub Releases published yet. Run the Desktop (.dmg & .exe) workflow to publish your first release.'
            : 'No GitHub Releases published yet. Run the Android APK workflow to publish your first release.'
        );
      } else {
        onNotify(t.updateUpToDate);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not check GitHub Releases.';
      setError(msg);
      onNotify(msg, 'error');
    } finally {
      setChecking(false);
    }
  }

  async function handleInstall() {
    const downloadUrl = result?.assetUrl || result?.apkUrl;
    if (!downloadUrl) return;
    setError(null);
    setInstalling(true);
    setProgress({
      status: 'downloading',
      progress: 5,
      downloadedBytes: 0,
      totalBytes: result?.assetSize || result?.apkSize || 0,
      message: t.updateDownloading,
    });
    try {
      const res = await downloadAndInstallAppUpdate(
        downloadUrl,
        result?.assetName || result?.apkName
      );
      if (res.status === 'permission_required') {
        setInstalling(false);
        setProgress(null);
        const msg =
          res.message ||
          'Allow StudyStream to install updates in Android Settings, then tap Update Now again.';
        setError(msg);
        onNotify(msg);
      } else if (res.status === 'signature_mismatch') {
        setInstalling(false);
        setProgress(null);
        const msg =
          res.message ||
          'Signing key changed. The APK was saved to Downloads — uninstall the current app once, then install the downloaded APK.';
        setError(msg);
        onNotify(msg, 'error');
      } else if (res.status === 'opened_installer') {
        setInstalling(false);
        setProgress(null);
        onNotify(
          res.message ||
            'Opened macOS installer (.dmg). Drag StudyStream into Applications and relaunch.'
        );
      } else if (res.status === 'browser_download') {
        setInstalling(false);
        setProgress(null);
        onNotify(`Downloading ${result?.assetName || result?.apkName || 'StudyStream installer'}...`);
      } else {
        onNotify(
          res.message ||
            (desktopUpdater ? 'Launching desktop installer...' : 'Opening Android installer...')
        );
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Update download failed.';
      setInstalling(false);
      setError(msg);
      onNotify(msg, 'error');
    }
  }

  return (
    <section className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 p-6 space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
        <div className="flex items-start gap-3">
          <RefreshCw
            className="w-5 h-5 text-blue-600 dark:text-blue-400 shrink-0 mt-0.5"
            aria-hidden="true"
          />
          <div className="space-y-1">
            <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-white">
              {t.updateSectionTitle}
            </h2>
            <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed max-w-2xl">
              {updaterDescription}
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              <span>Installed version</span>{' '}
              <span className="font-mono font-semibold text-slate-800 dark:text-slate-200 tabular-nums">
                v{installedVersion}
              </span>
              <span className="mx-1.5" aria-hidden="true">·</span>
              <span>{updaterStatusLabel}</span>
            </p>
          </div>
        </div>

        <button
          type="button"
          disabled={checking || installing}
          onClick={() => void handleCheck()}
          className="inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-semibold rounded-xl bg-slate-900 dark:bg-white text-white dark:text-slate-900 hover:opacity-90 disabled:opacity-50 transition-opacity whitespace-nowrap shrink-0 cursor-pointer"
        >
          {checking ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
          ) : (
            <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
          )}
          {checking ? t.updateCheckingBtn : t.updateCheckBtn}
        </button>
      </div>

      <div className="flex flex-col sm:flex-row sm:items-center gap-3">
        <label
          htmlFor="github-updates-repo"
          className="text-xs font-semibold text-slate-700 dark:text-slate-300 whitespace-nowrap"
        >
          GitHub Repo
        </label>
        <input
          id="github-updates-repo"
          type="text"
          dir="ltr"
          value={repoInput}
          onChange={(e) => setRepoInput(e.target.value)}
          onBlur={() => {
            const parsed = parseGitHubRepo(repoInput);
            if (parsed) {
              setConfiguredUpdateRepo(parsed);
              setRepoInput(parsed);
            }
          }}
          placeholder="VivaHollandia/StudioStreamAPK"
          className="w-full sm:max-w-sm px-3.5 py-2 text-xs font-mono rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-600"
        />
      </div>

      {error && (
        <div
          role="alert"
          className="flex items-start gap-2 p-3 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300"
        >
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      {installing && progress && (
        <div className="rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 p-3.5 space-y-2">
          <div className="flex items-center justify-between text-xs">
            <span className="inline-flex items-center gap-2 font-semibold text-slate-800 dark:text-slate-200">
              <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-600" aria-hidden="true" />
              {progress.message || t.updateDownloading}
            </span>
            <span className="font-mono font-semibold text-blue-600 dark:text-blue-400 tabular-nums">
              {progress.progress}%
            </span>
          </div>
          <div className="h-2 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
            <div
              className="h-full bg-blue-600 rounded-full transition-all duration-200"
              style={{ width: `${Math.max(4, Math.min(100, progress.progress))}%` }}
            />
          </div>
        </div>
      )}

      {result && !error && (
        <div className="rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200/80 dark:border-slate-800 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1 min-w-0">
            <div className="flex items-center gap-2 text-xs font-semibold text-slate-900 dark:text-white">
              {result.updateAvailable ? (
                <ArrowDownToLine className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" aria-hidden="true" />
              ) : (
                <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" aria-hidden="true" />
              )}
              <span>
                {result.updateAvailable
                  ? `${t.updateAvailableTitle} — v${result.latestVersion}`
                  : result.noReleasesYet
                    ? 'No GitHub Releases published yet'
                    : `${t.updateUpToDate} (v${result.latestVersion})`}
              </span>
            </div>
            {result.apkName && (
              <p className="text-[11px] text-slate-500 dark:text-slate-400 font-mono truncate">
                {result.apkName}
                {result.apkSize ? ` · ${formatBytes(result.apkSize)}` : ''}
              </p>
            )}
          </div>

          {result.updateAvailable && result.apkUrl && (
            <button
              type="button"
              disabled={installing}
              onClick={() => void handleInstall()}
              className="inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-semibold rounded-xl bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <ArrowDownToLine className="w-3.5 h-3.5" aria-hidden="true" />
              {t.updateNowBtn}
            </button>
          )}
        </div>
      )}
    </section>
  );
}
