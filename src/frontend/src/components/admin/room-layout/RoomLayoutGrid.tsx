import { memo, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react'
import SeatGlyph from '../../seat-map/SeatGlyph'
import { SEAT_TYPE_LABEL, seatSpan } from '../../seat-map/seatVisual'
import type { SeatConfig, SeatType } from '../../../types/api'
import { cellKey, coveringSeat, gridCellId, rowCode } from './roomLayoutGeometry'

export type BrushTool = SeatType | 'OUT_OF_SERVICE' | 'AISLE' | 'SELECT'

const BRUSH_OPTIONS: { id: BrushTool; label: string; hint: string; glyph?: SeatType }[] = [
  { id: 'REGULAR', label: 'Ghế thường', hint: 'đặt hoặc đổi sang ghế thường.', glyph: 'REGULAR' },
  { id: 'VIP', label: 'Ghế VIP', hint: 'đặt hoặc đổi sang ghế VIP.', glyph: 'VIP' },
  { id: 'SWEETBOX', label: 'Ghế đôi (2 người)', hint: 'đặt ghế đôi bắt đầu từ ô bên trái.', glyph: 'SWEETBOX' },
  { id: 'OUT_OF_SERVICE', label: 'Tạm ngưng / mở lại ghế', hint: 'đổi trạng thái của ghế.' },
  { id: 'AISLE', label: 'Lối đi (xoá ghế)', hint: 'xoá ghế và tạo lối đi.' },
  { id: 'SELECT', label: 'Chọn để sửa nhãn', hint: 'mở phần chỉnh sửa của ghế.' },
]

function ToolGlyph({ type, off = false }: { type: SeatType; off?: boolean }) {
  return <SeatGlyph type={type} state={off ? 'off' : 'available'} className={`h-6 shrink-0 ${seatSpan(type) === 2 ? 'w-12' : 'w-6'}`} />
}

export function RoomLayoutTools({ brush, onChange, structureLocked }: {
  brush: BrushTool
  onChange: (brush: BrushTool) => void
  structureLocked: boolean
}) {
  return (
    <div className="space-y-2">
      <div role="group" aria-label="Công cụ chỉnh sửa sơ đồ ghế" className="flex flex-wrap gap-2">
        {BRUSH_OPTIONS.map(({ id, glyph, label }) => {
          const active = brush === id
          return (
            <button
              key={id}
              id={`admin-room-tool-${id.toLowerCase().replaceAll('_', '-')}`}
              type="button"
              aria-pressed={active}
              disabled={structureLocked && id !== 'OUT_OF_SERVICE'}
              onClick={() => onChange(id)}
              className={`inline-flex min-h-10 items-center gap-2 rounded-control border px-3 text-caption font-semibold ${active
                ? 'border-lamp bg-lamp text-house [&_path]:fill-house [&_rect]:stroke-house'
                : 'border-seat-line bg-house text-screen enabled:hover:border-lamp disabled:cursor-not-allowed disabled:border-aisle disabled:text-dust'}`}
            >
              {glyph && <ToolGlyph type={glyph} />}
              {label}
            </button>
          )
        })}
      </div>
      <p className="text-caption text-dust">Bấm vào ô hoặc nhấn Enter để {BRUSH_OPTIONS.find((option) => option.id === brush)?.hint}</p>
    </div>
  )
}

export function RoomLayoutLegend() {
  return (
    <ul aria-label="Chú giải sơ đồ" className="flex flex-wrap gap-x-4 gap-y-1 text-caption text-dust">
      {(['REGULAR', 'VIP', 'SWEETBOX'] as const).map((type) => (
        <li key={type} className="inline-flex items-center gap-1.5">
          <ToolGlyph type={type} />
          {SEAT_TYPE_LABEL[type]}{seatSpan(type) === 2 && ' (2 người)'}
        </li>
      ))}
      <li className="inline-flex items-center gap-1.5"><ToolGlyph type="REGULAR" off /> Tạm ngưng</li>
      <li className="inline-flex items-center gap-1.5">
        <span aria-hidden="true" className="size-5 rounded-seat border border-dashed border-seat-line" /> Lối đi
      </li>
    </ul>
  )
}

interface CellProps {
  gridId: string
  row: number
  col: number
  seat?: SeatConfig
  width: number
  selected: boolean
  duplicate: boolean
  tabbable: boolean
  error?: string
}

const GridCell = memo(function GridCell({ gridId, row, col, seat, width, selected, duplicate, tabbable, error }: CellProps) {
  const id = gridCellId(gridId, row, col)
  const off = seat?.operationalStatus === 'OUT_OF_SERVICE'
  const position = `Hàng ${rowCode(row)} cột ${col}`
  const name = seat
    ? `${seat.label.trim() || position}, ${SEAT_TYPE_LABEL[seat.type].replace(/^Ghế/, 'ghế')}, ${off ? 'tạm ngưng' : 'đang hoạt động'}${duplicate ? ', nhãn bị trùng' : ''}`
    : `${position}, lối đi`
  return (
    <button
      id={id}
      data-seat-position={`${rowCode(row)}${col}`}
      type="button"
      role="gridcell"
      tabIndex={tabbable ? 0 : -1}
      aria-label={name}
      aria-colindex={col + 1}
      aria-colspan={width === 2 ? 2 : undefined}
      aria-selected={selected || undefined}
      aria-invalid={duplicate || error ? true : undefined}
      aria-describedby={error ? `${id}-error` : undefined}
      data-row={row}
      data-col={col}
      style={{ gridColumn: `${col + 1} / span ${width}` }}
      className={`relative flex min-h-14 min-w-0 scroll-mx-14 scroll-my-2 flex-col items-center justify-center gap-0.5 rounded-seat border px-1 py-1 text-center text-caption leading-tight outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-lamp ${seat
        ? 'bg-house text-screen'
        : 'border-dashed bg-wall text-dust'} ${duplicate || error ? 'border-velvet' : 'border-seat-line'} ${selected ? 'ring-2 ring-inset ring-lamp' : ''}`}
    >
      {seat ? (
        <>
          <SeatGlyph type={seat.type} state={off ? 'off' : 'available'} className={`h-6 max-w-full shrink-0 ${seatSpan(seat.type) === 2 ? 'w-12' : 'w-6'}`} />
          <span className="tabular max-w-full wrap-anywhere font-semibold">{seat.label || 'Chưa có nhãn'}</span>
          {off && <span className="text-dust">Tạm ngưng</span>}
          {(duplicate || error) && <span aria-hidden="true" className="absolute right-1 top-0.5 font-bold text-velvet">!</span>}
          {selected && <span aria-hidden="true" className="font-semibold text-screen">Đang chọn</span>}
          {width === 2 && <span aria-hidden="true" data-covered className="absolute inset-y-0 right-0 w-1/2" />}
        </>
      ) : 'Lối đi'}
      {error && <span id={`${id}-error`} className="sr-only">{error}</span>}
    </button>
  )
})

interface GridProps {
  id: string
  roomName: string
  rows: number
  columns: number
  seats: ReadonlyMap<string, SeatConfig>
  duplicates: ReadonlySet<string>
  selected: string | null
  cellErrors?: ReadonlyMap<string, readonly { message: string }[]>
  feedback: { sequence: number; text: string } | null
  onPaint: (row: number, col: number, rightHalf: boolean) => void
}

function gridButton(target: EventTarget | null) {
  return target instanceof Element ? target.closest<HTMLButtonElement>('button[data-row][data-col]') : null
}

export default function RoomLayoutGrid({ id, roomName, rows, columns, seats, duplicates, selected, cellErrors, feedback, onPaint }: GridProps) {
  const [position, setPosition] = useState({ row: 1, col: 1 })
  const hadFocus = useRef(false)
  const row = Math.min(position.row, rows)
  const col = Math.min(position.col, columns)
  const activeCol = seats.has(cellKey(row, col)) ? col : coveringSeat(seats, row, col)?.number ?? col

  useLayoutEffect(() => {
    if (hadFocus.current && document.activeElement === document.body) {
      document.getElementById(gridCellId(id, row, activeCol))?.focus()
    }
  }, [id, row, activeCol])

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const button = gridButton(event.target)
    if (!button) return
    const startRow = Number(button.dataset.row)
    const startCol = Number(button.dataset.col)
    let nextRow = startRow
    let nextCol = startCol
    switch (event.key) {
      case 'ArrowLeft': nextCol -= 1; break
      case 'ArrowRight': nextCol += Number(button.getAttribute('aria-colspan') ?? 1); break
      case 'ArrowUp': nextRow -= 1; break
      case 'ArrowDown': nextRow += 1; break
      case 'Home': nextCol = 1; if (event.ctrlKey) nextRow = 1; break
      case 'End': nextCol = columns; if (event.ctrlKey) nextRow = rows; break
      default: return
    }
    event.preventDefault()
    if (nextRow < 1 || nextRow > rows || nextCol < 1 || nextCol > columns) return
    const target = document.getElementById(gridCellId(id, nextRow, nextCol))
      ?? document.getElementById(gridCellId(id, nextRow, nextCol - 1))
    target?.focus()
  }

  function onClick(event: MouseEvent<HTMLDivElement>) {
    const button = gridButton(event.target)
    if (!button) return
    const rightHalf = event.target instanceof HTMLElement && event.target.hasAttribute('data-covered')
    onPaint(Number(button.dataset.row), Number(button.dataset.col), rightHalf)
  }

  return (
    <div className="min-w-0 space-y-3">
      <div role="status" aria-live="polite" aria-atomic="true" className="min-h-5 wrap-anywhere text-caption text-screen">
        {feedback && <span key={feedback.sequence}>{feedback.text}</span>}
      </div>
      <div className="max-h-[min(55vh,36rem)] overflow-auto border-y border-seat-line py-2" tabIndex={-1}>
        <div className="mx-auto w-max min-w-full">
          <div aria-hidden="true" className="sticky left-0 mb-4 w-full max-w-[min(100%,70vw)] pt-2 text-center text-caption font-semibold text-screen">
            <svg viewBox="0 0 600 38" preserveAspectRatio="none" className="mx-auto h-8 w-[min(28rem,90%)]">
              <path d="M10 32 Q300 4 590 32" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
            </svg>
            Màn hình
          </div>
          <div
            id={id}
            role="grid"
            aria-label={`Sơ đồ ghế phòng ${roomName}, ${rows} hàng, ${columns} cột, hàng A gần màn hình nhất`}
            aria-colcount={columns + 1}
            aria-rowcount={rows + 1}
            className="grid gap-y-1.5"
            style={{ gridTemplateColumns: `2.75rem repeat(${columns}, 4.5rem)` }}
            onKeyDown={onKeyDown}
            onClick={onClick}
            onFocus={(event) => {
              const button = gridButton(event.target)
              if (!button) return
              hadFocus.current = true
              const next = { row: Number(button.dataset.row), col: Number(button.dataset.col) }
              if (next.row !== row || next.col !== activeCol) setPosition(next)
            }}
            onBlur={(event) => {
              if (event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget)) hadFocus.current = false
            }}
          >
            <div role="row" className="col-span-full grid grid-cols-subgrid gap-x-1.5 text-center text-caption text-dust">
              <span aria-hidden="true" className="sticky left-0 z-10 bg-wall" />
              {Array.from({ length: columns }, (_, index) => (
                <span role="columnheader" key={index} className="tabular">{index + 1}</span>
              ))}
            </div>
            {Array.from({ length: rows }, (_, rIdx) => {
              const r = rIdx + 1
              return (
                <div role="row" key={r} className="col-span-full grid grid-cols-subgrid gap-x-1.5">
                  <span role="rowheader" className="sticky left-0 z-10 grid place-items-center bg-wall tabular text-caption font-semibold text-dust">
                    {rowCode(r)}
                  </span>
                  {Array.from({ length: columns }, (_, cIdx) => {
                    const c = cIdx + 1
                    const key = cellKey(r, c)
                    const seat = seats.get(key)
                    if (!seat && coveringSeat(seats, r, c)) return null
                    // Keep both existing anchors reachable when repairing a legacy overlap.
                    const width = seat && c < columns && !seats.has(cellKey(r, c + 1)) ? seatSpan(seat.type) : 1
                    return (
                      <GridCell
                        key={key} gridId={id} row={r} col={c} seat={seat} width={width}
                        selected={selected === key} duplicate={seat ? duplicates.has(seat.label.trim()) : false}
                        tabbable={r === row && c === activeCol}
                        error={cellErrors?.get(key)?.map((issue) => issue.message).join(' ')}
                      />
                    )
                  })}
                </div>
              )
            })}
          </div>
        </div>
      </div>
    </div>
  )
}
