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

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.Comparator;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicLong;
import java.util.concurrent.atomic.AtomicReference;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import kotlin.Unit;
import kotlin.jvm.functions.Function3;

/**
 * Native Android On-Phone Trim, Track-Detection & Course-Split Studio.
 * Uses the bundled youtubedl-android (yt-dlp) + FFmpeg (libffmpeg.so) directly on the phone,
 * so YouTube URLs can be scanned for tracks and split into MP3/M4A/MP4 files with zero cookies
 * and zero cloud uploads — matching the Mac/Windows desktop experience.
 *
 * Kept completely separate from StudyStreamDownloaderPlugin.java.
 */
@CapacitorPlugin(name = "StudyStreamOnPhoneStudio")
public class StudyStreamOnPhoneStudioPlugin extends Plugin {
    private static final String TAG = "StudyStreamStudio";
    private static final String OUTPUT_ROOT = "StudyStream";
    private static final String CACHE_SUBDIR = "studystream_studio_cache";
    private static final long CACHE_TTL_MS = 6L * 60L * 60L * 1000L; // 6 hours
    private static final int MAX_TRACKS = 150;

    private static final Object INIT_LOCK = new Object();
    private static volatile boolean engineInitialized = false;
    private static volatile boolean ytDlpUpdateChecked = false;

    private static final Pattern DURATION_RE = Pattern.compile("Duration:\\s*(\\d+):(\\d+):(\\d+(?:\\.\\d+)?)");
    private static final Pattern SILENCE_START_RE = Pattern.compile("silence_start:\\s*([0-9]+(?:\\.[0-9]+)?)");
    private static final Pattern SILENCE_END_RE = Pattern.compile("silence_end:\\s*([0-9]+(?:\\.[0-9]+)?)");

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

    private static final class TrackRange {
        final String title;
        final int startSeconds;
        final int endSeconds;

        TrackRange(String title, int startSeconds, int endSeconds) {
            this.title = title;
            this.startSeconds = startSeconds;
            this.endSeconds = endSeconds;
        }
    }

    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private final AtomicReference<String> activeProcessId = new AtomicReference<>(null);
    private final AtomicReference<Process> activeFfmpegProcess = new AtomicReference<>(null);
    private final AtomicBoolean cancelRequested = new AtomicBoolean(false);

    @Override
    protected void handleOnDestroy() {
        cancelActiveProcesses();
        executor.shutdownNow();
        super.handleOnDestroy();
    }

    private void cancelActiveProcesses() {
        cancelRequested.set(true);
        String pid = activeProcessId.get();
        if (pid != null) {
            try {
                YoutubeDL.getInstance().destroyProcessById(pid);
            } catch (Throwable ignored) {
                // Best-effort
            }
        }
        Process p = activeFfmpegProcess.getAndSet(null);
        if (p != null) {
            try {
                p.destroyForcibly();
            } catch (Throwable ignored) {
                // Best-effort
            }
        }
    }

    @PluginMethod
    public void getCapabilities(PluginCall call) {
        Context ctx = getContext().getApplicationContext();
        File ffmpegBin = resolveFfmpegBinary(ctx);
        JSObject res = new JSObject();
        res.put("available", ffmpegBin != null && ffmpegBin.exists());
        res.put("platform", "android");
        res.put("busy", activeProcessId.get() != null);
        call.resolve(res);
    }

    @PluginMethod
    public void cancelJob(PluginCall call) {
        boolean hadActive = activeProcessId.get() != null || activeFfmpegProcess.get() != null;
        cancelActiveProcesses();
        JSObject res = new JSObject();
        res.put("cancelled", hadActive);
        call.resolve(res);
    }

