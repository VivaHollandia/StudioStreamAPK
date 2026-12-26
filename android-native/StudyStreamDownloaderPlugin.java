package com.studystream.app;

import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.media.MediaScannerConnection;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.os.PowerManager;
import android.provider.MediaStore;
import android.util.Log;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.yausername.ffmpeg.FFmpeg;
import com.yausername.youtubedl_android.YoutubeDL;
import com.yausername.youtubedl_android.YoutubeDLRequest;
import com.yausername.youtubedl_android.YoutubeDLResponse;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Comparator;
import java.util.List;
import java.util.Locale;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicLong;
import java.util.concurrent.atomic.AtomicReference;

import kotlin.Unit;
import kotlin.jvm.functions.Function3;

@CapacitorPlugin(name = "StudyStreamDownloader")
public class StudyStreamDownloaderPlugin extends Plugin {
    private static final String TAG = "StudyStreamDownloader";
    private static final String OUTPUT_SUBDIR = "StudyStream";

    private static final Object INIT_LOCK = new Object();
    private static volatile boolean engineInitialized = false;
    private static volatile boolean ytDlpUpdateChecked = false;

    private static final class DownloadAttempt {
        final String label;
        final String playerClients;
        final boolean forceIpv4;
        final boolean remoteEjs;
        final boolean simpleFormat;

        DownloadAttempt(String label, String playerClients, boolean forceIpv4, boolean remoteEjs, boolean simpleFormat) {
            this.label = label;
            this.playerClients = playerClients;
            this.forceIpv4 = forceIpv4;
            this.remoteEjs = remoteEjs;
            this.simpleFormat = simpleFormat;
        }
    }

    private static final AtomicReference<StudyStreamDownloaderPlugin> ACTIVE_INSTANCE = new AtomicReference<>();
    private static final AtomicReference<String> PENDING_SHARED_URL = new AtomicReference<>(null);

    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private final AtomicReference<String> activeProcessId = new AtomicReference<>(null);
    private final AtomicBoolean cancelRequested = new AtomicBoolean(false);

    @Override
    public void load() {
        super.load();
        ACTIVE_INSTANCE.set(this);
    }

    @Override
    protected void handleOnDestroy() {
        ACTIVE_INSTANCE.compareAndSet(this, null);
        String pid = activeProcessId.getAndSet(null);
        if (pid != null) {
            try {
                YoutubeDL.getInstance().destroyProcessById(pid);
            } catch (Throwable ignored) {
                // Best-effort cleanup
            }
        }
        executor.shutdownNow();
        super.handleOnDestroy();
    }

    public static void dispatchSharedUrl(String url) {
        if (url == null || url.trim().isEmpty()) return;
        String clean = url.trim();
        PENDING_SHARED_URL.set(clean);
        StudyStreamDownloaderPlugin instance = ACTIVE_INSTANCE.get();
        if (instance != null) {
            JSObject payload = new JSObject();
            payload.put("url", clean);
            instance.notifyListeners("sharedUrl", payload, true);
        }
    }

    private void ensureEngineReady(Context appContext, String processId) throws Exception {
        synchronized (INIT_LOCK) {
            if (!engineInitialized) {
                YoutubeDL.getInstance().init(appContext);
                try {
                    FFmpeg.getInstance().init(appContext);
                } catch (Throwable t) {
                    Log.w(TAG, "FFmpeg init warning (continuing with core yt-dlp): " + t.getMessage());
                }
                engineInitialized = true;
            }
            if (!ytDlpUpdateChecked) {
                emitProgress(processId, "initializing", 3f, -1L, "Updating on-phone YouTube engine...", null, null);
                try {
                    YoutubeDL.getInstance().updateYoutubeDL(appContext, YoutubeDL.UpdateChannel._NIGHTLY);
                } catch (Throwable nightlyErr) {
                    Log.w(TAG, "Nightly yt-dlp update failed, trying stable: " + nightlyErr.getMessage());
                    try {
                        YoutubeDL.getInstance().updateYoutubeDL(appContext, YoutubeDL.UpdateChannel._STABLE);
                    } catch (Throwable stableErr) {
                        Log.w(TAG, "Stable yt-dlp update skipped (using bundled engine): " + stableErr.getMessage());
                    }
                }
                ytDlpUpdateChecked = true;
            }
        }
    }

