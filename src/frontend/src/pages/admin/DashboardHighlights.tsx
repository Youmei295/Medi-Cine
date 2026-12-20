import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import { listAdminMoviesApi } from '../../api/adminMovies'
import { collectPages } from '../../api/adminPromotions'
import { getReport } from '../../api/adminReports'
import { listShowtimesApi } from '../../api/discovery'
import { Panel } from '../../components/ui'
import { dateKey, formatShortDate, formatTime, formatVnd } from '../../lib/format'
import type { Movie, Report, ReportRow, Showtime } from '../../types/api'

type Film = Pick<Movie, 'id' | 'title' | 'posterUrl'>
type Sales = Pick<ReportRow, 'groupId' | 'ticketsSold' | 'revenue'>
type Screening = Pick<Showtime, 'id' | 'movieId' | 'roomName' | 'startsAt'> & { format: string }
type Result<T> = T | 'error' | null

function Poster({ movie }: { movie?: Film }) {
  const [failed, setFailed] = useState(false)
  return movie?.posterUrl && !failed ? (
    <img className="h-9 w-6 shrink-0 rounded-poster object-cover" loading="lazy" src={movie.posterUrl}
      alt="" onError={() => setFailed(true)} />
  ) : (
    <span aria-hidden="true" className="grid h-9 w-6 shrink-0 place-items-center rounded-poster bg-aisle text-dust">
      {movie?.title[0] ?? '–'}
    </span>
  )
}

function remainingTime(minutes: number) {
  if (minutes < 60) return `Còn ${minutes} phút`
  if (minutes >= 1440) return `Còn ${Math.floor(minutes / 1440)} ngày`
  return `Còn ${Math.floor(minutes / 60)} giờ` + (minutes % 60 ? ` ${minutes % 60} phút` : '')
}

function Message({ children }: { children: string }) {
  return <p className="py-8 text-center text-sm text-dust">{children}</p>
}

function BestSellers({ report, movies, preview }: { report: Report; movies: Map<string, Film>; preview: boolean }) {
  const [sales, setSales] = useState<Result<Sales[]>>(null)
  useEffect(() => {
    if (!report.ticketsSold) return
    const controller = new AbortController()
    const request = import.meta.env.DEV && preview
      ? import('./dashboardDemo').then(({ demoSales }) => demoSales(report.ticketsSold))
      : getReport({ from: report.from, to: report.to, groupBy: 'MOVIE' }, controller.signal).then((data) => data.rows)
    request.then((rows) => {
      if (!controller.signal.aborted) setSales(rows.filter((row) => row.ticketsSold > 0)
        .sort((a, b) => b.ticketsSold - a.ticketsSold || b.revenue - a.revenue).slice(0, 5))
    }, () => { if (!controller.signal.aborted) setSales('error') })
    return () => controller.abort()
  }, [preview, report])

  if (!report.ticketsSold) return <Message>Chưa có vé bán trong khoảng thời gian này.</Message>
  if (sales === 'error') return <Message>Chưa tải được số vé bán. Hãy bấm Làm mới.</Message>
  if (!sales) return <Message>Đang tải phim bán chạy…</Message>
  return (
    <ol className="mt-2 divide-y divide-aisle">
      {sales.map(({ groupId, ticketsSold, revenue }, i) => {
        const movie = movies.get(groupId)
        return (
          <li key={groupId} className="flex min-h-12 items-center gap-2 py-1.5 sm:gap-3">
            <span className="w-4 text-center font-bold text-dust">{i + 1}</span>
            <Poster key={movie?.posterUrl} movie={movie} />
            <span className="min-w-0 flex-1 truncate text-sm font-medium" title={movie?.title}>
              {movie?.title ?? 'Phim chưa xác định'}
            </span>
            <span className="shrink-0 text-sm tabular-nums text-dust" title={formatVnd(revenue)}>
              {ticketsSold.toLocaleString('vi-VN')} vé<span className="sr-only"> · {formatVnd(revenue)}</span>
            </span>
          </li>
        )
      })}
    </ol>
  )
}

