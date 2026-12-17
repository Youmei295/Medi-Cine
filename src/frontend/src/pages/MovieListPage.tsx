import { useCallback, useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import type { MovieDetails } from '../types/api'
import { listMoviesApi } from '../api/discovery'
import PosterTile from '../components/movie/PosterTile'
import MovieFilterMenu from '../components/movie/MovieFilterMenu'
import MovieScheduleFilter from '../components/movie/MovieScheduleFilter'
import { CursorPagination, EmptyIllustration } from '../components/ui'
import { usePageTitle } from '../lib/pageTitle'
import { filterMovies, sortMovies, type MovieFilters, type MovieSort } from '../lib/movieFilters'
import { dateKey, formatReleaseDate } from '../lib/format'
import { matchesShowtime, readShowDate, readTimeSlot, TIME_SLOTS } from '../lib/showtimeFilters'
import { useCatalogueShowtimes } from './movie-list/useCatalogueShowtimes'

const TABS = [
  { id: 'now-showing', label: 'Đang chiếu', status: 'NOW_SHOWING' },
  { id: 'coming-soon', label: 'Sắp chiếu', status: 'COMING_SOON' },
] as const
const PAGE_SIZE = 24
const FILTER_KEYS = ['q', 'genre', 'age', 'format', 'rating', 'sort', 'date', 'time']
const SORTS: { value: MovieSort; label: string }[] = [
  { value: 'release', label: 'Ngày khởi chiếu' },
  { value: 'newest', label: 'Khởi chiếu mới nhất' },
  { value: 'rating', label: 'Đánh giá cao nhất' },
  { value: 'az', label: 'Tên phim A–Z' },
]

export default function MovieListPage() {
  const [params, setParams] = useSearchParams()
  const tab = TABS.find((t) => t.id === params.get('status')) ?? TABS[0]
  const query = params.get('q') ?? ''
  const date = readShowDate(params.get('date'))
  const time = readTimeSlot(params.get('time'))
  const scheduleActive = Boolean(date || time)
  const filters: MovieFilters = {
    query,
    genres: params.getAll('genre'),
    ages: params.getAll('age'),
    formats: params.getAll('format'),
    rating: ['3', '4', '4.5'].includes(params.get('rating') ?? '') ? Number(params.get('rating')) : 0,
  }
  const sort = SORTS.find((s) => s.value === params.get('sort'))?.value ?? 'release'
  usePageTitle(`Phim ${tab.label.toLowerCase()}`)
  const update = useCallback((key: string, values: string[]) => {
    setParams((prev) => {
      const next = new URLSearchParams(prev)
      next.delete(key)
      values.filter(Boolean).forEach((value) => next.append(key, value))
      return next
    }, { replace: true })
  }, [setParams])
  const [text, setText] = useState(query)
  const [seenQuery, setSeenQuery] = useState(query)
  if (query !== seenQuery) {
    setSeenQuery(query)
    setText(query)
  }
  useEffect(() => {
    if (text.trim() === query) return
    const timer = setTimeout(() => update('q', [text.trim()]), 250)
    return () => clearTimeout(timer)
  }, [text, query, update])

  const [attempt, setAttempt] = useState(0)
  const schedule = useCatalogueShowtimes(scheduleActive, date, attempt)
  const [result, setResult] = useState<{ status: string; attempt: number; movies: MovieDetails[] | null } | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    // Read every cursor page before filtering/counting: no first-page-only results or silent cap.
    async function load() {
      const movies = new Map<string, MovieDetails>()
      const cursors = new Set<string>()
      let cursor: string | null = null
      do {
        const page = await listMoviesApi({ status: tab.status, limit: 100, cursor }, controller.signal)
        page.items.forEach((movie) => movies.set(movie.id, movie))
        cursor = page.nextCursor
        if (cursor && cursors.has(cursor)) throw new Error('Repeated catalogue cursor')
        if (cursor) cursors.add(cursor)
      } while (cursor)
      if (!controller.signal.aborted) setResult({ status: tab.status, attempt, movies: [...movies.values()] })
    }
    load().catch(() => {
      if (!controller.signal.aborted) setResult({ status: tab.status, attempt, movies: null })
    })
    return () => controller.abort()
  }, [tab.status, attempt])
  const current = result?.status === tab.status && result.attempt === attempt ? result : null
  const allMovies = current?.movies ?? []
  const failed = current?.movies === null || schedule.failed
  const loading = !current || schedule.loading
  // Date, time and format must all match the SAME actual showtime.
  const scheduled = schedule.items.filter((showtime) => matchesShowtime(showtime, date, time))
  const matchingMovies = (selection: MovieFilters) => {
    const candidates = scheduleActive
      ? allMovies.filter((movie) => scheduled.some((showtime) => showtime.movieId === movie.id &&
          (!selection.formats.length || selection.formats.includes(showtime.format))))
      : allMovies
    return filterMovies(candidates, selection)
  }
  const matches = sortMovies(matchingMovies(filters), sort, tab.status)
  // Reset the visible page synchronously whenever URL state or the dataset changes.
  const pageKey = `${params.toString()}|${tab.status}|${attempt}`
  const [pagination, setPagination] = useState({ key: pageKey, limit: PAGE_SIZE })
  if (pagination.key !== pageKey) setPagination({ key: pageKey, limit: PAGE_SIZE })
  const limit = pagination.key === pageKey ? pagination.limit : PAGE_SIZE
  const movies = matches.slice(0, limit)
  const options = {
    genre: [...new Set(allMovies.flatMap((m) => m.genres))].sort((a, b) => a.localeCompare(b, 'vi')),
    age: [...new Set(allMovies.map((m) => m.ageRating))].sort(),
    format: [...new Set(allMovies.flatMap((m) => m.supportedFormats))].sort(),
  }
  const filtered = Boolean(query || filters.genres.length || filters.ages.length || filters.formats.length || filters.rating || scheduleActive)
  const clear = () => {
    setText('')
    setParams((prev) => {
      const next = new URLSearchParams(prev)
      FILTER_KEYS.forEach((key) => next.delete(key))
      return next
    }, { replace: true })
  }
  const groups = [
    { key: 'genre', label: 'Thể loại', values: filters.genres, options: options.genre, field: 'genres' },
    { key: 'age', label: 'Phân loại tuổi', values: filters.ages, options: options.age, field: 'ages' },
    { key: 'format', label: 'Định dạng', values: filters.formats, options: options.format, field: 'formats' },
  ] as const

  const chips = [
    ...groups.flatMap((group) => group.values.map((value) => ({
      key: `${group.key}:${value}`, label: value,
      remove: () => update(group.key, group.values.filter((v) => v !== value)),
    }))),
    ...(filters.rating ? [{ key: 'rating', label: `Từ ${filters.rating}/5 sao`, remove: () => update('rating', []) }] : []),
    ...(query ? [{ key: 'q', label: `“${query}”`, remove: () => { setText(''); update('q', []) } }] : []),
    ...(date ? [{ key: 'date', label: `Ngày ${formatReleaseDate(date)}`, remove: () => update('date', []) }] : []),
    ...(time ? [{ key: 'time', label: TIME_SLOTS.find((slot) => slot.value === time)!.label, remove: () => update('time', []) }] : []),
  ]

  return (
    <div className="mx-auto w-full max-w-content px-4 py-8 sm:px-6 sm:py-12">
      <div className="flex flex-col justify-between gap-6 sm:flex-row sm:items-end">
        <div>
                    <p className="mb-3 text-caption font-semibold tracking-[.18em] text-lamp uppercase">Khám phá điện ảnh</p>
          <h1 className="display-wide text-step-4 font-extrabold sm:text-step-5">Chọn phim cho bạn.</h1>
          <p className="mt-3 text-caption text-dust sm:text-step-0">Một câu chuyện hay đang chờ trên màn ảnh lớn.</p>
        </div>
        <form role="search" onSubmit={(e) => e.preventDefault()} className="w-full sm:max-w-72">
          <label htmlFor="movies-search" className="sr-only">Tên phim</label>
          <div className="relative">
            <svg aria-hidden="true" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.5" className="pointer-events-none absolute top-3.5 left-4 text-dust"><circle cx="10.5" cy="10.5" r="6.5" /><path d="m16 16 4 4" /></svg>
            <input id="movies-search" type="search" value={text} onChange={(e) => setText(e.target.value)}
              placeholder="Tìm phim bạn muốn xem…" autoComplete="off" maxLength={200}
              className="h-11 w-full rounded-full border border-seat-line bg-wall/40 pr-4 pl-11 text-caption text-screen placeholder:text-dust" />
          </div>
        </form>
      </div>
      <nav aria-label="Trạng thái phim" className="mt-7 flex gap-7 border-b border-aisle sm:mt-10">
        {TABS.map((t) => {
          const to = new URLSearchParams(params)
          if (t.id === 'now-showing') to.delete('status')
          else to.set('status', t.id)
          return <Link key={t.id} id={`movies-tab-${t.id}`} to={{ search: to.toString() }} replace
            aria-current={t.id === tab.id ? 'page' : undefined}
            className={`-mb-px border-b-2 pt-1 pb-4 text-step-0 font-semibold transition-colors ${t.id === tab.id ? 'border-lamp text-screen' : 'border-transparent text-dust hover:text-screen'}`}>
            {t.label}
          </Link>
        })}
      </nav>
      <div aria-label="Bộ lọc phim" className="mt-5 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:gap-3">
          {groups.map((group, index) => {
            const values = [...new Set([...group.options, ...group.values])]
            return <MovieFilterMenu key={group.key} label={group.label} count={group.values.length} alignEnd={index === 1}>
              <fieldset disabled={loading || failed}>
                <legend className="sr-only">{group.label}</legend>
                <div className="flex max-h-64 flex-col overflow-y-auto">
                  {values.map((value) => {
                    const count = loading || failed ? '…' : matchingMovies({ ...filters, [group.field]: [value] }).length
                    return <label key={value} className="flex min-h-11 cursor-pointer items-center gap-3 rounded-control px-2 text-caption hover:bg-house/60">
                      <input type="checkbox" checked={group.values.includes(value)}
                        onChange={(e) => update(group.key, e.target.checked ? [...group.values, value] : group.values.filter((v) => v !== value))}
                        className="h-4 w-4 shrink-0 accent-lamp" />
                      <span className="flex min-w-0 flex-1 items-center justify-between gap-3"><span className="break-words">{value}</span><span className="tabular text-dust">({count})</span></span>
                    </label>
                  })}
                  {values.length === 0 && <p className="px-2 py-3 text-caption text-dust">{current ? 'Chưa có dữ liệu' : 'Đang tải…'}</p>}
                </div>
              </fieldset>
            </MovieFilterMenu>
          })}
          <MovieScheduleFilter date={date} time={time} update={update} />
          <div className="min-w-0">
            <label htmlFor="movies-rating" className="sr-only">Đánh giá nội bộ</label>
            <select id="movies-rating" value={filters.rating || ''} onChange={(e) => update('rating', [e.target.value])}
              className={`h-11 w-full rounded-control border bg-house px-3 text-caption ${filters.rating ? 'border-lamp/60 text-lamp' : 'border-seat-line text-screen'}`}>
              <option value="">Đánh giá</option>
              {[3, 4, 4.5].map((n) => <option key={n} value={n}>Từ {n}/5 sao</option>)}
            </select>
          </div>
        </div>
        <div className="flex items-center justify-between gap-2 lg:justify-end">
          <label htmlFor="movies-sort" className="shrink-0 text-caption text-dust">Sắp xếp</label>
          <select id="movies-sort" value={sort} onChange={(e) => update('sort', [e.target.value])}
            className="h-11 min-w-0 rounded-control border border-transparent bg-house pr-2 pl-1 text-caption text-screen">
            {SORTS.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
          </select>
        </div>
      </div>
      {(chips.length > 0 || sort !== 'release') && <div aria-label="Bộ lọc đang áp dụng" className="mt-4 flex flex-wrap items-center gap-2">
        {chips.map((chip) => <button key={chip.key} type="button" onClick={chip.remove} aria-label={`Bỏ lọc ${chip.label}`}
          className="inline-flex min-h-9 max-w-full items-center gap-2 rounded-full border border-lamp/25 bg-lamp/5 px-3 py-1 text-caption text-lamp hover:bg-lamp/10">
          <span className="truncate">{chip.label}</span><span aria-hidden="true" className="text-step-0">×</span>
        </button>)}
        <button type="button" id="movies-clear-filters" onClick={clear}
          className="min-h-9 px-2 text-caption text-dust underline underline-offset-4 hover:text-screen">Xóa lọc</button>
      </div>}
      <section aria-labelledby="result-h" className="mt-7 border-t border-aisle pt-5" aria-busy={loading}>
        <h2 id="result-h" className="text-caption text-dust"><span role="status">
          {failed ? schedule.failed ? 'Không tải được lịch chiếu để lọc phim' : 'Không tải được danh sách phim' : loading ? 'Đang tải danh sách phim…' :
            `${matches.length} phim ${tab.label.toLowerCase()}${filtered ? ' khớp bộ lọc' : ''} · Đang hiện ${movies.length}`}
        </span></h2>
        {failed ? <LoadError onRetry={() => setAttempt((n) => n + 1)} /> : loading ? <GridSkeleton /> : movies.length === 0 ? (
          <div className="mt-6 flex max-w-2xl flex-col gap-5 rounded-panel border border-aisle bg-wall p-6 inset-shadow-edge sm:flex-row sm:items-center sm:gap-7">
            <EmptyIllustration kind={filtered ? 'search' : 'film'} />
            <div className="min-w-0">
              <p className="text-step-1 font-semibold">{filtered ? 'Không tìm thấy phim khớp bộ lọc.' : `Hiện chưa có phim ${tab.label.toLowerCase()}.`}</p>
              {filtered && <p className="mt-2 text-dust">Thử từ khóa khác, bỏ bớt điều kiện hoặc bấm Xóa lọc.</p>}
            </div>
          </div>
        ) : <>
          <ul className="mt-6 grid grid-cols-2 gap-x-4 gap-y-10 sm:gap-x-6 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6">
            {movies.map((movie) => {
              const detailParams = new URLSearchParams()
              if (scheduleActive) {
                const first = scheduled.find((showtime) => showtime.movieId === movie.id && (!filters.formats.length || filters.formats.includes(showtime.format)))
                if (first) detailParams.set('date', date || dateKey(first.startsAt))
                if (time) detailParams.set('time', time)
                filters.formats.forEach((format) => detailParams.append('format', format))
              }
              return <li key={movie.id}><PosterTile movie={movie} comingSoon={tab.id === 'coming-soon'} detailsSearch={detailParams.toString()} /></li>
            })}
          </ul>
          <CursorPagination buttonId="movies-load-more" hasMore={movies.length < matches.length} loading={false}
            onLoadMore={() => setPagination({ key: pageKey, limit: limit + PAGE_SIZE })} />
        </>}
      </section>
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
