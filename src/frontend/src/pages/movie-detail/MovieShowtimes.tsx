import { useEffect, useMemo, useRef } from 'react'
import { Link, useSearchParams } from 'react-router'
import type { MovieDetails, ScreenFormat } from '../../types/api'
import { Icon } from '../../components/ui/Icon'
import { dateKey, formatReleaseDate, formatTime, formatWeekdayDay } from '../../lib/format'
import { matchesShowtime, readShowDate, readTimeSlot, TIME_SLOTS } from '../../lib/showtimeFilters'
import type { ShowtimeOption } from './useMovieDetail'

const FORMAT_ORDER: ScreenFormat[] = ['2D', '3D', 'IMAX']
/** One-line explanation of each format of the day (brief §4 screen 2, Alamo pattern §13). */
const FORMAT_NOTE: Record<ScreenFormat, string> = {
  '2D': 'hình ảnh phẳng, xem không cần kính.',
  '3D': 'hình ảnh nổi, xem bằng kính 3D.',
  IMAX: 'màn hình khổ lớn và âm thanh IMAX.',
}
const PARTS = [
  { slot: 'morning', name: 'Sáng', hours: 'Trước 12:00' },
  { slot: 'afternoon', name: 'Chiều', hours: '12:00 đến 18:00' },
  { slot: 'evening', name: 'Tối', hours: 'Từ 18:00' },
] as const
const WEEKDAYS = ['CN', 'Thứ 2', 'Thứ 3', 'Thứ 4', 'Thứ 5', 'Thứ 6', 'Thứ 7']
/** Below this many free seats a slot says "Chỉ còn". */
const FEW_SEATS = 10

/**
 * Showtimes of one movie (UC01, brief §4 screen 2): a strip of the days that have shows
 * (?date=YYYY-MM-DD), then the day's slots by morning, afternoon and evening. A slot opens
 * seat selection (UC02).
 */
export default function MovieShowtimes({ movie, options, today }: { movie: MovieDetails; options: ShowtimeOption[]; today: string }) {
  const [params, setParams] = useSearchParams()
  const time = readTimeSlot(params.get('time'))
  const selectedDate = readShowDate(params.get('date'))
  const selectedFormats = params.getAll('format').filter((format) => FORMAT_ORDER.some((value) => value === format))
  const change = (edit: (next: URLSearchParams) => void) =>
    setParams((prev) => {
      const next = new URLSearchParams(prev)
      edit(next)
      return next
    }, { replace: true, preventScrollReset: true })

  // Days that still have showtimes, in order (listShowtimes is sorted by start time).
  const days = useMemo(() => {
    const map = new Map<string, ShowtimeOption[]>()
    options.forEach((o) => {
      const key = dateKey(o.showtime.startsAt)
      map.set(key, [...(map.get(key) ?? []), o])
    })
    return [...map.entries()].map(([key, list]) => ({ key, list }))
  }, [options])

  const current = days.find((d) => d.key === selectedDate) ?? (selectedDate ? { key: selectedDate, list: [] as ShowtimeOption[] } : days[0])
  const matching = current?.list.filter((option) => matchesShowtime(option.showtime, current.key, time, selectedFormats)) ?? []

  return (
    <section aria-labelledby="showtimes-h" className="mx-auto w-full max-w-content px-4 pb-16 pt-14 sm:px-6 sm:pt-16">
      <h2 id="showtimes-h" className="display-wide heading-rule text-step-3 font-bold sm:text-step-4">
        Lịch chiếu
      </h2>

      {days.length === 0 ? (
        <NoShowtimes movie={movie} />
      ) : (
        <>
          <DateStrip days={days.map((d) => ({ key: d.key, count: d.list.length }))} current={current.key} today={today}
            onSelect={(key) => change((next) => next.set('date', key))} />

          <div className="mt-5 flex flex-wrap items-center gap-3">
            <label htmlFor="showtimes-time" className="text-caption text-dust">Khung giờ</label>
            <select id="showtimes-time" value={time}
              onChange={(e) => change((next) => (e.target.value ? next.set('time', e.target.value) : next.delete('time')))}
              className="h-11 max-w-full rounded-control border border-seat-line bg-house px-3 text-caption text-screen">
              <option value="">Tất cả khung giờ</option>
              {TIME_SLOTS.map((slot) => <option key={slot.value} value={slot.value}>{slot.label}</option>)}
            </select>
            {selectedFormats.map((format) => (
              <button key={format} type="button" aria-label={`Bỏ lọc ${format}`}
                className="min-h-9 rounded-full border border-lamp/30 px-3 text-caption text-lamp"
                onClick={() => change((next) => {
                  next.delete('format')
                  selectedFormats.filter((value) => value !== format).forEach((value) => next.append('format', value))
                })}>
                {format} <span aria-hidden="true">×</span>
              </button>
            ))}
            <span role="status" className="text-caption text-dust">{matching.length} suất phù hợp · Giờ Việt Nam</span>
          </div>

          {movie.releaseDate && current.key < movie.releaseDate && matching.length > 0 && (
            <p className="mt-5 flex items-center gap-2 text-sky">
              <Icon name="calendar" />
              <span>Suất chiếu sớm. Phim khởi chiếu chính thức ngày {formatReleaseDate(movie.releaseDate)}.</span>
            </p>
          )}

          {matching.length ? (
            <DayShowtimes key={current.key} list={matching}
              dayLabel={current.key === today ? 'hôm nay' : formatWeekdayDay(`${current.key}T12:00:00+07:00`)} />
          ) : (
            <div className="mt-6 rounded-panel border border-aisle bg-wall p-5">
              <p>Không có suất chiếu phù hợp ngày {formatReleaseDate(current.key)}.</p>
              <p className="mt-2 text-caption text-dust">Chọn ngày khác hoặc bỏ điều kiện khung giờ, định dạng.</p>
              {(time || selectedFormats.length > 0) && (
                <button type="button" className="mt-3 min-h-11 text-caption text-lamp underline underline-offset-4"
                  onClick={() => change((next) => {
                    next.delete('time')
                    next.delete('format')
                  })}>
                  Xóa lọc suất chiếu
                </button>
              )}
            </div>
          )}

          <p className="mt-6 max-w-prose text-pretty text-caption text-dust">
            Giá vé tuỳ loại ghế và ngày chiếu, hiện ở bước chọn ghế. Suất đã bắt đầu không còn trong danh sách.
          </p>
        </>
      )}
    </section>
  )
}

