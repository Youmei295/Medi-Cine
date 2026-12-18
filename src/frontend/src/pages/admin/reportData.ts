import { dateKey } from '../../lib/format'
import type { Report, ReportRow } from '../../types/api'

export const metrics = {
  revenue: 'Doanh thu',
  ticketsSold: 'Vé đã bán',
  occupancyPercent: 'Tỉ lệ lấp đầy',
  admissions: 'Lượt vào rạp',
}
export type Metric = keyof typeof metrics
export type SortKey = Metric | 'label'
export const keys = Object.keys(metrics) as Metric[]
export type NamedRow = ReportRow & { label: string }
export type Sort = { key: SortKey; ascending: boolean }

export function sortRows(rows: NamedRow[], sort: Sort, daily: boolean) {
  return rows.sort((a, b) => {
    const byName = daily ? a.groupId.localeCompare(b.groupId) : a.label.localeCompare(b.label, 'vi', { numeric: true })
    const diff = sort.key === 'label' ? byName : a[sort.key] - b[sort.key]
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
    [group, 'Doanh thu (VND)', 'Vé đã bán', 'Tỉ lệ lấp đầy (%)', 'Lượt vào rạp'],
    ...rows.map((row) => [csvText(row.label), ...keys.map((key) => row[key])]),
    ['Tổng', ...keys.map((key) => report[key])],
  ]
  const blob = new Blob(['\uFEFF', lines.map((line) => line.join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' })
  const link = document.createElement('a')
  link.href = URL.createObjectURL(blob)
  link.download = `bao-cao-${report.groupBy.toLowerCase()}-${start}-${end}.csv`
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 1000)
}