    @PluginMethod
    public void getCapabilities(PluginCall call) {
        JSObject res = new JSObject();
        res.put("available", true);
        res.put("platform", "android");
        res.put("outputFolder", "Download/" + OUTPUT_SUBDIR);
        res.put("busy", activeProcessId.get() != null);
        String pid = activeProcessId.get();
        if (pid != null) {
            res.put("activeProcessId", pid);
        }
        call.resolve(res);
    }

    @PluginMethod
    public void getSharedUrl(PluginCall call) {
        String pending = PENDING_SHARED_URL.getAndSet(null);
        JSObject res = new JSObject();
        res.put("url", pending != null ? pending : "");
        call.resolve(res);
    }

    @PluginMethod
    public void cancelDownload(PluginCall call) {
        String requestedId = call.getString("processId");
        String currentId = activeProcessId.get();
        String targetId = (requestedId != null && !requestedId.isEmpty()) ? requestedId : currentId;

        cancelRequested.set(true);
        boolean destroyed = false;
        if (targetId != null && !targetId.isEmpty()) {
            try {
                destroyed = YoutubeDL.getInstance().destroyProcessById(targetId);
            } catch (Throwable t) {
                Log.w(TAG, "destroyProcessById failed: " + t.getMessage());
            }
        }
        JSObject res = new JSObject();
        res.put("cancelled", destroyed || targetId != null);
        res.put("processId", targetId != null ? targetId : "");
        call.resolve(res);
    }

