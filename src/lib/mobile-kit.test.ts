import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildCapacitorConfig,
  buildMobileBundleDownloadUrl,
  isAiStudioPreviewUrl,
  isLoopbackHostname,
  isSafeAppId,
  normalizeMobileServerUrl,
  resolveApiUrlWithBase,
} from './mobile-kit.ts';

test('isSafeAppId accepts valid reverse-domain bundle IDs and rejects invalid ones', () => {
  assert.equal(isSafeAppId('com.studystream.app'), true);
  assert.equal(isSafeAppId('org.example.study_stream'), true);
  assert.equal(isSafeAppId('studystream'), false);
  assert.equal(isSafeAppId('com.study stream.app'), false);
  assert.equal(isSafeAppId('../evil.app'), false);
  assert.equal(isSafeAppId(''), false);
});

test('isLoopbackHostname detects localhost and loopback targets', () => {
  assert.equal(isLoopbackHostname('http://localhost:3000'), true);
  assert.equal(isLoopbackHostname('http://127.0.0.1:41234/'), true);
  assert.equal(isLoopbackHostname('http://0.0.0.0:3000'), true);
  assert.equal(isLoopbackHostname('http://[::1]:3000'), true);
  assert.equal(isLoopbackHostname('https://app.localhost:3000'), true);
  assert.equal(isLoopbackHostname('https://studystream.example.com'), false);
  assert.equal(isLoopbackHostname('http://192.168.1.42:3000'), false);
  assert.equal(isLoopbackHostname(''), false);
});

test('normalizeMobileServerUrl accepts only safe http/https URLs and strips trailing slash and hash', () => {
  assert.equal(
    normalizeMobileServerUrl('  https://studystream.example.com/#settings  '),
    'https://studystream.example.com'
  );
  assert.equal(
    normalizeMobileServerUrl('http://192.168.1.42:3000/'),
    'http://192.168.1.42:3000'
  );
  assert.equal(normalizeMobileServerUrl('javascript:alert(1)'), null);
  assert.equal(normalizeMobileServerUrl('file:///etc/passwd'), null);
  assert.equal(normalizeMobileServerUrl('https://evil.com/\nfoo'), null);
  assert.equal(normalizeMobileServerUrl('not-a-url'), null);
  assert.equal(normalizeMobileServerUrl('   '), null);
});

test('buildCapacitorConfig sets server URL safely and only enables cleartext for http', () => {
  const standalone = buildCapacitorConfig();
  assert.equal(standalone.appId, 'com.studystream.app');
  assert.equal(standalone.appName, 'StudyStream');
  assert.equal(standalone.webDir, 'dist');
  assert.equal(standalone.server, undefined);
  assert.equal(standalone.android.allowMixedContent, false);
  assert.equal(standalone.android.adjustMarginsForEdgeToEdge, 'force');
  assert.equal(standalone.ios.contentInset, 'never');
  assert.equal(standalone.ios.scrollEnabled, true);
  assert.equal(standalone.ios.preferredContentMode, 'mobile');

  const httpsCfg = buildCapacitorConfig({ serverUrl: 'https://studystream.example.com/' });
  assert.deepEqual(httpsCfg.server, {
    url: 'https://studystream.example.com',
    cleartext: false,
  });
  assert.equal(httpsCfg.android.allowMixedContent, false);

  const httpCfg = buildCapacitorConfig({ serverUrl: 'http://192.168.1.10:3000/' });
  assert.deepEqual(httpCfg.server, {
    url: 'http://192.168.1.10:3000',
    cleartext: true,
  });
  assert.equal(httpCfg.android.allowMixedContent, true);
});

test('buildMobileBundleDownloadUrl omits loopback URLs and encodes valid external URLs', () => {
  assert.equal(buildMobileBundleDownloadUrl('http://localhost:3000'), '/api/mobile/bundle');
  assert.equal(buildMobileBundleDownloadUrl(''), '/api/mobile/bundle');
  assert.equal(
    buildMobileBundleDownloadUrl('https://studystream.example.com/'),
    '/api/mobile/bundle?serverUrl=https%3A%2F%2Fstudystream.example.com'
  );
});

test('isAiStudioPreviewUrl flags ais-dev and ais-pre run.app preview hosts', () => {
  assert.equal(
    isAiStudioPreviewUrl('https://ais-dev-w3cknmeyfls4b2rc4jjw66-1020031198640.europe-west2.run.app'),
    true
  );
  assert.equal(
    isAiStudioPreviewUrl('https://ais-pre-w3cknmeyfls4b2rc4jjw66-1020031198640.europe-west2.run.app'),
    true
  );
  assert.equal(isAiStudioPreviewUrl('https://studystream-prod.run.app'), false);
  assert.equal(isAiStudioPreviewUrl('https://studystream.example.com'), false);
});