    @PluginMethod
    public void detectTracks(PluginCall call) {
        final String rawUrl = call.getString("url", "").trim();
        if (!(rawUrl.startsWith("https://") || rawUrl.startsWith("http://"))) {
            call.reject("Please enter a valid http:// or https:// video URL.");
            return;
        }
        final String sensitivity = call.getString("sensitivity", "auto").toLowerCase(Locale.ROOT);
        final int minTrackSeconds = Math.max(10, Math.min(600, call.getInt("minTrackSeconds", 45)));
        final String jobId = "st_scan_" + UUID.randomUUID().toString().replace("-", "").substring(0, 10);

        if (!activeProcessId.compareAndSet(null, jobId)) {
            call.reject("Another on-phone studio task is already running. Wait or cancel it first.");
            return;
        }
        cancelRequested.set(false);
        final Context appContext = getContext().getApplicationContext();

        executor.execute(() -> {
            PowerManager.WakeLock wakeLock = acquireWakeLock(appContext, "StudyStream:OnPhoneTrackScan");
            try {
                emitStudioProgress(jobId, "initializing", 2, "Preparing on-phone audio engine...", 0, 0, null, null, null);
                ensureEngineReady(appContext, jobId);
                checkCancelled();

                File audioFile = downloadOrReuseCachedSource(appContext, rawUrl, "audio", "720p", "m4a", jobId, 5, 65);
                checkCancelled();

                emitStudioProgress(jobId, "scanning", 68, "Analyzing audio duration on phone...", 0, 0, null, null, null);
                double totalDuration = probeDurationWithFfmpeg(appContext, audioFile);
                if (totalDuration <= 5.0) {
                    throw new IOException("Could not read audio duration from downloaded media.");
                }
                checkCancelled();

                List<TrackRange> tracks = new ArrayList<>();
                String method = "silence";

                if (!"continuous".equals(sensitivity)) {
                    emitStudioProgress(jobId, "scanning", 76, "Scanning silence gaps between tracks...", 0, 0, null, null, null);
                    tracks = detectTracksViaSilence(appContext, audioFile, totalDuration, -30.0, 1.2, minTrackSeconds);
                    checkCancelled();
                    if (tracks.size() < 2 && "auto".equals(sensitivity)) {
                        emitStudioProgress(jobId, "scanning", 82, "Refining silence threshold (-26 dB)...", 0, 0, null, null, null);
                        tracks = detectTracksViaSilence(appContext, audioFile, totalDuration, -26.0, 0.8, minTrackSeconds);
                        checkCancelled();
                    }
                }

                if (tracks.size() < 2) {
                    emitStudioProgress(jobId, "scanning", 88, "Scanning continuous mix energy transitions...", 0, 0, null, null, null);
                    List<TrackRange> energyTracks = detectTracksViaEnergyTransitions(appContext, audioFile, totalDuration, minTrackSeconds);
                    checkCancelled();
                    if (energyTracks.size() >= 2) {
                        tracks = energyTracks;
                        method = "energy-transition";
                    }
                }

                if (tracks.isEmpty()) {
                    tracks.add(new TrackRange("Track 1", 0, (int) Math.max(1, Math.round(totalDuration))));
                    method = "single";
                }

                JSArray tracksArr = new JSArray();
                for (int i = 0; i < tracks.size(); i++) {
                    TrackRange tr = tracks.get(i);
                    JSObject item = new JSObject();
                    item.put("id", "tr_" + (i + 1));
                    item.put("title", tr.title);
                    item.put("startSeconds", tr.startSeconds);
                    item.put("endSeconds", tr.endSeconds);
                    tracksArr.put(item);
                }

                String methodLabel = "silence".equals(method)
                        ? "silence-gap audio scan"
                        : ("energy-transition".equals(method) ? "continuous mix transition scan" : "single-track scan");
                String summary = "Detected " + tracks.size() + (tracks.size() == 1 ? " track" : " tracks")
                        + " on your phone via " + methodLabel + " (no cookies required).";

                emitStudioProgress(jobId, "completed", 100, summary, tracks.size(), tracks.size(), null, null, null);

                JSObject res = new JSObject();
                res.put("tracks", tracksArr);
                res.put("totalDurationSeconds", Math.round(totalDuration));
                res.put("method", method);
                res.put("summary", summary);
                call.resolve(res);
            } catch (Throwable t) {
                handleFailure(call, jobId, t, "On-phone track detection failed.");
            } finally {
                activeProcessId.compareAndSet(jobId, null);
                activeFfmpegProcess.set(null);
                releaseWakeLock(wakeLock);
            }
        });
    }

    @PluginMethod
    public void splitCourse(PluginCall call) {
        final String rawUrl = call.getString("url", "").trim();
        if (!(rawUrl.startsWith("https://") || rawUrl.startsWith("http://"))) {
            call.reject("Please enter a valid http:// or https:// video URL.");
            return;
        }
        final String mode = "audio".equalsIgnoreCase(call.getString("mode", "video")) ? "audio" : "video";
        final String quality = call.getString("videoQuality", "720p").toLowerCase(Locale.ROOT);
        final String audioCodec = "m4a".equalsIgnoreCase(call.getString("audioCodec", "mp3")) ? "m4a" : "mp3";
        final String audioBitrate = sanitizeBitrate(call.getString("audioBitrate", "192k"));
        final String courseTitle = sanitizeFolderName(call.getString("courseTitle", "Split_Course"));

        JSArray rawChapters = call.getArray("chapters");
        final List<TrackRange> chapters = parseChaptersArray(rawChapters);
        if (chapters.isEmpty()) {
            call.reject("Add or auto-detect at least one track/chapter before splitting.");
            return;
        }

        final String jobId = "st_split_" + UUID.randomUUID().toString().replace("-", "").substring(0, 10);
        if (!activeProcessId.compareAndSet(null, jobId)) {
            call.reject("Another on-phone studio task is already running. Wait or cancel it first.");
            return;
        }
        cancelRequested.set(false);
        final Context appContext = getContext().getApplicationContext();

        executor.execute(() -> {
            PowerManager.WakeLock wakeLock = acquireWakeLock(appContext, "StudyStream:OnPhoneSplit");
            File splitWorkDir = new File(appContext.getCacheDir(), "studystream_split_" + jobId);
            try {
                emitStudioProgress(jobId, "initializing", 2, "Preparing on-phone FFmpeg & yt-dlp...", 0, chapters.size(), null, null, null);
                ensureEngineReady(appContext, jobId);
                checkCancelled();

                // Download source media directly on the phone (reuses cached audio if already scanned!)
                File sourceFile = downloadOrReuseCachedSource(appContext, rawUrl, mode, quality, audioCodec, jobId, 4, 52);
                checkCancelled();

                if (!splitWorkDir.exists() && !splitWorkDir.mkdirs()) {
                    throw new IOException("Unable to create temporary split workspace on phone.");
                }

                String subFolder = OUTPUT_ROOT + "/" + courseTitle;
                List<String> savedNames = new ArrayList<>();
                int total = chapters.size();

                for (int i = 0; i < total; i++) {
                    checkCancelled();
                    TrackRange ch = chapters.get(i);
                    int dur = Math.max(1, ch.endSeconds - ch.startSeconds);
                    String prefix = String.format(Locale.US, "%02d", i + 1);
                    String safeTitle = sanitizeFileStem(ch.title, "Track_" + prefix);

                    int pct = 54 + (int) Math.round(((double) i / (double) total) * 44.0);
                    emitStudioProgress(
                            jobId,
                            "splitting",
                            Math.min(98, pct),
                            "Splitting " + (i + 1) + "/" + total + ": " + ch.title,
                            i,
                            total,
                            "Download/" + subFolder,
                            null,
                            null
                    );

                    File outFile = splitSingleTrackWithFfmpeg(
                            appContext,
                            sourceFile,
                            splitWorkDir,
                            prefix + " - " + safeTitle,
                            ch.startSeconds,
                            dur,
                            mode,
                            audioCodec,
                            audioBitrate
                    );
                    checkCancelled();

                    String savedName = saveFileToDownloadsSubfolder(appContext, outFile, outFile.getName(), subFolder);
                    if (savedName != null) {
                        savedNames.add(savedName);
                    }
                    // Free temporary clip immediately so phone cache stays tiny even for 55+ tracks
                    //noinspection ResultOfMethodCallIgnored
                    outFile.delete();
                }

                if (savedNames.isEmpty()) {
                    throw new IOException("Splitting finished without creating any output tracks.");
                }

                JSArray filesArr = new JSArray();
                for (String name : savedNames) {
                    filesArr.put(name);
                }

                String doneMsg = "Saved " + savedNames.size() + " tracks directly to Download/" + subFolder;
                emitStudioProgress(
                        jobId,
                        "completed",
                        100,
                        doneMsg,
                        savedNames.size(),
                        total,
                        "Download/" + subFolder,
                        filesArr,
                        null
                );

                JSObject res = new JSObject();
                res.put("jobId", jobId);
                res.put("files", filesArr);
                res.put("fileCount", savedNames.size());
                res.put("outputFolder", "Download/" + subFolder);
                res.put("message", doneMsg);
                call.resolve(res);
            } catch (Throwable t) {
                handleFailure(call, jobId, t, "On-phone course splitting failed.");
            } finally {
                activeProcessId.compareAndSet(jobId, null);
                activeFfmpegProcess.set(null);
                deleteRecursive(splitWorkDir);
                releaseWakeLock(wakeLock);
            }
        });
    }

