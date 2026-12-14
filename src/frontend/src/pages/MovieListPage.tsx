import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import type { MovieDetails } from '../types/api'
import { listAllMoviesApi, listMoviesApi } from '../api/discovery'
import PosterTile from '../components/movie/PosterTile'
import { CursorPagination, Notice } from '../components/ui'
import { usePageTitle } from '../lib/pageTitle'

/*
 * Screen 1 — Movie catalogue (UC01, brief §4 screen 1).
 * The tab, search text and genre live in the URL (?status=coming-soon&q=…&genre=…),
 * so the header search can land here and every state has its own URL to screenshot.
 */

type Tab = 'now-showing' | 'coming-soon'
const TABS: { id: Tab; label: string; status: 'NOW_SHOWING' | 'COMING_SOON' }[] = [
  { id: 'now-showing', label: 'Đang chiếu', status: 'NOW_SHOWING' },
  { id: 'coming-soon', label: 'Sắp chiếu', status: 'COMING_SOON' },
]
const SEARCH_DELAY_MS = 250
/** Multiple of the 2 / 3 / 4 / 6 responsive poster grid columns. */
const PAGE_SIZE = 24

interface ListResult {
  key: string
  tab: Tab
  attempt: number
  status: 'ready' | 'error'
  items: MovieDetails[]
  nextCursor: string | null
  loadMoreError: boolean
}

