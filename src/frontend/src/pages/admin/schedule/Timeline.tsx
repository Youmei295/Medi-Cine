import { useLayoutEffect, useRef, useState } from 'react'
import type { Movie, Room, Showtime } from '../../../types/api'
import { formatTime } from '../../../lib/format'
import { day, labels, midnight, minute, phase, timeOn, type Phase } from './schedule'

const colors: Record<Phase, string> = {
  ACTIVE: 'border-moss bg-moss/15 text-moss',
  DRAFT: 'border-seat-line bg-aisle text-dust',
  PLAYING: 'border-lamp bg-lamp/15 text-lamp',
  COMPLETED: 'border-dust/60 bg-aisle/60 text-dust',
  CANCELLED: 'border-velvet bg-velvet/10 text-velvet',
}
const stripes = { backgroundImage: 'repeating-linear-gradient(-45deg,transparent 0 3px,var(--color-seat-line) 3px 5px)' }
const percent = (ms: number) => `${ms / day * 100}%`

interface Props {
  date: string
  now: number
  rooms: Room[]
  movies: Map<string, Movie>
  shows: Showtime[]
  visible: Set<string>
  onDetails: (show: Showtime) => void
  onCreate: (room: Room, time: string) => void
  canCreate: boolean
}

function Track({ room, shows, now, movies, visible, date, onCreate, onDetails, canCreate }: Omit<Props, 'rooms'> & { room: Room }) {
  const [cursor, setCursor] = useState<number>()
  const start = midnight(date)
  const occupied = shows.filter((s) => s.status !== 'CANCELLED')
  const cancelled = shows.filter((s) => s.status === 'CANCELLED' && visible.has(s.id))
  const enabled = canCreate && room.operationalStatus === 'ACTIVE'
  function free(time: number) {
    return enabled && time > now && time < start + day && !occupied.some((s) => time >= Date.parse(s.startsAt) && time < Date.parse(s.occupiedUntil))
  }
  function slot(e: React.MouseEvent<HTMLDivElement>) {
    const rect = e.currentTarget.getBoundingClientRect()
    const time = start + Math.floor((e.clientX - rect.left) / rect.width * 96) * 15 * minute
    return free(time) ? time : undefined
  }
  return (
    <div className="flex border-t border-aisle bg-house">
      <div className="sticky left-0 z-10 flex w-32 shrink-0 flex-col justify-center border-r border-aisle bg-wall px-3 py-3 text-sm">
        <strong className="wrap-anywhere">{room.name}</strong>
        <span className="text-caption text-dust">{room.format}{room.operationalStatus !== 'ACTIVE' && ' · Không xếp lịch'}</span>
      </div>
      <div className="min-w-0 flex-1">
        <div data-track={room.id} className={`relative h-24 ${cursor !== undefined ? 'cursor-pointer' : ''}`}
          style={{ backgroundImage: 'linear-gradient(to right,var(--color-aisle) 1px,transparent 1px)', backgroundSize: 'calc(100% / 24) 100%' }}
          onMouseMove={(e) => setCursor(slot(e))} onMouseLeave={() => setCursor(undefined)}
          onClick={(e) => {
            const time = slot(e)
            if (time !== undefined) onCreate(room, formatTime(new Date(time).toISOString()))
          }}>
          {cursor !== undefined && free(cursor) && (
            <span aria-hidden className="pointer-events-none absolute top-7 -translate-x-1/2 rounded-control border border-dashed border-lamp bg-house px-2 py-1 text-sm text-lamp"
              style={{ left: percent(cursor - start) }}>+ {formatTime(new Date(cursor).toISOString())}</span>
          )}
          {occupied.map((s) => {
            const left = Math.max(start, Date.parse(s.startsAt))
            const right = Math.min(start + day, Date.parse(s.occupiedUntil))
            const end = Math.max(left, Math.min(right, Date.parse(s.endsAt)))
            const state = phase(s, now)
            const title = movies.get(s.movieId)?.title ?? 'Phim chưa có tên'
            const times = `${timeOn(s.startsAt, date)} – ${timeOn(s.endsAt, date)}`
            const name = `${title} · ${room.name} · ${times} · ${labels[state]} · Dọn đến ${timeOn(s.occupiedUntil, date)}`
            const hidden = !visible.has(s.id)
            return (
              <button key={s.id} aria-label={hidden ? 'Phòng đã có lịch ngoài bộ lọc' : name} title={hidden ? 'Phòng đã có lịch ngoài bộ lọc' : name}
                className={`absolute inset-y-3 flex min-w-0 overflow-hidden rounded-seat border-l-[3px] text-left focus-visible:-outline-offset-2 ${hidden ? 'cursor-not-allowed border-seat-line bg-aisle/60' : colors[state]}`}
                style={{ left: percent(left - start), width: percent(right - left) }} disabled={hidden}
                onClick={(event) => { event.stopPropagation(); onDetails(s) }}>
                <span className="flex min-w-0 flex-col justify-center overflow-hidden" style={{ width: `${100 * (end - left) / (right - left)}%` }}>
                  <strong className="truncate px-2 text-sm">{hidden ? 'Đã có lịch' : title}</strong>
                  {!hidden && <span className="tabular truncate px-2 text-caption">{times}</span>}
                </span>
                {right > end && <span data-cleaning className="h-full flex-1" style={stripes} />}
              </button>
            )
          })}
        </div>
        {cancelled.map((s) => (
          <button key={s.id} onClick={() => onDetails(s)} className="sticky left-32 mb-2 ml-2 block max-w-64 truncate text-caption text-velvet underline">
            Đã huỷ · {timeOn(s.startsAt, date)} · {movies.get(s.movieId)?.title}
          </button>
        ))}
      </div>
    </div>
  )
}