    private void ensureEngineReady(Context appContext, String jobId) throws Exception {
        synchronized (INIT_LOCK) {
            if (!engineInitialized) {
                YoutubeDL.getInstance().init(appContext);
                FFmpeg.getInstance().init(appContext);
                engineInitialized = true;
            }
            if (!ytDlpUpdateChecked) {
                emitStudioProgress(jobId, "initializing", 3, "Checking on-phone YouTube engine...", 0, 0, null, null, null);
                try {
                    YoutubeDL.getInstance().updateYoutubeDL(appContext, YoutubeDL.UpdateChannel._NIGHTLY);
                } catch (Throwable nightlyErr) {
                    try {
                        YoutubeDL.getInstance().updateYoutubeDL(appContext, YoutubeDL.UpdateChannel._STABLE);
                    } catch (Throwable ignored) {
                        // Use bundled engine
                    }
                }
                ytDlpUpdateChecked = true;
            }
        }
        File ffmpegBin = resolveFfmpegBinary(appContext);
        if (ffmpegBin == null || !ffmpegBin.exists()) {
            throw new IOException("Bundled on-phone FFmpeg binary was not found.");
        }
    }

    private File resolveFfmpegBinary(Context appContext) {
        File nativeDir = new File(appContext.getApplicationInfo().nativeLibraryDir);
        File libFfmpeg = new File(nativeDir, "libffmpeg.so");
        if (libFfmpeg.exists()) {
            return libFfmpeg;
        }
        File pkgBin = new File(new File(new File(appContext.getNoBackupFilesDir(), "youtubedl-android"), "packages/ffmpeg/usr/bin"), "ffmpeg");
        return pkgBin.exists() ? pkgBin : null;
    }

    private String buildLdLibraryPath(Context appContext) {
        File packagesDir = new File(new File(appContext.getNoBackupFilesDir(), "youtubedl-android"), "packages");
        String pythonLib = new File(packagesDir, "python/usr/lib").getAbsolutePath();
        String ffmpegLib = new File(packagesDir, "ffmpeg/usr/lib").getAbsolutePath();
        String aria2cLib = new File(packagesDir, "aria2c/usr/lib").getAbsolutePath();
        String nativeDir = appContext.getApplicationInfo().nativeLibraryDir;
        return pythonLib + ":" + ffmpegLib + ":" + aria2cLib + ":" + nativeDir;
    }

    private Process startFfmpeg(Context appContext, List<String> args) throws IOException {
        File ffmpegBin = resolveFfmpegBinary(appContext);
        if (ffmpegBin == null || !ffmpegBin.exists()) {
            throw new IOException("Bundled FFmpeg binary not found on phone.");
        }
        List<String> cmd = new ArrayList<>();
        cmd.add(ffmpegBin.getAbsolutePath());
        cmd.addAll(args);

        ProcessBuilder pb = new ProcessBuilder(cmd);
        Map<String, String> env = pb.environment();
        env.put("LD_LIBRARY_PATH", buildLdLibraryPath(appContext));
        env.put("TMPDIR", appContext.getCacheDir().getAbsolutePath());
        Process proc = pb.start();
        activeFfmpegProcess.set(proc);
        return proc;
    }