test('resolveApiUrlWithBase joins relative API paths cleanly when a remote base URL is configured', () => {
  assert.equal(resolveApiUrlWithBase('/api/settings', ''), '/api/settings');
  assert.equal(
    resolveApiUrlWithBase('/api/settings', 'https://studystream.example.com/'),
    'https://studystream.example.com/api/settings'
  );
  assert.equal(
    resolveApiUrlWithBase('api/youtube/metadata', 'https://studystream.example.com'),
    'https://studystream.example.com/api/youtube/metadata'
  );
  assert.equal(
    resolveApiUrlWithBase('https://cdn.example.com/video.mp4', 'https://studystream.example.com'),
    'https://cdn.example.com/video.mp4'
  );
});

test('extractFirstMediaUrl extracts clean URLs from Android Share menu text across YouTube, TikTok, Instagram, Facebook, and Snapchat', async () => {
  const { extractFirstMediaUrl, isNativeAndroidDownloaderAvailable } = await import(
    './native-android-downloader.ts'
  );
  assert.equal(isNativeAndroidDownloaderAvailable(), false);
  assert.equal(
    extractFirstMediaUrl('React JS Course https://youtu.be/dQw4w9WgXcQ?si=abc123.'),
    'https://youtu.be/dQw4w9WgXcQ?si=abc123'
  );
  assert.equal(
    extractFirstMediaUrl('https://youtube.com/playlist?list=PLYyqC4bNbCIdSZ-JayMLl4WO2Cr995vyS'),
    'https://youtube.com/playlist?list=PLYyqC4bNbCIdSZ-JayMLl4WO2Cr995vyS'
  );
  assert.equal(
    extractFirstMediaUrl('Check out this TikTok! https://vm.tiktok.com/ZGe123456/'),
    'https://vm.tiktok.com/ZGe123456/'
  );
  assert.equal(
    extractFirstMediaUrl('Watch this Reel https://www.instagram.com/reel/C8x123abc/?igsh=xyz'),
    'https://www.instagram.com/reel/C8x123abc/?igsh=xyz'
  );
  assert.equal(
    extractFirstMediaUrl('Shared from Facebook https://www.facebook.com/share/r/1A2B3C4D/'),
    'https://www.facebook.com/share/r/1A2B3C4D/'
  );
  assert.equal(
    extractFirstMediaUrl('Spotlight video https://www.snapchat.com/spotlight/W7_EDlXWTBiXAEEniNoMPwAAY'),
    'https://www.snapchat.com/spotlight/W7_EDlXWTBiXAEEniNoMPwAAY'
  );
  assert.equal(extractFirstMediaUrl('javascript:alert(1)'), null);
  assert.equal(extractFirstMediaUrl('no link here'), null);
});

test('resolveSupportedLanguage and isRtlLanguage normalize phone BCP-47 tags accurately', async () => {
  const { isRtlLanguage, resolveSupportedLanguage } = await import('./native-android-locale.ts');
  assert.equal(resolveSupportedLanguage('ar-SA'), 'ar');
  assert.equal(resolveSupportedLanguage('ar_EG'), 'ar');
  assert.equal(resolveSupportedLanguage('nl-NL'), 'nl');
  assert.equal(resolveSupportedLanguage('fr-BE'), 'fr');
  assert.equal(resolveSupportedLanguage('de-DE'), 'de');
  assert.equal(resolveSupportedLanguage('es-MX'), 'es');
  assert.equal(resolveSupportedLanguage('tr-TR'), 'tr');
  assert.equal(resolveSupportedLanguage('en-GB'), 'en');
  assert.equal(resolveSupportedLanguage('ja-JP'), 'en');
  assert.equal(resolveSupportedLanguage(''), 'en');
  assert.equal(isRtlLanguage('ar'), true);
  assert.equal(isRtlLanguage('en'), false);
  assert.equal(isRtlLanguage('nl'), false);
});

