package com.studystream.app;

import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import android.util.Log;

import androidx.core.content.FileProvider;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedInputStream;
import java.io.BufferedReader;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.regex.Pattern;

/**
 * Native Android GitHub Releases auto-updater plugin for StudyStream.
 * Checks GitHub Releases API, downloads signed APKs with live progress,
 * and launches Android's native PackageInstaller via FileProvider.
 * Kept completely separate from StudyStreamDownloaderPlugin.
 */
@CapacitorPlugin(name = "StudyStreamUpdater")
public class StudyStreamUpdaterPlugin extends Plugin {
    private static final String TAG = "StudyStreamUpdater";
    private static final Pattern REPO_PATTERN = Pattern.compile("^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$");
    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private volatile boolean downloadInProgress = false;

    @PluginMethod
    public void getAppVersion(PluginCall call) {
        call.resolve(readInstalledVersion());
    }

    @PluginMethod
    public void checkForUpdate(PluginCall call) {
        String repo = call.getString("repo", "").trim();
        if (!REPO_PATTERN.matcher(repo).matches()) {
            call.reject("Invalid GitHub repository format. Expected owner/repo.");
            return;
        }

        executor.execute(() -> {
            HttpURLConnection conn = null;
            try {
                JSObject installed = readInstalledVersion();
                String currentVersion = installed.getString("versionName", "1.0.0");
                long currentCode = installed.getLong("versionCode");

                URL apiUrl = new URL("https://api.github.com/repos/" + repo + "/releases/latest");
                conn = (HttpURLConnection) apiUrl.openConnection();
                conn.setRequestMethod("GET");
                conn.setConnectTimeout(15000);
                conn.setReadTimeout(20000);
                conn.setRequestProperty("Accept", "application/vnd.github+json");
                conn.setRequestProperty("User-Agent", "StudyStream-Android/" + currentVersion);

                int status = conn.getResponseCode();
                if (status == 404) {
                    JSObject empty = new JSObject();
                    empty.put("updateAvailable", false);
                    empty.put("currentVersion", currentVersion);
                    empty.put("currentVersionCode", currentCode);
                    empty.put("latestVersion", currentVersion);
                    empty.put("releaseNotes", "");
                    empty.put("noReleasesYet", true);
                    call.resolve(empty);
                    return;
                }
                if (status < 200 || status >= 300) {
                    call.reject("GitHub Releases returned HTTP " + status);
                    return;
                }

                StringBuilder sb = new StringBuilder();
                try (BufferedReader reader = new BufferedReader(
                        new InputStreamReader(conn.getInputStream(), StandardCharsets.UTF_8))) {
                    String line;
                    while ((line = reader.readLine()) != null) {
                        sb.append(line);
                    }
                }

                JSONObject release = new JSONObject(sb.toString());
                String tagName = release.optString("tag_name", "").trim();
                String latestVersion = normalizeVersion(tagName);
                String releaseName = release.optString("name", tagName);
                String releaseNotes = release.optString("body", "");
                String publishedAt = release.optString("published_at", "");
                String htmlUrl = release.optString("html_url", "");

                String apkUrl = "";
                String apkName = "";
                long apkSize = 0L;
                JSONArray assets = release.optJSONArray("assets");
                if (assets != null) {
                    for (int i = 0; i < assets.length(); i++) {
                        JSONObject asset = assets.optJSONObject(i);
                        if (asset == null) continue;
                        String name = asset.optString("name", "");
                        String dl = asset.optString("browser_download_url", "");
                        if (name.toLowerCase(Locale.ROOT).endsWith(".apk") && isAllowedGitHubApkUrl(dl)) {
                            apkUrl = dl;
                            apkName = name;
                            apkSize = asset.optLong("size", 0L);
                            break;
                        }
                    }
                }

                boolean isNewer = compareVersions(latestVersion, currentVersion) > 0 && !apkUrl.isEmpty();

                JSObject res = new JSObject();
                res.put("updateAvailable", isNewer);
                res.put("currentVersion", currentVersion);
                res.put("currentVersionCode", currentCode);
                res.put("latestVersion", latestVersion.isEmpty() ? currentVersion : latestVersion);
                res.put("tagName", tagName);
                res.put("releaseName", releaseName);
                res.put("releaseNotes", releaseNotes);
                res.put("publishedAt", publishedAt);
                res.put("releaseUrl", htmlUrl);
                res.put("apkUrl", apkUrl);
                res.put("apkName", apkName);
                res.put("apkSize", apkSize);
                call.resolve(res);
            } catch (Throwable err) {
                Log.w(TAG, "Update check failed: " + err.getMessage());
                call.reject("Could not check GitHub Releases: " + err.getMessage());
            } finally {
                if (conn != null) conn.disconnect();
            }
        });
    }