export default function MovieListPage() {
  const [params, setParams] = useSearchParams()
  const tab = TABS.find((t) => t.id === params.get('status')) ?? TABS[0]
  const query = params.get('q') ?? ''
  const genre = params.get('genre') ?? ''
  usePageTitle(`Phim ${tab.label.toLowerCase()}`)

  const update = useCallback(
    (changes: Record<string, string>) =>
      setParams(
        (prev) => {
          const next = new URLSearchParams(prev)
          Object.entries(changes).forEach(([key, value]) => (value ? next.set(key, value) : next.delete(key)))
          return next
        },
        { replace: true },
      ),
    [setParams],
  )

  // Typed text is local; it reaches the URL (and the API) after a short pause.
  // A new ?q= from elsewhere (the header search) replaces the typed text.
  const [text, setText] = useState(query)
  const [seenQuery, setSeenQuery] = useState(query)
  if (query !== seenQuery) {
    setSeenQuery(query)
    setText(query)
  }
  useEffect(() => {
    if (text.trim() === query) return
    const timer = setTimeout(() => update({ q: text.trim() }), SEARCH_DELAY_MS)
    return () => clearTimeout(timer)
  }, [text, query, update])

  // "Thử lại" after a failed load starts a new attempt of both requests below.
  const [attempt, setAttempt] = useState(0)

  // Every movie of the tab: genre options across cursor pages.
  const [tabResult, setTabResult] = useState<{ status: string; list: MovieDetails[] } | null>(null)
  useEffect(() => {
    let alive = true
    const controller = new AbortController()
    listAllMoviesApi({ status: tab.status }, controller.signal)
      .then((list) => {
        if (alive) setTabResult({ status: tab.status, list: list as MovieDetails[] })
      })
      .catch(() => undefined) // the list request below reports the failure
    return () => {
      alive = false
      controller.abort()
    }
  }, [tab.status, attempt])
  const tabMovies = tabResult?.status === tab.status ? tabResult.list : null

  const requestKey = `${tab.id}|${query}|${genre}|${attempt}`
  const loadMoreControllerRef = useRef<AbortController | null>(null)

  // The list itself, filtered and cursor-paginated by the API (listMovies: status, search, genre, limit, cursor).
  // While a new search loads, the previous result of the same tab stays on screen.
  const [result, setResult] = useState<ListResult | null>(null)
  const [loadingMoreKey, setLoadingMoreKey] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    const controller = new AbortController()
    loadMoreControllerRef.current?.abort()
    loadMoreControllerRef.current = null

    listMoviesApi(
      {
        status: tab.status,
        search: query || undefined,
        genre: genre || undefined,
        limit: PAGE_SIZE,
      },
      controller.signal,
    )
      .then((page) => {
        if (!alive) return
        setResult({
          key: requestKey,
          tab: tab.id,
          attempt,
          status: 'ready',
          items: page.items as MovieDetails[],
          nextCursor: page.nextCursor,
          loadMoreError: false,
        })
      })
      .catch(() => {
        if (!alive) return
        setResult({
          key: requestKey,
          tab: tab.id,
          attempt,
          status: 'error',
          items: [],
          nextCursor: null,
          loadMoreError: false,
        })
      })

    return () => {
      alive = false
      controller.abort()
      loadMoreControllerRef.current?.abort()
    }
  }, [tab.status, tab.id, query, genre, attempt, requestKey])

  const shown = result?.tab === tab.id && result.attempt === attempt ? result : null
  const isCurrentKey = shown?.key === requestKey
  const failed = shown?.status === 'error'
  const movies = shown && shown.status === 'ready' ? shown.items : null
  const nextCursor = isCurrentKey && shown.status === 'ready' ? shown.nextCursor : null
  const loadMoreError = isCurrentKey && shown.status === 'ready' && shown.loadMoreError
  const loadingMore = loadingMoreKey === requestKey

  const handleLoadMore = useCallback(() => {
    if (!nextCursor || loadingMoreKey === requestKey) return
    loadMoreControllerRef.current?.abort()
    const controller = new AbortController()
    loadMoreControllerRef.current = controller
    const activeKey = requestKey
    setLoadingMoreKey(activeKey)

    listMoviesApi(
      {
        status: tab.status,
        search: query || undefined,
        genre: genre || undefined,
        limit: PAGE_SIZE,
        cursor: nextCursor,
      },
      controller.signal,
    )
      .then((page) => {
        if (controller.signal.aborted) return
        setResult((prev) => {
          if (!prev || prev.key !== activeKey || prev.status !== 'ready') return prev
          const seen = new Set(prev.items.map((m) => m.id))
          const appended = (page.items as MovieDetails[]).filter((m) => !seen.has(m.id))
          return {
            ...prev,
            items: [...prev.items, ...appended],
            nextCursor: page.nextCursor,
            loadMoreError: false,
          }
        })
      })
      .catch(() => {
        if (controller.signal.aborted) return
        setResult((prev) =>
          prev && prev.key === activeKey && prev.status === 'ready' ? { ...prev, loadMoreError: true } : prev,
        )
      })
      .finally(() => {
        setLoadingMoreKey((prev) => (prev === activeKey ? null : prev))
      })
  }, [nextCursor, loadingMoreKey, requestKey, tab.status, query, genre])

  const genres = useMemo(() => {
    const set = new Set<string>()
    for (const m of tabMovies ?? []) {
      for (const g of m.genres) set.add(g)
    }
    for (const m of movies ?? []) {
      for (const g of m.genres) set.add(g)
    }
    if (genre) set.add(genre)
    return [...set].sort((a, b) => a.localeCompare(b, 'vi'))
  }, [tabMovies, movies, genre])

  const filtered = query !== '' || genre !== ''
  const searchId = 'movies-search'
  const genreId = 'movies-genre'

  return (
    <div className="mx-auto w-full max-w-content px-4 py-10 sm:px-6 sm:py-14">
      <h1 className="display-wide text-step-4 font-extrabold sm:text-step-5">Phim</h1>

      <div className="mt-8 flex flex-wrap items-end gap-x-8 gap-y-5">
        {/* Two views of one list; links so each tab has its own URL. */}
        <nav aria-label="Trạng thái phim" className="flex rounded-control border border-seat-line p-1">
          {TABS.map((t) => {
            const current = t.id === tab.id
            const to = new URLSearchParams(params)
            if (t.id === 'now-showing') to.delete('status')
            else to.set('status', t.id)
            to.delete('genre') // genres differ between the two tabs
            return (
              <Link
                id={`movies-tab-${t.id}`}
                key={t.id}
                to={{ search: to.toString() }}
                replace
                aria-current={current ? 'page' : undefined}
                className={`rounded-[6px] px-4 py-2 font-semibold transition-colors duration-150 ${
                  current ? 'bg-lamp text-house' : 'text-dust hover:text-screen'
                }`}
              >
                {t.label}
              </Link>
            )
          })}
        </nav>

        <form role="search" onSubmit={(e) => e.preventDefault()} className="flex flex-1 flex-wrap items-end gap-4">
          <div className="min-w-56 flex-1 sm:max-w-80">
            <label htmlFor={searchId} className="block text-caption text-dust">
              Tên phim
            </label>
            <input
              id={searchId}
              name="search"
              type="search"
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder="Ví dụ: Godzilla"
              autoComplete="off"
              maxLength={200} // listMovies `search` maxLength (openapi)
              className="mt-1 h-11 w-full rounded-control border border-seat-line bg-wall px-3 text-screen placeholder:text-dust"
            />
          </div>
          <div className="min-w-44">
            <label htmlFor={genreId} className="block text-caption text-dust">
              Thể loại
            </label>
            <select
              id={genreId}
              name="genre"
              value={genre}
              onChange={(e) => update({ genre: e.target.value })}
              className="mt-1 h-11 w-full rounded-control border border-seat-line bg-wall px-3 text-screen"
            >
              <option value="">Tất cả thể loại</option>
              {genres.map((g) => (
                <option key={g} value={g}>
                  {g}
                </option>
              ))}
            </select>
          </div>
        </form>
      </div>

      <section aria-labelledby="result-h" className="mt-10">
        <h2 id="result-h" className="text-dust">
          <span role="status">
            {failed
              ? 'Không tải được danh sách phim'
              : movies === null
                ? 'Đang tải danh sách phim…'
                : nextCursor !== null
                  ? filtered
                    ? `Đang hiện ${movies.length} phim ${tab.label.toLowerCase()} khớp bộ lọc (còn thêm)`
                    : `Đang hiện ${movies.length} phim ${tab.label.toLowerCase()} (còn thêm)`
                  : filtered
                    ? `${movies.length} phim ${tab.label.toLowerCase()} khớp bộ lọc`
                    : `${movies.length} phim ${tab.label.toLowerCase()}`}
          </span>
        </h2>

        {failed ? (
          <LoadError onRetry={() => setAttempt((n) => n + 1)} />
        ) : movies === null ? (
          <GridSkeleton />
        ) : movies.length === 0 ? (
          <EmptyResult
            query={query}
            genre={genre}
            tabLabel={tab.label.toLowerCase()}
            onClear={() => {
              setText('')
              update({ q: '', genre: '' })
            }}
          />
        ) : (
          <>
            <ul className="mt-6 grid grid-cols-2 gap-x-4 gap-y-10 sm:gap-x-6 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6">
              {movies.map((movie) => (
                <li key={movie.id}>
                  <PosterTile movie={movie} comingSoon={tab.id === 'coming-soon'} />
                </li>
              ))}
            </ul>
            {loadMoreError && (
              <div className="mt-6 max-w-prose">
                <Notice tone="error" title="Không tải thêm được phim">
                  Máy chủ chưa phản hồi cho trang tiếp theo. Bạn có thể bấm Tải thêm để thử lại.
                </Notice>
              </div>
            )}
            <CursorPagination buttonId="movies-load-more" hasMore={nextCursor !== null} loading={loadingMore} onLoadMore={handleLoadMore} />
          </>
        )}
      </section>
    </div>
  )
}

