import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const SUPPORTED_IOS_LOCALES = ['en', 'ar', 'nl', 'fr', 'de', 'es', 'tr'];

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function escapeXml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function insertAtRootPlistDict(plistXml, entryXml) {
  const closingRe = /([ \t]*<\/dict>\s*<\/plist>)/;
  if (!closingRe.test(plistXml)) {
    throw new Error('Malformed Info.plist: missing closing </dict></plist>.');
  }
  return plistXml.replace(closingRe, `${entryXml}\n$1`);
}

function upsertPlistString(plistXml, key, value) {
  const escapedKey = escapeRegex(key);
  const replacement = `\t<key>${key}</key>\n\t<string>${escapeXml(value)}</string>`;
  const existingRe = new RegExp(`[ \\t]*<key>${escapedKey}<\\/key>\\s*<string>[\\s\\S]*?<\\/string>`);
  if (existingRe.test(plistXml)) {
    return plistXml.replace(existingRe, replacement);
  }
  return insertAtRootPlistDict(plistXml, replacement);
}

function upsertPlistBool(plistXml, key, value) {
  const escapedKey = escapeRegex(key);
  const tag = value ? '<true/>' : '<false/>';
  const replacement = `\t<key>${key}</key>\n\t${tag}`;
  const existingRe = new RegExp(`[ \\t]*<key>${escapedKey}<\\/key>\\s*<(?:true|false)\\s*\\/>`);
  if (existingRe.test(plistXml)) {
    return plistXml.replace(existingRe, replacement);
  }
  return insertAtRootPlistDict(plistXml, replacement);
}

function upsertPlistStringArray(plistXml, key, values) {
  const escapedKey = escapeRegex(key);
  const itemsXml = values.map((item) => `\t\t<string>${escapeXml(item)}</string>`).join('\n');
  const replacement = `\t<key>${key}</key>\n\t<array>\n${itemsXml}\n\t</array>`;
  const existingRe = new RegExp(`[ \\t]*<key>${escapedKey}<\\/key>\\s*<array>[\\s\\S]*?<\\/array>`);
  if (existingRe.test(plistXml)) {
    return plistXml.replace(existingRe, replacement);
  }
  return insertAtRootPlistDict(plistXml, replacement);
}

function upsertAppTransportSecurity(plistXml, allowHttp) {
  const key = 'NSAppTransportSecurity';
  const escapedKey = escapeRegex(key);
  const existingRe = new RegExp(`[ \\t]*<key>${escapedKey}<\\/key>\\s*<dict>[\\s\\S]*?<\\/dict>`);
  const entries = allowHttp
    ? `\t\t<key>NSAllowsLocalNetworking</key>\n\t\t<true/>\n\t\t<key>NSAllowsArbitraryLoads</key>\n\t\t<true/>`
    : `\t\t<key>NSAllowsLocalNetworking</key>\n\t\t<true/>`;
  const replacement = `\t<key>${key}</key>\n\t<dict>\n${entries}\n\t</dict>`;
  if (existingRe.test(plistXml)) {
    return plistXml.replace(existingRe, replacement);
  }
  return insertAtRootPlistDict(plistXml, replacement);
}

/**
 * Patches a generated Capacitor 7 iOS project so it matches the Android app's
 * design, versioning, localization, and media/files capabilities:
 * - Syncs CFBundleDisplayName, CFBundleShortVersionString, CFBundleVersion
 * - Syncs Xcode MARKETING_VERSION and CURRENT_PROJECT_VERSION in project.pbxproj
 * - Registers all 7 StudyStream languages (including Arabic RTL) in CFBundleLocalizations
 * - Enables Files app document access (UIFileSharingEnabled + LSSupportsOpeningDocumentsInPlace)
 * - Enables background audio playback (UIBackgroundModes -> audio)
 * - Adds Photos library read/write usage descriptions & ITSAppUsesNonExemptEncryption=false
 */
