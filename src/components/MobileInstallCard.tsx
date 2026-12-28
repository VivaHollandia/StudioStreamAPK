import { CheckCircle2, Download, Loader2, PlugZap, Smartphone } from 'lucide-react';
import { useMemo, useState } from 'react';
import { getApiBaseUrl, setApiBaseUrl } from '../lib/api';
import { downloadFileSafely } from '../lib/download';
import { formatBytes } from '../lib/media-utils';
import {
  buildMobileBundleDownloadUrl,
  isAiStudioPreviewUrl,
  isLoopbackHostname,
  normalizeMobileServerUrl,
} from '../lib/mobile-kit';

interface MobileInstallCardProps {
  isDesktopApp: boolean;
  onNotify: (msg: string, tone?: 'info' | 'error') => void;
}

export function MobileInstallCard({ isDesktopApp, onNotify }: MobileInstallCardProps) {
  const defaultServerUrl = useMemo(() => {
    const saved = getApiBaseUrl();
    if (saved) return saved;
    if (typeof window === 'undefined') return '';
    return window.location.origin;
  }, []);

  const [serverUrlDraft, setServerUrlDraft] = useState(defaultServerUrl);
  const [bundleBusy, setBundleBusy] = useState(false);
  const [testBusy, setTestBusy] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);

  const normalizedServerUrl = useMemo(
    () => normalizeMobileServerUrl(serverUrlDraft),
    [serverUrlDraft]
  );
  const isLocalOnlyUrl = useMemo(
    () => Boolean(normalizedServerUrl && isLoopbackHostname(normalizedServerUrl)),
    [normalizedServerUrl]
  );
  const isPreviewBridgeUrl = useMemo(
    () => Boolean(normalizedServerUrl && isAiStudioPreviewUrl(normalizedServerUrl)),
    [normalizedServerUrl]
  );

  function handleDownloadBundle() {
    if (serverUrlDraft.trim() && !normalizedServerUrl) {
      onNotify('Enter a valid http:// or https:// server URL, or leave it blank.', 'error');
      return;
    }
    setBundleBusy(true);
    const url = buildMobileBundleDownloadUrl(serverUrlDraft);
    void downloadFileSafely(url, 'StudyStream-Mobile-Kit.zip')
      .then((res) =>
        onNotify(
          `Downloaded ${res.filename} (${formatBytes(res.sizeBytes)}). Unzip and run Build-Android-APK or Build-iOS-App, or push to GitHub Actions.`
        )
      )
      .catch((err) =>
        onNotify(
          err instanceof Error ? err.message : 'Could not download Mobile App Kit.',
          'error'
        )
      )
      .finally(() => setBundleBusy(false));
  }

  function handleDownloadScript(
    platform: 'android-mac' | 'android-win' | 'ios-mac',
    filename: string
  ) {
    void downloadFileSafely(`/api/mobile/script/${platform}`, filename)
      .then(() => onNotify(`Downloaded ${filename}.`))
      .catch((err) =>
        onNotify(
          err instanceof Error ? err.message : `Could not download ${filename}.`,
          'error'
        )
      );
  }

  async function handleTestAndSaveServerUrl() {
    const trimmed = serverUrlDraft.trim();
    if (!trimmed) {
      setApiBaseUrl('');
      setTestResult({ ok: true, message: 'Reset to default same-origin server.' });
      onNotify('Reset API backend to default same-origin server.');
      return;
    }
    if (!normalizedServerUrl) {
      setTestResult({ ok: false, message: 'Enter a valid full http:// or https:// URL.' });
      return;
    }
    setTestBusy(true);
    setTestResult(null);
    try {
      const res = await fetch(`${normalizedServerUrl}/api/health`, {
        method: 'GET',
        cache: 'no-store',
        credentials: 'omit',
      });
      const contentType = (res.headers.get('content-type') || '').toLowerCase();
      if (!contentType.includes('application/json')) {
        throw new Error(
          'Endpoint returned HTML/non-JSON instead of API JSON (avoid AI Studio ais-dev preview URLs).'
        );
      }
      if (!res.ok) {
        throw new Error(`Health check failed (HTTP ${res.status}).`);
      }
      setApiBaseUrl(normalizedServerUrl);
      setTestResult({
        ok: true,
        message: 'Connected! Backend returned valid API JSON and has been saved for this app.',
      });
      onNotify('Verified & saved StudyStream backend URL.');
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Could not reach /api/health. Check HTTPS, CORS, and server status.';
      setTestResult({ ok: false, message: msg });
      onNotify(msg, 'error');
    } finally {
      setTestBusy(false);
    }
  }

  return (
    <section className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 p-6 space-y-5">
      <div className="space-y-4">
        <div className="flex items-start gap-3">
          <Smartphone
            className="w-5 h-5 text-blue-600 dark:text-blue-400 shrink-0 mt-0.5"
            aria-hidden="true"
          />
          <div className="space-y-1">
            <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-white">
              Mobile App Installers (Android .apk &amp; iOS .ipa)
            </h2>
            <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed max-w-3xl">
              Package StudyStream as a native Android <code className="font-mono">.apk</code> or
              iOS <code className="font-mono">.ipa</code> / Xcode app (Capacitor 7) — not a browser
              shortcut. The Android APK includes an embedded on-phone YouTube/video downloader (no
              cookies.txt or PC needed, saves to <code className="font-mono">Download/StudyStream</code>,
              and appears in YouTube&apos;s Share menu) plus a ready-to-run{' '}
              <code className="font-mono">Build StudyStream APK (on-phone downloads)</code> GitHub
              Actions workflow.
            </p>
            {isDesktopApp && (
              <p className="text-xs text-blue-700 dark:text-blue-300 leading-relaxed max-w-3xl pt-1">
                Open the StudyStream web app in your browser and go to{' '}
                <strong className="font-semibold">
                  Settings → Download Mobile App Kit (.zip)
                </strong>{' '}
                to export the latest native Android &amp; iOS project.
              </p>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 sm:pl-8">
          <button
            type="button"
            disabled={bundleBusy || isDesktopApp}
            onClick={handleDownloadBundle}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-xl bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-60 whitespace-nowrap cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" aria-hidden="true" />
            {bundleBusy ? 'Packaging Mobile Kit...' : 'Download Mobile App Kit (.zip)'}
          </button>
          <button
            type="button"
            onClick={() => handleDownloadScript('android-mac', 'Build-Android-APK.command')}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-xl border border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" aria-hidden="true" />
            Android .apk (Mac/Linux)
          </button>
          <button
            type="button"
            onClick={() => handleDownloadScript('android-win', 'Build-Android-APK.bat')}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-xl border border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" aria-hidden="true" />
            Android .apk (Windows)
          </button>
          <button
            type="button"
            onClick={() => handleDownloadScript('ios-mac', 'Build-iOS-App.command')}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-xl border border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" aria-hidden="true" />
            iOS .ipa (macOS)
          </button>
        </div>
      </div>

      {/* Connected backend API URL (tested live + saved in localStorage + baked into kit) */}
      <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200/80 dark:border-slate-800 space-y-3">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div className="space-y-1 max-w-xl">
            <label
              htmlFor="mobile-server-url"
              className="block text-xs font-semibold text-slate-800 dark:text-slate-200"
            >
              Connected Backend Server URL (baked into .apk / .ipa &amp; saved on device)
            </label>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {serverUrlDraft.trim() && !normalizedServerUrl ? (
                <span className="text-red-600 dark:text-red-400">
                  Enter a valid full <code className="font-mono">http://</code> or{' '}
                  <code className="font-mono">https://</code> URL.
                </span>
              ) : isPreviewBridgeUrl ? (
                <span className="text-amber-700 dark:text-amber-300">
                  AI Studio preview URLs (<code className="font-mono">ais-dev-*</code> /{' '}
                  <code className="font-mono">ais-pre-*</code>) redirect API calls to a browser
                  login bridge and will fail inside a native APK. Use a published public URL or a
                  self-hosted StudyStream server (Docker / Cloudflare Tunnel) instead.
                </span>
              ) : isLocalOnlyUrl ? (
                <span className="text-amber-700 dark:text-amber-300">
                  This URL is local to this computer, so it won&apos;t be embedded. Enter your
                  public StudyStream HTTPS URL (or LAN IP) so your phone can connect.
                </span>
              ) : normalizedServerUrl ? (
                'Point the APK/IPA at a server where GET /api/health returns JSON without a login redirect.'
              ) : (
                'Leave blank to use same-origin /api routes on web & desktop.'
              )}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <input
              id="mobile-server-url"
              type="url"
              value={serverUrlDraft}
              onChange={(e) => {
                setServerUrlDraft(e.target.value);
                setTestResult(null);
              }}
              placeholder="https://your-studystream-server.example.com"
              className="w-full sm:w-80 px-3 py-2 text-xs font-mono rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
            />
            <button
              type="button"
              disabled={testBusy}
              onClick={() => void handleTestAndSaveServerUrl()}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-60 whitespace-nowrap cursor-pointer"
            >
              {testBusy ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <PlugZap className="w-3.5 h-3.5" aria-hidden="true" />
              )}
              Test &amp; Save
            </button>
          </div>
        </div>

        {testResult && (
          <p
            role="status"
            className={`text-xs flex items-center gap-1.5 ${
              testResult.ok
                ? 'text-emerald-700 dark:text-emerald-400'
                : 'text-red-600 dark:text-red-400'
            }`}
          >
            {testResult.ok && <CheckCircle2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />}
            <span>{testResult.message}</span>
          </p>
        )}
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
        <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200/80 dark:border-slate-800 space-y-1.5">
          <p className="font-semibold text-slate-900 dark:text-white">
            Option 1: Build .apk / .ipa Locally (Double-Click)
          </p>
          <p className="text-slate-600 dark:text-slate-400 leading-relaxed">
            Download <strong className="font-semibold">StudyStream-Mobile-Kit.zip</strong>, unzip
            it, and run <code className="font-mono">Build-Android-APK.bat</code> (Windows) or{' '}
            <code className="font-mono">Build-Android-APK.command</code> (Mac/Linux) with Java 21 +
            Android Studio to output{' '}
            <code className="font-mono">release/StudyStream-Android.apk</code>. On macOS with
            Xcode, run <code className="font-mono">Build-iOS-App.command</code> to output{' '}
            <code className="font-mono">release/StudyStream-iOS.ipa</code> and open Xcode.
          </p>
        </div>
        <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200/80 dark:border-slate-800 space-y-1.5">
          <p className="font-semibold text-slate-900 dark:text-white">
            Option 2: Cloud Build, Test &amp; Release (.apk &amp; .ipa via GitHub)
          </p>
          <p className="text-slate-600 dark:text-slate-400 leading-relaxed">
            Push this project to GitHub and open the <strong className="font-semibold">Actions</strong>{' '}
            tab →{' '}
            <strong className="font-semibold">Build, Test &amp; Release StudyStream iOS IPA</strong>{' '}
            (defaults to artifact-only so you can test <code className="font-mono">StudyStream-iOS.ipa</code>{' '}
            on iPhone via AltStore / SideStore / Sideloadly before publishing) or{' '}
            <strong className="font-semibold">Build &amp; Release StudyStream Android APK</strong>.
          </p>
        </div>
      </div>

      <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
        Recommended backend for mobile APKs: deploy the included{' '}
        <code className="font-mono">Dockerfile</code> (or run your local server behind Cloudflare
        Tunnel / Tailscale Funnel) for a stable HTTPS URL with no cookie-bridge redirect. For
        bundled APKs, you can also build with{' '}
        <code className="font-mono">VITE_API_BASE_URL=https://your-server</code> or paste it into{' '}
        <strong className="font-semibold">Test &amp; Save</strong> above.
      </p>
    </section>
  );
}