export function Timeline({ rooms, ...props }: Props) {
  const { date, now, shows, visible } = props
  const start = midnight(date)
  const scroll = useRef<HTMLDivElement>(null)
  const onDay = shows.filter((s) => Date.parse(s.startsAt) < start + day && Date.parse(s.occupiedUntil) > start)
  const first = onDay.find((s) => visible.has(s.id))
  const anchor = first ? Date.parse(first.startsAt) : now >= start && now < start + day ? now : start + 8 * 60 * minute
  const hour = Math.max(0, Math.floor((anchor - start) / (60 * minute)) - 1)
  useLayoutEffect(() => {
    const node = scroll.current!
    node.scrollLeft = (node.scrollWidth - 128) * hour / 24
  }, [date, hour])

  return (
    <section className="min-w-0 space-y-3" aria-label="Lịch theo phòng">
      <div ref={scroll} tabIndex={0} aria-label="Cuộn ngang xem lịch trong ngày" className="overflow-x-auto rounded-panel border border-aisle">
        <div className="relative min-w-[164rem]">
          <div className="flex items-center bg-wall text-caption font-semibold text-dust">
            <div className="sticky left-0 z-20 w-32 bg-wall p-3">Phòng chiếu</div>
            {Array.from({ length: 24 }, (_, h) => <span className="flex-1 pl-2 tabular-nums" key={h}>{String(h).padStart(2, '0')}:00</span>)}
          </div>
          {rooms.map((room) => <Track key={room.id} {...props} room={room} shows={onDay.filter((s) => s.roomId === room.id)} />)}
          {now >= start && now < start + day && (
            <div aria-hidden className="pointer-events-none absolute inset-y-0 right-0 left-32">
              <div data-now className="absolute inset-y-0 w-px bg-velvet" style={{ left: percent(now - start) }}>
                <span className="absolute top-0 -translate-x-1/2 rounded-b-seat bg-velvet px-1 text-xs font-semibold text-house">{formatTime(new Date(now).toISOString())}</span>
              </div>
            </div>
          )}
        </div>
      </div>
      <div className="flex flex-wrap gap-x-5 gap-y-2 text-caption text-dust">
        {(Object.keys(labels) as Phase[]).map((state) => <span key={state} className="flex items-center gap-2">
          <span className={`size-3 rounded-sm border ${colors[state]}`} />{labels[state]}</span>)}
        <span className="flex items-center gap-2"><span style={stripes} className="size-3" />Dọn phòng</span>
        <span className="flex items-center gap-2"><span className="h-4 w-px bg-velvet" />Hiện tại</span>
      </div>
      <p className="text-caption text-dust">Bấm vào khoảng trống để thêm suất theo mốc 15 phút. Các ô “Đã có lịch” vẫn chiếm phòng khi lọc.</p>
    </section>
  )
}
