import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const YOUTUBEDL_ANDROID_VERSION = '0.18.1';
const KOTLIN_STDLIB_VERSION = '2.0.21';
const MARKER_START = '// StudyStream native on-phone downloader START';
const MARKER_END = '// StudyStream native on-phone downloader END';

/**
 * Patches a generated Capacitor 7 Android project so it includes:
 * - StudyStreamDownloaderPlugin (youtubedl-android + FFmpeg on-phone downloader)
 * - MainActivity with YouTube Share menu (ACTION_SEND) handling
 * - AndroidManifest.xml extractNativeLibs="true", WAKE_LOCK, and ACTION_SEND intent filter
 * - app/build.gradle abiFilters, jniLibs useLegacyPackaging, dependencies, and optional release keystore
 */
export function applyAndroidNativePatch(options = {}) {
  const rootDir = path.resolve(options.rootDir || process.cwd());
  const androidDir = path.resolve(options.androidDir || path.join(rootDir, 'android'));
  const nativeSrcDir = path.resolve(options.nativeSrcDir || path.join(rootDir, 'android-native'));
  const abiList = String(options.abis || process.env.STUDYSTREAM_ANDROID_ABIS || 'arm64-v8a')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => /^(arm64-v8a|armeabi-v7a|x86|x86_64)$/.test(s));
  const resolvedAbis = abiList.length > 0 ? abiList : ['arm64-v8a'];

  if (!fs.existsSync(androidDir)) {
    throw new Error(`Android project folder not found at ${androidDir}. Run "npx cap add android" first.`);
  }

  // 1. Copy native Java plugin & MainActivity
  const javaDestDir = path.join(androidDir, 'app', 'src', 'main', 'java', 'com', 'studystream', 'app');
  fs.mkdirSync(javaDestDir, { recursive: true });
  for (const filename of ['StudyStreamDownloaderPlugin.java', 'MainActivity.java']) {
    const src = path.join(nativeSrcDir, filename);
    if (!fs.existsSync(src)) {
      throw new Error(`Missing native Android source file: ${src}`);
    }
    fs.copyFileSync(src, path.join(javaDestDir, filename));
  }

  // 2. Patch AndroidManifest.xml
  const manifestPath = path.join(androidDir, 'app', 'src', 'main', 'AndroidManifest.xml');
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`Missing AndroidManifest.xml at ${manifestPath}`);
  }
  let manifest = fs.readFileSync(manifestPath, 'utf8');

  const requiredPermissions = [
    '<uses-permission android:name="android.permission.INTERNET" />',
    '<uses-permission android:name="android.permission.WAKE_LOCK" />',
    '<uses-permission android:name="android.permission.WRITE_EXTERNAL_STORAGE" android:maxSdkVersion="28" />',
  ];
  for (const permTag of requiredPermissions) {
    const nameMatch = permTag.match(/android:name="([^"]+)"/);
    if (nameMatch && !manifest.includes(nameMatch[1])) {
      manifest = manifest.replace(
        /<\/manifest>/,
        `    ${permTag}\n</manifest>`
      );
    }
  }

  // Keep legacy external storage fallback for Android 10 (API 29).
  // Native lib extraction is handled cleanly via Gradle packaging.jniLibs.useLegacyPackaging = true (AGP 8+).
  manifest = manifest.replace(/\s*android:extractNativeLibs="(?:true|false)"/g, '');
  if (!/android:requestLegacyExternalStorage=/.test(manifest)) {
    manifest = manifest.replace(
      /<application\b/,
      '<application\n        android:requestLegacyExternalStorage="true"'
    );
  }

  // Add ACTION_SEND intent filter on MainActivity so StudyStream appears in YouTube's Share menu
  if (!manifest.includes('android.intent.action.SEND')) {
    const shareFilter = `            <intent-filter android:label="Download with StudyStream">
                <action android:name="android.intent.action.SEND" />
                <category android:name="android.intent.category.DEFAULT" />
                <data android:mimeType="text/plain" />
            </intent-filter>`;
    if (manifest.includes('</activity>')) {
      manifest = manifest.replace('</activity>', `${shareFilter}\n        </activity>`);
    }
  }
  fs.writeFileSync(manifestPath, manifest, 'utf8');

  // 3. Ensure root android/build.gradle has mavenCentral()
  const rootGradlePath = path.join(androidDir, 'build.gradle');
  if (fs.existsSync(rootGradlePath)) {
    let rootGradle = fs.readFileSync(rootGradlePath, 'utf8');
    if (!rootGradle.includes('mavenCentral()')) {
      rootGradle = rootGradle.replace(/google\(\)/g, 'google()\n        mavenCentral()');
      fs.writeFileSync(rootGradlePath, rootGradle, 'utf8');
    }
  }

  // 3b. Bump android/variables.gradle minSdkVersion to at least 24 (required by youtubedl-android 0.18.1)
  const variablesGradlePath = path.join(androidDir, 'variables.gradle');
  if (fs.existsSync(variablesGradlePath)) {
    let varsGradle = fs.readFileSync(variablesGradlePath, 'utf8');
    varsGradle = varsGradle.replace(
      /(minSdkVersion\s*=\s*)(\d+)/,
      (_match, prefix, num) => `${prefix}${Math.max(24, Number(num))}`
    );
    fs.writeFileSync(variablesGradlePath, varsGradle, 'utf8');
  }

  // 4. Optional keystore support (android-native/studystream.keystore)
  const keystoreSrc = path.join(nativeSrcDir, 'studystream.keystore');
  const hasKeystore = fs.existsSync(keystoreSrc);
  if (hasKeystore) {
    fs.copyFileSync(keystoreSrc, path.join(androidDir, 'app', 'studystream.keystore'));
  }

  // 5. Patch android/app/build.gradle idempotently
  const appGradlePath = path.join(androidDir, 'app', 'build.gradle');
  if (!fs.existsSync(appGradlePath)) {
    throw new Error(`Missing app/build.gradle at ${appGradlePath}`);
  }
  let appGradle = fs.readFileSync(appGradlePath, 'utf8');

  // Remove any prior StudyStream patch blocks so re-runs stay 100% clean
  const blockRe = new RegExp(
    `\\n?${MARKER_START.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[\\s\\S]*?${MARKER_END.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\n?`,
    'g'
  );
  appGradle = appGradle.replace(blockRe, '\n');

  const abiQuoted = resolvedAbis.map((a) => `'${a}'`).join(', ');
  const signingBlock = hasKeystore
    ? `    signingConfigs {
        release {
            storeFile file('studystream.keystore')
            storePassword System.getenv('STUDYSTREAM_KEYSTORE_PASSWORD') ?: 'studystream'
            keyAlias System.getenv('STUDYSTREAM_KEY_ALIAS') ?: 'studystream'
            keyPassword System.getenv('STUDYSTREAM_KEY_PASSWORD') ?: (System.getenv('STUDYSTREAM_KEYSTORE_PASSWORD') ?: 'studystream')
        }
    }
    buildTypes {
        release {
            signingConfig signingConfigs.release
        }
    }
`
    : '';

  const androidExtensionBlock = `
${MARKER_START}
android {
    defaultConfig {
        minSdkVersion 24
        ndk {
            abiFilters ${abiQuoted}
        }
    }
    packaging {
        jniLibs {
            useLegacyPackaging = true
        }
    }
${signingBlock}}

dependencies {
    implementation "io.github.junkfood02.youtubedl-android:library:${YOUTUBEDL_ANDROID_VERSION}"
    implementation "io.github.junkfood02.youtubedl-android:ffmpeg:${YOUTUBEDL_ANDROID_VERSION}"
    implementation "org.jetbrains.kotlin:kotlin-stdlib:${KOTLIN_STDLIB_VERSION}"
}
${MARKER_END}
`;

  appGradle = `${appGradle.trimEnd()}\n${androidExtensionBlock}`;
  fs.writeFileSync(appGradlePath, appGradle, 'utf8');

  return {
    javaDestDir,
    manifestPath,
    appGradlePath,
    abis: resolvedAbis,
    hasKeystore,
    youtubeDlVersion: YOUTUBEDL_ANDROID_VERSION,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const result = applyAndroidNativePatch();
  console.log(
    `Configured native Android on-phone downloader (youtubedl-android ${result.youtubeDlVersion}, ABIs: ${result.abis.join(', ')}, keystore: ${result.hasKeystore ? 'yes' : 'debug'})`
  );
}
