import { motion } from 'framer-motion';
import {
  ArrowRight,
  BookOpen,
  Download,
  FileAudio,
  Link2,
  Scissors,
  ShieldCheck,
} from 'lucide-react';
import { useState } from 'react';
import { validateMediaUrl } from '../lib/validation';
import { MediaImage } from './MediaImage';

interface LandingPageProps {
  onOpenStudio: (initialTab?: string) => void;
  onAnalyzeUrl: (url: string) => void;
}

const CAPABILITIES = [
  {
    index: '01',
    title: 'Precision Video & Playlist Capture',
    summary:
      'Inspect metadata, real YouTube chapters, subtitles, and quality tiers from 144p to 4K before saving. Pull entire lecture playlists in order into structured folders or switch to Music Mode with -16 LUFS loudness normalization and ID3 tags.',
    outcome: 'One-click folder structure with live progress, cancel, and retry.',
    span: 'lg:col-span-2',
    actionTab: 'download',
    actionLabel: 'Open Downloader',
    icon: Download,
  },
  {
    index: '02',
    title: 'Universal 12-Format FFmpeg Engine',
    summary:
      'Convert MP4 to MP3 at 128–320 kbps with custom ID3 tags, or batch-transcode across MP4, MKV, MOV, WEBM, AVI, WAV, FLAC, M4A, OGG, OPUS, and GIF using quality presets or custom codecs.',
    outcome: 'Isolated FFmpeg workers with preset and custom bitrate controls.',
    span: 'lg:col-span-1',
    actionTab: 'convert',
    actionLabel: 'Open Converter',
    icon: FileAudio,
  },
  {
    index: '03',
    title: 'Course Trimmer & Lesson Mode',
    summary:
      'Auto-detect every chapter timestamp from long multi-hour YouTube courses or paste description timestamps directly. Lesson Mode splits every chapter into an ordered, named lesson inside your Course Library.',
    outcome: 'Turn a 3-hour single-video course into ordered lessons in one click.',
    span: 'lg:col-span-1',
    actionTab: 'trim',
    actionLabel: 'Open Trim Studio',
    icon: Scissors,
  },
  {
    index: '04',
    title: 'Read-or-Watch Course Library',
    summary:
      'Group media into courses, modules, and lessons with drag-and-drop ordering, notes, tags, and progress tracking. Read synced transcripts beside the video and click any line to jump straight to that timestamp.',
    outcome: 'Persistent SQLite library designed for multi-week deep study.',
    span: 'lg:col-span-2',
    actionTab: 'courses',
    actionLabel: 'Explore Library',
    icon: BookOpen,
  },
];

const SHOWCASE_COURSES = [
  {
    title: 'MIT 6.824 Distributed Systems',
    meta: 'MIT OpenCourseWare · 20 Lectures · Replication & Raft',
    image: '/src/assets/images/course_thumb_systems_1798019905565.jpg',
    alt: 'Minimalist architectural visualization of interconnected distributed computing modules',
  },
  {
    title: 'Linear Algebra & Matrix Calculus',
    meta: 'Stanford Online · 16 Lectures · Eigenvalues & SVD',
    image: '/src/assets/images/course_thumb_ml_1798019906797.jpg',
    alt: 'Precision optical glass prisms refracting soft sapphire light on off-white stone',
  },
  {
    title: 'Editorial Grid & Study Audio Archive',
    meta: 'Open Design Studio · 320 kbps MP3 · Normalized -16 LUFS',
    image: '/src/assets/images/course_thumb_design_1798019906450.jpg',
    alt: 'Charcoal drafting tools, linen paper, and brass ruler on travertine desk',
  },
];