    private File downloadOrReuseCachedSource(
            Context appContext,
            String url,
            String mode,
            String quality,
            String audioCodec,
            String jobId,
            int pctStart,
            int pctEnd
    ) throws Exception {
        File cacheDir = new File(appContext.getCacheDir(), CACHE_SUBDIR);
        if (!cacheDir.exists() && !cacheDir.mkdirs()) {
            throw new IOException("Unable to create cache folder on phone.");
        }
        pruneOldCacheEntries(cacheDir);

        String cacheKey = sha256Hex(url + "|" + mode + "|" + ("video".equals(mode) ? quality : "audio")).substring(0, 16);
        File existing = findCachedMediaFile(cacheDir, cacheKey);
        if (existing != null && existing.length() > 16 * 1024) {
            emitStudioProgress(jobId, "downloading", pctEnd, "Reusing cached source on phone...", 0, 0, null, null, null);
            return existing;
        }

        File dlDir = new File(cacheDir, "tmp_" + jobId);
        if (!dlDir.exists() && !dlDir.mkdirs()) {
            throw new IOException("Unable to create temporary download directory.");
        }

        try {
            final AtomicLong lastEmitMs = new AtomicLong(0L);
            final int pctSpan = Math.max(1, pctEnd - pctStart);
            Function3<Float, Long, String, Unit> progressCb = new Function3<Float, Long, String, Unit>() {
                @Override
                public Unit invoke(Float progress, Long etaSec, String line) {
                    long now = System.currentTimeMillis();
                    float pct = progress != null ? progress : -1f;
                    String cleanLine = line != null ? line.trim() : "";
                    boolean important = cleanLine.startsWith("[Merger]")
                            || cleanLine.startsWith("[ExtractAudio]")
                            || pct >= 99.0f;
                    if (important || now - lastEmitMs.get() >= 300L) {
                        lastEmitMs.set(now);
                        int mappedPct = pct >= 0f
                                ? Math.min(pctEnd, Math.max(pctStart, pctStart + Math.round((pct / 100f) * pctSpan)))
                                : pctStart;
                        String label = cleanLine.isEmpty() ? "Downloading on phone..." : cleanLine;
                        if (cleanLine.startsWith("[Merger]")) {
                            label = "Merging video & audio on phone...";
                        } else if (cleanLine.startsWith("[ExtractAudio]")) {
                            label = "Preparing audio stream on phone...";
                        } else if (label.length() > 120) {
                            label = label.substring(0, 120);
                        }
                        emitStudioProgress(jobId, "downloading", mappedPct, label, 0, 0, null, null, null);
                    }
                    return Unit.INSTANCE;
                }
            };

            List<DownloadAttempt> attempts = buildDownloadAttempts(url);
            Throwable lastError = null;
            File downloaded = null;

            for (int i = 0; i < attempts.size(); i++) {
                checkCancelled();
                if (i > 0) {
                    clearDirectory(dlDir);
                }
                DownloadAttempt attempt = attempts.get(i);
                emitStudioProgress(jobId, "downloading", pctStart, attempt.label, 0, 0, null, null, null);
                YoutubeDLRequest req = buildSourceDownloadRequest(url, mode, quality, dlDir, cacheKey, attempt);
                try {
                    YoutubeDL.getInstance().execute(req, jobId, progressCb);
                    checkCancelled();
                    downloaded = findFirstMediaFile(dlDir);
                    if (downloaded != null && downloaded.length() > 0) {
                        break;
                    }
                } catch (Throwable err) {
                    checkCancelled();
                    lastError = err;
                    Log.w(TAG, "Studio download attempt " + (i + 1) + " failed: " + err.getMessage());
                    downloaded = findFirstMediaFile(dlDir);
                    if (downloaded != null && downloaded.length() > 0) {
                        break;
                    }
                }
            }

            if (downloaded == null || !downloaded.exists()) {
                if (lastError != null) {
                    throw new IOException(lastError.getMessage() != null ? lastError.getMessage() : "On-phone download failed.", lastError);
                }
                throw new IOException("On-phone download finished without creating a media file.");
            }

            String ext = getExtension(downloaded.getName());
            File cachedDest = new File(cacheDir, cacheKey + ext);
            if (cachedDest.exists()) {
                //noinspection ResultOfMethodCallIgnored
                cachedDest.delete();
            }
            if (!downloaded.renameTo(cachedDest)) {
                copyFile(downloaded, cachedDest);
            }
            emitStudioProgress(jobId, "downloading", pctEnd, "Downloaded source on phone.", 0, 0, null, null, null);
            return cachedDest;
        } finally {
            deleteRecursive(dlDir);
        }
    }

    private YoutubeDLRequest buildSourceDownloadRequest(
            String url,
            String mode,
            String quality,
            File dlDir,
            String stem,
            DownloadAttempt attempt
    ) {
        YoutubeDLRequest req = new YoutubeDLRequest(url);
        req.addOption("--no-playlist");
        req.addOption("--no-mtime");
        req.addOption("--no-cache-dir");
        req.addOption("--newline");
        req.addOption("--retries", "4");
        req.addOption("--fragment-retries", "4");
        req.addOption("--socket-timeout", "25");
        if (attempt.forceIpv4) {
            req.addOption("--force-ipv4");
        }
        if (attempt.remoteEjs) {
            req.addOption("--remote-components", "ejs:github");
        }
        if (attempt.playerClients != null && !attempt.playerClients.isEmpty()) {
            req.addOption("--extractor-args", "youtube:player_client=" + attempt.playerClients);
        }
        req.addOption("-o", dlDir.getAbsolutePath() + "/" + stem + ".%(ext)s");

        if ("audio".equals(mode)) {
            req.addOption("-f", "bestaudio[ext=m4a]/bestaudio[ext=webm]/bestaudio/best");
        } else {
            String height = parseMaxHeight(quality);
            String selector = attempt.simpleFormat
                    ? "best[ext=mp4][height<=" + height + "]/best[height<=" + height + "]/best"
                    : "bestvideo[vcodec^=avc1][height<=" + height + "]+bestaudio[acodec^=mp4a]/"
                            + "best[ext=mp4][height<=" + height + "]/"
                            + "bestvideo[height<=" + height + "]+bestaudio/"
                            + "best[height<=" + height + "]/"
                            + "best";
            req.addOption("-f", selector);
            req.addOption("--merge-output-format", "mp4");
        }
        return req;
    }

