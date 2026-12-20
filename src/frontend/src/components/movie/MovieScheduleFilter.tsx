import { useState } from 'react'
import MovieFilterMenu from './MovieFilterMenu'
import { dateKey } from '../../lib/format'
import { TIME_SLOTS, type TimeSlot } from '../../lib/showtimeFilters'

export default function MovieScheduleFilter({ date, time, update }: {
  date: string
  time: TimeSlot
  update: (key: string, values: string[]) => void
}) {
  const [referenceTime] = useState(Date.now)
  const today = dateKey(new Date(referenceTime))
  const tomorrow = dateKey(new Date(referenceTime + 86_400_000))
  const fieldClass = 'mt-2 h-11 w-full min-w-0 rounded-control border border-seat-line bg-house px-2 text-caption text-screen'
  return <MovieFilterMenu label="Lịch chiếu" count={Number(Boolean(date)) + Number(Boolean(time))} hint="Giờ Việt Nam" align="end-on-mobile">
    <div className="space-y-4 px-2 pb-2">
      <div>
        <label htmlFor="movies-date" className="text-caption font-semibold">Ngày chiếu</label>
        <div className="mt-2 flex gap-2">
          {[{ date: today, label: 'Hôm nay' }, { date: tomorrow, label: 'Ngày mai' }].map((day) =>
            <button key={day.date} type="button" aria-pressed={date === day.date} onClick={() => update('date', [day.date])}
              className={`min-h-9 flex-1 rounded-control border px-2 text-caption ${date === day.date ? 'border-lamp text-lamp' : 'border-seat-line text-screen hover:border-dust'}`}>{day.label}</button>,
          )}
        </div>
        <input id="movies-date" type="date" value={date} onChange={(e) => update('date', [e.target.value])} className={fieldClass} style={{ colorScheme: 'dark' }} />
        {date && <button type="button" onClick={() => update('date', [])} className="mt-2 min-h-8 text-caption text-dust underline underline-offset-4">Tất cả ngày</button>}
      </div>
      <div>
        <label htmlFor="movies-time" className="text-caption font-semibold">Khung giờ</label>
        <select id="movies-time" value={time} onChange={(e) => update('time', [e.target.value])} className={fieldClass}>
          <option value="">Tất cả khung giờ</option>
          {TIME_SLOTS.map((slot) => <option key={slot.value} value={slot.value}>{slot.label}</option>)}
        </select>
      </div>
    </div>
  </MovieFilterMenu>
}
