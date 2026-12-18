// Data helpers for ColumnChart, kept apart so the component file only exports components (fast refresh).
import { formatVnd } from '../../lib/format'

export interface ColumnDatum {
  key: string
  /** Short axis label, e.g. "15/12". */
  label: string
  value: number
}

const dayMonth = new Intl.DateTimeFormat('vi-VN', { day: '2-digit', month: '2-digit', timeZone: 'Asia/Ho_Chi_Minh' })

/** "15/12" for a Vietnam calendar day (vi-VN alone prints "15-12" for day and month). */
export function columnDayLabel(day: Date) {
  const parts = dayMonth.formatToParts(day)
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? ''
  return `${part('day')}/${part('month')}`
}

/** One-sentence summary for the chart image: the range total and the best day. */
export function revenueSummary(data: ColumnDatum[]) {
  const total = data.reduce((sum, d) => sum + d.value, 0)
  if (total === 0) return `Biểu đồ doanh thu theo ngày: chưa có doanh thu trong ${data.length} ngày.`
  const best = data.reduce((a, b) => (b.value > a.value ? b : a))
  return `Biểu đồ doanh thu theo ngày: tổng ${formatVnd(total)} trong ${data.length} ngày, cao nhất ngày ${best.label} với ${formatVnd(best.value)}.`
}
