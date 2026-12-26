import { ArrowUpRight, RotateCcw, Search, SlidersHorizontal, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { api } from '../lib/api';
import {
  filterDismissedSearchResults,
  formatDuration,
  mergeDismissedIds,
} from '../lib/media-utils';
import type { CourseSearchResult } from '../lib/types';
import { MediaImage } from './MediaImage';

const DISMISSED_SEARCH_STORAGE_KEY = 'studystream_dismissed_search_ids';

function readDismissedSearchIds(): string[] {
  try {
    const raw = window.localStorage.getItem(DISMISSED_SEARCH_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

interface CourseSearchViewProps {
  onImportUrl: (url: string) => void;
}

export function CourseSearchView({ onImportUrl }: CourseSearchViewProps) {
  const [query, setQuery] = useState('');
  const [duration, setDuration] = useState<'any' | 'short' | 'medium' | 'long'>('any');
  const [uploadDate, setUploadDate] = useState<'any' | 'month' | 'year' | '2years'>('any');
  const [sortBy, setSortBy] = useState<'relevance' | 'views' | 'rating' | 'recent'>('relevance');
  const [coursesOnly, setCoursesOnly] = useState(false);

  const [results, setResults] = useState<CourseSearchResult[]>([]);
  const [dismissedIds, setDismissedIds] = useState<string[]>(() => readDismissedSearchIds());
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    try {
      window.localStorage.setItem(DISMISSED_SEARCH_STORAGE_KEY, JSON.stringify(dismissedIds));
    } catch {
      // Ignore storage quota errors
    }
  }, [dismissedIds]);

  const visibleResults = useMemo(
    () => filterDismissedSearchResults(results, dismissedIds),
    [results, dismissedIds]
  );

  async function runSearch(e?: React.FormEvent) {
    e?.preventDefault();
    setLoading(true);
    try {
      const res = await api.searchCourses({
        q: query,
        duration,
        uploadDate,
        sortBy,
        coursesOnly,
      });
      setResults(res.results);
    } finally {
      setLoading(false);
    }
  }

  function handleDeleteItem(id: string) {
    setDismissedIds((prev) => mergeDismissedIds(prev, [id]));
  }

  function handleDeleteAll() {
    setDismissedIds((prev) =>
      mergeDismissedIds(
        prev,
        visibleResults.map((item) => item.id)
      )
    );
  }

  function handleRestoreAll() {
    setDismissedIds([]);
  }

  useEffect(() => {
    void runSearch();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [duration, uploadDate, sortBy, coursesOnly]);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-white">
          YouTube Course Search
        </h1>
        <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
          Ranked by views, like-to-view ratio, channel authority, and recency — with automatic detection of structured courses and playlists.
        </p>
      </div>

      {/* Search & Filter Controls */}
      <form
        onSubmit={runSearch}
        className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 p-5 space-y-4"
      >
        <div className="flex flex-col sm:flex-row gap-3">
          <div className="relative flex-1">
            <Search
              className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <input
              type="search"
              aria-label="Search study courses"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search algorithms, distributed systems, linear algebra, databases..."
              className="w-full pl-10 pr-4 py-2.5 text-sm rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
          </div>
          <button
            type="submit"
            className="px-5 py-2.5 text-sm font-semibold rounded-xl bg-blue-600 text-white hover:bg-blue-700 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            Search Courses
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-4 pt-1 text-xs">
          <div className="flex items-center gap-2 text-slate-500 dark:text-slate-400">
            <SlidersHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Filters:</span>
          </div>

          <select
            aria-label="Filter by duration"
            value={duration}
            onChange={(e) => setDuration(e.target.value as typeof duration)}
            className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-800 dark:text-slate-200"
          >
            <option value="any">Any Duration</option>
            <option value="short">Under 20 min</option>
            <option value="medium">20–60 min</option>
            <option value="long">Long-form (60+ min)</option>
          </select>

          <select
            aria-label="Filter by upload date"
            value={uploadDate}
            onChange={(e) => setUploadDate(e.target.value as typeof uploadDate)}
            className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-800 dark:text-slate-200"
          >
            <option value="any">Any Upload Date</option>
            <option value="month">2026 Releases</option>
            <option value="year">Past Year</option>
            <option value="2years">Past 2 Years</option>
          </select>

          <select
            aria-label="Sort results"
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as typeof sortBy)}
            className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-800 dark:text-slate-200"
          >
            <option value="relevance">Rank: Course Quality Score</option>
            <option value="views">Sort: Most Views</option>
            <option value="rating">Sort: Highest Like-to-View Ratio</option>
            <option value="recent">Sort: Most Recent</option>
          </select>

          <label className="inline-flex items-center gap-2 text-slate-700 dark:text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={coursesOnly}
              onChange={(e) => setCoursesOnly(e.target.checked)}
              className="rounded border-slate-300 text-blue-600"
            />
            <span>Likely courses only</span>
          </label>
        </div>
      </form>

      {/* Results List */}
      {loading ? (
        <div className="space-y-4">
          {[1, 2, 3].map((n) => (
            <div
              key={n}
              className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 p-5 animate-pulse flex gap-5"
            >
              <div className="w-52 aspect-video rounded-xl bg-slate-200 dark:bg-slate-800 shrink-0" />
              <div className="flex-1 space-y-3">
                <div className="h-5 w-2/3 rounded bg-slate-200 dark:bg-slate-800" />
                <div className="h-4 w-1/3 rounded bg-slate-200 dark:bg-slate-800" />
                <div className="h-10 w-full rounded bg-slate-100 dark:bg-slate-800/70" />
              </div>
            </div>
          ))}
        </div>
      ) : visibleResults.length === 0 ? (
        <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 p-12 text-center space-y-3">
          <p className="text-base font-semibold text-slate-900 dark:text-white">
            {dismissedIds.length > 0 && results.length > 0
              ? 'Course search list cleared'
              : 'No matching study material found'}
          </p>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            {dismissedIds.length > 0 && results.length > 0
              ? 'All items in this list were removed. You can search for another topic or restore removed items.'
              : 'Try relaxing the duration or date filters, or search another topic.'}
          </p>
          {dismissedIds.length > 0 && (
            <div className="pt-1">
              <button
                type="button"
                onClick={handleRestoreAll}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-xl border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                Restore removed items ({dismissedIds.length})
              </button>
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 px-1">
            <div className="flex items-center gap-3 text-xs text-slate-500 dark:text-slate-400">
              <span>
                {visibleResults.length} course{visibleResults.length === 1 ? '' : 's'} shown
              </span>
              {dismissedIds.length > 0 && (
                <button
                  type="button"
                  onClick={handleRestoreAll}
                  className="inline-flex items-center gap-1 font-medium text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                >
                  <RotateCcw className="w-3 h-3" aria-hidden="true" />
                  Restore hidden ({dismissedIds.length})
                </button>
              )}
            </div>
            <button
              type="button"
              onClick={handleDeleteAll}
              aria-label="Delete all courses from search list"
              title="Delete all items from list"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:text-red-600 dark:hover:text-red-400 hover:border-red-200 dark:hover:border-red-900/60 hover:bg-red-50 dark:hover:bg-red-950/30 transition-colors cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
              Delete All
            </button>
          </div>

          {visibleResults.map((item) => (
            <article
              key={item.id}
              className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 p-5 flex flex-col md:flex-row gap-5 items-start hover:border-slate-300 dark:hover:border-slate-700 transition-colors"
            >
              <div className="w-full md:w-56 aspect-video rounded-xl overflow-hidden bg-slate-100 dark:bg-slate-800 shrink-0">
                <MediaImage
                  src={item.thumbnail}
                  alt={item.title}
                  className="w-full h-full object-cover"
                  fallbackTitle={item.title}
                />
              </div>

              <div className="flex-1 min-w-0 space-y-2">
                <div className="flex items-start justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
                    {item.isLikelyCourse && (
                      <span className="font-semibold text-blue-600 dark:text-blue-400">
                        Likely Course
                      </span>
                    )}
                    {item.isLikelyCourse && <span aria-hidden="true">·</span>}
                    <span>{item.category}</span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums">{formatDuration(item.durationSeconds)}</span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums">{item.uploadDate}</span>
                  </div>

                  <button
                    type="button"
                    onClick={() => handleDeleteItem(item.id)}
                    aria-label={`Delete ${item.title} from search list`}
                    title="Delete from list"
                    className="p-1.5 -mt-1 -mr-1 rounded-lg text-slate-400 hover:text-red-600 dark:hover:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 transition-colors shrink-0 cursor-pointer"
                  >
                    <Trash2 className="w-4 h-4" aria-hidden="true" />
                  </button>
                </div>

                <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-white leading-snug">
                  {item.title}
                </h2>

                <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                  {item.description}
                </p>

                <div className="pt-2 flex flex-wrap items-center justify-between gap-4 border-t border-slate-100 dark:border-slate-800">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                    <span className="font-medium text-slate-700 dark:text-slate-200">
                      {item.channel}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>{item.views.toLocaleString()} views</span>
                    <span aria-hidden="true">·</span>
                    <span>{(item.likeRatio * 100).toFixed(1)}% like ratio</span>
                    <span aria-hidden="true">·</span>
                    <span>Authority {Math.round(item.channelAuthorityScore * 100)}%</span>
                    {item.courseSignals.length > 0 && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>{item.courseSignals.slice(0, 2).join(', ')}</span>
                      </>
                    )}
                  </div>

                  <button
                    type="button"
                    onClick={() => onImportUrl(item.url)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg bg-slate-900 dark:bg-white text-white dark:text-slate-900 hover:opacity-90 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    Open in Downloader
                    <ArrowUpRight className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                </div>
              </div>
            </article>
          ))}
        </div>
      )}
    </div>
  );
}

