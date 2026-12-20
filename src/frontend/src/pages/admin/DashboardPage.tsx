import { useEffect, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { getDashboard } from '../../api/adminReports'
import { ApiHttpError } from '../../api/client'
import { Button, EmptyIllustration, ErrorState, LinkButton, Notice, Panel } from '../../components/ui'
import { dateKey, formatTime, formatVnd } from '../../lib/format'
import { usePageTitle } from '../../lib/pageTitle'
import type { Report } from '../../types/api'
import DashboardHighlights from './DashboardHighlights'
import DashboardCharts from './DashboardCharts'

// UC13 overview (UCS §13.2): revenue, tickets sold, active showtimes and occupancy
// for a showtime cohort. Comparisons use the preceding calendar period in Vietnam.

type PeriodId = 'today' | '7d' | '30d'

const PERIODS: { id: PeriodId; label: string; days: number }[] = [
  { id: 'today', label: 'Hôm nay', days: 1 },
  { id: '7d', label: '7 ngày', days: 7 },
  { id: '30d', label: '30 ngày', days: 30 },
]

const DAY_MS = 86_400_000

/** Vietnam-day range ending at the end of today: [start of day N-1 ago, start of tomorrow). */
function periodRange(days: number, now = new Date()) {
  const todayStart = new Date(`${dateKey(now)}T00:00:00+07:00`).getTime()
  return {
    from: new Date(todayStart - (days - 1) * DAY_MS),
    to: new Date(todayStart + DAY_MS),
  }
}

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
  const [params] = useSearchParams()
  const preview = import.meta.env.DEV && params.get('demo') === '1'
  return <Dashboard key={preview ? 'demo' : 'live'} preview={preview} />
}

