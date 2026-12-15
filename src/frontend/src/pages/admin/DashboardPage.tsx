import { useEffect, useState } from 'react'
import { getDashboard } from '../../api/adminReports'
import { ApiHttpError } from '../../api/client'
import { ColumnChart } from '../../components/admin/ColumnChart'
import { columnDayLabel, revenueSummary } from '../../components/admin/columnChartData'
import { Link } from 'react-router'
import { Button, ErrorState, Icon, Notice, Panel, type IconName } from '../../components/ui'
import { dateKey, formatTime, formatVnd } from '../../lib/format'
import { usePageTitle } from '../../lib/pageTitle'
import type { Report } from '../../types/api'

// UC13 overview (UCS §13.2): revenue, tickets sold, active showtimes and occupancy
// for a showtime cohort. The backend computes every figure (D4); this page only formats.

type PeriodId = 'today' | '7d' | '30d'

const PERIODS: { id: PeriodId; label: string; days: number }[] = [
  { id: 'today', label: 'Hôm nay', days: 1 },
  { id: '7d', label: '7 ngày', days: 7 },
  { id: '30d', label: '30 ngày', days: 30 },
]

const DAY_MS = 86_400_000

const SHORTCUTS: { to: string; label: string; hint: string; icon: IconName }[] = [
  { to: '/admin/reports', label: 'Xem báo cáo chi tiết', hint: 'Theo ngày, phim, phòng hoặc suất chiếu.', icon: 'report' },
  { to: '/admin/showtimes', label: 'Quản lý lịch chiếu', hint: 'Xếp suất theo phòng và ngày, huỷ suất.', icon: 'calendar' },
  { to: '/admin/pricing', label: 'Quản lý giá vé', hint: 'Giá theo loại ghế, ngày thường và cuối tuần.', icon: 'price' },
  { to: '/admin/promotions', label: 'Quản lý khuyến mãi', hint: 'Mã giảm giá, mức giảm và thời hạn.', icon: 'promotion' },
]

/** Vietnam-day range ending at the end of today: [start of day N-1 ago, start of tomorrow). */
function periodRange(days: number, now = new Date()) {
  const todayStart = new Date(`${dateKey(now)}T00:00:00+07:00`).getTime()
  return {
    from: new Date(todayStart - (days - 1) * DAY_MS),
    to: new Date(todayStart + DAY_MS),
  }
}

const shortDay = new Intl.DateTimeFormat('vi-VN', {
  weekday: 'short',
  day: '2-digit',
  month: '2-digit',
  timeZone: 'Asia/Ho_Chi_Minh',
})
const fullDay = new Intl.DateTimeFormat('vi-VN', {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  timeZone: 'Asia/Ho_Chi_Minh',
})
const count = new Intl.NumberFormat('vi-VN')
const percent = new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 2 })

const formatPercent = (value: number) => `${percent.format(value)}%`

type State =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; report: Report; refreshing: boolean; refreshError: string }

function errorMessage(error: unknown) {
  if (error instanceof ApiHttpError && error.body.code === 'INVALID_QUERY') {
    return 'Khoảng thời gian không hợp lệ. Hãy chọn lại khoảng khác.'
  }
  return 'Kiểm tra kết nối tới máy chủ rồi thử lại.'
}