    private double probeDurationWithFfmpeg(Context appContext, File mediaFile) throws Exception {
        Process proc = startFfmpeg(appContext, Arrays.asList("-hide_banner", "-i", mediaFile.getAbsolutePath()));
        StringBuilder stderr = new StringBuilder();
        try (BufferedReader reader = new BufferedReader(new InputStreamReader(proc.getErrorStream(), StandardCharsets.UTF_8))) {
            String line;
            while ((line = reader.readLine()) != null) {
                stderr.append(line).append('\n');
            }
        } finally {
            proc.waitFor();
            activeFfmpegProcess.compareAndSet(proc, null);
        }
        Matcher m = DURATION_RE.matcher(stderr.toString());
        if (m.find()) {
            double h = Double.parseDouble(m.group(1));
            double min = Double.parseDouble(m.group(2));
            double sec = Double.parseDouble(m.group(3));
            return h * 3600.0 + min * 60.0 + sec;
        }
        return 0.0;
    }

    private List<TrackRange> detectTracksViaSilence(
            Context appContext,
            File mediaFile,
            double totalDuration,
            double noiseDb,
            double minSilenceSec,
            int minTrackSeconds
    ) throws Exception {
        String filter = String.format(Locale.US, "silencedetect=n=%.1fdB:d=%.2f", noiseDb, minSilenceSec);
        Process proc = startFfmpeg(appContext, Arrays.asList(
                "-hide_banner",
                "-nostats",
                "-i", mediaFile.getAbsolutePath(),
                "-vn",
                "-af", filter,
                "-f", "null",
                "-"
        ));

        List<Double> midpoints = new ArrayList<>();
        Double pendingStart = null;

        try (BufferedReader reader = new BufferedReader(new InputStreamReader(proc.getErrorStream(), StandardCharsets.UTF_8))) {
            String line;
            while ((line = reader.readLine()) != null) {
                if (cancelRequested.get()) {
                    proc.destroyForcibly();
                    throw new InterruptedException("Cancelled by user.");
                }
                Matcher ms = SILENCE_START_RE.matcher(line);
                if (ms.find()) {
                    pendingStart = Double.parseDouble(ms.group(1));
                }
                Matcher me = SILENCE_END_RE.matcher(line);
                if (me.find()) {
                    double end = Double.parseDouble(me.group(1));
                    double start = pendingStart != null ? pendingStart : Math.max(0.0, end - minSilenceSec);
                    double mid = (start + end) / 2.0;
                    if (mid > minTrackSeconds * 0.6 && mid < totalDuration - minTrackSeconds * 0.5) {
                        midpoints.add(mid);
                    }
                    pendingStart = null;
                }
            }
        } finally {
            proc.waitFor();
            activeFfmpegProcess.compareAndSet(proc, null);
        }

        return buildTracksFromBoundaries(midpoints, totalDuration, minTrackSeconds);
    }

    private List<TrackRange> detectTracksViaEnergyTransitions(
            Context appContext,
            File mediaFile,
            double totalDuration,
            int minTrackSeconds
    ) throws Exception {
        final int sampleRate = 2000;
        final int bytesPerSec = sampleRate * 2; // s16le mono
        Process proc = startFfmpeg(appContext, Arrays.asList(
                "-hide_banner",
                "-loglevel", "error",
                "-i", mediaFile.getAbsolutePath(),
                "-vn",
                "-ac", "1",
                "-ar", String.valueOf(sampleRate),
                "-f", "s16le",
                "pipe:1"
        ));

        List<Double> secDb = new ArrayList<>();
        byte[] buf = new byte[bytesPerSec];
        int filled = 0;

        try (InputStream in = proc.getInputStream()) {
            int n;
            while ((n = in.read(buf, filled, bytesPerSec - filled)) != -1) {
                if (cancelRequested.get()) {
                    proc.destroyForcibly();
                    throw new InterruptedException("Cancelled by user.");
                }
                filled += n;
                if (filled == bytesPerSec) {
                    double sumSq = 0.0;
                    for (int i = 0; i < bytesPerSec; i += 2) {
                        int lo = buf[i] & 0xFF;
                        int hi = buf[i + 1];
                        short sample = (short) ((hi << 8) | lo);
                        double norm = sample / 32768.0;
                        sumSq += norm * norm;
                    }
                    double rms = Math.sqrt(sumSq / sampleRate);
                    double db = rms > 1e-6 ? 20.0 * Math.log10(rms) : -90.0;
                    secDb.add(db);
                    filled = 0;
                }
            }
        } finally {
            proc.waitFor();
            activeFfmpegProcess.compareAndSet(proc, null);
        }

        int nSecs = secDb.size();
        if (nSecs < minTrackSeconds * 2) {
            return Collections.emptyList();
        }

        // Compute median energy as baseline
        List<Double> sorted = new ArrayList<>(secDb);
        Collections.sort(sorted);
        double medianDb = sorted.get(sorted.size() / 2);

        // Score every second for valley dips (fade-out/fade-in) or sharp loudness regime shifts
        double[] scores = new double[nSecs];
        for (int t = 6; t < nSecs - 6; t++) {
            double localMin = secDb.get(t);
            double prevAvg = 0.0;
            double nextAvg = 0.0;
            for (int k = 1; k <= 5; k++) {
                prevAvg += secDb.get(t - k);
                nextAvg += secDb.get(t + k);
            }
            prevAvg /= 5.0;
            nextAvg /= 5.0;

            double dipDepth = Math.min(prevAvg, nextAvg) - localMin;
            double belowMedian = Math.max(0.0, medianDb - localMin);
            double regimeShift = Math.abs(nextAvg - prevAvg);

            double valleyScore = (dipDepth >= 6.0 && belowMedian >= 7.0) ? (dipDepth + belowMedian * 0.6) : 0.0;
            double shiftScore = regimeShift >= 7.5 ? (regimeShift * 1.1) : 0.0;
            scores[t] = Math.max(valleyScore, shiftScore);
        }

        // Greedy peak picking with minimum track spacing
        List<Integer> candidates = new ArrayList<>();
        for (int t = Math.max(6, minTrackSeconds); t < nSecs - Math.max(6, minTrackSeconds / 2); t++) {
            if (scores[t] >= 12.0 && scores[t] >= scores[t - 1] && scores[t] >= scores[t + 1]) {
                candidates.add(t);
            }
        }
        candidates.sort((a, b) -> Double.compare(scores[b], scores[a]));

        List<Double> chosen = new ArrayList<>();
        for (int cand : candidates) {
            if (chosen.size() >= MAX_TRACKS - 1) break;
            boolean tooClose = false;
            for (double existing : chosen) {
                if (Math.abs(existing - cand) < minTrackSeconds) {
                    tooClose = true;
                    break;
                }
            }
            if (!tooClose) {
                chosen.add((double) cand);
            }
        }
        Collections.sort(chosen);
        return buildTracksFromBoundaries(chosen, totalDuration, minTrackSeconds);
    }

