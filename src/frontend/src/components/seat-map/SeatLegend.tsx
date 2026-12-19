import type { SeatType } from '../../types/api'
import { formatVnd } from '../../lib/format'
import SeatGlyph from './SeatGlyph'
import { SEAT_TYPE_LABEL, seatSpan, type SeatVisualState } from './seatVisual'

const STATES: { state: SeatVisualState; label: string }[] = [
  { state: 'available', label: 'Trống' },
  { state: 'selected', label: 'Bạn đang chọn' },
  { state: 'held', label: 'Người khác đang giữ' },
  { state: 'sold', label: 'Đã bán' },
  { state: 'off', label: 'Tạm ngưng' },
]

/** What each drawing on the map means; sits under the map. */
export function SeatStateLegend() {
  return (
    <ul aria-label="Trạng thái ghế" className="flex flex-wrap justify-center gap-x-5 gap-y-2 text-caption text-dust">
      {STATES.map(({ state, label }) => (
        <li key={state} className="flex items-center gap-2">
          <SeatGlyph type="REGULAR" state={state} className="size-6 shrink-0" />
          {label}
        </li>
      ))}
    </ul>
  )
}

/**
 * Seat types with the price the server sent for this showtime. Pressing a card makes that
 * type stand out on the map (the others dim); pressing it again clears it.
 */
export function SeatTypeCards({ prices, active, onToggle }: {
  prices: Partial<Record<SeatType, number>>
  active: SeatType | null
  onToggle: (type: SeatType) => void
}) {
  const types = (Object.keys(SEAT_TYPE_LABEL) as SeatType[]).filter((type) => prices[type] !== undefined)
  if (types.length === 0) return null
  return (
    <div role="group" aria-label="Loại ghế và giá, bấm để làm nổi trên sơ đồ" className="flex gap-2 sm:gap-3">
      {types.map((type) => (
        <button
          key={type}
          type="button"
          data-seat-type={type}
          aria-pressed={active === type}
          onClick={() => onToggle(type)}
          className={`flex min-w-0 flex-1 flex-col items-start gap-1.5 rounded-panel border bg-wall px-2.5 py-2 text-left transition-colors duration-150 hover:bg-raised sm:flex-row sm:items-center sm:gap-3 sm:px-4 ${active === type ? 'border-lamp ring-1 ring-inset ring-lamp' : 'border-seat-line'}`}
        >
          <SeatGlyph type={type} state="available" className={`h-8 shrink-0 ${seatSpan(type) === 2 ? 'w-16' : 'w-8'}`} />
          <span className="min-w-0 max-w-full leading-snug">
            <span className="block text-caption font-semibold sm:text-step-0">{SEAT_TYPE_LABEL[type]}</span>
            <span className="tabular block text-caption text-dust">
              {formatVnd(prices[type]!)}
              {seatSpan(type) === 2 && <>{' '}<span className="inline-block">(2 người)</span></>}
            </span>
          </span>
        </button>
      ))}
    </div>
  )
}
