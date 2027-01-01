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

  // 1. Copy native Java plugins & MainActivity
  const javaDestDir = path.join(androidDir, 'app', 'src', 'main', 'java', 'com', 'studystream', 'app');
  fs.mkdirSync(javaDestDir, { recursive: true });
  for (const filename of [
    'StudyStreamDownloaderPlugin.java',
    'StudyStreamLocalePlugin.java',
    'StudyStreamUpdaterPlugin.java',
    'StudyStreamOnPhoneStudioPlugin.java',
    'MainActivity.java',
  ]) {
    const src = path.join(nativeSrcDir, filename);
    if (!fs.existsSync(src)) {
      throw new Error(`Missing native Android source file: ${src}`);
    }
    fs.copyFileSync(src, path.join(javaDestDir, filename));
  }

  // 1b. Configure Android 13+ Per-App Language Preferences (Settings -> Apps -> StudyStream -> Language)
  const SUPPORTED_ANDROID_LOCALES = [
    { code: 'en', shareLabel: 'Download with StudyStream' },
    { code: 'ar', shareLabel: 'تنزيل عبر StudyStream' },
    { code: 'nl', shareLabel: 'Downloaden met StudyStream' },
    { code: 'fr', shareLabel: 'Télécharger avec StudyStream' },
    { code: 'de', shareLabel: 'Mit StudyStream herunterladen' },
    { code: 'es', shareLabel: 'Descargar con StudyStream' },
    { code: 'tr', shareLabel: 'StudyStream ile indir' },
  ];
  const resDir = path.join(androidDir, 'app', 'src', 'main', 'res');
  const resXmlDir = path.join(resDir, 'xml');
  fs.mkdirSync(resXmlDir, { recursive: true });
  const localesConfigXml = `<?xml version="1.0" encoding="utf-8"?>
<locale-config xmlns:android="http://schemas.android.com/apk/res/android">
${SUPPORTED_ANDROID_LOCALES.map((loc) => `    <locale android:name="${loc.code}" />`).join('\n')}
</locale-config>
`;
  fs.writeFileSync(path.join(resXmlDir, 'locales_config.xml'), localesConfigXml, 'utf8');

  // 1c. Ensure FileProvider exposes cache/updates/ so StudyStreamUpdaterPlugin can launch PackageInstaller
  const filePathsXmlPath = path.join(resXmlDir, 'file_paths.xml');
  const updateCachePathEntry = '    <cache-path name="studystream_updates" path="updates/" />';
  if (fs.existsSync(filePathsXmlPath)) {
    let filePathsXml = fs.readFileSync(filePathsXmlPath, 'utf8');
    if (!filePathsXml.includes('name="studystream_updates"')) {
      filePathsXml = filePathsXml.replace(/<\/paths>/, `${updateCachePathEntry}\n</paths>`);
      fs.writeFileSync(filePathsXmlPath, filePathsXml, 'utf8');
    }
  } else {
    fs.writeFileSync(
      filePathsXmlPath,
      `<?xml version="1.0" encoding="utf-8"?>
<paths xmlns:android="http://schemas.android.com/apk/res/android">
    <external-path name="my_images" path="." />
    <cache-path name="my_cache_images" path="." />
${updateCachePathEntry}
</paths>
`,
      'utf8'
    );
  }

  // Ensure default English values/strings.xml defines studystream_share_label
  const defaultValuesDir = path.join(resDir, 'values');
  const defaultStringsPath = path.join(defaultValuesDir, 'strings.xml');
  fs.mkdirSync(defaultValuesDir, { recursive: true });
  if (fs.existsSync(defaultStringsPath)) {
    let defaultStrings = fs.readFileSync(defaultStringsPath, 'utf8');
    if (!defaultStrings.includes('name="studystream_share_label"')) {
      defaultStrings = defaultStrings.replace(
        /<\/resources>/,
        '    <string name="studystream_share_label">Download with StudyStream</string>\n</resources>'
      );
      fs.writeFileSync(defaultStringsPath, defaultStrings, 'utf8');
    }
  } else {
    fs.writeFileSync(
      defaultStringsPath,
      `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <string name="app_name">StudyStream</string>
    <string name="studystream_share_label">Download with StudyStream</string>
</resources>
`,
      'utf8'
    );
  }

  for (const loc of SUPPORTED_ANDROID_LOCALES) {
    if (loc.code === 'en') continue;
    const valuesLangDir = path.join(resDir, `values-${loc.code}`);
    fs.mkdirSync(valuesLangDir, { recursive: true });
    const stringsXml = `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <string name="app_name">StudyStream</string>
    <string name="studystream_share_label">${loc.shareLabel}</string>
</resources>
`;
    fs.writeFileSync(path.join(valuesLangDir, 'strings.xml'), stringsXml, 'utf8');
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
    '<uses-permission android:name="android.permission.REQUEST_INSTALL_PACKAGES" />',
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
  if (!/android:localeConfig=/.test(manifest)) {
    manifest = manifest.replace(
      /<application\b/,
      '<application\n        android:localeConfig="@xml/locales_config"'
    );
  }
  if (!/android:supportsRtl=/.test(manifest)) {
    manifest = manifest.replace(
      /<application\b/,
      '<application\n        android:supportsRtl="true"'
    );
  }

  // Add ACTION_SEND intent filter on MainActivity so StudyStream appears in Share menus (YouTube, TikTok, Instagram, Facebook, Snapchat, etc.)
  if (!manifest.includes('android.intent.action.SEND')) {
    const shareFilter = `            <intent-filter android:label="@string/studystream_share_label">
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

  // 4. Optional keystore support (android-native/studystream.keystore or pre-decoded android/app/studystream.keystore)
  const keystoreSrc = path.join(nativeSrcDir, 'studystream.keystore');
  const keystoreDest = path.join(androidDir, 'app', 'studystream.keystore');
  if (fs.existsSync(keystoreSrc)) {
    fs.copyFileSync(keystoreSrc, keystoreDest);
  }
  const hasKeystore = fs.existsSync(keystoreDest);

  // 4b. Compute versionName and monotonically increasing versionCode for GitHub Releases auto-updates
  let pkgVersion = '1.0.0';
  const pkgJsonPath = path.join(rootDir, 'package.json');
  if (fs.existsSync(pkgJsonPath)) {
    try {
      const parsedPkg = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8'));
      if (typeof parsedPkg?.version === 'string' && parsedPkg.version.trim()) {
        pkgVersion = parsedPkg.version.trim();
      }
    } catch {
      // Keep default version
    }
  }
  const rawVersionName = String(
    options.versionName || process.env.STUDYSTREAM_VERSION_NAME || pkgVersion
  )
    .trim()
    .replace(/^v/i, '');
  const versionName = /^[0-9A-Za-z._-]+$/.test(rawVersionName) ? rawVersionName : pkgVersion;
  const verParts = versionName.split(/[^0-9]+/).map((n) => Number.parseInt(n, 10) || 0);
  const derivedCode = Math.max(1, (verParts[0] || 0) * 10000 + (verParts[1] || 0) * 100 + (verParts[2] || 0));
  const rawVersionCode = Number.parseInt(
    String(options.versionCode || process.env.STUDYSTREAM_VERSION_CODE || derivedCode),
    10
  );
  const versionCode = Number.isFinite(rawVersionCode) && rawVersionCode > 0 ? rawVersionCode : derivedCode;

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
        versionCode ${versionCode}
        versionName "${versionName}"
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
    versionName,
    versionCode,
    youtubeDlVersion: YOUTUBEDL_ANDROID_VERSION,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const result = applyAndroidNativePatch();
  console.log(
    `Configured native Android on-phone downloader (youtubedl-android ${result.youtubeDlVersion}, ABIs: ${result.abis.join(', ')}, keystore: ${result.hasKeystore ? 'yes' : 'debug'})`
  );
}