/** One column per day with shows; a lamp line under the open day. Scrolls sideways when 14 days do not fit. */
function DateStrip({ days, current, today, onSelect }: {
  days: { key: string; count: number }[]
  current: string
  today: string
  onSelect: (key: string) => void
}) {
  const scroller = useRef<HTMLDivElement>(null)
  const index = days.findIndex((d) => d.key === current)

  // A day opened from a link may sit outside the visible part on a phone.
  useEffect(() => {
    const box = scroller.current
    const day = box?.querySelector<HTMLElement>('[aria-pressed="true"]')
    if (!box || !day) return
    const left = day.offsetLeft
    if (left < box.scrollLeft || left + day.offsetWidth > box.scrollLeft + box.clientWidth)
      box.scrollLeft = left - (box.clientWidth - day.offsetWidth) / 2
  }, [current])

  return (
    <div ref={scroller} className="relative -mx-4 mt-6 overflow-x-auto border-b border-aisle px-4 [scrollbar-width:none] sm:mx-0 sm:px-0 [&::-webkit-scrollbar]:hidden">
      <ul
        aria-label="Chọn ngày chiếu"
        className="relative grid auto-cols-fr grid-flow-col"
        style={{ minWidth: `${days.length * 4.25}rem`, maxWidth: `${days.length * 5.125}rem` }}
      >
        {days.map((d) => {
          const selected = d.key === current
          return (
            <li key={d.key}>
              <button
                type="button"
                data-showtime-day={d.key}
                aria-pressed={selected}
                onClick={() => onSelect(d.key)}
                // The focus ring sits inside: the strip clips what leaves it.
                className={`grid min-h-16 w-full content-center justify-items-center rounded-t-control transition-colors duration-150 focus-visible:-outline-offset-4 ${
                  selected ? 'bg-wall text-screen' : 'text-dust hover:bg-wall'
                }`}
              >
                <span className="whitespace-nowrap text-caption">{d.key === today ? 'Hôm nay' : WEEKDAYS[new Date(`${d.key}T00:00:00Z`).getUTCDay()]}</span>
                <span className="tabular font-display text-step-0 font-bold text-screen">{formatReleaseDate(d.key, true)}</span>
                <span className="sr-only">, {d.count} suất</span>
              </button>
            </li>
          )
        })}
        {index >= 0 && (
          <li
            aria-hidden="true"
            className="pointer-events-none absolute bottom-0 left-0 h-[3px] bg-lamp transition-transform duration-300 ease-(--ease-enter) motion-reduce:transition-none"
            style={{ width: `${100 / days.length}%`, transform: `translateX(${index * 100}%)` }}
          />
        )}
      </ul>
    </div>
  )
}

