import { useState } from 'react'
import { Panel } from '../../components/ui'
import { dateKey, formatReleaseDate, formatVnd } from '../../lib/format'
import type { Report } from '../../types/api'
import { keys, metrics, type Metric, type NamedRow, type Sort, type SortKey } from './reportData'


const number = new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 2 })
const compact = new Intl.NumberFormat('vi-VN', { notation: 'compact', maximumFractionDigits: 1 })

function display(key: Metric, value: number) {
  if (key === 'revenue') return formatVnd(value)
  return number.format(value) + (key === 'occupancyPercent' ? '%' : '')
}

function DailyChart({ report, metric }: { report: Report; metric: Metric }) {
  const [active, setActive] = useState<string>()
  const byDay = new Map(report.rows.map((row) => [row.groupId, row[metric]]))
  const dates: string[] = []
  for (let time = Date.parse(report.from); time < Date.parse(report.to); time += 86400000) {
    dates.push(dateKey(new Date(time)))
  }
  const peak = Math.max(...byDay.values())
  const selected = active ?? dates.find((day) => byDay.get(day) === peak) ?? dates[0]
  const detail = (day: string) => formatReleaseDate(day) + ' — ' +
    (byDay.has(day) ? display(metric, byDay.get(day)!) : 'Không có suất chiếu')
  return <>
    <p className="mb-3 text-sm font-semibold tabular-nums" aria-live="polite">{detail(selected)}</p>
    <div className="flex gap-2 text-xs text-dust">
      <div className="flex h-36 flex-col justify-between text-right">
        {[peak, peak / 2, 0].map((value) => <span key={value}>{compact.format(value)}{metric === 'occupancyPercent' && '%'}</span>)}
      </div>
      <div className="min-w-0 flex-1 overflow-x-auto pb-2">
        <div className="flex gap-1" style={{ minWidth: dates.length * 35 }}>
          {dates.map((day) => <button type="button" key={day} title={detail(day)} aria-label={detail(day)}
            onMouseEnter={() => setActive(day)} onFocus={() => setActive(day)} onClick={() => setActive(day)}
            className="min-w-0 flex-1 focus-visible:-outline-offset-2">
            <span className="relative flex h-36 items-end justify-center border-y border-aisle before:absolute before:inset-x-0 before:top-1/2 before:border-t before:border-aisle">
              <span className={`relative w-3/4 max-w-14 rounded-t ${selected === day ? 'bg-lamp' : 'bg-moss'}`}
                style={{ height: `${(byDay.get(day) ?? 0) / peak * 100}%` }} />
            </span>
            <span className="mt-2 block">{formatReleaseDate(day, true)}</span>
          </button>)}
        </div>
      </div>
    </div>
  </>
}

function ReportChart({ report, rows, group }: { report: Report; rows: NamedRow[]; group: string }) {
  const [metric, setMetric] = useState<Metric>('revenue')
  if (rows.length < 2 || !rows.some((row) => keys.some((key) => row[key] > 0))) return null
  const daily = report.groupBy === 'DAY'
  const ranked = daily ? [] : [...rows].sort((a, b) => b[metric] - a[metric]).slice(0, 5)
  return <Panel compact>
    <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
      <h2 className="display-wide font-bold">{metrics[metric]} theo {group.toLowerCase()}</h2>
      <select aria-label="Chỉ số biểu đồ" value={metric} onChange={(e) => setMetric(e.target.value as Metric)}
        className="h-10 rounded-control border border-seat-line bg-house px-3 text-sm">
        {keys.map((key) => <option key={key} value={key}>{metrics[key]}</option>)}
      </select>
    </div>
    {!rows.some((row) => row[metric] > 0) ? <p className="text-dust">Chỉ số này bằng 0 trong kỳ đã chọn.</p> :
      daily ? <DailyChart report={report} metric={metric} /> :
      <div className="space-y-3 text-sm">
        {rows.length > 5 && <p className="text-dust">5 {group.toLowerCase()} có chỉ số cao nhất</p>}
        {ranked.map((row) => <div key={row.groupId} className="grid grid-cols-[1fr_auto] items-center gap-x-4 gap-y-1 sm:grid-cols-[2fr_3fr_8rem]">
          <span className="wrap-anywhere">{row.label}</span>
          <span className="h-2 rounded-full bg-aisle max-sm:col-span-full max-sm:row-start-2">
            <span className="block h-full rounded-full bg-lamp" style={{ width: `${row[metric] / ranked[0][metric] * 100}%` }} />
          </span>
          <span className="text-right font-semibold tabular-nums">{display(metric, row[metric])}</span>
        </div>)}
      </div>}
  </Panel>
}