export default function DashboardPage() {
  usePageTitle('Tổng quan vận hành')
  const [period, setPeriod] = useState<PeriodId>('today')
  // A fresh range object starts a load; "today" is recomputed each time so a page
  // left open past midnight moves on.
  const [range, setRange] = useState(() => periodRange(1))
  const [state, setState] = useState<State>({ status: 'loading' })
  const days = PERIODS.find((p) => p.id === period)?.days ?? 1

  function load(nextDays: number) {
    setState((current) =>
      current.status === 'ready' ? { ...current, refreshing: true, refreshError: '' } : { status: 'loading' },
    )
    setRange(periodRange(nextDays))
  }

  function choosePeriod(next: (typeof PERIODS)[number]) {
    setPeriod(next.id)
    load(next.days)
  }

  useEffect(() => {
    const controller = new AbortController()
    getDashboard(
      { from: range.from.toISOString(), to: range.to.toISOString(), groupBy: 'DAY' },
      controller.signal,
    ).then(
      (report) => {
        if (!controller.signal.aborted) setState({ status: 'ready', report, refreshing: false, refreshError: '' })
      },
      (error) => {
        if (controller.signal.aborted) return
        setState((current) =>
          current.status === 'ready'
            ? { ...current, refreshing: false, refreshError: errorMessage(error) }
            : { status: 'error', message: errorMessage(error) },
        )
      },
    )
    return () => controller.abort()
  }, [range])

  const displayedRange = state.status === 'ready' ? { from: new Date(state.report.from), to: new Date(state.report.to) } : range
  const displayedDays = Math.round((displayedRange.to.getTime() - displayedRange.from.getTime()) / DAY_MS)
  const rangeLabel =
    displayedDays === 1
      ? `ngày ${fullDay.format(displayedRange.from)}`
      : `${fullDay.format(displayedRange.from)} đến ${fullDay.format(new Date(displayedRange.to.getTime() - DAY_MS))}`

  return (
    <section className="min-w-0 space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="display-wide text-step-3 font-bold">Tổng quan vận hành</h1>
          <p className="mt-1 text-dust">Số liệu của các suất chiếu bắt đầu trong {rangeLabel} (giờ Việt Nam).</p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <div role="group" aria-label="Khoảng thời gian" className="flex gap-1 rounded-control border border-seat-line p-1">
            {PERIODS.map((p) => (
              <button
                key={p.id}
                id={`dashboard-period-${p.id}`}
                type="button"
                aria-pressed={period === p.id}
                onClick={() => choosePeriod(p)}
                className={`rounded-control px-3.5 py-2 text-caption font-semibold ${
                  period === p.id ? 'bg-lamp text-house' : 'text-dust hover:text-screen'
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>
          <Button
            variant="secondary"
            size="sm"
            busy={state.status === 'ready' && state.refreshing}
            busyLabel="Đang cập nhật…"
            disabled={state.status === 'loading'}
            id="dashboard-refresh"
            onClick={() => load(days)}
          >
            Cập nhật số liệu
          </Button>
        </div>
      </header>

      {state.status === 'error' ? (
        <ErrorState
          title="Chưa tải được số liệu tổng quan"
          description={state.message}
          onRetry={() => load(days)}
        />
      ) : state.status === 'loading' ? (
        <DashboardSkeleton />
      ) : (
        <DashboardBody report={state.report} days={displayedDays} from={displayedRange.from} refreshing={state.refreshing}
          refreshError={state.refreshError} />
      )}

      <nav aria-labelledby="dashboard-shortcuts-h">
        <h2 id="dashboard-shortcuts-h" className="display-wide text-step-1 font-bold">Lối tắt quản trị</h2>
        <ul className="mt-3 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {SHORTCUTS.map((s) => (
            <li key={s.to}>
              <Link
                to={s.to}
                className="group flex h-full items-start gap-3 rounded-panel border border-aisle bg-wall p-4 inset-shadow-edge transition-colors duration-150 hover:border-seat-line hover:bg-raised"
              >
                <span className="grid size-9 shrink-0 place-items-center rounded-control bg-raised text-screen group-hover:bg-wall">
                  <Icon name={s.icon} className="size-[1.125rem]" />
                </span>
                <span className="min-w-0">
                  <span className="block font-semibold">{s.label}</span>
                  <span className="mt-0.5 block text-caption text-dust">{s.hint}</span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      </nav>
    </section>
  )
}

function DashboardBody({ report, days, from, refreshing, refreshError }: {
  report: Report
  days: number
  from: Date
  refreshing: boolean
  refreshError: string
}) {
  const empty = report.rows.length === 0

  return (
    <div aria-busy={refreshing} className={`space-y-6 ${refreshing ? 'opacity-70' : ''}`}>
      {refreshError && (
        <Notice tone="error" title="Chưa cập nhật được số liệu">
          {refreshError} Số liệu bên dưới là lần tải trước, lúc {formatTime(report.asOf)}.
        </Notice>
      )}
      {empty && (
        <Notice tone="info" title="Chưa có suất chiếu hay vé bán trong khoảng này">
          Các chỉ số đang là 0. Chọn khoảng thời gian khác hoặc kiểm tra lịch chiếu.
        </Notice>
      )}

      <dl className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Kpi icon="money" label="Doanh thu đặt vé" value={formatVnd(report.revenue)}
          note={`Đã thu ${formatVnd(report.collectedAmount)}`} />
        <Kpi icon="ticket" label="Vé đã bán" value={count.format(report.ticketsSold)}
          note={`Đã vào rạp ${count.format(report.admissions)} vé (${formatPercent(report.admissionPercent)})`} />
        <Kpi icon="calendar" label="Suất đang hoạt động" value={count.format(report.activeShowtimes)}
          note="Suất ở trạng thái mở bán" />
        <Kpi icon="seat" label="Tỉ lệ lấp đầy" value={formatPercent(report.occupancyPercent)}
          note={`${count.format(report.soldSeats)} / ${count.format(report.capacity)} ghế đã bán`} />
      </dl>

      {days > 1 && <RevenueChart report={report} days={days} from={from} />}

      <div className={days > 1 ? 'grid gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]' : ''}>
        <Panel compact>
          <h2 className="display-wide text-step-1 font-bold">Dòng tiền</h2>
          {/* One day: no table beside it, so the four amounts sit in a row instead of a column. */}
          <dl className={days > 1 ? 'mt-4 divide-y divide-aisle' : 'mt-4 grid gap-x-6 gap-y-4 sm:grid-cols-2 xl:grid-cols-4'}>
            <MoneyRow stacked={days === 1} label="Đã thu" value={report.collectedAmount} />
            <MoneyRow stacked={days === 1} label="Đang chờ thu" value={report.pendingAmount} />
            <MoneyRow stacked={days === 1} label="Đã hoàn tiền" value={report.refundedAmount} />
            <MoneyRow stacked={days === 1} label="Chờ hoàn tiền" value={report.pendingRefundAmount}
              hint="Nằm trong số đã thu cho tới khi hoàn xong, không cộng thêm." />
          </dl>
        </Panel>
        {days > 1 && <DailyTable report={report} days={days} from={from} />}
      </div>

      <p className="text-caption text-dust">Số liệu lúc {formatTime(report.asOf)}, {fullDay.format(new Date(report.asOf))}.</p>
    </div>
  )
}

function Kpi({ icon, label, value, note }: { icon: IconName; label: string; value: string; note: string }) {
  return (
    <Panel compact>
      <dt className="flex items-center gap-3 text-dust">
        <span className="grid size-9 place-items-center rounded-control bg-raised text-screen">
          <Icon name={icon} className="size-[1.125rem]" />
        </span>
        {label}
      </dt>
      <dd className="mt-2 text-step-3 font-bold tabular-nums">{value}</dd>
      <dd className="mt-1 text-pretty text-caption text-dust tabular-nums">{note}</dd>
    </Panel>
  )
}

function MoneyRow({ label, value, hint, stacked }: { label: string; value: number; hint?: string; stacked: boolean }) {
  if (stacked) {
    // Label, amount, then the hint, so the amounts line up across the row.
    return (
      <div>
        <dt>{label}</dt>
        <dd className="mt-1 text-step-1 font-semibold tabular-nums">{formatVnd(value)}</dd>
        {hint && <dd className="mt-1 text-caption text-dust">{hint}</dd>}
      </div>
    )
  }
  return (
    <div className="flex items-start justify-between gap-4 py-3">
      <dt className="min-w-0">
        {label}
        {hint && <span className="block text-caption text-dust">{hint}</span>}
      </dt>
      <dd className="shrink-0 font-semibold tabular-nums">{formatVnd(value)}</dd>
    </div>
  )
}

function RevenueChart({ report, days, from }: { report: Report; days: number; from: Date }) {
  // Oldest day on the left, so the columns read like a timeline; empty days stay at 0.
  const byDay = new Map(report.rows.map((row) => [row.groupId, row.revenue]))
  const data = Array.from({ length: days }, (_, i) => {
    const day = new Date(from.getTime() + i * DAY_MS)
    const key = dateKey(day)
    return { key, label: columnDayLabel(day), value: byDay.get(key) ?? 0 }
  })
  return (
    <Panel compact>
      <h2 className="display-wide text-step-1 font-bold">Doanh thu theo ngày</h2>
      <div className="mt-4">
        <ColumnChart data={data} summary={revenueSummary(data)} />
      </div>
    </Panel>
  )
}

function DailyTable({ report, days, from }: { report: Report; days: number; from: Date }) {
  // The API only returns days that have showtimes; show every day of the range, newest first.
  const byDay = new Map(report.rows.map((row) => [row.groupId, row]))
  const rows = Array.from({ length: days }, (_, i) => {
    const day = new Date(from.getTime() + (days - 1 - i) * DAY_MS)
    return { day, row: byDay.get(dateKey(day)) }
  })
  const maxRevenue = Math.max(1, ...report.rows.map((row) => row.revenue))

  return (
    <Panel compact className="min-w-0">
      <h2 className="display-wide text-step-1 font-bold">Theo ngày chiếu</h2>
      <div role="region" aria-label="Bảng số liệu theo ngày" tabIndex={0} className="mt-4 max-h-96 overflow-auto">
        <table className="w-full min-w-[32rem] border-collapse">
          <caption className="sr-only">Doanh thu, vé bán và tỉ lệ lấp đầy theo ngày chiếu</caption>
          <thead className="sticky top-0 bg-wall text-caption text-dust">
            <tr>
              <th scope="col" className="py-2 pr-3 text-left font-medium">Ngày</th>
              <th scope="col" className="px-3 py-2 text-left font-medium">Doanh thu</th>
              <th scope="col" className="px-3 py-2 text-right font-medium">Vé</th>
              <th scope="col" className="py-2 pl-3 text-right font-medium">Lấp đầy</th>
            </tr>
          </thead>
          <tbody className="tabular-nums">
            {rows.map(({ day, row }) => (
              <tr key={day.getTime()} className="border-t border-aisle">
                <th scope="row" className="py-2.5 pr-3 text-left font-normal">{shortDay.format(day)}</th>
                <td className="px-3 py-2.5">
                  <div className="flex items-center gap-3">
                    <span className="w-28 shrink-0">{formatVnd(row?.revenue ?? 0)}</span>
                    <span aria-hidden="true" className="h-2 min-w-0 flex-1 rounded-full bg-aisle">
                      <span className="block h-2 rounded-full bg-sky/75"
                        style={{ width: `${((row?.revenue ?? 0) / maxRevenue) * 100}%` }} />
                    </span>
                  </div>
                </td>
                <td className="px-3 py-2.5 text-right">{count.format(row?.ticketsSold ?? 0)}</td>
                <td className="py-2.5 pl-3 text-right">{formatPercent(row?.occupancyPercent ?? 0)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Panel>
  )
}

function DashboardSkeleton() {
  return (
    <div role="status" aria-label="Đang tải số liệu tổng quan" className="space-y-6">
      <span className="sr-only">Đang tải số liệu tổng quan</span>
      <div aria-hidden="true" className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {Array.from({ length: 4 }).map((_, i) => (
          <div key={i} className="h-32 rounded-panel border border-aisle bg-wall" />
        ))}
      </div>
      <div aria-hidden="true" className="h-64 rounded-panel border border-aisle bg-wall" />
    </div>
  )
}
