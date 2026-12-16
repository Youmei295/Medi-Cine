import { dateKey } from '../../lib/format'
import type { Report, ReportMetrics } from '../../types/api'

// Most recent day first, so the same date has the same figures across periods.
const sales = [
  156, 92, 184, 207, 118, 67, 139, 98, 123, 212, 176, 85, 104, 52, 71,
  126, 167, 193, 88, 0, 76, 82, 143, 205, 162, 105, 89, 127, 65, 108,
]

function metrics(tickets: number, admissions: number, days: number): ReportMetrics {
  const capacity = 240 * days
  const revenue = tickets * 80_000
  return {
    revenue, ticketsSold: tickets, soldSeats: tickets, admissions, capacity,
    occupancyPercent: tickets / capacity * 100,
    admissionPercent: tickets ? admissions / tickets * 100 : 0,
    collectedAmount: revenue + days * 160_000,
    refundedAmount: days * 80_000,
    pendingRefundAmount: days * 80_000,
    pendingAmount: days * 240_000,
  }
}

export function demoReport(from: Date, to: Date): Report {
  const dayMs = 86_400_000
  const days = (to.getTime() - from.getTime()) / dayMs
  const today = Date.parse(`${dateKey(new Date())}T00:00:00+07:00`)
  const offset = Math.round((today + dayMs - to.getTime()) / dayMs)
  const history = [...sales, ...sales.map((n) => Math.round(n * 0.87))]
  const rows = history.slice(offset, offset + days).map((tickets, i) => ({
    groupId: dateKey(new Date(to.getTime() - (i + 1) * dayMs)),
    ...metrics(tickets, Math.round(tickets * (i === 0 ? 0.75 : 0.96)), 1),
  })).reverse()
  const tickets = rows.reduce((sum, row) => sum + row.ticketsSold, 0)
  const admissions = rows.reduce((sum, row) => sum + row.admissions, 0)
  return {
    ...metrics(tickets, admissions, days),
    rows, activeShowtimes: days * 12, currency: 'VND', groupBy: 'DAY',
    from: from.toISOString(), to: to.toISOString(), asOf: new Date().toISOString(),
  }
}

export const demoMovies = [
  { id: '1', title: 'Godzilla Trừ Không', posterUrl: 'https://cdn.moveek.com/storage/media/cache/hero_poster_2x/6ae01274eb942641793330.webp' },
  { id: '2', title: 'Ngày Con Còn Mẹ', posterUrl: 'https://cdn.moveek.com/storage/media/cache/hero_poster_2x/6ab5e93658a27029094751.webp' },
  { id: '3', title: 'Ma Mút Con Vượt Kỷ Băng Hà', posterUrl: 'https://cdn.moveek.com/storage/media/cache/hero_poster_2x/6af68947de46e227940408.webp' },
  { id: '4', title: 'Ebenezer Phép Màu Đêm Giáng Sinh', posterUrl: 'https://cdn.moveek.com/storage/media/cache/hero_poster_2x/6ad5787b94836043712512.webp' },
  { id: '0', title: 'Bò Sữa Bay', posterUrl: 'https://cdn.moveek.com/storage/media/cache/hero_poster_2x/6a02aa526fec2473705639.webp' },
]

export function demoSales(total: number) {
  let remaining = total
  return demoMovies.map(({ id }, i) => {
    const ticketsSold = i === 4 ? remaining : Math.floor(total * [0.32, 0.25, 0.19, 0.14][i])
    remaining -= ticketsSold
    return { groupId: id, ticketsSold, revenue: ticketsSold * 80_000 }
  })
}

export function demoShowtimes() {
  const now = Date.now()
  return demoMovies.map(({ id }, i) => ({
    id, movieId: id, roomName: `Phòng ${i + 1}`, format: i === 0 ? 'IMAX' : '2D',
    startsAt: new Date(now + [12, 35, 60, 95, 130][i] * 60_000).toISOString(),
  }))
}

export function demoBreakdown(report: Report, rooms: boolean) {
  const labels = rooms ? ['Phòng 1', 'Phòng 2', 'Phòng 3', 'Phòng 4'] : ['09h', '11h', '13h', '15h', '17h', '19h', '21h']
  const weights = rooms ? [30, 26, 20, 24] : [6, 8, 11, 13, 19, 25, 18]
  let remaining = report.ticketsSold
  return labels.map((label, i) => {
    const tickets = i === labels.length - 1 ? remaining : Math.round(report.ticketsSold * weights[i] / 100)
    remaining -= tickets
    const value = rooms ? tickets / (report.capacity / labels.length) * 100 : tickets
    return { label, value }
  })
}