/** One day's slots by part of the day, then what each format of the day means. */
function DayShowtimes({ list, dayLabel }: { list: ShowtimeOption[]; dayLabel: string }) {
  const parts = PARTS.map((part) => ({ ...part, list: list.filter((o) => matchesShowtime(o.showtime, '', part.slot)) }))
    .filter((part) => part.list.length > 0)
  const formats = FORMAT_ORDER.filter((f) => list.some((o) => o.showtime.format === f))
  return (
    // Remounted per day (keyed by the caller): the whole list swaps in once, no per-slot stagger.
    <div className="mt-4 animate-list-in">
      {parts.map((part) => (
        <div key={part.slot} className="grid gap-3 border-b border-aisle py-5 md:grid-cols-[7rem_minmax(0,1fr)] md:gap-6">
          <h3 className="flex items-baseline gap-2 font-semibold md:block md:pt-3">
            {part.name}
            <span className="tabular block text-caption font-normal text-dust">{part.hours}</span>
          </h3>
          <ul className="grid grid-cols-2 gap-3 sm:grid-cols-[repeat(auto-fill,minmax(10.5rem,1fr))]">
            {part.list.map((o) => (
              <li key={o.showtime.id}>
                <Slot option={o} dayLabel={dayLabel} />
              </li>
            ))}
          </ul>
        </div>
      ))}
      <ul className="mt-5 grid gap-1 text-caption text-dust">
        {formats.map((format) => (
          <li key={format}>
            <span className="font-semibold text-screen">{format}</span>: {FORMAT_NOTE[format]}
          </li>
        ))}
      </ul>
    </div>
  )
}

function Slot({ option, dayLabel }: { option: ShowtimeOption; dayLabel: string }) {
  const { showtime, availableSeats, soldOut } = option
  const time = formatTime(showtime.startsAt)
  const end = formatTime(showtime.endsAt)
  const roomName = showtime.roomName?.trim()
  const few = availableSeats !== null && availableSeats < FEW_SEATS
  const seats = availableSeats === null ? '' : few ? `Chỉ còn ${availableSeats} ghế` : `Còn ${availableSeats} ghế`
  const place = (
    <span className="mt-1.5 block wrap-anywhere text-caption">
      <span className="font-bold">{showtime.format}</span>
      {roomName && `, ${roomName}`}
    </span>
  )

  // Sold out: not a link, and says so in words (not colour alone, brief §4 screen 2).
  if (soldOut)
    return (
      <p className="h-full rounded-panel border border-dashed border-seat-line px-3 pb-3.5 pt-3 sm:px-4 text-dust">
        <span className="flex flex-wrap items-baseline gap-x-2">
          <span className="tabular font-display text-step-2 font-bold leading-tight line-through decoration-1">{time}</span>
          <span className="tabular text-caption">đến {end}</span>
        </span>
        {place}
        <span className="mt-0.5 block text-caption font-semibold text-screen">Hết vé</span>
      </p>
    )

  return (
    <Link
      data-showtime-time={time}
      data-showtime-date={dateKey(showtime.startsAt)}
      data-showtime-format={showtime.format}
      data-showtime-room={roomName}
      to={`/showtimes/${showtime.id}/seats`}
      aria-label={`Chọn ghế suất ${time} đến ${end} ${dayLabel}, ${showtime.format}${roomName ? `, ${roomName}` : ''}${seats ? `, ${seats.toLowerCase()} trống` : ''}`}
      className="group relative block h-full rounded-panel border border-seat-line bg-wall px-3 pb-3.5 pt-3 sm:px-4 transition-[transform,border-color,background-color] duration-150 ease-(--ease-enter) hover:-translate-y-0.5 hover:border-lamp hover:bg-raised active:translate-y-px active:scale-[.985]"
    >
      <span className="flex flex-wrap items-baseline gap-x-2">
        <span className="tabular font-display text-step-2 font-bold leading-tight">{time}</span>
        <span className="tabular text-caption text-dust">đến {end}</span>
      </span>
      {place}
      {seats && <span className={`tabular mt-0.5 block text-caption ${few ? 'font-semibold text-lamp' : 'text-dust'}`}>{seats}</span>}
    </Link>
  )
}

/** UC01 alt 1.2.2.2 (brief §6); coming-soon movies say when they open instead. */
function NoShowtimes({ movie }: { movie: MovieDetails }) {
  const soon = movie.status === 'COMING_SOON'
  return (
    <div className="mt-6 max-w-prose rounded-panel border border-aisle bg-wall p-6">
      <p className="text-step-1 font-semibold">
        {soon
          ? movie.releaseDate ? `Phim khởi chiếu ngày ${formatReleaseDate(movie.releaseDate)}` : 'Khởi chiếu chưa công bố'
          : 'Phim chưa có suất chiếu'}
      </p>
      <p className="mt-2 text-dust">
        {soon ? 'Lịch chiếu sẽ hiện ở đây khi rạp mở bán vé.' : 'Các suất mới sẽ hiện ở đây khi rạp xếp lịch.'}
      </p>
      <Link to="/movies" className="mt-5 inline-block text-screen underline decoration-seat-line underline-offset-4 hover:decoration-lamp">
        Xem phim đang chiếu
      </Link>
    </div>
  )
}