test('setup-android-native.mjs idempotently injects Java plugins, Per-App Language locales_config, Share intent, minSdk 24, and youtubedl-android deps', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { applyAndroidNativePatch } = await import('../../scripts/setup-android-native.mjs');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-android-patch-'));
  try {
    const androidDir = path.join(tmpDir, 'android');
    const appDir = path.join(androidDir, 'app');
    const mainDir = path.join(appDir, 'src', 'main');
    fs.mkdirSync(mainDir, { recursive: true });

    fs.writeFileSync(
      path.join(androidDir, 'build.gradle'),
      'allprojects {\n    repositories {\n        google()\n    }\n}\n',
      'utf8'
    );
    fs.writeFileSync(
      path.join(androidDir, 'variables.gradle'),
      'ext {\n    minSdkVersion = 23\n    compileSdkVersion = 35\n    targetSdkVersion = 35\n}\n',
      'utf8'
    );
    fs.writeFileSync(
      path.join(appDir, 'build.gradle'),
      'apply plugin: "com.android.application"\nandroid {\n    compileSdk 35\n}\ndependencies {\n}\n',
      'utf8'
    );
    fs.writeFileSync(
      path.join(mainDir, 'AndroidManifest.xml'),
      `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">
    <application android:label="@string/app_name">
        <activity android:name=".MainActivity" android:exported="true">
            <intent-filter>
                <action android:name="android.intent.action.MAIN" />
                <category android:name="android.intent.category.LAUNCHER" />
            </intent-filter>
        </activity>
    </application>
</manifest>
`,
      'utf8'
    );

    const first = applyAndroidNativePatch({
      rootDir: process.cwd(),
      androidDir,
      nativeSrcDir: path.resolve(process.cwd(), 'android-native'),
    });
    assert.equal(first.hasKeystore, false);
    assert.deepEqual(first.abis, ['arm64-v8a']);

    // Run a second time to verify idempotency (no duplicate blocks, localeConfig, or intent-filters)
    applyAndroidNativePatch({
      rootDir: process.cwd(),
      androidDir,
      nativeSrcDir: path.resolve(process.cwd(), 'android-native'),
    });

    const javaDir = path.join(mainDir, 'java', 'com', 'studystream', 'app');
    assert.equal(fs.existsSync(path.join(javaDir, 'StudyStreamDownloaderPlugin.java')), true);
    assert.equal(fs.existsSync(path.join(javaDir, 'StudyStreamLocalePlugin.java')), true);
    assert.equal(fs.existsSync(path.join(javaDir, 'StudyStreamUpdaterPlugin.java')), true);
    assert.equal(fs.existsSync(path.join(javaDir, 'StudyStreamOnPhoneStudioPlugin.java')), true);
    assert.equal(fs.existsSync(path.join(javaDir, 'MainActivity.java')), true);

    const localesXmlPath = path.join(mainDir, 'res', 'xml', 'locales_config.xml');
    assert.equal(fs.existsSync(localesXmlPath), true);
    const localesXml = fs.readFileSync(localesXmlPath, 'utf8');
    assert.match(localesXml, /<locale android:name="en" \/>/);
    assert.match(localesXml, /<locale android:name="ar" \/>/);
    assert.match(localesXml, /<locale android:name="nl" \/>/);

    const filePathsXml = fs.readFileSync(path.join(mainDir, 'res', 'xml', 'file_paths.xml'), 'utf8');
    assert.match(filePathsXml, /<cache-path name="studystream_updates" path="updates\/" \/>/);

    assert.equal(fs.existsSync(path.join(mainDir, 'res', 'values', 'strings.xml')), true);
    const defaultStrings = fs.readFileSync(path.join(mainDir, 'res', 'values', 'strings.xml'), 'utf8');
    assert.match(defaultStrings, /name="studystream_share_label"/);
    assert.equal(fs.existsSync(path.join(mainDir, 'res', 'values-ar', 'strings.xml')), true);
    assert.equal(fs.existsSync(path.join(mainDir, 'res', 'values-nl', 'strings.xml')), true);

    const manifestOut = fs.readFileSync(path.join(mainDir, 'AndroidManifest.xml'), 'utf8');
    assert.doesNotMatch(manifestOut, /android:extractNativeLibs=/);
    assert.match(manifestOut, /android:requestLegacyExternalStorage="true"/);
    assert.equal(manifestOut.match(/android:localeConfig="@xml\/locales_config"/g)?.length, 1);
    assert.equal(manifestOut.match(/android:supportsRtl="true"/g)?.length, 1);
    assert.match(manifestOut, /android\.permission\.WAKE_LOCK/);
    assert.match(manifestOut, /android\.permission\.REQUEST_INSTALL_PACKAGES/);
    assert.equal(manifestOut.match(/android\.intent\.action\.SEND/g)?.length, 1);
    assert.match(manifestOut, /android:label="@string\/studystream_share_label"/);

    const varsGradleOut = fs.readFileSync(path.join(androidDir, 'variables.gradle'), 'utf8');
    assert.match(varsGradleOut, /minSdkVersion = 24/);

    const appGradleOut = fs.readFileSync(path.join(appDir, 'build.gradle'), 'utf8');
    assert.match(appGradleOut, /minSdkVersion 24/);
    assert.match(appGradleOut, /versionCode \d+/);
    assert.match(appGradleOut, /versionName "[0-9]+\.[0-9]+\.[0-9]+"/);
    assert.match(appGradleOut, /io\.github\.junkfood02\.youtubedl-android:library:0\.18\.1/);
    assert.match(appGradleOut, /io\.github\.junkfood02\.youtubedl-android:ffmpeg:0\.18\.1/);
    assert.match(appGradleOut, /useLegacyPackaging = true/);
    assert.match(appGradleOut, /abiFilters 'arm64-v8a'/);
    assert.equal(appGradleOut.match(/StudyStream native on-phone downloader START/g)?.length, 1);

    const rootGradleOut = fs.readFileSync(path.join(androidDir, 'build.gradle'), 'utf8');
    assert.match(rootGradleOut, /mavenCentral\(\)/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('native-android-locale bridge detects phone system locale, syncs Per-App Language Settings, and receives live localeChanged events', async () => {
  const {
    getNativeAndroidLocale,
    isNativeAndroidLocaleAvailable,
    openAndroidAppLanguageSettings,
    resolveSupportedLanguage,
    setNativeAndroidAppLocale,
    subscribeNativeLocaleChange,
  } = await import('./native-android-locale.ts');

  const g = globalThis as unknown as { window?: Record<string, unknown> };
  const prevWindow = g.window;

  let currentLocale = {
    languageTag: 'ar-SA',
    systemLanguageTag: 'ar-SA',
    source: 'system' as 'system' | 'app_settings',
    supportsPerAppLanguage: true,
  };
  const listeners: Array<(info: typeof currentLocale) => void> = [];
  let openedSettingsCount = 0;

  try {
    g.window = {
      Capacitor: {
        isNativePlatform: () => true,
        getPlatform: () => 'android',
        Plugins: {
          StudyStreamLocale: {
            getLocale: async () => ({ ...currentLocale }),
            setAppLocale: async ({ languageTag }: { languageTag: string }) => {
              if (!languageTag) {
                currentLocale = {
                  ...currentLocale,
                  languageTag: currentLocale.systemLanguageTag,
                  source: 'system',
                };
              } else {
                currentLocale = {
                  ...currentLocale,
                  languageTag,
                  source: 'app_settings',
                };
              }
              return { ...currentLocale };
            },
            openAppLanguageSettings: async () => {
              openedSettingsCount += 1;
              return { opened: true, mode: 'app_locale' as const };
            },
            addListener: (_event: string, fn: (info: typeof currentLocale) => void) => {
              listeners.push(fn);
              return {
                remove: () => {
                  const idx = listeners.indexOf(fn);
                  if (idx >= 0) listeners.splice(idx, 1);
                },
              };
            },
          },
        },
      },
    };

    assert.equal(isNativeAndroidLocaleAvailable(), true);

    // 1. Auto-detect phone system language (Arabic)
    const initial = await getNativeAndroidLocale();
    assert.equal(initial?.source, 'system');
    assert.equal(resolveSupportedLanguage(initial?.languageTag), 'ar');

    // 2. Open Android Settings -> Apps -> StudyStream -> Language
    const openRes = await openAndroidAppLanguageSettings();
    assert.deepEqual(openRes, { opened: true, mode: 'app_locale' });
    assert.equal(openedSettingsCount, 1);

    // 3. Receive live localeChanged event when user picks Dutch in Phone Settings -> Apps
    const received: string[] = [];
    const unsub = subscribeNativeLocaleChange((info) => {
      received.push(`${info.source}:${resolveSupportedLanguage(info.languageTag)}`);
    });
    assert.equal(listeners.length, 1);
    listeners[0]({
      languageTag: 'nl-NL',
      systemLanguageTag: 'ar-SA',
      source: 'app_settings',
      supportsPerAppLanguage: true,
    });
    assert.deepEqual(received, ['app_settings:nl']);
    unsub();

    // 4. Sync in-app language change back to Android 13+ Per-App Language Settings
    const setFr = await setNativeAndroidAppLocale('fr');
    assert.equal(setFr?.source, 'app_settings');
    assert.equal(resolveSupportedLanguage(setFr?.languageTag), 'fr');

    const resetAuto = await setNativeAndroidAppLocale('auto');
    assert.equal(resetAuto?.source, 'system');
    assert.equal(resolveSupportedLanguage(resetAuto?.languageTag), 'ar');
  } finally {
    if (prevWindow === undefined) {
      delete g.window;
    } else {
      g.window = prevWindow;
    }
  }
});

test('native-android-updater validates GitHub repos/APK URLs, compares versions, and runs native update flow', async () => {
  const {
    checkForGitHubReleaseUpdate,
    compareVersions,
    downloadAndInstallAndroidUpdate,
    getConfiguredUpdateRepo,
    getDefaultGitHubRepo,
    getInstalledAppVersion,
    isAllowedGitHubApkUrl,
    isNativeAndroidUpdaterAvailable,
    parseGitHubRepo,
    subscribeUpdateProgress,
  } = await import('./native-android-updater.ts');

  assert.equal(getDefaultGitHubRepo(), 'VivaHollandia/StudioStreamAPK');
  assert.equal(getConfiguredUpdateRepo(), 'VivaHollandia/StudioStreamAPK');
  assert.equal(parseGitHubRepo('octocat/studystream'), 'octocat/studystream');
  assert.equal(parseGitHubRepo('https://github.com/VivaHollandia/StudioStreamAPK/'), 'VivaHollandia/StudioStreamAPK');
  assert.equal(parseGitHubRepo('https://github.com/octocat/studystream.git'), 'octocat/studystream');
  assert.equal(parseGitHubRepo('https://evil.com/octocat/studystream'), null);
  assert.equal(parseGitHubRepo('invalid-repo'), null);

  assert.equal(compareVersions('v1.2.0', '1.1.0'), 1);
  assert.equal(compareVersions('1.1.0', '1.1.0'), 0);
  assert.equal(compareVersions('1.0.9', '1.1.0'), -1);

  assert.equal(
    isAllowedGitHubApkUrl('https://github.com/octocat/studystream/releases/download/v1.2.0/StudyStream.apk'),
    true
  );
  assert.equal(
    isAllowedGitHubApkUrl('https://objects.githubusercontent.com/github-production-release-asset/app.apk'),
    true
  );
  assert.equal(isAllowedGitHubApkUrl('http://github.com/octocat/app.apk'), false);
  assert.equal(isAllowedGitHubApkUrl('https://evil.example.com/fake.apk'), false);

  const g = globalThis as unknown as { window?: Record<string, unknown> };
  const prevWindow = g.window;
  const progressListeners: Array<(evt: { status: 'downloading' | 'installing' | 'error'; progress: number; downloadedBytes: number; totalBytes: number; message: string }) => void> = [];

  try {
    g.window = {
      Capacitor: {
        isNativePlatform: () => true,
        getPlatform: () => 'android',
        Plugins: {
          StudyStreamUpdater: {
            getAppVersion: async () => ({
              packageName: 'com.studystream.app',
              versionName: '1.1.0',
              versionCode: 10100,
            }),
            checkForUpdate: async ({ repo }: { repo: string }) => ({
              updateAvailable: true,
              currentVersion: '1.1.0',
              currentVersionCode: 10100,
              latestVersion: '1.2.0',
              tagName: 'v1.2.0',
              releaseName: `StudyStream ${repo} v1.2.0`,
              apkUrl: `https://github.com/${repo}/releases/download/v1.2.0/StudyStream-Android-OnPhone.apk`,
              apkName: 'StudyStream-Android-OnPhone.apk',
              apkSize: 82_000_000,
            }),
            downloadAndInstallUpdate: async () => {
              for (const fn of progressListeners) {
                fn({
                  status: 'downloading',
                  progress: 55,
                  downloadedBytes: 45_000_000,
                  totalBytes: 82_000_000,
                  message: 'Downloading update...',
                });
              }
              return { status: 'installing' as const, fileName: 'StudyStream-Android-OnPhone.apk', bytes: 82_000_000 };
            },
            addListener: (_event: string, fn: (evt: { status: 'downloading' | 'installing' | 'error'; progress: number; downloadedBytes: number; totalBytes: number; message: string }) => void) => {
              progressListeners.push(fn);
              return { remove: () => {} };
            },
          },
        },
      },
    };

    assert.equal(isNativeAndroidUpdaterAvailable(), true);
    const ver = await getInstalledAppVersion();
    assert.equal(ver.versionName, '1.1.0');

    const check = await checkForGitHubReleaseUpdate('octocat/studystream');
    assert.equal(check.updateAvailable, true);
    assert.equal(check.latestVersion, '1.2.0');

    const seenPct: number[] = [];
    const unsub = subscribeUpdateProgress((evt) => seenPct.push(evt.progress));
    const installRes = await downloadAndInstallAndroidUpdate(check.apkUrl!, check.apkName);
    assert.equal(installRes.status, 'installing');
    assert.deepEqual(seenPct, [55]);
    unsub();

    await assert.rejects(
      () => downloadAndInstallAndroidUpdate('https://evil.example.com/bad.apk'),
      /Blocked unsafe APK/
    );
  } finally {
    if (prevWindow === undefined) {
      delete g.window;
    } else {
      g.window = prevWindow;
    }
  }
});

test('setup-ios-native.mjs idempotently configures Info.plist, 7 languages, Files sharing, audio mode, and Xcode project versions', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { applyIosNativePatch, SUPPORTED_IOS_LOCALES } = await import('../../scripts/setup-ios-native.mjs');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-ios-patch-'));
  try {
    const iosDir = path.join(tmpDir, 'ios');
    const appDir = path.join(iosDir, 'App', 'App');
    const xcodeProjDir = path.join(iosDir, 'App', 'App.xcodeproj');
    fs.mkdirSync(appDir, { recursive: true });
    fs.mkdirSync(xcodeProjDir, { recursive: true });

    fs.writeFileSync(
      path.join(appDir, 'Info.plist'),
      `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
\t<key>CFBundleDisplayName</key>
\t<string>App</string>
\t<key>CFBundleIdentifier</key>
\t<string>com.studystream.app</string>
\t<key>CFBundleShortVersionString</key>
\t<string>1.0</string>
\t<key>CFBundleVersion</key>
\t<string>1</string>
</dict>
</plist>
`,
      'utf8'
    );

    fs.writeFileSync(
      path.join(xcodeProjDir, 'project.pbxproj'),
      `buildSettings = {\n\t\t\t\tCURRENT_PROJECT_VERSION = 1;\n\t\t\t\tMARKETING_VERSION = 1.0;\n\t\t\t};\n`,
      'utf8'
    );

    const first = applyIosNativePatch({
      rootDir: process.cwd(),
      iosDir,
      versionName: '1.1.4',
      buildNumber: 10104,
      allowHttp: false,
    });
    assert.equal(first.versionName, '1.1.4');
    assert.equal(first.buildNumber, '10104');
    assert.equal(first.allowHttp, false);
    assert.deepEqual(first.locales, SUPPORTED_IOS_LOCALES);

    // Run a second time to verify strict idempotency
    applyIosNativePatch({
      rootDir: process.cwd(),
      iosDir,
      versionName: '1.1.4',
      buildNumber: 10104,
      allowHttp: false,
    });

    const plistOut = fs.readFileSync(path.join(appDir, 'Info.plist'), 'utf8');
    assert.match(plistOut, /<key>CFBundleDisplayName<\/key>\s*<string>StudyStream<\/string>/);
    assert.match(plistOut, /<key>CFBundleShortVersionString<\/key>\s*<string>1\.1\.4<\/string>/);
    assert.match(plistOut, /<key>CFBundleVersion<\/key>\s*<string>10104<\/string>/);
    assert.match(plistOut, /<key>UIFileSharingEnabled<\/key>\s*<true\/>/);
    assert.match(plistOut, /<key>LSSupportsOpeningDocumentsInPlace<\/key>\s*<true\/>/);
    assert.match(plistOut, /<key>ITSAppUsesNonExemptEncryption<\/key>\s*<false\/>/);
    assert.match(plistOut, /<key>UIBackgroundModes<\/key>\s*<array>\s*<string>audio<\/string>\s*<\/array>/);
    assert.match(plistOut, /<key>NSPhotoLibraryUsageDescription<\/key>/);
    assert.match(plistOut, /<key>NSPhotoLibraryAddUsageDescription<\/key>/);
    assert.match(plistOut, /<key>NSAllowsLocalNetworking<\/key>\s*<true\/>/);
    assert.doesNotMatch(plistOut, /<key>NSAllowsArbitraryLoads<\/key>/);
    for (const loc of ['en', 'ar', 'nl', 'fr', 'de', 'es', 'tr']) {
      assert.match(plistOut, new RegExp(`<string>${loc}</string>`));
    }
    assert.equal(plistOut.match(/<key>CFBundleLocalizations<\/key>/g)?.length, 1);
    assert.equal(plistOut.match(/<key>UIFileSharingEnabled<\/key>/g)?.length, 1);
    assert.equal(plistOut.match(/<key>NSAppTransportSecurity<\/key>/g)?.length, 1);

    const pbxOut = fs.readFileSync(path.join(xcodeProjDir, 'project.pbxproj'), 'utf8');
    assert.match(pbxOut, /MARKETING_VERSION = 1\.1\.4;/);
    assert.match(pbxOut, /CURRENT_PROJECT_VERSION = 10104;/);

    // Verify allowHttp: true updates NSAppTransportSecurity cleanly without duplicating the block
    applyIosNativePatch({
      rootDir: process.cwd(),
      iosDir,
      versionName: '1.1.4',
      buildNumber: 10104,
      allowHttp: true,
    });
    const plistHttpOut = fs.readFileSync(path.join(appDir, 'Info.plist'), 'utf8');
    assert.match(plistHttpOut, /<key>NSAllowsArbitraryLoads<\/key>\s*<true\/>/);
    assert.equal(plistHttpOut.match(/<key>NSAppTransportSecurity<\/key>/g)?.length, 1);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('electron/desktop-updater.cjs picks matching Windows (.exe) and macOS (.dmg arm64/x64) release assets, handles private repos, and blocks unsafe URLs', async () => {
  const { createRequire } = await import('node:module');
  const require = createRequire(import.meta.url);
  const desktopUpdater = require('../../electron/desktop-updater.cjs');

  const assets = [
    {
      name: 'StudyStream-Android-OnPhone.apk',
      browser_download_url: 'https://github.com/octocat/studystream/releases/download/v1.2.0/StudyStream-Android-OnPhone.apk',
      size: 70_000_000,
    },
    {
      name: 'StudyStream-1.2.0-arm64.dmg',
      browser_download_url: 'https://github.com/octocat/studystream/releases/download/v1.2.0/StudyStream-1.2.0-arm64.dmg',
      size: 130_000_000,
    },
    {
      name: 'StudyStream-1.2.0-x64.dmg',
      browser_download_url: 'https://github.com/octocat/studystream/releases/download/v1.2.0/StudyStream-1.2.0-x64.dmg',
      size: 132_000_000,
    },
    {
      name: 'StudyStream-Setup-1.2.0.exe',
      browser_download_url: 'https://github.com/octocat/studystream/releases/download/v1.2.0/StudyStream-Setup-1.2.0.exe',
      size: 115_000_000,
    },
    {
      name: 'StudyStream-Portable-1.2.0.exe',
      browser_download_url: 'https://github.com/octocat/studystream/releases/download/v1.2.0/StudyStream-Portable-1.2.0.exe',
      size: 116_000_000,
    },
  ];

  // Windows Setup vs Portable selection
  assert.equal(
    desktopUpdater.pickDesktopReleaseAsset(assets, { platform: 'win32', arch: 'x64', isPortable: false })?.name,
    'StudyStream-Setup-1.2.0.exe'
  );
  assert.equal(
    desktopUpdater.pickDesktopReleaseAsset(assets, { platform: 'win32', arch: 'x64', isPortable: true })?.name,
    'StudyStream-Portable-1.2.0.exe'
  );

  // macOS Apple Silicon (arm64) vs Intel (x64) selection
  assert.equal(
    desktopUpdater.pickDesktopReleaseAsset(assets, { platform: 'darwin', arch: 'arm64' })?.name,
    'StudyStream-1.2.0-arm64.dmg'
  );
  assert.equal(
    desktopUpdater.pickDesktopReleaseAsset(assets, { platform: 'darwin', arch: 'x64' })?.name,
    'StudyStream-1.2.0-x64.dmg'
  );

  // Filename sanitization & URL allowlist
  assert.equal(desktopUpdater.sanitizeInstallerFilename('../evil/Setup.exe', 'win32'), 'Setup.exe');
  assert.equal(desktopUpdater.sanitizeInstallerFilename('StudyStream-1.2.0', 'darwin'), 'StudyStream-1.2.0.dmg');
  assert.equal(desktopUpdater.isAllowedGitHubDownloadUrl('https://objects.githubusercontent.com/a/app.dmg'), true);
  assert.equal(desktopUpdater.isAllowedGitHubDownloadUrl('https://evil.example.com/app.exe'), false);

  // Mock GitHub API check: latest release only has APK, earlier release has Desktop installer
  const check = await desktopUpdater.checkForDesktopGitHubUpdate({
    repo: 'octocat/studystream',
    currentVersion: '1.1.4',
    platform: 'win32',
    arch: 'x64',
    fetchJsonImpl: async (url: string) => {
      if (url.endsWith('/releases/latest')) {
        return { status: 200, json: { tag_name: 'v1.2.1', assets: [assets[0]] } };
      }
      return {
        status: 200,
        json: [
          { tag_name: 'v1.2.1', draft: false, assets: [assets[0]] },
          { tag_name: 'v1.2.0', draft: false, name: 'StudyStream v1.2.0', assets },
        ],
      };
    },
  });
  assert.equal(check.updateAvailable, true);
  assert.equal(check.latestVersion, '1.2.0');
  assert.equal(check.assetName, 'StudyStream-Setup-1.2.0.exe');

  // Private repo detection
  const privateCheck = await desktopUpdater.checkForDesktopGitHubUpdate({
    repo: 'octocat/private-repo',
    currentVersion: '1.1.4',
    platform: 'darwin',
    arch: 'arm64',
    fetchJsonImpl: async () => ({ status: 404, json: { message: 'Not Found' } }),
  });
  assert.equal(privateCheck.repoNotAccessible, true);
  assert.equal(privateCheck.updateAvailable, false);

  // HTTP 403 rate-limit fallback via github.com/releases/latest + expanded_assets
  const fallbackCheck = await desktopUpdater.checkForDesktopGitHubUpdate({
    repo: 'VivaHollandia/StudioStreamAPK',
    currentVersion: '1.1.4',
    platform: 'darwin',
    arch: 'arm64',
    fetchJsonImpl: async () => ({ status: 403, json: { message: 'API rate limit exceeded' } }),
    fetchTextImpl: async (url: string) => {
      if (url.endsWith('/releases/latest')) {
        return {
          status: 302,
          location: 'https://github.com/VivaHollandia/StudioStreamAPK/releases/tag/v1.1.5',
          text: '',
        };
      }
      return {
        status: 200,
        location: '',
        text: '<a href="/VivaHollandia/StudioStreamAPK/releases/download/v1.1.5/StudyStream-1.1.5-arm64.dmg">dmg</a><a href="/VivaHollandia/StudioStreamAPK/releases/download/v1.1.5/StudyStream-Setup-1.1.5.exe">exe</a>',
      };
    },
  });
  assert.equal(fallbackCheck.updateAvailable, true);
  assert.equal(fallbackCheck.latestVersion, '1.1.5');
  assert.equal(fallbackCheck.assetName, 'StudyStream-1.1.5-arm64.dmg');
});

test('desktop updater bridge integrates cleanly with renderer update checker, progress stream, and installer trigger', async () => {
  const {
    checkForGitHubReleaseUpdate,
    downloadAndInstallAppUpdate,
    getDesktopUpdaterPlatform,
    getInstalledAppVersion,
    isDesktopUpdaterAvailable,
    isNativeAppUpdaterAvailable,
    subscribeUpdateProgress,
  } = await import('./native-android-updater.ts');

  const g = globalThis as unknown as { window?: Record<string, unknown> };
  const prevWindow = g.window;
  const listeners: Array<(evt: { status: 'downloading' | 'installing' | 'error'; progress: number; downloadedBytes: number; totalBytes: number; message: string }) => void> = [];

  try {
    g.window = {
      studystreamDesktop: {
        isDesktop: true,
        platform: 'darwin',
        arch: 'arm64',
        getAppVersion: async () => ({
          versionName: '1.1.4',
          platform: 'darwin',
          arch: 'arm64',
          isPortable: false,
        }),
        checkForDesktopUpdate: async ({ repo }: { repo: string }) => ({
          updateAvailable: true,
          currentVersion: '1.1.4',
          latestVersion: '1.2.0',
          tagName: 'v1.2.0',
          releaseName: `StudyStream ${repo} v1.2.0`,
          assetUrl: `https://github.com/${repo}/releases/download/v1.2.0/StudyStream-1.2.0-arm64.dmg`,
          assetName: 'StudyStream-1.2.0-arm64.dmg',
          assetSize: 130_000_000,
          platform: 'darwin',
          arch: 'arm64',
        }),
        downloadAndInstallDesktopUpdate: async () => {
          for (const fn of listeners) {
            fn({
              status: 'downloading',
              progress: 72,
              downloadedBytes: 93_600_000,
              totalBytes: 130_000_000,
              message: 'Downloading StudyStream-1.2.0-arm64.dmg...',
            });
          }
          return {
            status: 'opened_installer' as const,
            message: 'Opened macOS installer (.dmg).',
            fileName: 'StudyStream-1.2.0-arm64.dmg',
          };
        },
        onUpdateProgress: (fn: (evt: { status: 'downloading' | 'installing' | 'error'; progress: number; downloadedBytes: number; totalBytes: number; message: string }) => void) => {
          listeners.push(fn);
          return () => {
            const idx = listeners.indexOf(fn);
            if (idx >= 0) listeners.splice(idx, 1);
          };
        },
      },
    };

    assert.equal(isDesktopUpdaterAvailable(), true);
    assert.equal(isNativeAppUpdaterAvailable(), true);
    assert.equal(getDesktopUpdaterPlatform(), 'darwin');

    const ver = await getInstalledAppVersion();
    assert.equal(ver.versionName, '1.1.4');

    const check = await checkForGitHubReleaseUpdate('octocat/studystream');
    assert.equal(check.updateAvailable, true);
    assert.equal(check.assetName, 'StudyStream-1.2.0-arm64.dmg');

    const seenPct: number[] = [];
    const unsub = subscribeUpdateProgress((evt) => seenPct.push(evt.progress));
    const installRes = await downloadAndInstallAppUpdate(check.assetUrl!, check.assetName);
    assert.equal(installRes.status, 'opened_installer');
    assert.deepEqual(seenPct, [72]);
    unsub();
  } finally {
    if (prevWindow === undefined) {
      delete g.window;
    } else {
      g.window = prevWindow;
    }
  }
});

test('native-android-studio bridge runs on-phone URL track detection, splitting, progress events, and cancel cleanly', async () => {
  const {
    cancelOnPhoneStudioJob,
    detectTracksOnPhone,
    isNativeAndroidStudioAvailable,
    splitCourseOnPhone,
    subscribeOnPhoneStudioProgress,
  } = await import('./native-android-studio.ts');

  const g = globalThis as unknown as { window?: Record<string, unknown> };
  const prevWindow = g.window;
  const listeners: Array<(data: Record<string, unknown>) => void> = [];

  try {
    assert.equal(isNativeAndroidStudioAvailable(), false);

    g.window = {
      Capacitor: {
        getPlatform: () => 'android',
        Plugins: {
          StudyStreamOnPhoneStudio: {
            detectTracks: async () => {
              for (const fn of listeners) {
                fn({ jobId: 'st_1', phase: 'scanning', progress: 80, stage: 'Scanning silence...' });
              }
              return {
                tracks: [
                  { id: 'tr_1', title: 'Track 1', startSeconds: 0, endSeconds: 185 },
                  { id: 'tr_2', title: 'Track 2', startSeconds: 185, endSeconds: 370 },
                ],
                totalDurationSeconds: 370,
                method: 'silence',
                summary: 'Detected 2 tracks on your phone.',
              };
            },
            splitCourse: async () => {
              for (const fn of listeners) {
                fn({
                  jobId: 'st_2',
                  phase: 'splitting',
                  progress: 75,
                  stage: 'Splitting 2/2',
                  completedTracks: 1,
                  totalTracks: 2,
                });
              }
              return {
                jobId: 'st_2',
                files: ['01 - Track 1.mp3', '02 - Track 2.mp3'],
                fileCount: 2,
                outputFolder: 'Download/StudyStream/Arabic_Oud',
                message: 'Saved 2 tracks directly to Download/StudyStream/Arabic_Oud',
              };
            },
            cancelJob: async () => ({ cancelled: true }),
            addListener: (_event: string, cb: (data: Record<string, unknown>) => void) => {
              listeners.push(cb);
              return {
                remove: () => {
                  const idx = listeners.indexOf(cb);
                  if (idx >= 0) listeners.splice(idx, 1);
                },
              };
            },
          },
        },
      },
    };

    assert.equal(isNativeAndroidStudioAvailable(), true);
    const seenPhases: string[] = [];
    const unsub = subscribeOnPhoneStudioProgress((ev) => seenPhases.push(`${ev.phase}:${ev.progress}`));

    const detected = await detectTracksOnPhone({
      url: 'https://www.youtube.com/watch?v=DB83reAVowg',
      sensitivity: 'auto',
      minTrackSeconds: 45,
    });
    assert.equal(detected.tracks.length, 2);
    assert.equal(detected.method, 'silence');

    const splitRes = await splitCourseOnPhone({
      url: 'https://www.youtube.com/watch?v=DB83reAVowg',
      mode: 'audio',
      audioCodec: 'mp3',
      courseTitle: 'Arabic Oud',
      chapters: detected.tracks.map((t) => ({
        title: t.title,
        startSeconds: t.startSeconds,
        endSeconds: t.endSeconds,
      })),
    });
    assert.equal(splitRes.fileCount, 2);
    assert.equal(splitRes.outputFolder, 'Download/StudyStream/Arabic_Oud');
    assert.deepEqual(seenPhases, ['scanning:80', 'splitting:75']);
    assert.equal(await cancelOnPhoneStudioJob(), true);
    unsub();
  } finally {
    if (prevWindow === undefined) {
      delete g.window;
    } else {
      g.window = prevWindow;
    }
  }
});