    @PluginMethod
    public void downloadAndInstallUpdate(PluginCall call) {
        if (downloadInProgress) {
            call.reject("An update download is already in progress.");
            return;
        }

        String apkUrl = call.getString("apkUrl", "").trim();
        if (!isAllowedGitHubApkUrl(apkUrl)) {
            call.reject("Blocked unsafe APK URL. Only official GitHub Releases HTTPS downloads are allowed.");
            return;
        }

        Context context = getContext();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            if (!context.getPackageManager().canRequestPackageInstalls()) {
                try {
                    Intent permIntent = new Intent(
                            Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                            Uri.parse("package:" + context.getPackageName())
                    );
                    permIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    context.startActivity(permIntent);
                } catch (Throwable err) {
                    Log.w(TAG, "Could not open unknown sources settings: " + err.getMessage());
                }
                JSObject res = new JSObject();
                res.put("status", "permission_required");
                res.put("message", "Enable 'Allow from this source' for StudyStream, then return and tap Install Update again.");
                call.resolve(res);
                return;
            }
        }

        String requestedName = call.getString("fileName", "StudyStream-Update.apk");
        String safeName = sanitizeApkFilename(requestedName);
        downloadInProgress = true;

        executor.execute(() -> {
            HttpURLConnection conn = null;
            try {
                File updatesDir = new File(context.getCacheDir(), "updates");
                if (!updatesDir.exists() && !updatesDir.mkdirs()) {
                    throw new IllegalStateException("Could not create update cache directory.");
                }
                // Clean old cached APKs
                File[] existing = updatesDir.listFiles();
                if (existing != null) {
                    for (File f : existing) {
                        if (f.isFile() && f.getName().endsWith(".apk")) {
                            //noinspection ResultOfMethodCallIgnored
                            f.delete();
                        }
                    }
                }

                File targetApk = new File(updatesDir, safeName);
                emitProgress("downloading", 0, 0, 0, "Connecting to GitHub Releases...");

                conn = openRedirectSafeConnection(apkUrl, 0);
                int status = conn.getResponseCode();
                if (status < 200 || status >= 300) {
                    throw new IllegalStateException("APK download failed with HTTP " + status);
                }

                long totalBytes = conn.getContentLengthLong();
                long downloaded = 0L;
                int lastPercent = -1;

                try (InputStream in = new BufferedInputStream(conn.getInputStream());
                     FileOutputStream out = new FileOutputStream(targetApk)) {
                    byte[] buffer = new byte[32768];
                    int read;
                    while ((read = in.read(buffer)) != -1) {
                        out.write(buffer, 0, read);
                        downloaded += read;
                        if (totalBytes > 0) {
                            int pct = (int) Math.min(99, (downloaded * 100L) / totalBytes);
                            if (pct != lastPercent) {
                                lastPercent = pct;
                                emitProgress("downloading", pct, downloaded, totalBytes, "Downloading update...");
                            }
                        }
                    }
                    out.flush();
                }

                if (targetApk.length() < 1024 * 100) {
                    throw new IllegalStateException("Downloaded APK file looks incomplete.");
                }

                emitProgress("installing", 100, downloaded, totalBytes > 0 ? totalBytes : downloaded, "Launching Android installer...");

                Uri apkUri = FileProvider.getUriForFile(
                        context,
                        context.getPackageName() + ".fileprovider",
                        targetApk
                );
                Intent installIntent = new Intent(Intent.ACTION_VIEW);
                installIntent.setDataAndType(apkUri, "application/vnd.android.package-archive");
                installIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                context.startActivity(installIntent);

                JSObject res = new JSObject();
                res.put("status", "installing");
                res.put("fileName", safeName);
                res.put("bytes", targetApk.length());
                call.resolve(res);
            } catch (Throwable err) {
                Log.e(TAG, "APK update failed: " + err.getMessage(), err);
                emitProgress("error", 0, 0, 0, err.getMessage() != null ? err.getMessage() : "Update failed");
                call.reject("Could not download/install update: " + err.getMessage());
            } finally {
                downloadInProgress = false;
                if (conn != null) conn.disconnect();
            }
        });
    }

    private HttpURLConnection openRedirectSafeConnection(String rawUrl, int depth) throws Exception {
        if (depth > 5) {
            throw new IllegalStateException("Too many redirects while downloading APK.");
        }
        if (!isAllowedGitHubApkUrl(rawUrl)) {
            throw new SecurityException("Blocked redirect to untrusted host.");
        }
        URL url = new URL(rawUrl);
        HttpURLConnection conn = (HttpURLConnection) url.openConnection();
        conn.setInstanceFollowRedirects(false);
        conn.setConnectTimeout(15000);
        conn.setReadTimeout(60000);
        conn.setRequestProperty("User-Agent", "StudyStream-Android-Updater");
        int code = conn.getResponseCode();
        if (code == HttpURLConnection.HTTP_MOVED_PERM
                || code == HttpURLConnection.HTTP_MOVED_TEMP
                || code == HttpURLConnection.HTTP_SEE_OTHER
                || code == 307
                || code == 308) {
            String location = conn.getHeaderField("Location");
            conn.disconnect();
            if (location == null || location.trim().isEmpty()) {
                throw new IllegalStateException("Redirect missing Location header.");
            }
            return openRedirectSafeConnection(location.trim(), depth + 1);
        }
        return conn;
    }

    private void emitProgress(String status, int progress, long downloadedBytes, long totalBytes, String message) {
        JSObject evt = new JSObject();
        evt.put("status", status);
        evt.put("progress", progress);
        evt.put("downloadedBytes", downloadedBytes);
        evt.put("totalBytes", totalBytes);
        evt.put("message", message);
        notifyListeners("updateProgress", evt);
    }

    private JSObject readInstalledVersion() {
        Context context = getContext();
        String pkg = context.getPackageName();
        String versionName = "1.0.0";
        long versionCode = 1L;
        try {
            PackageInfo info = context.getPackageManager().getPackageInfo(pkg, 0);
            if (info.versionName != null && !info.versionName.trim().isEmpty()) {
                versionName = info.versionName.trim();
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                versionCode = info.getLongVersionCode();
            } else {
                //noinspection deprecation
                versionCode = info.versionCode;
            }
        } catch (PackageManager.NameNotFoundException ignored) {
            // Keep defaults
        }
        JSObject out = new JSObject();
        out.put("packageName", pkg);
        out.put("versionName", versionName);
        out.put("versionCode", versionCode);
        return out;
    }

    private static boolean isAllowedGitHubApkUrl(String rawUrl) {
        if (rawUrl == null || !rawUrl.startsWith("https://")) return false;
        try {
            URL u = new URL(rawUrl);
            String host = u.getHost().toLowerCase(Locale.ROOT);
            return host.equals("github.com")
                    || host.endsWith(".github.com")
                    || host.equals("githubusercontent.com")
                    || host.endsWith(".githubusercontent.com");
        } catch (Throwable err) {
            return false;
        }
    }

    private static String sanitizeApkFilename(String raw) {
        String base = raw == null ? "StudyStream-Update.apk" : raw.replaceAll("[^A-Za-z0-9._-]", "_");
        if (!base.toLowerCase(Locale.ROOT).endsWith(".apk")) {
            base = base + ".apk";
        }
        if (base.length() > 80) {
            base = base.substring(base.length() - 80);
        }
        return base.isEmpty() ? "StudyStream-Update.apk" : base;
    }

    private static String normalizeVersion(String raw) {
        if (raw == null) return "";
        String trimmed = raw.trim();
        if (trimmed.startsWith("v") || trimmed.startsWith("V")) {
            trimmed = trimmed.substring(1);
        }
        return trimmed;
    }

    private static int compareVersions(String a, String b) {
        String[] pa = normalizeVersion(a).split("[^0-9]+");
        String[] pb = normalizeVersion(b).split("[^0-9]+");
        int max = Math.max(pa.length, pb.length);
        for (int i = 0; i < max; i++) {
            int va = (i < pa.length && !pa[i].isEmpty()) ? safeParseInt(pa[i]) : 0;
            int vb = (i < pb.length && !pb[i].isEmpty()) ? safeParseInt(pb[i]) : 0;
            if (va != vb) return Integer.compare(va, vb);
        }
        return 0;
    }

    private static int safeParseInt(String s) {
        try {
            return Integer.parseInt(s);
        } catch (NumberFormatException ignored) {
            return 0;
        }
    }
}
