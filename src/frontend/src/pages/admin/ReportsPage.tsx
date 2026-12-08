import { useEffect, useState, type FormEvent } from 'react'
import { getReport, type ReportQuery } from '../../api/adminReports'
import { listAdminMoviesApi } from '../../api/adminMovies'
import { listAdminRoomsApi } from '../../api/adminRooms'
import { listAdminShowtimesApi } from '../../api/adminShowtimes'
import { collectPages } from '../../api/adminPromotions'
import { ApiHttpError } from '../../api/client'
import { Button, Field, Input, LoadingSkeleton, Notice, Panel, Select } from '../../components/ui'
import { dateKey, formatDate, formatTime, formatVnd } from '../../lib/format'
import { usePageTitle } from '../../lib/pageTitle'
import type { Report, ReportGroupBy } from '../../types/api'
import PaymentLookup from './PaymentLookup'

const day = 86400000
const groups = { DAY: 'Ngày', MOVIE: 'Phim', ROOM: 'Phòng', SHOWTIME: 'Suất chiếu' }
const percent = (n: number) => n.toLocaleString('vi-VN', { maximumFractionDigits: 2 }) + '%'
type Names = Map<string, string>
type Catalog = { MOVIE: Names; ROOM: Names; SHOWTIME: Names }

function Results({ report, catalog }: { report: Report; catalog: Catalog }) {
  const peak = report.rows.reduce((max, row) => Math.max(max, row.revenue), 1)
  const rows = report.rows.map((row) => ({
    ...row, label: report.groupBy === 'DAY' ? formatDate(row.groupId + 'T00:00:00+07:00') :
      catalog[report.groupBy].get(row.groupId) ?? groups[report.groupBy] + ' chưa xác định',
  }))
  // Days read in calendar order; movies, rooms and showtimes rank by revenue so the top earners lead.
  rows.sort((a, b) => report.groupBy === 'DAY'
    ? a.groupId.localeCompare(b.groupId)
    : b.revenue - a.revenue || a.label.localeCompare(b.label, 'vi'))
  return <Panel compact>
    <h2 className="display-wide text-step-2 font-bold">Kết quả theo {groups[report.groupBy].toLowerCase()}</h2>
    <p className="my-3 text-dust">{formatDate(report.from)} đến {formatDate(new Date(Date.parse(report.to) - 1).toISOString())}. Số liệu lúc {formatTime(report.asOf)}.</p>
    {!rows.length && <p role="status" className="mb-3">Không có dữ liệu trong phạm vi đã chọn.</p>}
    <div className="overflow-auto" tabIndex={0} role="region" aria-label="Bảng báo cáo">
      <table className="w-full min-w-[36rem] text-right tabular-nums">
        <caption className="sr-only">Doanh thu, vé, tỉ lệ lấp đầy và lượt vào rạp. Độ dài thanh thể hiện doanh thu so với nhóm cao nhất.</caption>
        <thead><tr>{[groups[report.groupBy], 'Doanh thu', 'Vé bán', 'Lấp đầy', 'Lượt vào rạp'].map((h) =>
          <th key={h} scope="col" className="p-2 first:text-left">{h}</th>)}</tr></thead>
        <tbody>{rows.map((r) => <tr key={r.groupId} className="border-t border-aisle">
          <th scope="row" className="p-2 text-left font-medium">{r.label}</th>
          <td className="p-2">{formatVnd(r.revenue)}<span aria-hidden="true" className="ml-auto block h-1 rounded-full bg-dust" style={{ width: (r.revenue / peak * 100) + '%' }} /></td>
          <td className="p-2">{r.ticketsSold}</td><td className="p-2">{percent(r.occupancyPercent)}</td><td className="p-2">{r.admissions}</td>
        </tr>)}</tbody>
        <tfoot><tr className="border-t border-seat-line font-bold"><th scope="row" className="p-2 text-left">Tổng</th>
          <td className="p-2">{formatVnd(report.revenue)}</td><td className="p-2">{report.ticketsSold}</td><td className="p-2">{percent(report.occupancyPercent)}</td><td className="p-2">{report.admissions}</td>
        </tr></tfoot>
      </table>
    </div>
  </Panel>
}

