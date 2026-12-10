import { seatSpan } from '../../seat-map/seatVisual'
import type { SeatConfig, SeatType } from '../../../types/api'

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

export function placementError(seats: Seats, row: number, col: number, columns: number, type: SeatType) {
  const left = coveringSeat(seats, row, col)
  const right = seats.get(cellKey(row, col + 1))
  if (left) return `Ô ${seatPosition(row, col)} thuộc ghế đôi ${seatName(left)}. Đổi hoặc xoá ghế đôi trước.`
  if (seatSpan(type) === 1) return null
  if (col === columns) return `Ghế đôi cần hai ô liền nhau. Ô ${seatPosition(row, col)} nằm ở cột cuối.`
  if (right) return `Ghế đôi cần hai ô liền nhau. Ô bên phải ${seatPosition(row, col + 1)} đang có ghế.`
  return null
}

// True when an existing seat changes to a type no wider than its own: that edit cannot add an
// overlap, so a legacy layout (a seat under a couple seat) can still be edited.
export function keepsFootprint(seat: SeatConfig | undefined, type: SeatType) {
  return seat !== undefined && seatSpan(type) <= seatSpan(seat.type)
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
