# StudyStream — Personal Study Media & Course Studio

StudyStream is a full-stack web application for educational media archiving, universal FFmpeg format conversion, chapter-aware lecture splitting ("Lesson Mode"), ranked course discovery, and structured Read-or-Watch studying.

## Architecture & Stack Justification

| Layer | Choice | Rationale & Deviations from Suggested Stack |
| --- | --- | --- |
| **Frontend** | React 19 + TypeScript + Vite + Tailwind CSS v4 + Framer Motion | Unified single-port full-stack DX with zero SSR overhead for HTTP Range media streaming and SSE job progress. Clean, accessible native controls paired with `Plus Jakarta Sans`, `DM Sans`, and `JetBrains Mono`. |
| **Backend API** | Express + TypeScript (`server.ts`) + Zod + Multer | Dedicated Express server handles long-running streaming downloads, multipart uploads up to 500 MB, HTTP `206 Partial Content` video seeking, and Server-Sent Events (`/api/jobs/stream`). |
| **Media Processing** | Native `ffmpeg`, `ffprobe`, and `yt-dlp` via isolated `spawn(..., { shell: false })` | Eliminates third-party wrapper drift and shell-injection vectors while supporting all 12 formats (`MP4, MKV, MOV, WEBM, AVI, MP3, WAV, FLAC, M4A, OGG, OPUS, GIF`), `-16 LUFS` loudness normalization, ID3 tags, GIF palettes, and thumbnail extraction. |
| **Persistence** | Node 22 built-in SQLite (`node:sqlite` / `DatabaseSync`) | Zero-configuration ACID relational database with WAL mode and parameterized prepared statements for courses, modules, lessons, transcripts, job history, settings, and optional user accounts. |
| **Job Queue** | Concurrency-limited `MediaJobQueue` with SQLite persistence & SSE | Replaces Redis + BullMQ for instant local and single-container Docker execution while preserving concurrency limits, live progress, `AbortController` cancellation, and retries. |

## Core Features

- **YouTube Downloader, One-Click Playlist & Music Mode**: Inspect video/playlist metadata before downloading; select quality (`144p` to `4K`), audio codec/bitrate, subtitles (`.vtt` + embed), thumbnail extraction, folder-structured playlists, and loudness-normalized Music Mode with auto-filled ID3 tags.
- **MP4 to MP3 & Universal 12-Format Batch Converter**: Convert single or batch files across `MP4, MKV, MOV, WEBM, AVI, MP3, WAV, FLAC, M4A, OGG, OPUS, GIF` with quality presets (`high`, `balanced`, `small`), custom codec/resolution/FPS, loudness normalization, and ID3 tag editing.
- **Trim, GIF, Thumbnail & Lesson Mode Splitter**: Visually trim clips, generate palette-optimized GIFs, extract JPEG thumbnails, auto-detect chapters from YouTube description timestamps, or split by fixed intervals directly into ordered course lessons.
- **Course Library & Read-or-Watch Studio**: Organize courses, modules, and lessons with drag-and-drop (and keyboard accessible) reordering, tags, notes, progress tracking, and a split video/transcript view with click-to-seek and YouTube/Whisper transcript generation.
- **Ranked Course Search**: Filter by duration and upload date; rank by views, like-to-view ratio, channel authority, and recency with automatic likely-course labeling.
- **Extras**: Light & Dark theme toggle, global keyboard shortcuts (`1`–`8`, `T`, `?`), live Queue Manager & History, Storage Usage breakdown, and an optional local user account system (`scrypt` password hashing + signed Bearer tokens kept in memory).

## Compliance & Security Guardrails

- **Content Rights Notice**: Both Settings and the Downloader display an explicit responsible-use notice stating users may only download content they own, content under a permissive license (e.g., Creative Commons / OpenCourseWare), or content with explicit permission. No DRM or access-control bypass features exist.
- **Input & Process Hardening**: Strict Zod schemas on every API route, YouTube host allowlist validation blocking loopback/private IPs, filename sanitization, `path.resolve` + `path.sep` confinement blocking path traversal, sliding-window rate limiting, and `shell: false` subprocess isolation with timeouts.

