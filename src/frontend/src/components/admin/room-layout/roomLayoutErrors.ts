import { ApiHttpError } from '../../../api/client'
import { apiErrorSentence, getApiErrorMessage } from '../../../lib/apiErrorMessages'
import type { SeatConfig } from '../../../types/api'
import { cellKey, gridCellId, seatPosition, type CoupleIssue } from './roomLayoutGeometry'

const ROOM_ERROR_COPY = {
  ROOM_NAME_DUPLICATE: ['Tên phòng đã được sử dụng', 'Nhập tên khác cho phòng chiếu.'],
  ROOM_STATE_CONFLICT: ['Trạng thái phòng không cho phép thay đổi này', 'Kiểm tra sơ đồ, trạng thái phòng và số ghế hoạt động.'],
  LAYOUT_IN_USE: ['Phòng đang có suất chiếu chưa kết thúc', 'Chờ hết lịch chiếu và thời gian dọn phòng rồi thử lại.'],
  VERSION_CONFLICT: ['Thông tin phòng vừa thay đổi', 'Tải lại phòng mới nhất rồi thực hiện lại thao tác.'],
  DUPLICATE_SEAT_LABEL: ['Có nhãn ghế bị trùng', 'Đổi nhãn bị trùng hoặc bấm Đặt lại nhãn tự động.'],
  INVALID_LAYOUT: ['Sơ đồ ghế chưa hợp lệ', 'Kiểm tra kích thước và các ghế trên sơ đồ rồi lưu lại.'],
  LIMIT_EXCEEDED: ['Sơ đồ vượt giới hạn', 'Kiểm tra kích thước phòng và số ghế trước khi lưu lại.'],
} as const

const VALIDATION_COPY = {
  name: 'Tên phòng phải từ 1 đến 100 ký tự.',
  format: 'Chọn định dạng chiếu hợp lệ.',
  operationalStatus: 'Chọn trạng thái hợp lệ.',
  rows: 'Nhập số hàng là số nguyên từ 1 đến 100.',
  columns: 'Nhập số cột là số nguyên từ 1 đến 100.',
  label: 'Nhập nhãn ghế từ 1 đến 20 ký tự.',
  type: 'Chọn loại ghế hợp lệ.',
} as const

type RoomField = 'name' | 'format' | 'operationalStatus' | 'rows' | 'columns'
type SeatField = 'label' | 'type' | 'operationalStatus'
type FieldIds = Partial<Record<RoomField, string>>
type ErrorLink = { id: string; message: string }
export type SeatIssue = { seat: SeatConfig; message: string; field?: SeatField }

export interface RoomFormFailure {
  code?: string
  message?: string
  links: ErrorLink[]
  fieldErrors: Partial<Record<string, string>>
  // Every issue of a cell: the API may reject the label and the type of one seat at once.
  seatIssues: ReadonlyMap<string, readonly SeatIssue[]>
}

export function isRoomDimension(value: number) {
  return Number.isInteger(value) && value >= 1 && value <= 100
}

export function roomReadError(error: unknown, title: string) {
  const copy = getApiErrorMessage(error, { fallback: [title, 'Kiểm tra kết nối và thử lại.'] })
  return copy ? apiErrorSentence(copy) : 'Thử tải lại thông tin phòng chiếu.'
}

export function roomFieldIssue(id: string, field: RoomField): ErrorLink {
  return { id, message: VALIDATION_COPY[field] }
}

function roomFormFailure(links: ErrorLink[], message?: string, code?: string): RoomFormFailure {
  return {
    code,
    message,
    links,
    fieldErrors: Object.fromEntries(links.map(({ id, message: issue }) => [id, issue])),
    seatIssues: new Map(),
  }
}

export function invalidRoomFields(links: ErrorLink[], message?: string) {
  return roomFormFailure(links, message)
}