    private List<TrackRange> buildTracksFromBoundaries(List<Double> rawBoundaries, double totalDuration, int minTrackSeconds) {
        List<Double> sorted = new ArrayList<>(rawBoundaries);
        Collections.sort(sorted);

        List<Integer> cuts = new ArrayList<>();
        int lastCut = 0;
        int totalInt = (int) Math.max(1, Math.round(totalDuration));

        for (double b : sorted) {
            int sec = (int) Math.round(b);
            if (sec - lastCut >= minTrackSeconds && totalInt - sec >= Math.max(12, minTrackSeconds / 2)) {
                cuts.add(sec);
                lastCut = sec;
                if (cuts.size() >= MAX_TRACKS - 1) break;
            }
        }

        List<TrackRange> tracks = new ArrayList<>();
        int prev = 0;
        for (int i = 0; i < cuts.size(); i++) {
            int end = cuts.get(i);
            tracks.add(new TrackRange("Track " + (i + 1), prev, end));
            prev = end;
        }
        tracks.add(new TrackRange("Track " + (tracks.size() + 1), prev, totalInt));
        return tracks;
    }

    private File splitSingleTrackWithFfmpeg(
            Context appContext,
            File sourceFile,
            File workDir,
            String baseName,
            int startSeconds,
            int durationSeconds,
            String mode,
            String audioCodec,
            String audioBitrate
    ) throws Exception {
        String startStr = String.valueOf(Math.max(0, startSeconds));
        String durStr = String.valueOf(Math.max(1, durationSeconds));

        if ("audio".equals(mode)) {
            if ("m4a".equals(audioCodec)) {
                File outM4a = new File(workDir, baseName + ".m4a");
                // Fast stream copy first (~20x faster across 50+ tracks)
                int rcCopy = runFfmpegCommand(appContext, Arrays.asList(
                        "-y", "-hide_banner", "-loglevel", "error",
                        "-ss", startStr, "-i", sourceFile.getAbsolutePath(),
                        "-t", durStr, "-vn", "-c:a", "copy", "-movflags", "+faststart",
                        outM4a.getAbsolutePath()
                ));
                if (rcCopy == 0 && outM4a.exists() && outM4a.length() > 1024) {
                    return outM4a;
                }
                int rcAac = runFfmpegCommand(appContext, Arrays.asList(
                        "-y", "-hide_banner", "-loglevel", "error",
                        "-ss", startStr, "-i", sourceFile.getAbsolutePath(),
                        "-t", durStr, "-vn", "-c:a", "aac", "-b:a", audioBitrate, "-movflags", "+faststart",
                        outM4a.getAbsolutePath()
                ));
                if (rcAac == 0 && outM4a.exists() && outM4a.length() > 512) {
                    return outM4a;
                }
                throw new IOException("FFmpeg could not export M4A track " + baseName);
            }

            File outMp3 = new File(workDir, baseName + ".mp3");
            int rcMp3 = runFfmpegCommand(appContext, Arrays.asList(
                    "-y", "-hide_banner", "-loglevel", "error",
                    "-ss", startStr, "-i", sourceFile.getAbsolutePath(),
                    "-t", durStr, "-vn", "-c:a", "libmp3lame", "-b:a", audioBitrate,
                    outMp3.getAbsolutePath()
            ));
            if (rcMp3 == 0 && outMp3.exists() && outMp3.length() > 512) {
                return outMp3;
            }
            // Fallback to M4A AAC if libmp3lame is unavailable in this build
            File fallbackM4a = new File(workDir, baseName + ".m4a");
            int rcAac = runFfmpegCommand(appContext, Arrays.asList(
                    "-y", "-hide_banner", "-loglevel", "error",
                    "-ss", startStr, "-i", sourceFile.getAbsolutePath(),
                    "-t", durStr, "-vn", "-c:a", "aac", "-b:a", audioBitrate, "-movflags", "+faststart",
                    fallbackM4a.getAbsolutePath()
            ));
            if (rcAac == 0 && fallbackM4a.exists() && fallbackM4a.length() > 512) {
                return fallbackM4a;
            }
            throw new IOException("FFmpeg could not export audio track " + baseName);
        }

        // Video (.mp4): fast stream copy first, fallback to libx264 veryfast
        File outMp4 = new File(workDir, baseName + ".mp4");
        int rcCopy = runFfmpegCommand(appContext, Arrays.asList(
                "-y", "-hide_banner", "-loglevel", "error",
                "-ss", startStr, "-i", sourceFile.getAbsolutePath(),
                "-t", durStr, "-c", "copy", "-movflags", "+faststart",
                outMp4.getAbsolutePath()
        ));
        if (rcCopy == 0 && outMp4.exists() && outMp4.length() > 2048) {
            return outMp4;
        }
        int rcEnc = runFfmpegCommand(appContext, Arrays.asList(
                "-y", "-hide_banner", "-loglevel", "error",
                "-ss", startStr, "-i", sourceFile.getAbsolutePath(),
                "-t", durStr,
                "-c:v", "libx264", "-preset", "veryfast", "-crf", "23",
                "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart",
                outMp4.getAbsolutePath()
        ));
        if (rcEnc == 0 && outMp4.exists() && outMp4.length() > 1024) {
            return outMp4;
        }
        throw new IOException("FFmpeg could not export MP4 clip " + baseName);
    }