/** UC01 alt 1.2.2.1: say what was searched, offer to clear the filters (brief §6). */
function EmptyResult({
  query,
  genre,
  tabLabel,
  onClear,
}: {
  query: string
  genre: string
  tabLabel: string
  onClear: () => void
}) {
  const parts = [query && `có tên chứa “${query}”`, genre && `thuộc thể loại ${genre}`].filter(Boolean).join(' và ')
  return (
    <div className="mt-6 max-w-prose rounded-panel border border-aisle bg-wall p-6">
      {/* A pasted link has no spaces: let it break anywhere rather than widen the page. */}
      <p className="text-step-1 font-semibold [overflow-wrap:anywhere]">
        {parts ? `Không tìm thấy phim ${tabLabel} nào ${parts}.` : `Hiện chưa có phim ${tabLabel}.`}
      </p>
      {parts ? (
        <>
          <p className="mt-2 text-dust">
            {/* listMovies matches the title with its tone marks (checked 14/12): "dau truong" misses "Đấu Trường". */}
            {/^[\x20-\x7e]*[a-z][\x20-\x7e]*$/i.test(query)
              ? 'Nếu tên phim có dấu tiếng Việt, gõ đủ dấu (ví dụ “Đấu Trường”). Cũng có thể thử từ khoá ngắn hơn hoặc chọn thể loại khác.'
              : 'Thử từ khoá ngắn hơn hoặc chọn thể loại khác.'}
          </p>
          <button
            type="button"
            id="movies-clear-filters"
            onClick={onClear}
            className="mt-5 rounded-control bg-lamp px-5 py-3 font-semibold text-house transition-transform duration-150 ease-(--ease-enter) active:scale-[.985]"
          >
            Xoá bộ lọc
          </button>
        </>
      ) : (
        <Link to="/" className="mt-4 inline-block text-screen underline decoration-lamp underline-offset-4">
          Về trang chủ
        </Link>
      )}
    </div>
  )
}

/** listMovies failed (brief §6): what happened, what to do; the tabs and filters stay usable. */
function LoadError({ onRetry }: { onRetry: () => void }) {
  return (
    <div role="alert" className="mt-6 max-w-prose rounded-panel border border-aisle bg-wall p-6">
      <p className="text-step-1 font-semibold">Máy chủ của rạp chưa phản hồi.</p>
      <p className="mt-2 text-pretty text-dust">Bộ lọc của bạn vẫn được giữ. Kiểm tra kết nối mạng rồi thử lại.</p>
      <button
        type="button"
        id="movies-retry"
        onClick={onRetry}
        className="mt-5 rounded-control bg-lamp px-5 py-3 font-semibold text-house transition-transform duration-150 ease-(--ease-enter) active:scale-[.985]"
      >
        Thử lại
      </button>
    </div>
  )
}

function GridSkeleton() {
  return (
    <div aria-hidden="true" className="mt-6 grid grid-cols-2 gap-x-4 gap-y-10 sm:gap-x-6 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6">
      {Array.from({ length: 6 }, (_, i) => (
        <div key={i}>
          <div className="aspect-[2/3] rounded-poster bg-wall" />
          <div className="mt-3 h-5 w-3/4 rounded-sm bg-wall" />
          <div className="mt-2 h-4 w-1/2 rounded-sm bg-wall" />
        </div>
      ))}
    </div>
  )
}
