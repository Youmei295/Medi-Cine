import { useLocation } from 'react-router'
import { useEffect, useState } from 'react'
import { getReport, type ReportQuery } from '../../api/adminReports'
import { listAdminMoviesApi } from '../../api/adminMovies'
import { listAdminRoomsApi } from '../../api/adminRooms'
import { listAdminShowtimesApi } from '../../api/adminShowtimes'
import { collectPages } from '../../api/adminPromotions'
import { ApiHttpError } from '../../api/client'
import { Button, Field, Input, LoadingSkeleton, Notice, FormDialog, Select } from '../../components/ui'
import { dateKey, formatDate, formatTime, formatShortDate, formatReleaseDate } from '../../lib/format'
import { usePageTitle } from '../../lib/pageTitle'
import type { Id, Report, ReportGroupBy } from '../../types/api'
import ReportResults from './ReportResults'
import { exportCsv, sortRows, type Sort } from './reportData'
import { CatalogueIcon } from './CatalogueControls'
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
      return formatReleaseDate(groupId)
    case 'MOVIE':
      return catalog.movies.get(groupId) ?? 'Phim chưa xác định'
    case 'ROOM':
      return catalog.rooms.get(groupId) ?? 'Phòng chưa xác định'
    case 'SHOWTIME':
      return catalog.showtimes.find((showtime) => showtime.id === groupId)?.label ?? 'Suất chiếu chưa xác định'
  }
}

const periods = [{ days: 1, label: 'Hôm nay' }, { days: 7, label: '7 ngày' }, { days: 30, label: '30 ngày' }]
const clearScope = { movieId: '', roomId: '', showtimeId: '' }

function dates(days: number) {
  const now = new Date()
  return { start: dateKey(new Date(now.getTime() - (days - 1) * DAY_MS)), end: dateKey(now) }
}

function DateField({ id, label, name, value, onChange, error }: {
  id: string; label: string; name: string; value: string; onChange: (value: string) => void; error?: string
}) {
  return <div className="group relative">
    <Field id={id} label={label} error={error} required>
      <Input type="date" name={name} value={value} onChange={(e) => onChange(e.target.value)} className="[color-scheme:dark]" />
    </Field>
    <span className="pointer-events-none absolute inset-x-2 top-[calc(1lh+0.5rem)] mr-8 flex h-10 items-center bg-house pl-1.5 group-focus-within:hidden">
      {value ? formatReleaseDate(value) : 'dd/mm/yyyy'}
    </span>
  </div>
}

