/**
 * Core domain types shared between the StudyStream frontend and backend.
 */

export type MediaFormat =
  | 'mp4'
  | 'mkv'
  | 'mov'
  | 'webm'
  | 'avi'
  | 'mp3'
  | 'wav'
  | 'flac'
  | 'm4a'
  | 'ogg'
  | 'opus'
  | 'gif';

export type DocumentFormat =
  | 'xlsx'
  | 'csv'
  | 'tsv'
  | 'json'
  | 'docx'
  | 'pdf'
  | 'txt'
  | 'md'
  | 'html'
  | 'png'
  | 'jpg'
  | 'webp'
  | 'bmp'
  | 'tiff'
  | 'gif'
  | 'ico'
  | 'svg';

export type VideoQuality = '2160p' | '1440p' | '1080p' | '720p' | '480p' | '360p' | '240p' | '144p';
export type AudioBitrate = '128k' | '192k' | '256k' | '320k';
export type AudioCodec = 'mp3' | 'aac' | 'opus' | 'flac';
export type QualityPreset = 'high' | 'balanced' | 'small';

export type JobType =
  | 'youtube_download'
  | 'youtube_course_split'
  | 'playlist_download'
  | 'mp4_to_mp3'
  | 'convert'
  | 'doc_convert'
  | 'trim'
  | 'split'
  | 'gif'
  | 'thumbnail';

export type JobStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';

export interface ID3Tags {
  title?: string;
  artist?: string;
  album?: string;
  year?: string;
  genre?: string;
  track?: string;
}

export interface ChapterMark {
  id: string;
  title: string;
  startSeconds: number;
  endSeconds: number;
}

export interface TranscriptSegment {
  id: string;
  startSeconds: number;
  endSeconds: number;
  text: string;
}

export interface YouTubeMetadata {
  id: string;
  url: string;
  title: string;
  channel: string;
  durationSeconds: number;
  thumbnail: string;
  description: string;
  uploadDate: string;
  viewCount: number;
  likeCount: number;
  availableQualities: VideoQuality[];
  availableAudioCodecs: AudioCodec[];
  availableSubtitles: string[];
  chapters: ChapterMark[];
  engine: 'yt-dlp' | 'youtube-watch' | 'oembed-studio';
  licenseNote: string;
  platform?: string;
  platformLabel?: string;
}

export type TrackDetectionSensitivity = 'auto' | 'clear' | 'continuous';

export interface TrackDetectionResult {
  tracks: ChapterMark[];
  durationSeconds: number;
  method: 'silence' | 'energy-transition' | 'single-track' | 'chapters';
  summary: string;
  detectedCount: number;
}

export interface PlaylistItem {
  index: number;
  id: string;
  url: string;
  title: string;
  channel: string;
  durationSeconds: number;
  thumbnail: string;
}

export interface PlaylistMetadata {
  id: string;
  url: string;
  title: string;
  channel: string;
  itemCount: number;
  folderName: string;
  items: PlaylistItem[];
  engine: 'yt-dlp' | 'youtube-watch' | 'oembed-studio';
  platform?: string;
  platformLabel?: string;
}

export interface CourseSearchResult {
  id: string;
  url: string;
  title: string;
  channel: string;
  channelSubscribers: number;
  channelAuthorityScore: number;
  durationSeconds: number;
  views: number;
  likes: number;
  likeRatio: number;
  uploadDate: string;
  thumbnail: string;
  isPlaylist: boolean;
  itemCount?: number;
  isLikelyCourse: boolean;
  courseSignals: string[];
  rankScore: number;
  category: string;
  description: string;
}

export interface MediaJob {
  id: string;
  type: JobType;
  title: string;
  status: JobStatus;
  progress: number;
  stage: string;
  source: string;
  outputFilename?: string;
  outputFiles?: string[];
  outputSizeBytes?: number;
  subtitleFilename?: string;
  thumbnailFilename?: string;
  payload: Record<string, unknown>;
  error?: string;
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
}

export interface MediaFileItem {
  filename: string;
  sizeBytes: number;
  extension: string;
  kind: 'video' | 'audio' | 'image' | 'subtitle' | 'document' | 'spreadsheet' | 'other';
  createdAt: string;
  url: string;
}

export interface Lesson {
  id: string;
  moduleId: string;
  courseId: string;
  title: string;
  orderIndex: number;
  durationSeconds: number;
  mediaFilename?: string;
  subtitleFilename?: string;
  thumbnailUrl?: string;
  sourceUrl?: string;
  notes: string;
  tags: string[];
  completed: boolean;
  progressSeconds: number;
  transcript: TranscriptSegment[];
  createdAt: string;
}

export interface CourseModule {
  id: string;
  courseId: string;
  title: string;
  orderIndex: number;
  lessons: Lesson[];
}

export interface Course {
  id: string;
  title: string;
  instructor: string;
  description: string;
  thumbnailUrl: string;
  tags: string[];
  createdAt: string;
  modules: CourseModule[];
}

export interface StorageStats {
  totalBytes: number;
  quotaBytes: number;
  fileCount: number;
  byKind: {
    video: number;
    audio: number;
    image: number;
    subtitle: number;
    other: number;
  };
  binaries: {
    ffmpeg: boolean;
    ffprobe: boolean;
    ytDlp: boolean;
  };
}

export interface UserSettings {
  theme: 'light' | 'dark';
  defaultVideoQuality: VideoQuality;
  defaultAudioBitrate: AudioBitrate;
  defaultAudioCodec: AudioCodec;
  musicNormalizeLoudness: boolean;
  embedSubtitles: boolean;
  extractThumbnails: boolean;
  complianceAcknowledged: boolean;
  complianceAcknowledgedAt?: string;
  onboardingDismissed: boolean;
}

export interface AuthUser {
  id: string;
  email: string;
  displayName: string;
  createdAt: string;
}

export type CookieBrowser =
  | 'auto'
  | 'chrome'
  | 'edge'
  | 'brave'
  | 'firefox'
  | 'safari'
  | 'opera'
  | 'vivaldi'
  | 'none';

export interface YouTubeCookiesStatus {
  configured: boolean;
  directDownloadReady?: boolean;
  source: 'env' | 'uploaded' | 'browser' | 'none';
  cookieCount: number;
  updatedAt?: string;
  ytDlpAvailable: boolean;
  browserMode: CookieBrowser;
  activeBrowser: Exclude<CookieBrowser, 'auto' | 'none'> | null;
  detectedBrowsers: Array<Exclude<CookieBrowser, 'auto' | 'none'>>;
  isCloudEnvironment: boolean;
}

