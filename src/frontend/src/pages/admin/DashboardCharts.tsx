import { useEffect, useState } from 'react'
import { collectPages } from '../../api/adminPromotions'
import { getReport } from '../../api/adminReports'
import { listAdminRoomsApi } from '../../api/adminRooms'
import { listAdminShowtimesApi } from '../../api/adminShowtimes'
import { Panel } from '../../components/ui'
import { dateKey, formatShortDate, formatTime, formatVnd } from '../../lib/format'
import type { Report } from '../../types/api'

const labels = {
  revenue: 'Doanh thu',
  tickets: 'Vé đã bán',
  rooms: 'Hiệu suất phòng chiếu',
  hours: 'Khung giờ đông khách',
  admissions: 'Tình hình soát vé',
}
type Chart = keyof typeof labels
type Point = { label: string; value: number; detail?: string }
const count = new Intl.NumberFormat('vi-VN')
const compact = new Intl.NumberFormat('vi-VN', { notation: 'compact', maximumFractionDigits: 2 })
const formatPercent = (n: number) => `${n.toLocaleString('vi-VN', { maximumFractionDigits: 2 })}%`

export default function DashboardCharts({ report, days, from, preview }: {
  report: Report
  days: number
  from: Date
  preview: boolean
}) {
  const [chart, setChart] = useState<Chart>(days === 1 ? 'admissions' : 'revenue')
  const byDate = new Map(report.rows.map((row) => [row.groupId, row]))
  const daily = Array.from({ length: days }, (_, i) => {
    const iso = new Date(from.getTime() + i * 86_400_000).toISOString()
    const row = byDate.get(dateKey(iso))
    const label = formatShortDate(iso).slice(0, 5)
    const detail = row ? `${formatVnd(row.revenue)} · ${row.ticketsSold.toLocaleString('vi-VN')} vé đã bán` : 'Không có suất chiếu'
    return { label, detail, value: (chart === 'revenue' ? row?.revenue : row?.ticketsSold) ?? 0 }
  })
  return (
    <Panel compact className="min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="display-wide heading-rule text-base font-bold">Thống kê</h2>
        <select aria-label="Loại biểu đồ" value={chart} onChange={(event) => setChart(event.target.value as Chart)}
          className="h-9 max-w-full rounded-control border border-seat-line bg-house px-3 text-sm">
          {Object.entries(labels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select>
      </div>
      {chart === 'admissions' ? <Admissions report={report} /> :
        chart === 'rooms' || chart === 'hours' ? (
          <Breakdown key={chart} rooms={chart === 'rooms'} report={report} preview={preview} />
        ) : <Plot key={chart} points={daily} chart={chart} />}
    </Panel>
  )
}

function Admissions({ report }: { report: Report }) {
  return (
    <div className="flex flex-wrap items-center justify-center gap-6 py-5 sm:gap-12">
      <div className="grid size-36 place-items-center rounded-full"
        style={{ background: `conic-gradient(var(--color-moss) ${report.admissionPercent}%, var(--color-aisle) 0)` }}>
        <div className="grid size-30 place-content-center rounded-full bg-wall text-center">
          <strong className="text-step-2">{report.ticketsSold ? formatPercent(report.admissionPercent) : '—'}</strong>
          <span className="text-caption text-dust">Đã vào rạp</span>
        </div>
      </div>
      <dl className="space-y-3">
        <div><dt className="text-sm text-dust">Đã vào rạp</dt><dd className="text-step-1 font-bold">{count.format(report.admissions)} vé</dd></div>
        <div><dt className="text-sm text-dust">Vé đã bán</dt><dd className="text-step-1 font-bold">{count.format(report.ticketsSold)} vé</dd></div>
      </dl>
    </div>
  )
}

async function loadBreakdown(report: Report, rooms: boolean, signal: AbortSignal): Promise<Point[]> {
  const { from, to } = report
  const data = await getReport({ from, to, groupBy: rooms ? 'ROOM' : 'SHOWTIME' }, signal)
  if (rooms) {
    const catalog = await collectPages((cursor) => listAdminRoomsApi({ cursor, limit: 100 }, signal))
    const names = new Map(catalog.map((room) => [room.id, room.name]))
    return data.rows.filter((row) => row.capacity > 0).map((row) => ({
      label: names.get(row.groupId) ?? 'Phòng chưa xác định',
      value: row.occupancyPercent,
      detail: `${row.soldSeats} / ${row.capacity} ghế đã bán`,
    })).sort((a, b) => b.value - a.value)
  }

  // Join showtime IDs to local start hours, never to payment timestamps.
  const pending = new Map(data.rows.map((row) => [row.groupId, row.ticketsSold]))
  const hours = new Map<string, number>()
  let cursor: string | null = null
  while (pending.size) {
    const page = await listAdminShowtimesApi({ limit: 100, cursor }, signal)
    for (const show of page.items) {
      const tickets = pending.get(show.id)
      if (tickets === undefined) continue
      const hour = formatTime(show.startsAt).slice(0, 2) + 'h'
      hours.set(hour, (hours.get(hour) ?? 0) + tickets)
      pending.delete(show.id)
    }
    if (!page.nextCursor) break
    cursor = page.nextCursor
  }
  if (pending.size) throw new Error('Missing showtime start times')
  return [...hours].sort(([a], [b]) => a.localeCompare(b)).map(([label, value]) => ({ label, value }))
}

function Breakdown({ rooms, report, preview }: { rooms: boolean; report: Report; preview: boolean }) {
  const [points, setPoints] = useState<Point[] | 'error' | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    const request = import.meta.env.DEV && preview
      ? import('./dashboardDemo').then(({ demoBreakdown }) => demoBreakdown(report, rooms))
      : loadBreakdown(report, rooms, controller.signal)
    request.then(
      (rows) => { if (!controller.signal.aborted) setPoints(rows) },
      () => { if (!controller.signal.aborted) setPoints('error') },
    )
    return () => controller.abort()
  }, [report, rooms, preview])

  if (!points || points === 'error' || !points.length) {
    return <p role="status" className="my-16 text-center text-sm text-dust">
      {!points ? 'Đang tải số liệu…' : points === 'error' ? 'Chưa tải được biểu đồ. Hãy bấm Làm mới.' : 'Chưa có dữ liệu trong kỳ.'}
    </p>
  }
  if (!rooms) return <Plot chart="hours" points={points} />
  return (
    <div className="mt-3 max-h-52 space-y-4 overflow-y-auto pr-3">
      <p className="text-caption text-dust">Tỉ lệ ghế đã bán theo phòng</p>
      {points.map(({ label, value, detail }, i) => (
        <div key={i} className="grid grid-cols-[minmax(5rem,1fr)_2fr_4rem] items-center gap-3 text-sm" title={detail}>
          <span className="truncate" title={label}>{label}</span>
          <span className="h-2 overflow-hidden rounded-full bg-aisle">
            <span className="block h-full rounded-full bg-sky/75" style={{ width: `${value}%` }} />
          </span>
          <span className="text-right tabular-nums">{formatPercent(value)}</span>
        </div>
      ))}
    </div>
  )
}