    private int runFfmpegCommand(Context appContext, List<String> args) throws Exception {
        Process proc = startFfmpeg(appContext, args);
        try (BufferedReader err = new BufferedReader(new InputStreamReader(proc.getErrorStream(), StandardCharsets.UTF_8))) {
            while (err.readLine() != null) {
                if (cancelRequested.get()) {
                    proc.destroyForcibly();
                    throw new InterruptedException("Cancelled by user.");
                }
            }
        } finally {
            activeFfmpegProcess.compareAndSet(proc, null);
        }
        return proc.waitFor();
    }

    private List<TrackRange> parseChaptersArray(JSArray arr) {
        List<TrackRange> list = new ArrayList<>();
        if (arr == null) return list;
        for (int i = 0; i < arr.length() && list.size() < MAX_TRACKS; i++) {
            try {
                JSONObject obj = arr.getJSONObject(i);
                String title = obj.optString("title", "Track " + (i + 1)).trim();
                if (title.isEmpty()) title = "Track " + (i + 1);
                int start = Math.max(0, (int) Math.round(obj.optDouble("startSeconds", 0)));
                int end = Math.max(start + 1, (int) Math.round(obj.optDouble("endSeconds", start + 30)));
                list.add(new TrackRange(title, start, end));
            } catch (Exception ignored) {
                // Skip malformed entry
            }
        }
        return list;
    }