function Upcoming({ preview, refresh, movies }: { preview: boolean; refresh: number; movies: Map<string, Film> }) {
  const [shows, setShows] = useState<Result<Screening[]>>(null)
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    let controller: AbortController
    function load() {
      controller?.abort()
      controller = new AbortController()
      const { signal } = controller
      // The public listing only returns future active screenings, earliest first.
      const request = import.meta.env.DEV && preview
        ? import('./dashboardDemo').then(({ demoShowtimes }) => demoShowtimes())
        : listShowtimesApi({ limit: 5 }, signal).then((page) => page.items)
      request.then((items) => {
        if (!signal.aborted) {
          setNow(Date.now())
          setShows(items)
        }
      }, () => { if (!signal.aborted) setShows('error') })
    }
    load()
    const timer = window.setInterval(() => {
      setNow(Date.now())
      if (!preview) load()
    }, 60_000)
    return () => { controller.abort(); window.clearInterval(timer) }
  }, [preview, refresh])

  if (shows === 'error') return <Message>Chưa tải được lịch chiếu. Hãy bấm Làm mới.</Message>
  if (!shows) return <Message>Đang tải lịch chiếu…</Message>
  const upcoming = shows.filter((show) => Date.parse(show.startsAt) > now)
  if (!upcoming.length) return <Message>Chưa có suất chiếu sắp tới.</Message>
  return (
    <ol className="mt-2 divide-y divide-aisle">
      {upcoming.map(({ id, startsAt, movieId, roomName, format }) => {
        const minutes = Math.ceil((Date.parse(startsAt) - now) / 60_000)
        const title = movies.get(movieId)?.title ?? 'Phim chưa xác định'
        return (
          <li key={id} className="flex min-h-12 items-center gap-2 py-1.5 sm:gap-3">
            <time dateTime={startsAt} className="w-14 shrink-0 text-center tabular-nums" title={remainingTime(minutes)}>
              <strong className="text-lamp">{formatTime(startsAt)}</strong>
              {dateKey(startsAt) !== dateKey(new Date(now)) && (
                <span className="block text-xs text-dust">{formatShortDate(startsAt).slice(0, 5)}</span>
              )}
            </time>
            <span className="min-w-0 flex-1 truncate text-sm font-medium" title={title}>{title}</span>
            <span className="max-w-[36%] truncate text-sm text-dust" title={`${roomName ?? 'Chưa rõ phòng'} · ${format} · ${remainingTime(minutes)}`}>
              {roomName ?? 'Chưa rõ phòng'}<span className="sr-only"> · {format} · {remainingTime(minutes)}</span>
            </span>
          </li>
        )
      })}
    </ol>
  )
}

export default function DashboardHighlights({ days, report, preview, refresh }: {
  days: number
  report: Report
  preview: boolean
  refresh: number
}) {
  const [movies, setMovies] = useState<Result<Map<string, Film>>>(null)
  useEffect(() => {
    const controller = new AbortController()
    const request = import.meta.env.DEV && preview
      ? import('./dashboardDemo').then(({ demoMovies }) => demoMovies)
      : collectPages((cursor) => listAdminMoviesApi({ cursor, limit: 100 }, controller.signal))
    request.then((items) => {
      if (!controller.signal.aborted) setMovies(new Map(items.map((movie) => [movie.id, movie])))
    }, () => { if (!controller.signal.aborted) setMovies('error') })
    return () => controller.abort()
  }, [preview, refresh])

  if (movies === 'error') return <Message>Chưa tải được danh mục phim. Hãy bấm Làm mới.</Message>
  if (!movies) return <Message>Đang tải danh mục phim…</Message>
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Panel compact className="min-w-0">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <h2 className="display-wide heading-rule text-base font-bold">Phim bán chạy</h2>
          <Link to="/admin/reports" state={{ days }} className="text-caption text-lamp hover:underline">Xem báo cáo</Link>
        </div>
        <BestSellers key={report.from} report={report} movies={movies} preview={preview} />
      </Panel>
      <Panel compact className="min-w-0">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <h2 className="display-wide heading-rule text-base font-bold">Suất chiếu sắp tới</h2>
          <Link to="/admin/showtimes" className="text-caption text-lamp hover:underline">Xem lịch chiếu</Link>
        </div>
        <Upcoming preview={preview} refresh={refresh} movies={movies} />
      </Panel>
    </div>
  )
}