function Dashboard({ preview }: { preview: boolean }) {
  const [refresh, setRefresh] = useState(0)
  const [period, setPeriod] = useState<PeriodId>(preview ? '7d' : 'today')
  // A fresh range object starts a load; "today" is recomputed each time so a page
  // left open past midnight moves on.
  const [range, setRange] = useState(() => periodRange(preview ? 7 : 1))
  const [previous, setPrevious] = useState<Report | null>(null)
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
    const { from, to } = range
    const start = new Date(2 * from.getTime() - to.getTime())
    const read = (first: Date, end: Date) => import.meta.env.DEV && preview
      ? import('./dashboardDemo').then(({ demoReport }) => demoReport(first, end))
      : getDashboard({ from: first.toISOString(), to: end.toISOString(), groupBy: 'DAY' }, controller.signal)
    // Comparison failures must not prevent the main report from loading.
    read(start, from).then(
      (data) => { if (!controller.signal.aborted) setPrevious(data) },
      () => { if (!controller.signal.aborted) setPrevious(null) },
    )
    read(from, to).then(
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
  }, [range, preview])

  const displayedRange = state.status === 'ready' ? { from: new Date(state.report.from), to: new Date(state.report.to) } : range
  const displayedDays = Math.round((displayedRange.to.getTime() - displayedRange.from.getTime()) / DAY_MS)
  const rangeLabel =
    displayedDays === 1
      ? `ngày ${fullDay.format(displayedRange.from)}`
      : `${fullDay.format(displayedRange.from)} đến ${fullDay.format(new Date(displayedRange.to.getTime() - DAY_MS))}`

  return (
    <section className="min-w-0 space-y-4">
      {preview && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-control border border-sky/70 bg-sky/5 px-4 py-2 text-sm">
          <span>Chỉ trang Tổng quan đang dùng dữ liệu mẫu. Các thao tác quản trị vẫn dùng dữ liệu thật.</span>
          <Link className="font-semibold text-screen underline decoration-lamp underline-offset-4" to="/admin">Xem dữ liệu thật</Link>
        </div>
      )}
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="display-wide text-step-1 font-bold sm:text-step-2">Tổng quan vận hành</h1>
          <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-caption text-dust">
            <p>Suất chiếu {rangeLabel} (giờ VN)</p>
            {state.status === 'ready' && (
              <p>Cập nhật {formatTime(state.report.asOf)}</p>
            )}
          </div>
        </div>
        <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
          <div role="group" aria-label="Khoảng thời gian" className="flex gap-1 max-sm:flex-1 rounded-control border border-seat-line p-1">
            {PERIODS.map((p) => (
              <button
                key={p.id}
                id={`dashboard-period-${p.id}`}
                type="button"
                aria-pressed={period === p.id}
                onClick={() => choosePeriod(p)}
                className={`flex-1 whitespace-nowrap rounded-control px-2 sm:px-3.5 py-2 text-caption font-semibold ${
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
            aria-label="Làm mới" title="Làm mới"
            disabled={state.status === 'loading'}
            id="dashboard-refresh"
            onClick={() => { setRefresh((value) => value + 1); load(days) }}
          >
            <Icon name="refresh" />
          </Button>
          <CreateMenu />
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
        <DashboardBody previous={previous?.to === state.report.from ? previous : null} preview={preview} refresh={refresh} report={state.report} days={displayedDays} from={displayedRange.from} refreshing={state.refreshing}
          refreshError={state.refreshError} />
      )}

    </section>
  )
}

function DashboardBody({ previous, preview, refresh, report, days, from, refreshing, refreshError }: {
  previous: Report | null
  preview: boolean
  refresh: number
  report: Report
  days: number
  from: Date
  refreshing: boolean
  refreshError: string
}) {
  const empty = report.rows.length === 0
  const comparison = days === 1 ? 'hôm qua' : 'kỳ trước'

  return (
    <div aria-busy={refreshing} className={`space-y-4 ${refreshing ? 'opacity-70' : ''}`}>
      {refreshError && (
        <Notice tone="error" title="Chưa cập nhật được số liệu">
          {refreshError} Số liệu bên dưới là lần tải trước, lúc {formatTime(report.asOf)}.
        </Notice>
      )}
      <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4 xl:gap-4">
        <Kpi icon="wallet" comparison={comparison} current={report.revenue}
          baseline={previous?.revenue} label="Doanh thu đặt vé" value={formatVnd(report.revenue)}
          note={`Đã thu ${formatVnd(report.collectedAmount)}`} />
        <Kpi icon="ticket" comparison={comparison} current={report.ticketsSold}
          baseline={previous?.ticketsSold} label="Vé đã bán" value={count.format(report.ticketsSold)}
          note={`Đã vào rạp ${count.format(report.admissions)} vé` +
            (report.ticketsSold ? ` (${formatPercent(report.admissionPercent)})` : '')} />
        <Kpi icon="calendar" comparison={comparison} current={report.activeShowtimes}
          baseline={previous?.activeShowtimes} label="Suất đang mở bán" value={count.format(report.activeShowtimes)}
          note={`${count.format(report.capacity)} ghế trong kỳ`} />
        <Kpi icon="seats" comparison={comparison} current={report.occupancyPercent}
          baseline={report.capacity && previous?.capacity ? previous.occupancyPercent : undefined}
          label="Tỉ lệ lấp đầy" value={report.capacity ? formatPercent(report.occupancyPercent) : '—'}
          note={report.capacity ? `${count.format(report.soldSeats)} / ${count.format(report.capacity)} ghế đã bán` : 'Chưa có ghế'} />
      </dl>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1.65fr)_minmax(19rem,1fr)]">
        {empty ? (
          <Panel compact className="flex flex-col items-center justify-center gap-3 text-center">
            <EmptyIllustration kind="schedule" />
            <div>
              <h2 className="text-step-1 font-bold">Chưa có suất chiếu</h2>
              <p className="mt-1 text-sm text-dust">Chọn khoảng thời gian khác hoặc thêm suất chiếu mới.</p>
            </div>
            <CreateShowtime />
          </Panel>
        ) : (
          <DashboardCharts key={report.from} preview={preview} report={report} days={days} from={from} />
        )}
        <Panel compact>
          <h2 className="display-wide heading-rule text-base font-bold">Dòng tiền</h2>
          <dl className="mt-2 divide-y divide-aisle">
            <MoneyRow color="bg-moss" label="Đã thu" value={report.collectedAmount} />
            <MoneyRow color="bg-sky" label="Chờ thu" value={report.pendingAmount} />
            <MoneyRow color="bg-dust" label="Đã hoàn tiền" value={report.refundedAmount} />
            <MoneyRow color={report.pendingRefundAmount ? 'bg-velvet' : 'bg-dust'} label="Chờ hoàn tiền" value={report.pendingRefundAmount} />
          </dl>
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-seat-line pt-3 font-semibold"
            title="Đã thu trừ số tiền đã hoàn thành công">
            Thực thu <strong className="text-step-1 tabular-nums">{formatVnd(report.collectedAmount - report.refundedAmount)}</strong>
          </div>
          {report.pendingRefundAmount > 0 && (
            <p className="mt-1 text-caption text-velvet">Còn tiền chờ hoàn trong số đã thu.</p>
          )}
        </Panel>
      </div>

      <DashboardHighlights days={days} preview={preview} refresh={refresh} report={report} />
    </div>
  )
}

function CreateMenu() {
  const [open, setOpen] = useState(false)
  const menu = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!open) return
    function closeOutside(event: PointerEvent) {
      if (!menu.current?.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', closeOutside)
    return () => document.removeEventListener('pointerdown', closeOutside)
  }, [open])

  return (
    <div ref={menu} className="relative ml-auto"
      onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false) }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          setOpen(false)
          trigger.current?.focus()
        }
      }}>
      <Button ref={trigger} size="sm" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name="plus" /><span className="max-sm:sr-only">Tạo mới</span><span className="hidden sm:block"><Icon name="chevron" size={14} /></span>
      </Button>
      {open && (
        <nav aria-label="Tạo mới" className="absolute right-0 z-20 mt-2 w-52 rounded-control border border-seat-line bg-wall p-1 shadow-float inset-shadow-edge">
          {[
            ['movies', 'Thêm phim'], ['showtimes', 'Thêm suất chiếu'],
            ['rooms', 'Thêm phòng chiếu'], ['promotions', 'Tạo mã khuyến mãi'],
          ].map(([route, label]) => (
            <Link key={route} to={`/admin/${route}`} state={{ openCreate: true }}
              className="block rounded-control px-3 py-2.5 text-sm hover:bg-aisle focus-visible:bg-aisle">
              {label}
            </Link>
          ))}
        </nav>
      )}
    </div>
  )
}

function CreateShowtime() {
  return (
    <LinkButton to="/admin/showtimes" state={{ openCreate: true }} size="sm">
      <Icon name="plus" /> Thêm suất chiếu
    </LinkButton>
  )
}

const paths = {
  wallet: 'M20 8H5a2 2 0 0 1 0-4h13v4M3 6v12a2 2 0 0 0 2 2h15V8m0 4h-5v4h5',
  ticket: 'M3 5h18v5a2 2 0 0 0 0 4v5H3v-5a2 2 0 0 0 0-4zM15 5v2m0 4v2m0 4v2',
  calendar: 'M5 5h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V7q0-2 2-2M7 3v4m10-4v4M3 10h18M8 15h2m4 0h2',
  seats: 'M5 11V6q0-3 3-3h8q3 0 3 3v5M3 11h3l1 4h10l1-4h3v6q0 2-2 2H5q-2 0-2-2zM6 19v2m12-2v2',
  refresh: 'M20 10a8 8 0 1 0-1 7M20 4v6h-6',
  plus: 'M12 5v14M5 12h14',
  chevron: 'm5 9 7 7 7-7',
}

function Icon({ name, size = 18 }: { name: keyof typeof paths; size?: number }) {
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d={paths[name]} />
    </svg>
  )
}

function Kpi({ icon, label, value, note, current, baseline, comparison }: {
  icon: keyof typeof paths
  label: string
  value: string
  note: string
  current: number
  baseline?: number
  comparison: string
}) {
  const delta = baseline === undefined ? 0 : Math.round((current - baseline) * 100) / 100
  const change = icon === 'seats' ? `${percent.format(Math.abs(delta))} điểm %`
    : icon === 'calendar' ? `${Math.abs(delta)} suất`
    : baseline ? formatPercent(Math.abs(delta) / baseline * 100)
    : icon === 'wallet' ? formatVnd(current) : `${count.format(current)} vé`
  return (
    <div title={note} className="min-w-0 rounded-panel border border-aisle bg-wall p-3 sm:px-4">
      <dt className="flex items-center justify-between gap-1 text-sm font-medium text-dust">
        {label}
        <span className="hidden text-dust sm:block"><Icon name={icon} /></span>
      </dt>
      <dd className={`my-1 font-bold tabular-nums [overflow-wrap:anywhere] ${icon === 'wallet' ? 'text-base sm:text-step-1 xl:text-step-2' : 'text-step-1 sm:text-step-2'}`}>
        {value}
      </dd>
      <dd className="text-caption text-dust tabular-nums">
        {baseline === undefined ? note : (
          <>
            <span className={delta > 0 ? 'text-moss' : delta < 0 ? 'text-velvet' : ''}>
              {delta ? `${delta > 0 ? '↑' : '↓'} ${change}` : 'Không đổi'}
            </span> so với {comparison}
          </>
        )}
      </dd>
    </div>
  )
}

function MoneyRow({ label, value, color }: { label: string; value: number; color: string }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 py-2">
      <dt className="flex items-center gap-3 text-sm"><span className={`size-2 rounded-full ${color}`} />{label}</dt>
      <dd className="font-semibold tabular-nums">{formatVnd(value)}</dd>
    </div>
  )
}

function DashboardSkeleton() {
  return (
    <div role="status" aria-label="Đang tải số liệu tổng quan" className="space-y-4">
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