interface Props {
  report: Report
  rows: NamedRow[]
  group: string
  sort: Sort
  onSort: (sort: Sort) => void
}

export default function ReportResults({ report, rows, group, sort, onSort }: Props) {
  const columns: SortKey[] = ['label', ...keys]
  const heading = (key: SortKey) => key === 'label' ? group : metrics[key]
  const toggle = (key: SortKey) => onSort({ key, ascending: key === sort.key ? !sort.ascending : key === 'label' })
  return <>
    <dl className="grid grid-cols-2 gap-4 rounded-panel border border-aisle bg-wall p-4 md:grid-cols-4">
      {keys.map((key) => <div key={key} className="min-w-0 md:border-l md:border-aisle md:pl-5 md:first:border-0 md:first:pl-0">
        <dt className="text-sm text-dust">{metrics[key]}</dt>
        <dd className="mt-1 wrap-anywhere text-lg font-bold tabular-nums sm:text-step-1">{display(key, report[key])}</dd>
      </div>)}
    </dl>
    {!rows.length ? <p role="status" className="py-8 text-center text-dust">Không có dữ liệu trong phạm vi đã chọn.</p> : <>
      <ReportChart key={report.from + report.to} report={report} rows={rows} group={group} />
      <section className="@container space-y-3">
        <h2 className="display-wide font-bold">Chi tiết theo {group.toLowerCase()} <span className="ml-2 text-sm text-dust">({rows.length})</span></h2>
        <div className="flex gap-2 @min-[44rem]:hidden">
          <select aria-label="Sắp xếp theo" className="h-10 min-w-0 flex-1 rounded-control border border-seat-line bg-house px-3 text-sm"
            value={sort.key} onChange={(e) => toggle(e.target.value as SortKey)}>
            {columns.map((key) => <option key={key} value={key}>{heading(key)}</option>)}
          </select>
          <button className="rounded-control border border-seat-line px-3 text-sm" onClick={() => toggle(sort.key)}>
            {sort.ascending ? 'Tăng dần ↑' : 'Giảm dần ↓'}
          </button>
        </div>
        <div className="@min-[44rem]:overflow-hidden @min-[44rem]:rounded-panel @min-[44rem]:border @min-[44rem]:border-aisle">
          <table className="block w-full text-right text-sm tabular-nums @min-[44rem]:table @min-[44rem]:bg-wall">
            <caption className="sr-only">Bảng báo cáo theo {group.toLowerCase()}</caption>
            <thead className="@max-[44rem]:hidden"><tr>
              {columns.map((key) => <th key={key} scope="col" aria-sort={sort.key === key ? sort.ascending ? 'ascending' : 'descending' : 'none'}
                className="whitespace-nowrap px-3 text-dust first:text-left">
                <button onClick={() => toggle(key)} className="py-3 hover:text-screen">
                  {heading(key)} <span aria-hidden="true" className={key === sort.key ? 'text-lamp' : ''}>{key !== sort.key ? '↕' : sort.ascending ? '↑' : '↓'}</span>
                </button>
              </th>)}
            </tr></thead>
            <tbody className="block space-y-2 @min-[44rem]:table-row-group">
              {rows.map((row) => <tr key={row.groupId} className="grid grid-cols-2 gap-3 border-aisle text-left @max-[44rem]:rounded-panel @max-[44rem]:border @max-[44rem]:bg-wall @max-[44rem]:p-4 @min-[44rem]:table-row @min-[44rem]:border-t @min-[44rem]:text-right">
                <th scope="row" className="col-span-full text-left wrap-anywhere @min-[44rem]:p-3">{row.label}</th>
                {keys.map((key) => <td key={key} className="wrap-anywhere @min-[44rem]:p-3">
                  <span className="block text-xs text-dust @min-[44rem]:hidden">{metrics[key]}</span>{display(key, row[key])}
                </td>)}
              </tr>)}
            </tbody>
          </table>
        </div>
      </section>
    </>}
  </>
}