function Plot({ points, chart }: { points: Point[]; chart: 'tickets' | 'revenue' | 'hours' }) {
  const [active, setActive] = useState<number | null>(null)
  const selected = active === null ? undefined : points[active]
  const money = chart === 'revenue'
  const line = chart === 'tickets'
  const name = money ? 'Doanh thu theo ngày' : line ? 'Vé bán theo ngày' : 'Vé bán theo giờ bắt đầu suất chiếu'
  const peak = Math.max(...points.map((point) => point.value))
  if (!peak) return (
    <p className="py-16 text-center text-sm text-dust">
      {money ? 'Chưa phát sinh doanh thu trong khoảng thời gian này.' : 'Chưa có vé bán trong khoảng thời gian này.'}
    </p>
  )
  const unit = 10 ** Math.max(0, Math.floor(Math.log10(peak / 4)))
  const step = Math.ceil(peak / (4 * unit)) * unit
  const height = (value: number) => 100 * value / (4 * step)
  const stride = Math.ceil(points.length / 8)
  const description = (point: Point) => point.detail ?? `${point.value.toLocaleString('vi-VN')} vé đã bán`

  return (
    <>
      <div className="mt-2 min-h-9 text-caption text-dust sm:min-h-7">
        {selected ? <span role="tooltip">{selected.label} · <strong className="text-sky">{description(selected)}</strong></span> : name}
      </div>
      <div className="mt-1 flex gap-2 text-caption tabular-nums text-dust">
        <div aria-hidden="true" className="flex h-36 flex-col justify-between text-right">
          {[4, 3, 2, 1, 0].map((n) => (
            <span key={n} className="leading-[0]">{compact.format(n * step)}{money && ' ₫'}</span>
          ))}
        </div>
        <div className="min-w-0 flex-1 overflow-x-auto">
          <div role="group" aria-label={name} onMouseLeave={() => setActive(null)}
            className="relative flex h-44" style={{ minWidth: points.length * (stride === 1 ? 36 : 21) }}>
            <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-0 flex h-36 flex-col justify-between">
              {[4, 3, 2, 1, 0].map((n) => <span key={n} className="border-t border-aisle" />)}
            </div>
            {line && (
              <svg aria-hidden="true" className="pointer-events-none absolute h-36 w-full text-sky"
                viewBox="0 0 100 100" preserveAspectRatio="none">
                <polyline fill="none" stroke="currentColor" strokeWidth="2" vectorEffect="non-scaling-stroke"
                  points={points.map((p, i) => `${(i + 0.5) * 100 / points.length},${100 - height(p.value)}`).join(' ')} />
              </svg>
            )}
            {points.map((point, i) => {
              const last = i === points.length - 1
              const tick = last || (i % stride === 0 && points.length - 1 - i >= Math.min(2, stride))
              return (
                <button key={point.label} type="button" aria-label={`${point.label} · ${description(point)}`}
                  onMouseEnter={() => setActive(i)} onFocus={() => setActive(i)} onClick={() => setActive(i)}
                  onBlur={() => setActive(null)} onKeyDown={(event) => { if (event.key === 'Escape') setActive(null) }}
                  className="relative min-w-0 flex-1 cursor-pointer focus-visible:-outline-offset-2">
                  <span className={`relative flex h-36 items-end justify-center ${active === i ? 'bg-sky/10' : ''}`}>
                    {line ? (
                      <span className="absolute size-2 translate-y-1/2 rounded-full bg-sky"
                        style={{ bottom: `${height(point.value)}%` }} />
                    ) : point.value > 0 && (
                      <span className="w-3/5 max-w-10 rounded-t-sm bg-sky/75" style={{ height: `${height(point.value)}%` }} />
                    )}
                  </span>
                  <span aria-hidden="true" className="relative block h-8 pt-2 text-xs">
                    {tick && <span className={stride > 1 && i === 0 ? 'absolute left-0' :
                      stride > 1 && last ? 'absolute right-0' : 'absolute left-1/2 -translate-x-1/2'}>{point.label}</span>}
                  </span>
                </button>
              )
            })}
          </div>
        </div>
      </div>
    </>
  )
}
