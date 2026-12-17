import { useEffect, useState, type FormEvent } from 'react'
import { getReport, type ReportQuery } from '../../api/adminReports'
import { listAdminMoviesApi } from '../../api/adminMovies'
import { listAdminRoomsApi } from '../../api/adminRooms'
import { listAdminShowtimesApi } from '../../api/adminShowtimes'
import { collectPages } from '../../api/adminPromotions'
import { ApiHttpError } from '../../api/client'
import { ColumnChart } from '../../components/admin/ColumnChart'
import { columnDayLabel, revenueSummary } from '../../components/admin/columnChartData'
import { Button, Field, Input, LoadingSkeleton, Notice, Panel, Select } from '../../components/ui'
import { dateKey, formatDate, formatTime, formatVnd } from '../../lib/format'
import { usePageTitle } from '../../lib/pageTitle'
import type { Id, Report, ReportGroupBy } from '../../types/api'
import PaymentLookup from './PaymentLookup'

// UC13 reports (UCS §13.2–13.3): filter by date range, movie, room and showtime, grouped by
// day, movie, room or showtime. The backend computes every figure (D4); this page formats them.

const DAY_MS = 86_400_000
const MAX_DAYS = 366

const GROUP_LABELS: Record<ReportGroupBy, string> = {
  DAY: 'Ngày',
  MOVIE: 'Phim',
  ROOM: 'Phòng',
  SHOWTIME: 'Suất chiếu',
}

const percent = new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 2 })
const formatPercent = (value: number) => `${percent.format(value)}%`

/** Start of a Vietnam calendar day ("YYYY-MM-DD") as an RFC 3339 instant. */
const vietnamDayStart = (key: string) => `${key}T00:00:00+07:00`

interface ShowtimeOption {
  id: Id
  movieId: Id
  roomId: Id
  startsAt: string
  label: string
}

interface Catalog {
  movies: Map<Id, string>
  rooms: Map<Id, string>
  showtimes: ShowtimeOption[]
}

const EMPTY_CATALOG: Catalog = { movies: new Map(), rooms: new Map(), showtimes: [] }

interface Filters {
  start: string
  end: string
  groupBy: ReportGroupBy
  movieId: string
  roomId: string
  showtimeId: string
}

/** Returns the query for valid filters, or null when the range is empty, reversed or too long. */
function toQuery(filters: Filters): ReportQuery | null {
  const from = Date.parse(vietnamDayStart(filters.start))
  const to = Date.parse(vietnamDayStart(filters.end)) + DAY_MS
  const length = to - from
  if (!Number.isFinite(length) || length <= 0 || length > MAX_DAYS * DAY_MS) return null
  return {
    from: new Date(from).toISOString(),
    to: new Date(to).toISOString(),
    groupBy: filters.groupBy,
    movieId: filters.movieId || undefined,
    roomId: filters.roomId || undefined,
    showtimeId: filters.showtimeId || undefined,
  }
}

/** Showtimes that match the chosen movie, room and date range, earliest first. */
function showtimeChoices(catalog: Catalog, filters: Filters) {
  const from = Date.parse(vietnamDayStart(filters.start))
  const to = Date.parse(vietnamDayStart(filters.end)) + DAY_MS
  return catalog.showtimes.filter((showtime) => {
    const startsAt = Date.parse(showtime.startsAt)
    return (
      (!filters.movieId || showtime.movieId === filters.movieId) &&
      (!filters.roomId || showtime.roomId === filters.roomId) &&
      (!Number.isFinite(from) || startsAt >= from) &&
      (!Number.isFinite(to) || startsAt < to)
    )
  })
}

function rowLabel(report: Report, groupId: string, catalog: Catalog) {
  switch (report.groupBy) {
    case 'DAY':
      return formatDate(vietnamDayStart(groupId))
    case 'MOVIE':
      return catalog.movies.get(groupId) ?? 'Phim chưa xác định'
    case 'ROOM':
      return catalog.rooms.get(groupId) ?? 'Phòng chưa xác định'
    case 'SHOWTIME':
      return catalog.showtimes.find((showtime) => showtime.id === groupId)?.label ?? 'Suất chiếu chưa xác định'
  }
}