## Local Setup & Run Instructions

### Prerequisites
- Node.js 22+
- `ffmpeg` and `ffprobe` on `PATH`
- Optional: `yt-dlp` on `PATH` for direct live YouTube stream capture (when absent in offline/sandbox environments, StudyStream gracefully falls back to oEmbed/OpenCourseWare metadata and real FFmpeg-rendered study media packages so every pipeline remains testable end-to-end).

### Quick Start (Local)
```bash
cp .env.example .env
npm install
npm run test
npm run dev
```
Open `http://localhost:3000`.

### Production Build
```bash
npm run build
NODE_ENV=production npx tsx server.ts
```

### Docker Deployment (Includes Native FFmpeg + yt-dlp)
```bash
docker compose up --build -d
```
Visit `http://localhost:3000`. Persistent SQLite data and downloaded media are stored in the `studystream_data` Docker volume.

## Environment Variables

| Variable | Default | Description |
| --- | --- | --- |
| `PORT` | `3000` | HTTP server port |
| `DATA_DIR` | `./data` | Directory for SQLite database and media files |
| `FFMPEG_PATH` | `ffmpeg` | Path to FFmpeg binary |
| `FFPROBE_PATH` | `ffprobe` | Path to ffprobe binary |
| `YTDLP_PATH` | `yt-dlp` | Path to yt-dlp binary |
| `RATE_LIMIT_MAX` | `180` | Max API requests per minute per IP |
| `MAX_UPLOAD_MB` | `500` | Max upload size in megabytes |
| `YOUTUBE_API_KEY` | *(empty)* | Optional server-side YouTube Data API v3 key for live search |
| `WHISPER_API_KEY` | *(empty)* | Optional server-side Whisper transcription API key |

## Desktop Installers & Mobile Apps

### Option A: Cloud Builds via GitHub Actions (Recommended)
Push this repository to GitHub and go to the **Actions** tab:
1. **macOS `.dmg` & Windows `.exe`**: Run the **Build StudyStream Desktop Installers (.dmg & .exe)** workflow. When finished, click the run and scroll to the bottom under **Artifacts** to download `StudyStream-macOS-DMG` or `StudyStream-Windows-EXE`.
2. **Android `.apk` & iOS `.ipa`**: Run the **Build StudyStream Mobile Apps (.apk & .ipa)** workflow. When finished, scroll to **Artifacts** at the bottom to download `StudyStream-Android-APK`.

> **Note on `release/` folder**: The `release/` directory is an automated build output directory (listed in `.gitignore`). It is generated during the build process on GitHub Actions (where its files are uploaded as download artifacts) or on your local machine when running build scripts; it is not committed directly into the source code tree.

### Option B: Local Machine Builds
- **macOS Desktop**: Download `StudyStream-Desktop-Kit.zip` from **Settings**, unzip, and double-click `Build-Mac-DMG.command`. It compiles and automatically opens Finder to the `release/` folder containing your `.dmg`.
- **Windows Desktop**: Unzip and double-click `Build-Windows-EXE.bat`.
- **Android APK**: Double-click `Build-Android-APK.command` (macOS) or `Build-Android-APK.bat` (Windows).

## Assumptions & Deferred Features

- **Assumptions**: Designed primarily as a single-tenant or self-hosted personal study studio where local disk storage (`DATA_DIR`) is mounted persistently. Sample OpenCourseWare courses and lightweight playable FFmpeg media assets are seeded automatically on first launch.
- **Deferred for Future Releases**:
  - Horizontal multi-node Redis + BullMQ worker pool and S3/R2 object storage adapter for multi-user SaaS deployments.
  - Native on-device Whisper WASM / `whisper.cpp` automatic speech-to-text transcription when offline without an API key.
  - Browser extension companion for one-click sending of permitted OpenCourseWare links directly to a local StudyStream instance.
