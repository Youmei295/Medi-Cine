import type { SeatConfig, SeatType } from '../../../types/api'
import { cellKey, coupleIssues, coveringSeat, rowCode, seatPosition } from './roomLayoutGeometry'

export type BrushTool = SeatType | 'OUT_OF_SERVICE' | 'AISLE' | 'SELECT'
export interface Area { top: number; left: number; bottom: number; right: number }
export interface Layout { rows: number; columns: number; seats: Map<string, SeatConfig> }
export type Result = Layout | string

export function allCells({ rows, columns }: Layout): Area {
  return { top: 1, left: 1, bottom: rows, right: columns }
}

export function layoutFrom(room: { rows: number; columns: number; seats: SeatConfig[] }): Layout {
  return { rows: room.rows, columns: room.columns, seats: new Map(room.seats.map((s) => [cellKey(s.row, s.number), s])) }
}

export function sameLayout(a: Layout, b: Layout) {
  if (a.rows !== b.rows || a.columns !== b.columns || a.seats.size !== b.seats.size) return false
  for (const [key, seat] of a.seats) {
    const other = b.seats.get(key)
    if (other?.id !== seat.id || other.type !== seat.type || other.label !== seat.label ||
      other.operationalStatus !== seat.operationalStatus) return false
  }
  return true
}

export function relabel(layout: Layout): Layout {
  const seats = new Map<string, SeatConfig>()
  for (let row = 1; row <= layout.rows; row++) {
    let index = 0
    for (let col = 1; col <= layout.columns; col++) {
      const key = cellKey(row, col)
      const seat = layout.seats.get(key)
      if (seat) seats.set(key, { ...seat, label: seatLabel(row, ++index) })
    }
  }
  return { ...layout, seats }
}

function seatLabel(row: number, number: number) {
  return `${rowCode(row)}${row > 26 ? '-' : ''}${number}`
}

function newSeat(row: number, number: number, type: SeatType, labels: Set<string>): SeatConfig {
  const base = seatLabel(row, number)
  let label = base
  for (let suffix = 2; labels.has(label); suffix++) label = `${base}-${suffix}`
  labels.add(label)
  return { id: crypto.randomUUID(), row, number, label, type, operationalStatus: 'ACTIVE' }
}

export function resize(layout: Layout, rows: number, columns: number): Result {
  const seats = new Map([...layout.seats].filter(([, seat]) => seat.row <= rows && seat.number <= columns))
  const previous = new Set(coupleIssues(layout.seats, layout.columns).map((issue) => issue.key))
  const clipped = coupleIssues(seats, columns).find((issue) => !previous.has(issue.key))
  if (clipped) return clipped.message
  return { rows, columns, seats }
}

// A click extends to the right. A dragged rectangle must contain whole pairs.
export function pairError(seats: ReadonlyMap<string, SeatConfig>, columns: number, area: Area) {
  const { top, bottom, left, right } = area
  const single = top === bottom && left === right
  if (single && left === columns) return 'Ghế đôi cần thêm một ô bên phải.'
  if (!single && (right - left + 1) % 2) {
    return 'Ghế đôi cần hai ô liền nhau. Hãy chọn vùng có số cột chẵn.'
  }
  for (let row = top; row <= bottom; row++) {
    const previous = coveringSeat(seats, row, left)
    if (previous) return `Ô này thuộc ghế đôi ${previous.label}. Chọn cả ghế đôi.`
    for (let col = left; col <= right; col += 2) {
      const neighbor = seats.get(cellKey(row, col + 1))
      if (neighbor?.type === 'SWEETBOX') return `Vùng chọn cắt ngang ghế đôi ${neighbor.label}.`
      if (neighbor && seats.get(cellKey(row, col))?.type === 'SWEETBOX') {
        return 'Tách ghế đôi đang chồng lên ghế khác trước khi ghép.'
      }
    }
  }
}

// Work on a copy so a partially invalid block never changes the draft.
export function paint(layout: Layout, area: Area, tool: Exclude<BrushTool, 'SELECT'> | 'FILL'): Result {
  const { top, bottom, left, right } = area
  const seats = new Map(layout.seats)
  const labels = new Set([...seats.values()].map((seat) => seat.label.trim()))
  const single = top === bottom && left === right
  if (tool === 'SWEETBOX') {
    const error = pairError(layout.seats, layout.columns, area)
    if (error) return error
  }
  for (let row = top; row <= bottom; row++) {
    for (let col = left; col <= right; col++) {
      const key = cellKey(row, col)
      const current = seats.get(key)
      const covered = !current && coveringSeat(seats, row, col)
      if (covered) {
        if (tool === 'FILL' || col > left) continue
        return `Ô ${seatPosition(row, col)} thuộc ghế đôi ${covered.label}. Chọn cả ghế đôi.`
      }
      if (tool === 'FILL') {
        if (!current) seats.set(key, newSeat(row, col, 'REGULAR', labels))
        continue
      }
      if (current?.type === 'SWEETBOX' && !single && col === right && col < layout.columns &&
          !seats.has(cellKey(row, col + 1))) {
        return `Vùng chọn cắt ngang ghế đôi ${current.label}. Chọn cả hai ô.`
      }
      if (tool === 'AISLE') {
        seats.delete(key)
      } else if (tool === 'OUT_OF_SERVICE') {
        if (current) seats.set(key, { ...current, operationalStatus: current.operationalStatus === 'ACTIVE' ? 'OUT_OF_SERVICE' : 'ACTIVE' })
        else if (single) return 'Ô này là lối đi. Chọn một ghế để đổi trạng thái.'
      } else {
        let paused = current?.operationalStatus === 'OUT_OF_SERVICE'
        if (tool === 'SWEETBOX') {
          const adjacent = cellKey(row, col + 1)
          const neighbor = seats.get(adjacent)
          paused ||= neighbor?.operationalStatus === 'OUT_OF_SERVICE'
          seats.delete(adjacent)
        } else if (current?.type === 'SWEETBOX' && col < layout.columns && !seats.has(cellKey(row, col + 1))) {
          const second = newSeat(row, col + 1, tool, labels)
          seats.set(cellKey(row, col + 1), { ...second, operationalStatus: current.operationalStatus })
        }
        const seat = current ?? newSeat(row, col, tool, labels)
        seats.set(key, { ...seat, type: tool, operationalStatus: paused ? 'OUT_OF_SERVICE' : 'ACTIVE' })
        if (tool === 'SWEETBOX') col++
      }
    }
  }
  return { ...layout, seats }
}