function Results({ report, catalog }: { report: Report; catalog: Catalog }) {
  const peak = report.rows.reduce((max, row) => Math.max(max, row.revenue), 1)
  const rows = report.rows.map((row) => ({ ...row, label: rowLabel(report, row.groupId, catalog) }))
  // Days read in calendar order; movies, rooms and showtimes rank by revenue so the top earners lead.
  rows.sort((a, b) =>
    report.groupBy === 'DAY'
      ? a.groupId.localeCompare(b.groupId)
      : b.revenue - a.revenue || a.label.localeCompare(b.label, 'vi'),
  )
  const lastDay = new Date(Date.parse(report.to) - 1).toISOString()
  const headers = [GROUP_LABELS[report.groupBy], 'Doanh thu', 'Vé bán', 'Lấp đầy', 'Lượt vào rạp']

  return (
    <Panel compact>
      <h2 className="display-wide heading-rule text-step-2 font-bold">
        Kết quả theo {GROUP_LABELS[report.groupBy].toLowerCase()}
      </h2>
      <p className="my-3 text-dust">
        {formatDate(report.from)} đến {formatDate(lastDay)}. Số liệu lúc {formatTime(report.asOf)}.
      </p>
      {report.groupBy === 'DAY' && rows.length > 0 && <DayChart report={report} />}
      {rows.length === 0 && (
        <p role="status" className="mb-3">
          Không có dữ liệu trong phạm vi đã chọn.
        </p>
      )}
      <div className="overflow-auto" tabIndex={0} role="region" aria-label="Bảng báo cáo">
        <table className="w-full min-w-[36rem] text-right tabular-nums">
          <caption className="sr-only">
            Doanh thu, vé, tỉ lệ lấp đầy và lượt vào rạp. Độ dài thanh thể hiện doanh thu so với nhóm cao nhất.
          </caption>
          <thead>
            <tr>
              {headers.map((header) => (
                <th key={header} scope="col" className="p-2 first:text-left">
                  {header}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.groupId} className="border-t border-aisle">
                <th scope="row" className="p-2 text-left font-medium">
                  {row.label}
                </th>
                <td className="p-2">
                  {formatVnd(row.revenue)}
                  <span
                    aria-hidden="true"
                    className="ml-auto block h-1.5 rounded-full bg-sky/75"
                    style={{ width: `${(row.revenue / peak) * 100}%` }}
                  />
                </td>
                <td className="p-2">{row.ticketsSold}</td>
                <td className="p-2">{formatPercent(row.occupancyPercent)}</td>
                <td className="p-2">{row.admissions}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="border-t border-seat-line font-bold">
              <th scope="row" className="p-2 text-left">
                Tổng
              </th>
              <td className="p-2">{formatVnd(report.revenue)}</td>
              <td className="p-2">{report.ticketsSold}</td>
              <td className="p-2">{formatPercent(report.occupancyPercent)}</td>
              <td className="p-2">{report.admissions}</td>
            </tr>
          </tfoot>
        </table>
      </div>
    </Panel>
  )
}

/** Revenue per day over the whole range (days without showtimes at 0); skipped past two months, where columns get too thin to read. */
function DayChart({ report }: { report: Report }) {
  const from = Date.parse(report.from)
  const days = Math.round((Date.parse(report.to) - from) / DAY_MS)
  if (days < 2 || days > 62) return null
  const byDay = new Map(report.rows.map((row) => [row.groupId, row.revenue]))
  const data = Array.from({ length: days }, (_, i) => {
    const day = new Date(from + i * DAY_MS)
    const key = dateKey(day)
    return { key, label: columnDayLabel(day), value: byDay.get(key) ?? 0 }
  })
  return (
    <div className="mb-6">
      <ColumnChart data={data} summary={revenueSummary(data)} />
    </div>
  )
}

export default function ReportsPage() {
  const [lookupOpen, setLookupOpen] = useState(false)
  usePageTitle('Báo cáo doanh thu và vận hành')
  const [filters, setFilters] = useState<Filters>(() => {
    const today = dateKey(new Date())
    return { start: today, end: today, groupBy: 'DAY', movieId: '', roomId: '', showtimeId: '' }
  })
  const [query, setQuery] = useState<ReportQuery>(() => toQuery(filters) as ReportQuery)
  const [report, setReport] = useState<Report | null>(null)
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState<'invalid-query' | 'load' | null>(null)
  const [rangeError, setRangeError] = useState('')
  const [catalog, setCatalog] = useState<Catalog>(EMPTY_CATALOG)
  const [catalogError, setCatalogError] = useState(false)
  const [catalogAttempt, setCatalogAttempt] = useState(0)

  // Names for the filters and result rows: the report API returns only ids.
  useEffect(() => {
    const controller = new AbortController()
    Promise.all([
      collectPages((cursor) => listAdminMoviesApi({ cursor, limit: 100 }, controller.signal)),
      collectPages((cursor) => listAdminRoomsApi({ cursor, limit: 100 }, controller.signal)),
      collectPages((cursor) => listAdminShowtimesApi({ cursor, limit: 100 }, controller.signal)),
    ])
      .then(([movies, rooms, showtimes]) => {
        if (controller.signal.aborted) return
        const movieNames = new Map(movies.map((movie) => [movie.id, movie.title]))
        const roomNames = new Map(rooms.map((room) => [room.id, room.name]))
        setCatalog({
          movies: movieNames,
          rooms: roomNames,
          showtimes: showtimes
            .map((showtime) => ({
              id: showtime.id,
              movieId: showtime.movieId,
              roomId: showtime.roomId,
              startsAt: showtime.startsAt,
              label: [
                movieNames.get(showtime.movieId),
                roomNames.get(showtime.roomId),
                formatDate(showtime.startsAt),
                formatTime(showtime.startsAt),
              ]
                .filter(Boolean)
                .join(', '),
            }))
            .sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt)),
        })
      })
      .catch(() => {
        if (!controller.signal.aborted) setCatalogError(true)
      })
    return () => controller.abort()
  }, [catalogAttempt])

  useEffect(() => {
    const controller = new AbortController()
    getReport(query, controller.signal)
      .then((data) => {
        if (!controller.signal.aborted) setReport(data)
      })
      .catch((err) => {
        if (controller.signal.aborted) return
        setError(
          err instanceof ApiHttpError && err.body.code === 'INVALID_QUERY'
            ? 'invalid-query'
            : 'load',
        )
      })
      .finally(() => {
        if (!controller.signal.aborted) setBusy(false)
      })
    return () => controller.abort()
  }, [query])

  const showtimes = showtimeChoices(catalog, filters)

  /** Updates one filter; a showtime that no longer matches the other filters is cleared. */
  function update(change: Partial<Filters>) {
    setFilters((current) => {
      const next = { ...current, ...change }
      if (next.showtimeId && !showtimeChoices(catalog, next).some((showtime) => showtime.id === next.showtimeId)) {
        next.showtimeId = ''
      }
      return next
    })
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const next = toQuery(filters)
    if (!next) {
      // UCS: an invalid range is reported and the previous results stay on screen.
      setRangeError('Chọn khoảng từ 1 đến 366 ngày, ngày kết thúc từ ngày bắt đầu trở đi.')
      return
    }
    setError(null)
    setRangeError('')
    setBusy(true)
    setQuery(next)
  }

  return (
    <section className="min-w-0 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="display-wide text-step-3 font-bold">Báo cáo doanh thu và vận hành</h1>
        <Button id="payment-lookup-open" variant="secondary" onClick={() => setLookupOpen(true)}>Tra cứu giao dịch</Button>
      </div>

      <Panel>
        <form onSubmit={submit} className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          <Field id="report-start" label="Từ ngày">
            <Input name="from" required type="date" value={filters.start} onChange={(e) => update({ start: e.target.value })} />
          </Field>
          <Field id="report-end" label="Đến ngày" error={rangeError}>
            <Input name="to" required type="date" value={filters.end} onChange={(e) => update({ end: e.target.value })} />
          </Field>
          <Field id="report-group" label="Nhóm theo">
            <Select name="groupBy" value={filters.groupBy} onChange={(e) => update({ groupBy: e.target.value as ReportGroupBy })}>
              {(Object.keys(GROUP_LABELS) as ReportGroupBy[]).map((group) => (
                <option key={group} value={group}>
                  {GROUP_LABELS[group]}
                </option>
              ))}
            </Select>
          </Field>
          <Field id="report-movie" label="Phim">
            <Select name="movieId" value={filters.movieId} onChange={(e) => update({ movieId: e.target.value })}>
              <option value="">Tất cả</option>
              {Array.from(catalog.movies, ([id, title]) => (
                <option key={id} value={id}>
                  {title}
                </option>
              ))}
            </Select>
          </Field>
          <Field id="report-room" label="Phòng">
            <Select name="roomId" value={filters.roomId} onChange={(e) => update({ roomId: e.target.value })}>
              <option value="">Tất cả</option>
              {Array.from(catalog.rooms, ([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </Select>
          </Field>
          <Field
            id="report-showtime"
            label="Suất chiếu"
            hint={`${showtimes.length} suất khớp khoảng ngày, phim và phòng đã chọn.`}
          >
            <Select name="showtimeId" value={filters.showtimeId} onChange={(e) => update({ showtimeId: e.target.value })}>
              <option value="">Tất cả</option>
              {showtimes.map((showtime) => (
                <option key={showtime.id} value={showtime.id}>
                  {showtime.label}
                </option>
              ))}
            </Select>
          </Field>
          <div>
            <Button id="report-submit" type="submit" busy={busy} busyLabel="Đang tải…">
              Xem báo cáo
            </Button>
          </div>
        </form>
      </Panel>

      {catalogError && (
        <Notice
          title="Chưa tải được danh sách bộ lọc"
          action={
            <Button
              id="report-retry-filters"
              onClick={() => {
                setCatalogError(false)
                setCatalogAttempt((n) => n + 1)
              }}
            >
              Tải lại danh sách
            </Button>
          }
        />
      )}
      {error && (
        <Notice
          title={error === 'invalid-query' ? 'Bộ lọc chưa hợp lệ' : 'Chưa tải được báo cáo'}
          action={error === 'load' && (
            <Button
              variant="secondary"
              id="report-retry"
              onClick={() => {
                setError(null)
                setBusy(true)
                setQuery({ ...query })
              }}
            >
              Thử lại
            </Button>
          )}
        >
          {error === 'invalid-query' && <p>Điều chỉnh bộ lọc rồi chọn Xem báo cáo.</p>}
          {report && <p>Bảng bên dưới là kết quả lần tải trước.</p>}
        </Notice>
      )}
      {report ? <Results report={report} catalog={catalog} /> : busy && <LoadingSkeleton label="Đang tải báo cáo" />}

      {lookupOpen && <PaymentLookup onClose={() => setLookupOpen(false)} />}
    </section>
  )
}
