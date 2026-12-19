import { seatSpan } from '../../seat-map/seatVisual'
import type { SeatConfig } from '../../../types/api'

export function cellKey(row: number, col: number): string {
  return `${row}:${col}`
}

export function rowCode(row: number): string {
  if (row >= 1 && row <= 26) return String.fromCharCode(64 + row)
  return `R${row}`
}

export function gridCellId(gridId: string, row: number, col: number) {
  return `${gridId}-${row}-${col}`
}

type Seats = ReadonlyMap<string, SeatConfig>

export function coveringSeat(seats: Seats, row: number, col: number) {
  const left = seats.get(cellKey(row, col - 1))
  return left && seatSpan(left.type) === 2 ? left : undefined
}

export function seatPosition(row: number, col: number) {
  return `${rowCode(row)}${col}`
}

function seatName(seat: SeatConfig) {
  return seat.label.trim() || seatPosition(seat.row, seat.number)
}

export interface CoupleIssue {
  key: string
  seat: SeatConfig
  other?: SeatConfig
  message: string
}

export function coupleIssues(seats: Seats, columns: number): CoupleIssue[] {
  const issues: CoupleIssue[] = []
  for (const seat of seats.values()) {
    if (seatSpan(seat.type) === 1) continue
    if (seat.number === columns) {
      issues.push({ key: `edge:${seat.id}`, seat, message: `Ghế đôi ${seatName(seat)} ở cột cuối thiếu một ô.` })
    }
    const other = seats.get(cellKey(seat.row, seat.number + 1))
    if (other) {
      issues.push({
        key: `overlap:${seat.id}:${other.id}`,
        seat,
        other,
        message: `Ghế đôi ${seatName(seat)} chồng lên ghế ${seatName(other)}.`,
      })
    }
  }
  return issues
}