export function roomWriteError(error: unknown, ids: FieldIds) {
  const copy = getApiErrorMessage(error, {
    overrides: ROOM_ERROR_COPY,
    fallback: ['Không thể lưu phòng chiếu', 'Kiểm tra kết nối và thử lại.'],
  })
  const message = copy ? apiErrorSentence(copy) : 'Thử lưu lại thông tin phòng chiếu.'
  const code = error instanceof ApiHttpError ? error.body.code : undefined
  const badFields = error instanceof ApiHttpError && error.status === 422
    ? new Set(error.body.details.map(({ field }) => field))
    : new Set<string>()
  if (code === 'ROOM_NAME_DUPLICATE') badFields.add('name')
  const links = Object.entries(ids).flatMap(([key, id]) => {
    const field = key as RoomField
    if (!badFields.has(field)) return []
    return [{ id, message: field === 'name' && code === 'ROOM_NAME_DUPLICATE'
      ? ROOM_ERROR_COPY.ROOM_NAME_DUPLICATE[1]
      : VALIDATION_COPY[field] }]
  })
  return roomFormFailure(links, message, code)
}

/** Copy for a seat the server keeps in service because a customer holds it or has bought it. */
export function reservedSeatError(error: unknown, seat: SeatConfig) {
  if (!(error instanceof ApiHttpError) || error.body.code !== 'LAYOUT_IN_USE') return undefined
  const showtimes = error.body.context?.conflictingShowtimeIds?.length
  if (!showtimes) return undefined
  return `Ghế ${seat.label} đang được giữ hoặc đã bán ở ${showtimes} suất chưa kết thúc. Chờ các suất này kết thúc rồi thử lại.`
}

function layoutFailure(result: RoomFormFailure, gridId: string, issues: SeatIssue[]): RoomFormFailure {
  const seatIssues = new Map<string, SeatIssue[]>()
  for (const issue of issues) {
    const key = cellKey(issue.seat.row, issue.seat.number)
    const list = seatIssues.get(key) ?? []
    // The same seat can be reported twice with the same copy (e.g. two API details for one field).
    if (!list.some((known) => known.field === issue.field && known.message === issue.message)) list.push(issue)
    seatIssues.set(key, list)
  }
  const links = [...seatIssues.values()].flat().map(({ seat, message }) => ({
    id: gridCellId(gridId, seat.row, seat.number),
    message: `Ô ${seatPosition(seat.row, seat.number)}: ${message}`,
  }))
  return { ...result, seatIssues, links: [...result.links, ...links] }
}

export function invalidLayout(gridId: string, seats: SeatConfig[], duplicates: ReadonlySet<string>, overlaps: CoupleIssue[]) {
  const issues: SeatIssue[] = []
  for (const seat of seats) {
    const label = seat.label.trim()
    if (!label || label.length > 20) {
      issues.push({ seat, field: 'label', message: VALIDATION_COPY.label })
    } else if (duplicates.has(label)) {
      issues.push({ seat, field: 'label', message: `Nhãn “${label}” bị trùng.` })
    }
  }
  // Existing layouts may retain their legacy footprints, but new ones may not.
  for (const { seat, other, message } of overlaps) {
    // Coordinates distinguish overlapping pairs even when their seat labels match.
    const detail = other
      ? `${message} Kiểm tra ô ${seatPosition(seat.row, seat.number)} và ô ${seatPosition(other.row, other.number)}.`
      : message
    issues.push({ seat, field: 'type', message: detail })
    if (other) issues.push({ seat: other, message: detail })
  }
  if (!seats.length) return roomFormFailure([], 'Phòng chiếu cần ít nhất một ghế trước khi lưu sơ đồ.')
  return issues.length ? layoutFailure(roomFormFailure([]), gridId, issues) : null
}

export function layoutWriteError(error: unknown, ids: FieldIds, gridId: string, seats: SeatConfig[]) {
  const result = roomWriteError(error, ids)
  if (!(error instanceof ApiHttpError) || error.status !== 422) return result
  const issues: SeatIssue[] = []
  for (const { field } of error.body.details) {
    const match = /^seats(?:\[(\d+)\]|\.(\d+))(?:\.(\w+))?$/.exec(field)
    if (!match) continue
    const seat = seats[Number(match[1] ?? match[2])]
    if (!seat) continue
    const member = match[3]
    if (member === 'label' || member === 'type' || member === 'operationalStatus') {
      issues.push({
        seat,
        field: member,
        message: member === 'label' && result.code === 'DUPLICATE_SEAT_LABEL' ? 'Đổi nhãn ghế bị trùng.' : VALIDATION_COPY[member],
      })
    } else {
      issues.push({ seat, message: 'Kiểm tra cấu hình của ghế này.' })
    }
  }
  return layoutFailure(result, gridId, issues)
}