    @PluginMethod
    public void download(PluginCall call) {
        final String rawUrl = call.getString("url", "").trim();
        if (!(rawUrl.startsWith("https://") || rawUrl.startsWith("http://"))) {
            call.reject("Please enter a valid http:// or https:// video or playlist URL.");
            return;
        }

        if (activeProcessId.get() != null) {
            call.reject("Another on-phone download is already running. Wait for it to finish or cancel it first.");
            return;
        }

        final String mode = call.getString("mode", "video").toLowerCase(Locale.ROOT);
        final String quality = call.getString("quality", "720p").toLowerCase(Locale.ROOT);
        final String audioCodec = call.getString("audioCodec", "mp3").toLowerCase(Locale.ROOT);
        final boolean allowPlaylist = Boolean.TRUE.equals(call.getBoolean("allowPlaylist", false));
        final String processId = "ss_" + UUID.randomUUID().toString().replace("-", "").substring(0, 12);

        if (!activeProcessId.compareAndSet(null, processId)) {
            call.reject("Another on-phone download is already running.");
            return;
        }
        cancelRequested.set(false);

        final Context appContext = getContext().getApplicationContext();

        executor.execute(() -> {
            PowerManager.WakeLock wakeLock = null;
            File workDir = new File(appContext.getCacheDir(), "studystream_dl_" + processId);
            try {
                PowerManager pm = (PowerManager) appContext.getSystemService(Context.POWER_SERVICE);
                if (pm != null) {
                    wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "StudyStream:OnPhoneDownload");
                    wakeLock.setReferenceCounted(false);
                    wakeLock.acquire(2 * 60 * 60 * 1000L);
                }

                emitProgress(processId, "initializing", 2f, -1L, "Preparing on-phone download engine...", null, null);
                ensureEngineReady(appContext, processId);

                if (cancelRequested.get()) {
                    emitProgress(processId, "cancelled", 0f, -1L, "Download cancelled.", null, null);
                    call.reject("Download cancelled by user.");
                    return;
                }

                if (!workDir.exists() && !workDir.mkdirs()) {
                    throw new IOException("Unable to create temporary download folder on phone.");
                }

                final AtomicLong lastEmitMs = new AtomicLong(0L);
                Function3<Float, Long, String, Unit> progressCallback = new Function3<Float, Long, String, Unit>() {
                    @Override
                    public Unit invoke(Float progress, Long etaInSeconds, String line) {
                        long now = System.currentTimeMillis();
                        float pct = progress != null ? progress : -1f;
                        long eta = etaInSeconds != null ? etaInSeconds : -1L;
                        String cleanLine = line != null ? line.trim() : "";
                        boolean important = cleanLine.startsWith("[Merger]")
                                || cleanLine.startsWith("[ExtractAudio]")
                                || cleanLine.startsWith("[download] Downloading item")
                                || pct >= 99.5f;
                        if (important || now - lastEmitMs.get() >= 250L) {
                            lastEmitMs.set(now);
                            float clamped = pct >= 0f ? Math.min(95f, Math.max(4f, pct * 0.92f + 4f)) : -1f;
                            String statusText = cleanLine.isEmpty() ? "Downloading on phone..." : cleanLine;
                            if (statusText.length() > 140) {
                                statusText = statusText.substring(0, 140);
                            }
                            emitProgress(processId, "downloading", clamped, eta, statusText, null, null);
                        }
                        return Unit.INSTANCE;
                    }
                };

                List<DownloadAttempt> attempts = buildDownloadAttempts(rawUrl);
                YoutubeDLResponse lastResponse = null;
                Throwable lastError = null;
                boolean succeeded = false;

                for (int i = 0; i < attempts.size(); i++) {
                    if (cancelRequested.get()) {
                        emitProgress(processId, "cancelled", 0f, -1L, "Download cancelled.", null, null);
                        call.reject("Download cancelled by user.");
                        return;
                    }

                    DownloadAttempt attempt = attempts.get(i);
                    if (i > 0 && countFinishedMediaFiles(workDir) == 0) {
                        clearWorkDirContents(workDir);
                    }

                    emitProgress(processId, "downloading", 4f, -1L, attempt.label, null, null);
                    YoutubeDLRequest request = buildDownloadRequest(
                            rawUrl, mode, quality, audioCodec, allowPlaylist, workDir, attempt
                    );

                    try {
                        lastResponse = YoutubeDL.getInstance().execute(request, processId, progressCallback);
                        if (cancelRequested.get()) {
                            emitProgress(processId, "cancelled", 0f, -1L, "Download cancelled.", null, null);
                            call.reject("Download cancelled by user.");
                            return;
                        }
                        if (countFinishedMediaFiles(workDir) > 0) {
                            succeeded = true;
                            break;
                        }
                    } catch (Throwable attemptErr) {
                        if (cancelRequested.get()) {
                            emitProgress(processId, "cancelled", 0f, -1L, "Download cancelled.", null, null);
                            call.reject("Download cancelled by user.");
                            return;
                        }
                        lastError = attemptErr;
                        Log.w(TAG, "Attempt " + (i + 1) + "/" + attempts.size() + " failed: " + attemptErr.getMessage());
                        if (countFinishedMediaFiles(workDir) > 0) {
                            succeeded = true;
                            break;
                        }
                    }
                }

                if (!succeeded && lastError != null) {
                    throw lastError;
                }

                emitProgress(processId, "saving", 96f, 0L, "Saving to Download/" + OUTPUT_SUBDIR + "...", null, null);
                List<String> savedFiles = exportFinishedFiles(appContext, workDir);

                if (savedFiles.isEmpty()) {
                    String errOut = lastResponse != null && lastResponse.getErr() != null ? lastResponse.getErr().trim() : "";
                    String msg = errOut.isEmpty()
                            ? "Download finished without creating a playable media file."
                            : errOut.substring(Math.max(0, errOut.length() - 240));
                    emitProgress(processId, "error", 0f, -1L, msg, null, msg);
                    call.reject(msg);
                    return;
                }

                JSArray filesArray = new JSArray();
                for (String name : savedFiles) {
                    filesArray.put(name);
                }

                String doneMsg = savedFiles.size() == 1
                        ? "Saved " + savedFiles.get(0) + " to Download/" + OUTPUT_SUBDIR
                        : "Saved " + savedFiles.size() + " files to Download/" + OUTPUT_SUBDIR;
                emitProgress(processId, "completed", 100f, 0L, doneMsg, filesArray, null);

                JSObject result = new JSObject();
                result.put("processId", processId);
                result.put("files", filesArray);
                result.put("fileCount", savedFiles.size());
                result.put("outputFolder", "Download/" + OUTPUT_SUBDIR);
                call.resolve(result);
            } catch (Throwable t) {
                if (cancelRequested.get()) {
                    emitProgress(processId, "cancelled", 0f, -1L, "Download cancelled.", null, null);
                    call.reject("Download cancelled by user.");
                } else {
                    String rawMsg = t.getMessage() != null ? t.getMessage().trim() : "On-phone download failed.";
                    String cleanMsg = rawMsg.length() > 280 ? rawMsg.substring(rawMsg.length() - 280) : rawMsg;
                    Log.e(TAG, "On-phone download error: " + rawMsg, t);
                    emitProgress(processId, "error", 0f, -1L, cleanMsg, null, cleanMsg);
                    call.reject(cleanMsg);
                }
            } finally {
                activeProcessId.compareAndSet(processId, null);
                deleteRecursive(workDir);
                if (wakeLock != null && wakeLock.isHeld()) {
                    try {
                        wakeLock.release();
                    } catch (Throwable ignored) {
                        // Ignore wake lock release errors
                    }
                }
            }
        });
    }

    private boolean isYouTubeUrl(String url) {
        String lower = url != null ? url.toLowerCase(Locale.ROOT) : "";
        return lower.contains("youtube.com/")
                || lower.contains("youtu.be/")
                || lower.contains("youtube-nocookie.com/")
                || lower.contains("music.youtube.com/");
    }

    private List<DownloadAttempt> buildDownloadAttempts(String url) {
        List<DownloadAttempt> attempts = new ArrayList<>();
        if (isYouTubeUrl(url)) {
            // 1. Android VR / TV clients bypass YouTube's web SABR restriction & avoid PO-token 403 on mobile networks
            attempts.add(new DownloadAttempt(
                    "Connecting via Android/TV stream client...",
                    "android_vr,android_sdkless,tv",
                    true,
                    false,
                    false
            ));
            // 2. Updated yt-dlp default client with bundled QuickJS + remote EJS challenge solver
            attempts.add(new DownloadAttempt(
                    "Retrying with QuickJS YouTube solver...",
                    null,
                    true,
                    true,
                    false
            ));
            // 3. TV / mobile web client without forced IPv4 (supports IPv6-only mobile networks)
            attempts.add(new DownloadAttempt(
                    "Retrying via mobile/TV client...",
                    "tv,mweb,android_vr",
                    false,
                    true,
                    false
            ));
            // 4. Progressive single-stream fallback in case DASH/merge is restricted
            attempts.add(new DownloadAttempt(
                    "Retrying with compatible direct format...",
                    "android_vr,ios,mweb",
                    false,
                    false,
                    true
            ));
        } else {
            attempts.add(new DownloadAttempt(
                    "Connecting directly from your phone...",
                    null,
                    false,
                    false,
                    false
            ));
        }
        return attempts;
    }

    private YoutubeDLRequest buildDownloadRequest(
            String url,
            String mode,
            String quality,
            String audioCodec,
            boolean allowPlaylist,
            File workDir,
            DownloadAttempt attempt
    ) {
        YoutubeDLRequest request = new YoutubeDLRequest(url);
        request.addOption("--no-mtime");
        request.addOption("--no-cache-dir");
        request.addOption("--newline");
        request.addOption("--retries", "4");
        request.addOption("--fragment-retries", "4");
        request.addOption("--socket-timeout", "25");
        request.addOption("--restrict-filenames");

        if (attempt.forceIpv4) {
            request.addOption("--force-ipv4");
        }
        if (attempt.remoteEjs) {
            request.addOption("--remote-components", "ejs:github");
        }
        if (attempt.playerClients != null && !attempt.playerClients.isEmpty()) {
            request.addOption("--extractor-args", "youtube:player_client=" + attempt.playerClients);
        }

        if (allowPlaylist) {
            request.addOption("--yes-playlist");
            request.addOption("--ignore-errors");
            request.addOption("-o", workDir.getAbsolutePath() + "/%(playlist_index|00)s - %(title).100s.%(ext)s");
        } else {
            request.addOption("--no-playlist");
            request.addOption("-o", workDir.getAbsolutePath() + "/%(title).120s.%(ext)s");
        }

        if ("audio".equals(mode) || "mp3".equals(mode) || "music".equals(mode)) {
            String targetAudio = "m4a".equals(audioCodec) ? "m4a" : "mp3";
            request.addOption("-x");
            request.addOption("--audio-format", targetAudio);
            request.addOption("--audio-quality", "0");
        } else {
            String height = parseMaxHeight(quality);
            String selector = attempt.simpleFormat
                    ? "best[ext=mp4][height<=" + height + "]/best[height<=" + height + "]/best"
                    : "bestvideo[vcodec^=avc1][height<=" + height + "]+bestaudio[acodec^=mp4a]/"
                            + "best[ext=mp4][height<=" + height + "]/"
                            + "bestvideo[height<=" + height + "]+bestaudio/"
                            + "best[height<=" + height + "]/"
                            + "best";
            request.addOption("-f", selector);
            request.addOption("--merge-output-format", "mp4");
        }
        return request;
    }

    private int countFinishedMediaFiles(File workDir) {
        File[] rawFiles = workDir.listFiles();
        if (rawFiles == null) return 0;
        int count = 0;
        for (File file : rawFiles) {
            if (!file.isFile() || file.length() <= 0) continue;
            String lower = file.getName().toLowerCase(Locale.ROOT);
            if (lower.endsWith(".part") || lower.endsWith(".ytdl") || lower.endsWith(".temp")
                    || lower.endsWith(".webp") || lower.endsWith(".jpg") || lower.endsWith(".json")) {
                continue;
            }
            count++;
        }
        return count;
    }

    private void clearWorkDirContents(File workDir) {
        File[] children = workDir.listFiles();
        if (children == null) return;
        for (File child : children) {
            deleteRecursive(child);
        }
    }

    private String parseMaxHeight(String quality) {
        if ("2160p".equals(quality)) return "2160";
        if ("1440p".equals(quality)) return "1440";
        if ("1080p".equals(quality)) return "1080";
        if ("480p".equals(quality)) return "480";
        if ("360p".equals(quality)) return "360";
        return "720";
    }

    private List<String> exportFinishedFiles(Context context, File workDir) throws IOException {
        List<String> savedNames = new ArrayList<>();
        File[] rawFiles = workDir.listFiles();
        if (rawFiles == null || rawFiles.length == 0) return savedNames;

        Arrays.sort(rawFiles, Comparator.comparing(File::getName));
        for (File file : rawFiles) {
            if (!file.isFile() || file.length() <= 0) continue;
            String name = file.getName();
            String lower = name.toLowerCase(Locale.ROOT);
            if (lower.endsWith(".part") || lower.endsWith(".ytdl") || lower.endsWith(".temp")
                    || lower.endsWith(".webp") || lower.endsWith(".jpg") || lower.endsWith(".json")) {
                continue;
            }
            String mimeType = guessMimeType(lower);
            String savedName = saveFileToDownloads(context, file, name, mimeType);
            if (savedName != null) {
                savedNames.add(savedName);
            }
        }
        return savedNames;
    }

    private String saveFileToDownloads(Context context, File source, String displayName, String mimeType) throws IOException {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ContentResolver resolver = context.getContentResolver();
            ContentValues values = new ContentValues();
            values.put(MediaStore.Downloads.DISPLAY_NAME, displayName);
            values.put(MediaStore.Downloads.MIME_TYPE, mimeType);
            values.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/" + OUTPUT_SUBDIR);
            values.put(MediaStore.Downloads.IS_PENDING, 1);

            Uri uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
            if (uri == null) {
                throw new IOException("Could not create destination entry in Download/" + OUTPUT_SUBDIR);
            }
            try (InputStream in = new FileInputStream(source);
                 OutputStream out = resolver.openOutputStream(uri)) {
                if (out == null) {
                    throw new IOException("Could not open output stream for " + displayName);
                }
                copyStream(in, out);
            } catch (IOException err) {
                resolver.delete(uri, null, null);
                throw err;
            }

            ContentValues doneValues = new ContentValues();
            doneValues.put(MediaStore.Downloads.IS_PENDING, 0);
            resolver.update(uri, doneValues, null, null);
            return displayName;
        }

        File publicDownloads = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS);
        File targetDir = new File(publicDownloads, OUTPUT_SUBDIR);
        if (!targetDir.exists() && !targetDir.mkdirs()) {
            throw new IOException("Could not create Download/" + OUTPUT_SUBDIR + " folder.");
        }
        File targetFile = uniqueFile(targetDir, displayName);
        try (InputStream in = new FileInputStream(source);
             OutputStream out = new FileOutputStream(targetFile)) {
            copyStream(in, out);
        }
        MediaScannerConnection.scanFile(
                context,
                new String[]{targetFile.getAbsolutePath()},
                new String[]{mimeType},
                null
        );
        return targetFile.getName();
    }

    private File uniqueFile(File dir, String filename) {
        File candidate = new File(dir, filename);
        if (!candidate.exists()) return candidate;
        int dot = filename.lastIndexOf('.');
        String base = dot > 0 ? filename.substring(0, dot) : filename;
        String ext = dot > 0 ? filename.substring(dot) : "";
        for (int i = 1; i <= 999; i++) {
            File next = new File(dir, base + " (" + i + ")" + ext);
            if (!next.exists()) return next;
        }
        return new File(dir, base + "_" + System.currentTimeMillis() + ext);
    }

    private void copyStream(InputStream in, OutputStream out) throws IOException {
        byte[] buffer = new byte[64 * 1024];
        int read;
        while ((read = in.read(buffer)) != -1) {
            out.write(buffer, 0, read);
        }
        out.flush();
    }

    private String guessMimeType(String lowerName) {
        if (lowerName.endsWith(".mp4")) return "video/mp4";
        if (lowerName.endsWith(".webm")) return "video/webm";
        if (lowerName.endsWith(".mkv")) return "video/x-matroska";
        if (lowerName.endsWith(".mp3")) return "audio/mpeg";
        if (lowerName.endsWith(".m4a")) return "audio/mp4";
        if (lowerName.endsWith(".opus")) return "audio/opus";
        if (lowerName.endsWith(".ogg")) return "audio/ogg";
        return "application/octet-stream";
    }

    private void emitProgress(
            String processId,
            String status,
            float progress,
            long etaSeconds,
            String line,
            JSArray files,
            String error
    ) {
        JSObject payload = new JSObject();
        payload.put("processId", processId);
        payload.put("status", status);
        if (progress >= 0f) {
            payload.put("progress", Math.round(progress));
        }
        if (etaSeconds >= 0L) {
            payload.put("etaSeconds", etaSeconds);
        }
        payload.put("line", line != null ? line : "");
        payload.put("outputFolder", "Download/" + OUTPUT_SUBDIR);
        if (files != null) {
            payload.put("files", files);
        }
        if (error != null) {
            payload.put("error", error);
        }
        notifyListeners("downloadProgress", payload);
    }

    private void deleteRecursive(File target) {
        if (target == null || !target.exists()) return;
        if (target.isDirectory()) {
            File[] children = target.listFiles();
            if (children != null) {
                for (File child : children) {
                    deleteRecursive(child);
                }
            }
        }
        //noinspection ResultOfMethodCallIgnored
        target.delete();
    }
}