export function LandingPage({ onOpenStudio, onAnalyzeUrl }: LandingPageProps) {
  const [quickUrl, setQuickUrl] = useState('');
  const [urlError, setUrlError] = useState<string | null>(null);

  function handleQuickAnalyze(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = quickUrl.trim();
    if (!trimmed) {
      onOpenStudio('download');
      return;
    }
    const check = validateMediaUrl(trimmed);
    if (!check.valid) {
      setUrlError(
        check.error || 'Please paste a valid video URL (YouTube, TikTok, Instagram, Facebook, Vimeo, Snapchat, etc.).'
      );
      return;
    }
    setUrlError(null);
    onAnalyzeUrl(trimmed);
  }

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      {/* Strict 3-Zone Top Bar Contract */}
      <header className="sticky top-0 z-30 bg-slate-50/90 dark:bg-slate-950/90 backdrop-blur border-b border-slate-200/80 dark:border-slate-800/80">
        <div className="max-w-7xl mx-auto px-6 h-16 flex items-center justify-between gap-8">
          <a
            href="#top"
            className="font-display text-lg font-bold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap shrink-0"
          >
            StudyStream
          </a>

          <nav
            aria-label="Primary navigation"
            className="hidden md:flex items-center gap-7 text-sm font-medium text-slate-600 dark:text-slate-300"
          >
            <a
              href="#capabilities"
              className="hover:text-slate-900 dark:hover:text-white transition-colors whitespace-nowrap shrink-0"
            >
              Capabilities
            </a>
            <a
              href="#workflow"
              className="hover:text-slate-900 dark:hover:text-white transition-colors whitespace-nowrap shrink-0"
            >
              Workflow
            </a>
            <a
              href="#library"
              className="hover:text-slate-900 dark:hover:text-white transition-colors whitespace-nowrap shrink-0"
            >
              Library
            </a>
            <a
              href="#compliance"
              className="hover:text-slate-900 dark:hover:text-white transition-colors whitespace-nowrap shrink-0"
            >
              Compliance
            </a>
          </nav>

          <div className="shrink-0">
            <button
              type="button"
              onClick={() => onOpenStudio('overview')}
              className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium rounded-lg bg-blue-600 text-white hover:bg-blue-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Open Studio
              <ArrowRight className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>
        </div>
      </header>

      <main id="top">
        {/* Hero Split Section */}
        <section className="max-w-7xl mx-auto px-6 pt-12 pb-16 lg:pt-18 lg:pb-24">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-stretch">
            <motion.div
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.25, ease: [0.16, 1, 0.3, 1] }}
              className="lg:col-span-6 flex flex-col justify-center"
            >
              <p className="text-sm font-medium text-blue-600 dark:text-blue-400 mb-3">
                Local-first media processing &amp; course workspace
              </p>
              <h1 className="font-display text-balance text-4xl sm:text-5xl font-bold tracking-tight text-slate-900 dark:text-white leading-[1.12]">
                Turn long lectures into structured, searchable courses.
              </h1>
              <p className="mt-4 text-base sm:text-lg text-slate-600 dark:text-slate-300 leading-relaxed max-w-xl">
                Paste any long YouTube course URL to automatically extract every chapter timestamp,
                split it into ordered lessons, or transcode media locally via FFmpeg.
              </p>

              {/* Direct Paste-and-Analyze Bar */}
              <form onSubmit={handleQuickAnalyze} className="mt-7 space-y-2 max-w-xl">
                <label htmlFor="hero-youtube-url" className="sr-only">
                  Paste any video or course URL
                </label>
                <div className="flex flex-col sm:flex-row gap-2.5 p-1.5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm focus-within:ring-2 focus-within:ring-blue-600">
                  <div className="relative flex-1 flex items-center">
                    <Link2
                      className="w-4 h-4 text-slate-400 absolute left-3.5 pointer-events-none"
                      aria-hidden="true"
                    />
                    <input
                      id="hero-youtube-url"
                      type="url"
                      value={quickUrl}
                      onChange={(e) => {
                        setQuickUrl(e.target.value);
                        if (urlError) setUrlError(null);
                      }}
                      placeholder="YouTube, TikTok, Instagram, Vimeo, X..."
                      className="w-full pl-10 pr-3 py-2.5 text-sm bg-transparent text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none"
                    />
                  </div>
                  <button
                    type="submit"
                    className="inline-flex items-center justify-center gap-2 px-5 py-2.5 text-sm font-semibold rounded-xl bg-blue-600 text-white hover:bg-blue-700 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    Analyze &amp; Split
                    <ArrowRight className="w-4 h-4" aria-hidden="true" />
                  </button>
                </div>
                {urlError && (
                  <p role="alert" className="text-xs text-red-600 dark:text-red-400 px-1">
                    {urlError}
                  </p>
                )}
              </form>

              <div className="mt-5 flex flex-wrap items-center gap-4">
                <button
                  type="button"
                  onClick={() => onOpenStudio('overview')}
                  className="text-sm font-semibold text-slate-800 dark:text-slate-200 hover:text-blue-600 dark:hover:text-blue-400 transition-colors cursor-pointer"
                >
                  Launch Full Studio →
                </button>
                <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">
                  ·
                </span>
                <button
                  type="button"
                  onClick={() => onOpenStudio('courses')}
                  className="text-sm font-medium text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white transition-colors cursor-pointer"
                >
                  Browse Sample Courses
                </button>
              </div>

              <div className="mt-7 pt-5 border-t border-slate-200 dark:border-slate-800 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-slate-500 dark:text-slate-400">
                <span>Real YouTube chapter detection</span>
                <span aria-hidden="true">·</span>
                <span>12 audio &amp; video formats</span>
                <span aria-hidden="true">·</span>
                <span>SQLite course persistence</span>
              </div>
            </motion.div>

            <motion.div
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.3, delay: 0.05, ease: [0.16, 1, 0.3, 1] }}
              className="lg:col-span-6"
            >
              <div className="h-full min-h-[280px] sm:min-h-[360px] rounded-2xl overflow-hidden border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm">
                <MediaImage
                  src="/src/assets/images/hero_studystream_desk_1798019923783.jpg"
                  alt="Calm modern study workspace with laptop, headphones, and notebook beside daylight window"
                  className="w-full h-full object-cover"
                  fallbackTitle="StudyStream Workspace"
                />
              </div>
            </motion.div>
          </div>

          {/* Full-width 4-column quantitative proof strip below hero */}
          <div className="mt-12 grid grid-cols-2 lg:grid-cols-4 gap-6 pt-8 border-t border-slate-200/80 dark:border-slate-800">
            <div>
              <p className="font-display text-2xl sm:text-3xl font-bold text-slate-900 dark:text-white tabular-nums">
                12 Formats
              </p>
              <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
                MP4, MKV, WEBM, MP3, FLAC, OPUS &amp; GIF via native FFmpeg
              </p>
            </div>
            <div>
              <p className="font-display text-2xl sm:text-3xl font-bold text-slate-900 dark:text-white tabular-nums">
                1-Click Split
              </p>
              <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
                Auto-detects video chapters &amp; splits long courses into lessons
              </p>
            </div>
            <div>
              <p className="font-display text-2xl sm:text-3xl font-bold text-slate-900 dark:text-white tabular-nums">
                -16 LUFS
              </p>
              <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
                Loudness normalization &amp; ID3 metadata built into Music Mode
              </p>
            </div>
            <div>
              <p className="font-display text-2xl sm:text-3xl font-bold text-slate-900 dark:text-white tabular-nums">
                Zero Cloud Lock-in
              </p>
              <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
                Self-hosted Express, SQLite, and Docker deployment ready
              </p>
            </div>
          </div>
        </section>

        {/* Asymmetric Capabilities Bento */}
        <section
          id="capabilities"
          className="max-w-7xl mx-auto px-6 py-16 border-t border-slate-200/80 dark:border-slate-800"
        >
          <div className="max-w-2xl mb-12">
            <h2 className="font-display text-3xl font-bold tracking-tight text-slate-900 dark:text-white text-balance">
              Built for focused learning workflows, from capture to review.
            </h2>
            <p className="mt-3 text-base text-slate-600 dark:text-slate-400">
              Every pipeline runs through validated inputs and isolated media workers so your files
              stay clean, organized, and immediately playable.
            </p>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            {CAPABILITIES.map((cap) => {
              const Icon = cap.icon;
              return (
                <div
                  key={cap.index}
                  className={`${cap.span} rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 p-7 flex flex-col justify-between transition-colors hover:border-slate-300 dark:hover:border-slate-700`}
                >
                  <div>
                    <div className="flex items-center justify-between gap-4 mb-5">
                      <span className="font-mono text-xs font-medium text-slate-500 dark:text-slate-400 tabular-nums">
                        {cap.index}.
                      </span>
                      <Icon className="w-5 h-5 text-blue-600 dark:text-blue-400" aria-hidden="true" />
                    </div>
                    <h3 className="font-display text-xl font-semibold text-slate-900 dark:text-white">
                      {cap.title}
                    </h3>
                    <p className="mt-3 text-sm leading-relaxed text-slate-600 dark:text-slate-300">
                      {cap.summary}
                    </p>
                  </div>

                  <div className="mt-6 pt-5 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-4">
                    <span className="text-xs text-slate-500 dark:text-slate-400">{cap.outcome}</span>
                    <button
                      type="button"
                      onClick={() => onOpenStudio(cap.actionTab)}
                      className="text-sm font-semibold text-blue-600 dark:text-blue-400 hover:text-blue-700 dark:hover:text-blue-300 whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      {cap.actionLabel}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </section>

        {/* Mechanism-to-Outcome Workflow */}
        <section
          id="workflow"
          className="max-w-7xl mx-auto px-6 py-16 border-t border-slate-200/80 dark:border-slate-800"
        >
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 items-start">
            <div className="lg:col-span-4">
              <h2 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-white text-balance">
                Three steps from raw lecture link to annotated curriculum.
              </h2>
              <p className="mt-3 text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
                No scattered folders, mystery bitrates, or lost timestamps. Track every job live
                and study offline with synchronized notes.
              </p>
            </div>
            <div className="lg:col-span-8 grid grid-cols-1 sm:grid-cols-3 gap-6">
              {[
                {
                  step: '01. Paste or Discover',
                  body: 'Paste any YouTube course video or playlist link. StudyStream reads its real chapters and timestamps automatically.',
                },
                {
                  step: '02. Split or Transcode',
                  body: 'Review and edit detected chapters, pick video or MP3 output, and split long courses into ordered lessons via FFmpeg.',
                },
                {
                  step: '03. Read or Watch',
                  body: 'Reorder lessons by drag-and-drop, click any transcript line to seek, and record structured study notes.',
                },
              ].map((item) => (
                <div
                  key={item.step}
                  className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 p-6"
                >
                  <h3 className="font-display text-base font-semibold text-slate-900 dark:text-white">
                    {item.step}
                  </h3>
                  <p className="mt-2.5 text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
                    {item.body}
                  </p>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Library Preview Showcase */}
        <section
          id="library"
          className="max-w-7xl mx-auto px-6 py-16 border-t border-slate-200/80 dark:border-slate-800"
        >
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 mb-10">
            <div>
              <h2 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-white">
                Pre-loaded sample courses ready to explore
              </h2>
              <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">
                Test the video player, synced transcripts, FFmpeg converter, and Lesson Mode splitter immediately.
              </p>
            </div>
            <button
              type="button"
              onClick={() => onOpenStudio('courses')}
              className="inline-flex items-center gap-2 text-sm font-semibold text-blue-600 dark:text-blue-400 hover:underline whitespace-nowrap shrink-0 cursor-pointer"
            >
              Open Course Library
              <ArrowRight className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            {SHOWCASE_COURSES.map((course) => (
              <button
                key={course.title}
                type="button"
                onClick={() => onOpenStudio('courses')}
                className="group text-left rounded-2xl overflow-hidden bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 transition-colors hover:border-blue-500/50 cursor-pointer"
              >
                <div className="aspect-video overflow-hidden bg-slate-100 dark:bg-slate-800">
                  <MediaImage
                    src={course.image}
                    alt={course.alt}
                    className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                    fallbackTitle={course.title}
                  />
                </div>
                <div className="p-5">
                  <h3 className="font-display text-base font-semibold text-slate-900 dark:text-white group-hover:text-blue-600 dark:group-hover:text-blue-400 transition-colors">
                    {course.title}
                  </h3>
                  <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400">{course.meta}</p>
                </div>
              </button>
            ))}
          </div>
        </section>

        {/* Compliance & Guardrail Statement */}
        <section
          id="compliance"
          className="max-w-7xl mx-auto px-6 py-14 border-t border-slate-200/80 dark:border-slate-800"
        >
          <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 p-8 flex flex-col md:flex-row items-start md:items-center justify-between gap-6">
            <div className="max-w-3xl">
              <div className="flex items-center gap-2.5 text-slate-900 dark:text-white font-display font-semibold text-lg">
                <ShieldCheck className="w-5 h-5 text-blue-600 dark:text-blue-400 shrink-0" aria-hidden="true" />
                <span>Responsible Use &amp; Content Rights Policy</span>
              </div>
              <p className="mt-2.5 text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                StudyStream is built strictly for media you own, content published under permissive
                licenses (such as Creative Commons or OpenCourseWare), or material you have explicit
                permission to download. StudyStream respects platform Terms of Service and robots
                rules and never includes DRM circumvention or access-control bypass mechanisms.
              </p>
            </div>
            <button
              type="button"
              onClick={() => onOpenStudio('download')}
              className="px-5 py-2.5 text-sm font-semibold rounded-xl bg-slate-900 dark:bg-white text-white dark:text-slate-900 hover:opacity-90 transition-opacity whitespace-nowrap shrink-0 cursor-pointer"
            >
              Start Studying
            </button>
          </div>
        </section>
      </main>

      <footer className="border-t border-slate-200/80 dark:border-slate-800 py-8">
        <div className="max-w-7xl mx-auto px-6 flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-slate-500 dark:text-slate-400">
          <span className="font-display font-semibold text-slate-700 dark:text-slate-300">
            StudyStream
          </span>
          <div className="flex items-center gap-6">
            <button
              type="button"
              onClick={() => onOpenStudio('settings')}
              className="hover:text-slate-900 dark:hover:text-white cursor-pointer"
            >
              Compliance Settings
            </button>
            <button
              type="button"
              onClick={() => onOpenStudio('queue')}
              className="hover:text-slate-900 dark:hover:text-white cursor-pointer"
            >
              Queue Manager
            </button>
            <span>Personal Study &amp; Permissive-License Media Studio</span>
          </div>
        </div>
      </footer>
    </div>
  );
}
