import { dateKey } from '../../lib/format'
import type { Report, ReportRow } from '../../types/api'

export const metrics = {
  revenue: 'Doanh thu',
  ticketsSold: 'Vé đã bán',
  occupancyPercent: 'Tỉ lệ lấp đầy',
  admissions: 'Lượt vào rạp',
}
export type Metric = keyof typeof metrics
export const tableMetrics = ['revenue', 'share', 'ticketsSold', 'occupancyPercent', 'admissions'] as const
export type TableMetric = typeof tableMetrics[number]
export type SortKey = TableMetric | 'label'
export const keys = Object.keys(metrics) as Metric[]
export type NamedRow = ReportRow & { label: string }
export type Sort = { key: SortKey; ascending: boolean }

export function tableValue(row: ReportRow | Report, key: TableMetric, total: number) {
  if (key !== 'share') return row[key]
  return total > 0 ? Number((row.revenue / total * 100).toFixed(2)) : null
}

export function sortRows(rows: NamedRow[], sort: Sort, daily: boolean) {
  // All shares use the same denominator. Sort by revenue before rounding.
  const key = sort.key === 'share' ? 'revenue' : sort.key
  return rows.sort((a, b) => {
    const byName = daily ? a.groupId.localeCompare(b.groupId) : a.label.localeCompare(b.label, 'vi', { numeric: true })
    const diff = key === 'label' ? byName : a[key] - b[key]
    return (sort.ascending ? diff : -diff) || byName
  })
}

function csvText(text: string) {
  // Spreadsheet programs may evaluate names as formulas even inside quoted fields.
  const safe = /^\s*[=+@-]/.test(text) ? "'" + text : text
  return '"' + safe.replaceAll('"', '""') + '"'
}

export function exportCsv(report: Report, rows: NamedRow[], group: string) {
  const start = dateKey(report.from)
  const end = dateKey(new Date(Date.parse(report.to) - 1))
  const lines = [
    [group, 'Doanh thu (VND)', 'Tỉ trọng doanh thu (%)', 'Vé đã bán', 'Tỉ lệ lấp đầy (%)', 'Lượt vào rạp'],
    ...rows.map((row) => [csvText(row.label), ...tableMetrics.map((key) => tableValue(row, key, report.revenue))]),
    ['Tổng', ...tableMetrics.map((key) => tableValue(report, key, report.revenue))],
  ]
  const blob = new Blob(['\uFEFF', lines.map((line) => line.join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' })
  const link = document.createElement('a')
  link.href = URL.createObjectURL(blob)
  link.download = `bao-cao-${report.groupBy.toLowerCase()}-${start}-${end}.csv`
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 1000)
}
