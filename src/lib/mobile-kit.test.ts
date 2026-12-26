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

test('extractFirstMediaUrl extracts clean YouTube URLs from Android Share menu text', async () => {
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
  assert.equal(extractFirstMediaUrl('javascript:alert(1)'), null);
  assert.equal(extractFirstMediaUrl('no link here'), null);
});

test('setup-android-native.mjs idempotently injects Java plugin, Share intent, minSdk 24, and youtubedl-android deps', async () => {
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

    // Run a second time to verify idempotency (no duplicate blocks or intent-filters)
    applyAndroidNativePatch({
      rootDir: process.cwd(),
      androidDir,
      nativeSrcDir: path.resolve(process.cwd(), 'android-native'),
    });

    const javaDir = path.join(mainDir, 'java', 'com', 'studystream', 'app');
    assert.equal(fs.existsSync(path.join(javaDir, 'StudyStreamDownloaderPlugin.java')), true);
    assert.equal(fs.existsSync(path.join(javaDir, 'MainActivity.java')), true);

    const manifestOut = fs.readFileSync(path.join(mainDir, 'AndroidManifest.xml'), 'utf8');
    assert.doesNotMatch(manifestOut, /android:extractNativeLibs=/);
    assert.match(manifestOut, /android:requestLegacyExternalStorage="true"/);
    assert.match(manifestOut, /android\.permission\.WAKE_LOCK/);
    assert.equal(manifestOut.match(/android\.intent\.action\.SEND/g)?.length, 1);

    const varsGradleOut = fs.readFileSync(path.join(androidDir, 'variables.gradle'), 'utf8');
    assert.match(varsGradleOut, /minSdkVersion = 24/);

    const appGradleOut = fs.readFileSync(path.join(appDir, 'build.gradle'), 'utf8');
    assert.match(appGradleOut, /minSdkVersion 24/);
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