    private String saveFileToDownloadsSubfolder(Context context, File source, String displayName, String relativeSubfolder) throws IOException {
        String mimeType = guessMimeType(displayName.toLowerCase(Locale.ROOT));
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ContentResolver resolver = context.getContentResolver();
            ContentValues values = new ContentValues();
            values.put(MediaStore.Downloads.DISPLAY_NAME, displayName);
            values.put(MediaStore.Downloads.MIME_TYPE, mimeType);
            values.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/" + relativeSubfolder);
            values.put(MediaStore.Downloads.IS_PENDING, 1);

            Uri uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
            if (uri == null) {
                throw new IOException("Could not create entry in Download/" + relativeSubfolder);
            }
            try (InputStream in = new FileInputStream(source);
                 OutputStream out = resolver.openOutputStream(uri)) {
                if (out == null) {
                    throw new IOException("Could not write " + displayName);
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
        File targetDir = new File(publicDownloads, relativeSubfolder);
        if (!targetDir.exists() && !targetDir.mkdirs()) {
            throw new IOException("Could not create Download/" + relativeSubfolder);
        }
        File targetFile = new File(targetDir, displayName);
        copyFile(source, targetFile);
        MediaScannerConnection.scanFile(context, new String[]{targetFile.getAbsolutePath()}, new String[]{mimeType}, null);
        return targetFile.getName();
    }

    private List<DownloadAttempt> buildDownloadAttempts(String url) {
        List<DownloadAttempt> attempts = new ArrayList<>();
        String lower = url.toLowerCase(Locale.ROOT);
        boolean isYt = lower.contains("youtube.com/") || lower.contains("youtu.be/")
                || lower.contains("youtube-nocookie.com/") || lower.contains("music.youtube.com/");
        if (isYt) {
            attempts.add(new DownloadAttempt("Downloading on phone (Android/TV client)...", "android_vr,android_sdkless,tv", true, false, false));
            attempts.add(new DownloadAttempt("Retrying on phone (QuickJS solver)...", null, true, true, false));
            attempts.add(new DownloadAttempt("Retrying on phone (mobile/TV client)...", "tv,mweb,android_vr", false, true, false));
            attempts.add(new DownloadAttempt("Retrying compatible direct stream...", "android_vr,ios,mweb", false, false, true));
        } else {
            attempts.add(new DownloadAttempt("Downloading directly on phone...", null, false, false, false));
        }
        return attempts;
    }

    private void checkCancelled() throws InterruptedException {
        if (cancelRequested.get()) {
            throw new InterruptedException("Cancelled by user.");
        }
    }

    private void handleFailure(PluginCall call, String jobId, Throwable t, String fallbackMsg) {
        if (cancelRequested.get() || t instanceof InterruptedException) {
            emitStudioProgress(jobId, "cancelled", 0, "Cancelled.", 0, 0, null, null, null);
            call.reject("Cancelled by user.");
            return;
        }
        String raw = t.getMessage() != null ? t.getMessage().trim() : fallbackMsg;
        String clean = raw.length() > 280 ? raw.substring(raw.length() - 280) : raw;
        Log.e(TAG, fallbackMsg + ": " + raw, t);
        emitStudioProgress(jobId, "error", 0, clean, 0, 0, null, null, clean);
        call.reject(clean);
    }

    private void emitStudioProgress(
            String jobId,
            String phase,
            int progress,
            String stage,
            int completedTracks,
            int totalTracks,
            String outputFolder,
            JSArray files,
            String error
    ) {
        JSObject payload = new JSObject();
        payload.put("jobId", jobId);
        payload.put("phase", phase);
        payload.put("progress", Math.max(0, Math.min(100, progress)));
        payload.put("stage", stage != null ? stage : "");
        if (totalTracks > 0) {
            payload.put("completedTracks", completedTracks);
            payload.put("totalTracks", totalTracks);
        }
        if (outputFolder != null) {
            payload.put("outputFolder", outputFolder);
        }
        if (files != null) {
            payload.put("files", files);
        }
        if (error != null) {
            payload.put("error", error);
        }
        notifyListeners("studioProgress", payload);
    }

    private PowerManager.WakeLock acquireWakeLock(Context appContext, String tag) {
        try {
            PowerManager pm = (PowerManager) appContext.getSystemService(Context.POWER_SERVICE);
            if (pm != null) {
                PowerManager.WakeLock wl = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, tag);
                wl.setReferenceCounted(false);
                wl.acquire(2L * 60L * 60L * 1000L);
                return wl;
            }
        } catch (Throwable ignored) {
            // Best-effort
        }
        return null;
    }

    private void releaseWakeLock(PowerManager.WakeLock wl) {
        if (wl != null && wl.isHeld()) {
            try {
                wl.release();
            } catch (Throwable ignored) {
                // Ignore
            }
        }
    }

    private void pruneOldCacheEntries(File cacheDir) {
        File[] items = cacheDir.listFiles();
        if (items == null) return;
        long cutoff = System.currentTimeMillis() - CACHE_TTL_MS;
        for (File f : items) {
            if (f.lastModified() < cutoff) {
                deleteRecursive(f);
            }
        }
    }

    private File findCachedMediaFile(File cacheDir, String cacheKey) {
        File[] items = cacheDir.listFiles();
        if (items == null) return null;
        for (File f : items) {
            if (f.isFile() && f.getName().startsWith(cacheKey + ".") && !f.getName().endsWith(".part")) {
                return f;
            }
        }
        return null;
    }

    private File findFirstMediaFile(File dir) {
        File[] items = dir.listFiles();
        if (items == null) return null;
        Arrays.sort(items, Comparator.comparingLong(File::length).reversed());
        for (File f : items) {
            if (!f.isFile() || f.length() <= 0) continue;
            String lower = f.getName().toLowerCase(Locale.ROOT);
            if (lower.endsWith(".part") || lower.endsWith(".ytdl") || lower.endsWith(".temp")
                    || lower.endsWith(".jpg") || lower.endsWith(".webp") || lower.endsWith(".json")) {
                continue;
            }
            return f;
        }
        return null;
    }

    private void clearDirectory(File dir) {
        File[] items = dir.listFiles();
        if (items == null) return;
        for (File f : items) deleteRecursive(f);
    }

    private void deleteRecursive(File target) {
        if (target == null || !target.exists()) return;
        if (target.isDirectory()) {
            File[] children = target.listFiles();
            if (children != null) {
                for (File c : children) deleteRecursive(c);
            }
        }
        //noinspection ResultOfMethodCallIgnored
        target.delete();
    }

    private void copyFile(File src, File dst) throws IOException {
        try (InputStream in = new FileInputStream(src);
             OutputStream out = new FileOutputStream(dst)) {
            copyStream(in, out);
        }
    }

    private void copyStream(InputStream in, OutputStream out) throws IOException {
        byte[] buf = new byte[64 * 1024];
        int n;
        while ((n = in.read(buf)) != -1) {
            out.write(buf, 0, n);
        }
        out.flush();
    }

    private String getExtension(String name) {
        int dot = name.lastIndexOf('.');
        return dot >= 0 ? name.substring(dot).toLowerCase(Locale.ROOT) : ".mp4";
    }

    private String parseMaxHeight(String quality) {
        if ("2160p".equals(quality)) return "2160";
        if ("1440p".equals(quality)) return "1440";
        if ("1080p".equals(quality)) return "1080";
        if ("480p".equals(quality)) return "480";
        if ("360p".equals(quality)) return "360";
        return "720";
    }

    private String sanitizeBitrate(String raw) {
        if ("128k".equals(raw) || "192k".equals(raw) || "256k".equals(raw) || "320k".equals(raw)) {
            return raw;
        }
        return "192k";
    }

    private String sanitizeFolderName(String raw) {
        String clean = sanitizeFileStem(raw, "Split_Course");
        return clean.length() > 48 ? clean.substring(0, 48).trim() : clean;
    }

    private String sanitizeFileStem(String raw, String fallback) {
        if (raw == null) return fallback;
        String cleaned = raw.replaceAll("[\\\\/:*?\"<>|\\p{Cntrl}]+", " ").replaceAll("\\s+", " ").trim();
        while (cleaned.startsWith(".")) cleaned = cleaned.substring(1).trim();
        if (cleaned.length() > 70) cleaned = cleaned.substring(0, 70).trim();
        return cleaned.isEmpty() ? fallback : cleaned;
    }

    private String guessMimeType(String lower) {
        if (lower.endsWith(".mp3")) return "audio/mpeg";
        if (lower.endsWith(".m4a")) return "audio/mp4";
        if (lower.endsWith(".mp4")) return "video/mp4";
        if (lower.endsWith(".webm")) return "video/webm";
        if (lower.endsWith(".mkv")) return "video/x-matroska";
        return "application/octet-stream";
    }

    private String sha256Hex(String input) throws Exception {
        MessageDigest md = MessageDigest.getInstance("SHA-256");
        byte[] hash = md.digest(input.getBytes(StandardCharsets.UTF_8));
        StringBuilder sb = new StringBuilder(hash.length * 2);
        for (byte b : hash) {
            sb.append(String.format(Locale.US, "%02x", b));
        }
        return sb.toString();
    }
}
