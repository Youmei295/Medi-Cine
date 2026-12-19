import { memo, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react'
import { SeatTypeIcon } from '../SeatTypeIcon'
import { SEAT_TYPE_LABEL, seatSpan } from '../../seat-map/seatVisual'
import type { SeatConfig, SeatType } from '../../../types/api'
import { cellKey, coveringSeat, gridCellId, rowCode } from './roomLayoutGeometry'
import { useSeatDrag, type DesignerControls } from './useSeatDrag'
import { pairError, type BrushTool } from './layoutChanges'

const BRUSH_OPTIONS: { id: BrushTool; label: string; hint: string; glyph?: SeatType; path?: string }[] = [
  { id: 'SELECT', label: 'Chọn', hint: 'Bấm ghế để sửa thông tin. Kéo chọn nhiều ô hoặc bấm tên hàng, số cột.', path: 'M4 3l16 9-7 1 4 6-3 2-4-7-4 5z' },
  { id: 'REGULAR', label: 'Ghế thường', hint: 'Bấm hoặc kéo để đặt ghế thường. Bấm ghế đôi để tách thành hai ghế thường.', glyph: 'REGULAR' },
  { id: 'VIP', label: 'Ghế VIP', hint: 'Bấm hoặc kéo để đặt ghế VIP. Bấm ghế đôi để tách thành hai ghế VIP.', glyph: 'VIP' },
  { id: 'SWEETBOX', label: 'Ghế đôi', hint: 'Bấm để ghép với ô bên phải hoặc kéo qua số cột chẵn để ghép nhiều cặp.', glyph: 'SWEETBOX' },
  { id: 'AISLE', label: 'Lối đi', hint: 'Bấm hoặc kéo để bỏ ghế và tạo lối đi.', path: 'M5 3v18M19 3v18M12 3v3m0 4v4m0 4v3' },
  { id: 'OUT_OF_SERVICE', label: 'Tạm ngưng', hint: 'Bấm hoặc kéo để tạm ngưng ghế. Ghế đang tạm ngưng sẽ được mở lại.', path: 'M8 5v14M16 5v14' },
]

export function RoomLayoutTools({ brush, onChange }: { brush: BrushTool; onChange: (brush: BrushTool) => void }) {
  return (
    <div className="space-y-2">
      <div role="group" aria-label="Công cụ chỉnh sửa sơ đồ ghế" className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-2">
        {BRUSH_OPTIONS.map(({ id, glyph, label, path }) => {
          const active = brush === id
          return (
            <button
              key={id}
              id={`admin-room-tool-${id.toLowerCase().replaceAll('_', '-')}`}
              type="button"
              aria-pressed={active}
              onClick={() => onChange(id)}
              className={`flex min-h-16 flex-col items-center justify-center gap-1 rounded-control border px-1 py-2 text-caption font-semibold ${active
                ? 'border-lamp bg-lamp text-house'
                : 'border-seat-line bg-house text-screen hover:border-lamp'}`}
            >
              {glyph ? <SeatTypeIcon seatType={glyph} size={24} className="shrink-0" /> : (
                <svg aria-hidden="true" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round">
                  <path d={path} />
                </svg>
              )}
              {label}
            </button>
          )
        })}
      </div>
      <p className="text-caption text-dust">{BRUSH_OPTIONS.find((option) => option.id === brush)?.hint}</p>
    </div>
  )
}

export function RoomLayoutLegend({ seats }: { seats: SeatConfig[] }) {
  const counts = { REGULAR: 0, VIP: 0, SWEETBOX: 0, paused: 0 }
  for (const seat of seats) {
    counts[seat.type]++
    if (seat.operationalStatus === 'OUT_OF_SERVICE') counts.paused++
  }
  return (
    <ul aria-label="Chú giải sơ đồ" className="flex flex-wrap justify-center gap-x-4 gap-y-1 text-caption text-dust">
      {(['REGULAR', 'VIP', 'SWEETBOX'] as const).map((type) => (
        <li key={type} className="inline-flex items-center gap-1.5">
          <SeatTypeIcon seatType={type} />
          {SEAT_TYPE_LABEL[type]} <strong className="text-screen">{counts[type]}</strong>
        </li>
      ))}
      <li className="inline-flex items-center gap-1.5"><SeatTypeIcon seatType="REGULAR" off /> Tạm ngưng <strong className="text-screen">{counts.paused}</strong></li>
      <li className="inline-flex items-center gap-1.5">
        <span aria-hidden="true" className="size-5 rounded-seat border border-dashed border-seat-line" /> Lối đi
      </li>
    </ul>
  )
}

interface CellProps {
  preview?: boolean
  gridId: string
  row: number
  col: number
  seat?: SeatConfig
  width: number
  pairPreview?: string
  selected: boolean
  duplicate: boolean
  tabbable: boolean
  error?: string
}

const GridCell = memo(function GridCell({ preview, gridId, row, col, seat, width, pairPreview, selected, duplicate, tabbable, error }: CellProps) {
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
      data-pair-preview={pairPreview}
      title={pairPreview && pairPreview !== 'valid' ? pairPreview : undefined}
      aria-invalid={duplicate || error ? true : undefined}
      aria-describedby={error ? `${id}-error` : undefined}
      data-row={row}
      data-col={col}
      style={{ gridColumn: `${col + 1} / span ${width}` }}
      className={preview
        ? `relative flex min-h-12 min-w-0 flex-col items-center justify-center gap-1 rounded-control text-xs focus-visible:-outline-offset-2 ${seat ? 'hover:bg-aisle' : 'cursor-default'} ${off ? 'text-lamp' : 'text-screen'}`
        : `relative flex min-h-14 min-w-0 scroll-mx-14 scroll-my-2 flex-col items-center justify-center gap-0.5 rounded-seat border px-1 py-1 hover:border-lamp text-center text-caption leading-tight outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-lamp ${seat
        ? off ? 'bg-aisle text-dust' : seat.type === 'VIP' ? 'bg-lamp/10 text-lamp' : 'bg-house text-screen'
        : 'border-dashed bg-wall text-dust'} ${duplicate || error ? 'border-velvet' : 'border-seat-line'} ${pairPreview && pairPreview !== 'valid'
          ? 'border-velvet! ring-2 ring-inset ring-velvet bg-velvet/15!'
          : selected || pairPreview ? 'ring-2 ring-inset ring-lamp bg-lamp/20!' : ''}`}
    >
      {seat ? (
        <>
          <SeatTypeIcon seatType={seat.type} off={off} size={24}
            className={`max-w-full shrink-0 ${off || (seat.type === 'VIP' && !preview) ? 'text-lamp' : 'text-dust'}`} />
          <span className="tabular max-w-full wrap-anywhere font-semibold">{seat.label || 'Chưa có nhãn'}</span>
          {(duplicate || error) && <span aria-hidden="true" className="absolute right-1 top-0.5 font-bold text-velvet">!</span>}
          {width === 2 && <span aria-hidden="true" data-covered className="absolute inset-y-0 right-0 w-1/2" />}
        </>
      ) : preview ? null : 'Lối đi'}
      {error && <span id={`${id}-error`} className="sr-only">{error}</span>}
    </button>
  )
})