export default function ReportsPage() {
  const [lookupOpen, setLookupOpen] = useState(false)
  usePageTitle('Báo cáo doanh thu và vận hành')
  const days = useLocation().state?.days
  const [period, setPeriod] = useState<number>(days === 7 || days === 30 ? days : 1)
  const [dialog, setDialog] = useState<'dates' | 'scope' | null>(null)
  const [sort, setSort] = useState<Sort>({ key: 'label', ascending: true })
  const [filters, setFilters] = useState<Filters>(() => {
    return { ...dates(period), groupBy: 'DAY', movieId: '', roomId: '', showtimeId: '' }
  })
  const [draft, setDraft] = useState(filters)
  const [query, setQuery] = useState<ReportQuery>(() => toQuery(filters) as ReportQuery)
  const [report, setReport] = useState<Report | null>(null)
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState<'invalid-query' | 'load' | null>(null)
  const [rangeError, setRangeError] = useState('')
  const [catalog, setCatalog] = useState<Catalog>(EMPTY_CATALOG)
  const [catalogReady, setCatalogReady] = useState(false)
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
        setCatalogReady(true)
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

  const showtimes = showtimeChoices(catalog, draft)
  const rows = report ? sortRows(report.rows.map((row) => ({
    ...row, label: rowLabel(report, row.groupId, catalog),
  })), sort, report.groupBy === 'DAY') : []
  const chips = [
    { key: 'movieId', label: catalog.movies.get(filters.movieId) },
    { key: 'roomId', label: catalog.rooms.get(filters.roomId) },
    { key: 'showtimeId', label: catalog.showtimes.find((show) => show.id === filters.showtimeId)?.label },
  ].filter((chip) => chip.label)

  function withMatchingShowtime(next: Filters) {
    if (next.showtimeId && !showtimeChoices(catalog, next).some((show) => show.id === next.showtimeId)) {
      return { ...next, showtimeId: '' }
    }
    return next
  }

  function update(change: Partial<Filters>) {
    setDraft(withMatchingShowtime({ ...draft, ...change }))
  }

  function apply(change: Partial<Filters>, days = period) {
    const next = withMatchingShowtime({ ...filters, ...change })
    const request = toQuery(next)
    if (!request) {
      setRangeError('Chọn khoảng từ 1 đến 366 ngày, ngày kết thúc từ ngày bắt đầu trở đi.')
      return
    }
    if (next.groupBy !== filters.groupBy) {
      setSort(next.groupBy === 'DAY' ? { key: 'label', ascending: true } : { key: 'revenue', ascending: false })
    }
    setFilters(next)
    setPeriod(days)
    setDialog(null)
    setError(null)
    setRangeError('')
    setBusy(true)
    setQuery(request)
  }

  function openDialog(mode: 'scope' | 'dates') {
    setDraft(filters)
    setRangeError('')
    setDialog(mode)
  }

  const first = report && formatShortDate(report.from)
  const last = report && formatShortDate(new Date(Date.parse(report.to) - 1).toISOString())
  const group = report && GROUP_LABELS[report.groupBy]
  const periodStyle = 'min-h-9 flex-1 whitespace-nowrap rounded-control px-2 text-sm font-semibold text-dust hover:text-screen aria-pressed:bg-lamp aria-pressed:text-house sm:px-4'

  return (
    <section className="min-w-0 space-y-5">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="display-wide text-step-2 font-bold">Báo cáo</h1>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" id="payment-lookup-open" variant="secondary" onClick={() => setLookupOpen(true)}>Tra cứu giao dịch</Button>
          <Button size="sm" disabled={!report || busy || !!error || !rows.length || (!catalogReady && report.groupBy !== 'DAY')}
            onClick={() => report && group && exportCsv(report, rows, group)}>
            <svg width="17" height="17" viewBox="0 0 24 24" stroke="currentColor" fill="none" strokeWidth="2" aria-hidden="true">
              <path d="M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5" />
            </svg>Xuất CSV
          </Button>
        </div>
      </header>
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div role="group" aria-label="Khoảng thời gian" className="flex rounded-control border border-seat-line p-1 max-sm:w-full">
            {periods.map(({ days, label }) => <button key={days} className={periodStyle} aria-pressed={period === days}
              onClick={() => apply(dates(days), days)}>{label}</button>)}
            <button className={periodStyle} aria-pressed={!period} onClick={() => openDialog('dates')}>Tùy chỉnh</button>
          </div>
          <div className="flex items-center gap-2">
            <Button size="sm" variant="secondary" disabled={!catalogReady} onClick={() => openDialog('scope')}>
              <svg width="17" height="17" viewBox="0 0 24 24" stroke="currentColor" fill="none" strokeWidth="2" aria-hidden="true">
                <path d="M3 7h4m4 0h10M3 17h10m4 0h4" /><circle cx="9" cy="7" r="2" /><circle cx="15" cy="17" r="2" />
              </svg>Bộ lọc nâng cao{chips.length > 0 && ` (${chips.length})`}
            </Button>
            <Button size="sm" variant="secondary" aria-label="Làm mới" title="Làm mới" disabled={busy}
              onClick={() => apply(period ? dates(period) : {})}><CatalogueIcon name="refresh" /></Button>
          </div>
        </div>
        {!!chips.length && <div className="flex flex-wrap gap-2">
          {chips.map(({ key, label }) => <button key={key} className="rounded-control bg-aisle px-3 py-2 text-left text-sm wrap-anywhere hover:text-lamp"
            aria-label={'Bỏ lọc ' + label} onClick={() => apply({ [key]: '' })}>{label} ×</button>)}
        </div>}
        <div id="report-group" role="group" aria-label="Nhóm theo" className="flex flex-wrap gap-x-5 border-b border-aisle max-sm:justify-between max-sm:gap-x-1">
          {(Object.keys(GROUP_LABELS) as ReportGroupBy[]).map((key) => <button key={key} name="groupBy" value={key}
            className="border-b-2 border-transparent py-2.5 text-sm font-semibold text-dust hover:text-screen aria-pressed:border-lamp aria-pressed:text-lamp"
            aria-pressed={filters.groupBy === key} onClick={() => apply({ groupBy: key })}>
            <span className="max-sm:sr-only">Theo </span><span className="sm:lowercase">{GROUP_LABELS[key]}</span>
          </button>)}
        </div>
      </div>

      {dialog === 'dates' && <FormDialog title="Khoảng thời gian" readOnly submitId="report-submit" submitLabel="Xem báo cáo"
        onClose={() => setDialog(null)} onSubmit={(e) => { e.preventDefault(); apply({ start: draft.start, end: draft.end }, 0) }}>
        <div className="grid gap-4 sm:grid-cols-2">
          <DateField id="report-start" label="Từ ngày" name="from" value={draft.start} onChange={(start) => update({ start })} />
          <DateField id="report-end" label="Đến ngày" name="to" value={draft.end} error={rangeError} onChange={(end) => update({ end })} />
        </div>
        <p className="text-sm text-dust">Tối đa 366 ngày, tính theo giờ Việt Nam.</p>
      </FormDialog>}
      {dialog === 'scope' && <FormDialog title="Bộ lọc nâng cao" readOnly submitLabel="Áp dụng"
        onClose={() => setDialog(null)} onSubmit={(e) => { e.preventDefault(); apply(draft) }}>
          <Field id="report-movie" label="Phim">
            <Select name="movieId" value={draft.movieId} onChange={(e) => update({ movieId: e.target.value })}>
              <option value="">Tất cả</option>
              {Array.from(catalog.movies, ([id, title]) => (
                <option key={id} value={id}>
                  {title}
                </option>
              ))}
            </Select>
          </Field>
          <Field id="report-room" label="Phòng">
            <Select name="roomId" value={draft.roomId} onChange={(e) => update({ roomId: e.target.value })}>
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
            <Select name="showtimeId" value={draft.showtimeId} onChange={(e) => update({ showtimeId: e.target.value })}>
              <option value="">Tất cả</option>
              {showtimes.map((showtime) => (
                <option key={showtime.id} value={showtime.id}>
                  {showtime.label}
                </option>
              ))}
            </Select>
          </Field>
        <Button variant="ghost" onClick={() => update(clearScope)}>Đặt lại bộ lọc</Button>
      </FormDialog>}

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
          {error === 'invalid-query' && <p>Điều chỉnh khoảng ngày hoặc bộ lọc rồi thử lại.</p>}
          {report && <p>Bảng bên dưới là kết quả lần tải trước.</p>}
        </Notice>
      )}
      {busy ? <LoadingSkeleton label="Đang tải báo cáo" /> : report && group && <>
        <p className="text-sm text-dust">
          {first === last ? first : `${first} – ${last}`} (giờ Việt Nam). <span className="inline-block">Cập nhật lúc {formatTime(report.asOf)}.</span>
        </p>
        <ReportResults report={report} rows={rows} group={group} sort={sort} onSort={setSort} />
      </>}

      {lookupOpen && <PaymentLookup onClose={() => setLookupOpen(false)} />}
    </section>
  )
}