export default function ReportsPage() {
  usePageTitle('Báo cáo doanh thu và vận hành')
  const [today] = useState(() => dateKey(new Date()))
  const [start, setStart] = useState(today)
  const [end, setEnd] = useState(today)
  const [query, setQuery] = useState<ReportQuery>(() => {
    const from = today + 'T00:00:00+07:00'
    return { from, to: new Date(Date.parse(from) + day).toISOString(), groupBy: 'DAY' }
  })
  const [report, setReport] = useState<Report | null>(null)
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const [invalid, setInvalid] = useState('')
  const [catalog, setCatalog] = useState<Catalog>({ MOVIE: new Map(), ROOM: new Map(), SHOWTIME: new Map() })
  const [catalogError, setCatalogError] = useState(false)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const c = new AbortController()
    Promise.all([
      collectPages((cursor) => listAdminMoviesApi({ cursor, limit: 100 }, c.signal)),
      collectPages((cursor) => listAdminRoomsApi({ cursor, limit: 100 }, c.signal)),
      collectPages((cursor) => listAdminShowtimesApi({ cursor, limit: 100 }, c.signal)),
    ]).then(([movies, rooms, shows]) => {
      if (c.signal.aborted) return
      const MOVIE = new Map(movies.map((m) => [m.id, m.title]))
      const ROOM = new Map(rooms.map((r) => [r.id, r.name]))
      setCatalog({ MOVIE, ROOM, SHOWTIME: new Map(shows.map((s) => [s.id,
        [MOVIE.get(s.movieId), ROOM.get(s.roomId), formatDate(s.startsAt), formatTime(s.startsAt)].filter(Boolean).join(', ')])) })
    }).catch(() => { if (!c.signal.aborted) setCatalogError(true) })
    return () => c.abort()
  }, [attempt])

  useEffect(() => {
    const c = new AbortController()
    getReport(query, c.signal).then((data) => {
      if (!c.signal.aborted) setReport(data)
    }).catch((err) => {
      if (!c.signal.aborted) setError(err instanceof ApiHttpError && err.body.code === 'INVALID_QUERY'
        ? 'Bộ lọc chưa hợp lệ. Vui lòng điều chỉnh rồi xem lại.' : 'Chưa tải được báo cáo. Vui lòng thử lại.')
    }).finally(() => { if (!c.signal.aborted) setBusy(false) })
    return () => c.abort()
  }, [query])

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const from = start + 'T00:00:00+07:00'
    const to = Date.parse(end + 'T00:00:00+07:00') + day
    const duration = to - Date.parse(from)
    if (!Number.isFinite(duration) || duration <= 0 || duration > 366 * day) {
      setInvalid('Chọn khoảng từ 1 đến 366 ngày, ngày kết thúc từ ngày bắt đầu trở đi.')
      return
    }
    const data = new FormData(e.currentTarget)
    setError('')
    setInvalid('')
    setBusy(true)
    setQuery({ from, to: new Date(to).toISOString(), groupBy: data.get('group') as ReportGroupBy,
      movieId: String(data.get('MOVIE') || '') || undefined, roomId: String(data.get('ROOM') || '') || undefined,
      showtimeId: String(data.get('SHOWTIME') || '') || undefined })
  }
  return <section className="min-w-0 space-y-5">
    <h1 className="display-wide text-step-3 font-bold">Báo cáo doanh thu và vận hành</h1>
    <Panel><form onSubmit={submit} className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
      <Field id="report-start" label="Từ ngày"><Input required type="date" value={start} onChange={(e) => setStart(e.target.value)} /></Field>
      <Field id="report-end" label="Đến ngày" error={invalid}><Input required type="date" value={end} onChange={(e) => setEnd(e.target.value)} /></Field>
      <Field id="report-group" label="Nhóm theo"><Select name="group">{Object.entries(groups).map(([id, name]) => <option key={id} value={id}>{name}</option>)}</Select></Field>
      {(Object.keys(catalog) as (keyof Catalog)[]).map((k) => <Field key={k} id={'report-' + k} label={groups[k]}>
        <Select name={k}><option value="">Tất cả</option>{Array.from(catalog[k], ([id, label]) => <option key={id} value={id}>{label}</option>)}</Select></Field>)}
      <div><Button type="submit" busy={busy} busyLabel="Đang tải…">Xem báo cáo</Button></div>
    </form></Panel>
    {catalogError && <Notice title="Chưa tải được danh sách bộ lọc" action={<Button onClick={() => { setCatalogError(false); setAttempt((n) => n + 1) }}>Tải lại danh sách</Button>} />}
    {error && <Notice title={error}>{report && 'Bảng bên dưới là kết quả lần tải trước.'}</Notice>}
    {report ? <Results report={report} catalog={catalog} /> : busy && <LoadingSkeleton label="Đang tải báo cáo" />}
    <PaymentLookup />
  </section>
}