interface GridProps {
  preview?: boolean
  id: string
  roomName: string
  rows: number
  columns: number
  seats: ReadonlyMap<string, SeatConfig>
  duplicates: ReadonlySet<string>
  selected: string | null
  cellErrors?: ReadonlyMap<string, readonly { message: string }[]>
  feedback: { sequence: number; text: string } | null
  designer?: DesignerControls
  onPaint?: (row: number, col: number, rightHalf: boolean) => void
}

function gridButton(target: EventTarget | null) {
  return target instanceof Element ? target.closest<HTMLButtonElement>('button[data-row][data-col]') : null
}

export default function RoomLayoutGrid({ designer, preview, id, roomName, rows, columns, seats, duplicates, selected, cellErrors, feedback, onPaint }: GridProps) {
  const drag = useSeatDrag(designer)
  const area = drag.area
  const pair = drag.pair
  const pairHint = pair ? pairError(seats, columns, pair) ?? 'valid' : undefined
  const pairEnd = pair && pair.top === pair.bottom && pair.left === pair.right ? pair.right + 1 : pair?.right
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
    if (designer) return drag.click(event, button)
    const rightHalf = event.target instanceof HTMLElement && event.target.hasAttribute('data-covered')
    onPaint?.(Number(button.dataset.row), Number(button.dataset.col), rightHalf)
  }

  return (
    <div className={designer ? 'flex h-full min-w-0 flex-col' : 'min-w-0 space-y-3'}>
      {feedback && <div role="status" aria-live="polite" aria-atomic="true" className="min-h-5 wrap-anywhere text-caption text-screen">
        <span key={feedback.sequence}>{feedback.text}</span>
      </div>}
      <div className={designer ? '@container flex min-h-0 flex-1 select-none flex-col overflow-auto py-2' : '@container overflow-x-auto py-2'} tabIndex={-1}>
        <div className="m-auto w-max min-w-full shrink-0">
          <div aria-hidden="true" className="sticky left-0 mb-4 w-[100cqw] pt-2 text-center text-caption font-semibold text-screen">
            <svg viewBox="0 0 600 38" preserveAspectRatio="none" className="mx-auto h-8 w-[min(28rem,90%)]">
              <path d="M10 32 Q300 4 590 32" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
            </svg>
            Màn hình
          </div>
          <div
            id={id}
            role="grid"
            {...drag.events}
            aria-label={`Sơ đồ ghế phòng ${roomName}, ${rows} hàng, ${columns} cột, hàng A gần màn hình nhất`}
            aria-colcount={columns + 1}
            aria-rowcount={rows + 1}
            className={`mx-auto grid w-max gap-y-1.5 ${preview ? 'pr-6' : 'pr-11'}`}
            style={{ zoom: designer?.zoom, touchAction: designer?.fit ? 'none' : undefined, gridTemplateColumns: preview
              ? `1.5rem repeat(${columns}, clamp(2rem, (100cqw - 3.25rem) / ${columns}, 3.25rem))`
              : `2.75rem repeat(${columns}, 4rem)` }}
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
                <span role="columnheader" key={index} className="tabular">
                  {designer ? <button type="button" aria-label={`Chọn cột ${index + 1}`}
                    className="w-full rounded-seat py-1 hover:bg-aisle hover:text-lamp"
                    onClick={() => designer.onSelect({ top: 1, bottom: rows, left: index + 1, right: index + 1 })}>{index + 1}</button> : index + 1}
                </span>
              ))}
            </div>
            {Array.from({ length: rows }, (_, rIdx) => {
              const r = rIdx + 1
              return (
                <div role="row" key={r} className="col-span-full grid grid-cols-subgrid gap-x-1.5">
                  <span role="rowheader" className="sticky left-0 z-10 grid place-items-center bg-wall tabular text-caption font-semibold text-dust">
                    {designer ? <button type="button" aria-label={`Chọn hàng ${rowCode(r)}`}
                      className="size-full rounded-seat hover:bg-aisle hover:text-lamp"
                      onClick={() => designer.onSelect({ top: r, bottom: r, left: 1, right: columns })}>{rowCode(r)}</button> : rowCode(r)}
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
                        key={key} preview={preview} gridId={id} row={r} col={c} seat={seat} width={width}
                        pairPreview={pair && pairEnd && r >= pair.top && r <= pair.bottom && c >= pair.left && c <= pairEnd
                          ? pairHint : undefined}
                        selected={area ? r >= area.top && r <= area.bottom && c + width > area.left && c <= area.right : selected === key} duplicate={seat ? duplicates.has(seat.label.trim()) : false}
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
