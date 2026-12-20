import { useRef } from 'react'
import { formatDate, formatReleaseDate } from '../../../lib/format'
import { CatalogueIcon } from '../CatalogueControls'
import { instant, monday, shiftDate } from './schedule'

interface Props {
  date: string
  today: string
  onDate: (date: string) => void
  counts?: Map<string, number>
  timeline: boolean
  onView: (timeline: boolean) => void
}

const button = 'grid size-9 place-items-center rounded-control border border-seat-line text-dust hover:border-lamp hover:text-screen'
const days = ['T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'CN']

export function DateNavigation({ date, today, onDate, counts, timeline, onView }: Props) {
  const picker = useRef<HTMLInputElement>(null)
  const start = monday(date || today)
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm font-semibold">
        <div className="contents sm:flex sm:flex-wrap sm:items-center sm:gap-2">
          <div className="flex items-center gap-2">
            <button className={button} aria-label="Ngày trước" onClick={() => onDate(shiftDate(date || today, -1))}><CatalogueIcon name="prev" /></button>
            <div className="relative">
              <button className="flex h-9 items-center gap-2 hover:text-lamp" aria-label="Chọn ngày chiếu"
                onClick={() => picker.current?.showPicker()}>
                {date ? formatDate(instant(date)) : 'Tất cả ngày'}
                <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden><path d="m3 6 5 5 5-5" /></svg>
              </button>
              <input id="admin-showtimes-date" name="date" type="date" aria-label="Ngày chiếu" ref={picker}
                className="pointer-events-none absolute inset-0 h-full w-full opacity-0" tabIndex={-1}
                value={date} onChange={(e) => onDate(e.target.value)} />
            </div>
            <button className={button} aria-label="Ngày tiếp theo" onClick={() => onDate(shiftDate(date || today, 1))}><CatalogueIcon name="next" /></button>
          </div>
          <button className="h-9 rounded-control border border-seat-line px-3 hover:border-lamp" onClick={() => onDate(today)}>Hôm nay</button>
          {date && <button className="px-2 py-2 text-dust hover:text-screen" onClick={() => onDate('')}>Tất cả ngày</button>}
        </div>
        <div className="ml-auto flex rounded-control border border-seat-line p-1" role="group" aria-label="Chế độ xem">
          {['Danh sách', 'Timeline'].map((name, i) => (
            <button key={name} aria-pressed={timeline === !!i} onClick={() => onView(!!i)}
              className="rounded-seat px-3 py-1.5 text-dust hover:text-screen aria-pressed:bg-lamp aria-pressed:text-house">{name}</button>
          ))}
        </div>
      </div>
      {date && <div className="grid grid-cols-7 gap-1 rounded-panel border border-aisle bg-wall p-1 sm:gap-2 sm:p-2" role="group" aria-label="Lịch trong tuần">
        {days.map((label, i) => {
          const key = shiftDate(start, i)
          const total = counts?.get(key) ?? 0
          return <button key={key} aria-pressed={date === key} aria-current={today === key ? 'date' : undefined}
            aria-label={`${formatDate(instant(key))}${counts ? `, ${total} suất` : ''}`}
            onClick={() => onDate(key)}
            className="group flex flex-col items-center justify-center gap-0.5 rounded-control py-2 text-xs text-dust hover:bg-aisle aria-pressed:bg-lamp aria-pressed:text-house sm:text-sm">
            <span>{label}</span>
            <strong className="tabular text-sm text-screen group-aria-pressed:text-house sm:text-lg">
              <span className="sm:hidden">{key.slice(-2)}</span><span className="hidden sm:inline">{formatReleaseDate(key, true)}</span>
            </strong>
            <span className="text-xs tabular-nums">{counts ? total : '…'}<span className="hidden sm:inline"> suất</span></span>
          </button>
        })}
      </div>}
    </div>
  )
}