export function applyIosNativePatch(options = {}) {
  const rootDir = path.resolve(options.rootDir || process.cwd());
  const iosDir = path.resolve(options.iosDir || path.join(rootDir, 'ios'));

  if (!fs.existsSync(iosDir)) {
    throw new Error(`iOS project folder not found at ${iosDir}. Run "npx cap add ios" first.`);
  }

  const infoPlistPath = path.join(iosDir, 'App', 'App', 'Info.plist');
  if (!fs.existsSync(infoPlistPath)) {
    throw new Error(`Missing iOS Info.plist at ${infoPlistPath}`);
  }

  // 1. Resolve versionName and buildNumber from options / env / package.json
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
  const versionName = /^[0-9]+(?:\.[0-9]+){1,2}$/.test(rawVersionName)
    ? rawVersionName
    : pkgVersion.replace(/^v/i, '');

  const verParts = versionName.split(/[^0-9]+/).map((n) => Number.parseInt(n, 10) || 0);
  const derivedBuild = Math.max(
    1,
    (verParts[0] || 0) * 10000 + (verParts[1] || 0) * 100 + (verParts[2] || 0)
  );
  const rawBuildNumber = Number.parseInt(
    String(options.buildNumber || process.env.STUDYSTREAM_VERSION_CODE || derivedBuild),
    10
  );
  const buildNumber =
    Number.isFinite(rawBuildNumber) && rawBuildNumber > 0 ? String(rawBuildNumber) : String(derivedBuild);

  const allowHttp =
    typeof options.allowHttp === 'boolean'
      ? options.allowHttp
      : /^http:\/\//i.test(String(process.env.VITE_API_BASE_URL || '').trim());

  // 2. Patch Info.plist idempotently
  let plist = fs.readFileSync(infoPlistPath, 'utf8');
  plist = upsertPlistString(plist, 'CFBundleDisplayName', 'StudyStream');
  plist = upsertPlistString(plist, 'CFBundleShortVersionString', versionName);
  plist = upsertPlistString(plist, 'CFBundleVersion', buildNumber);
  plist = upsertPlistStringArray(plist, 'CFBundleLocalizations', SUPPORTED_IOS_LOCALES);
  plist = upsertPlistBool(plist, 'UIFileSharingEnabled', true);
  plist = upsertPlistBool(plist, 'LSSupportsOpeningDocumentsInPlace', true);
  plist = upsertPlistStringArray(plist, 'UIBackgroundModes', ['audio']);
  plist = upsertPlistString(
    plist,
    'NSPhotoLibraryUsageDescription',
    'StudyStream accesses your photo library so you can convert images, PDFs, and study videos.'
  );
  plist = upsertPlistString(
    plist,
    'NSPhotoLibraryAddUsageDescription',
    'StudyStream saves converted study videos, clips, and images to your photo library.'
  );
  plist = upsertPlistBool(plist, 'ITSAppUsesNonExemptEncryption', false);
  plist = upsertAppTransportSecurity(plist, allowHttp);
  fs.writeFileSync(infoPlistPath, plist, 'utf8');

  // 3. Sync MARKETING_VERSION & CURRENT_PROJECT_VERSION in project.pbxproj if present
  const pbxprojPath = path.join(iosDir, 'App', 'App.xcodeproj', 'project.pbxproj');
  let patchedPbxproj = false;
  if (fs.existsSync(pbxprojPath)) {
    let pbx = fs.readFileSync(pbxprojPath, 'utf8');
    pbx = pbx.replace(/(MARKETING_VERSION\s*=\s*)[^;]+;/g, `$1${versionName};`);
    pbx = pbx.replace(/(CURRENT_PROJECT_VERSION\s*=\s*)[^;]+;/g, `$1${buildNumber};`);
    fs.writeFileSync(pbxprojPath, pbx, 'utf8');
    patchedPbxproj = true;
  }

  return {
    infoPlistPath,
    pbxprojPath: patchedPbxproj ? pbxprojPath : null,
    versionName,
    buildNumber,
    locales: SUPPORTED_IOS_LOCALES,
    allowHttp,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const result = applyIosNativePatch();
  console.log(
    `Configured native iOS project (StudyStream v${result.versionName} build ${result.buildNumber}, locales: ${result.locales.join(', ')}, allowHttp: ${result.allowHttp})`
  );
}
