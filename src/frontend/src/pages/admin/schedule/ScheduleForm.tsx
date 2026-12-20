import { useState, type ComponentProps, type FormEvent } from 'react'
import { createShowtimeApi, updateShowtimeApi } from '../../../api/adminShowtimes'
import { Button, Field, FormDialog, Input, Notice, Select } from '../../../components/ui'
import { dateKey, formatTime, formatShortDate } from '../../../lib/format'
import type { Movie, PricingCategory, Room, Showtime } from '../../../types/api'
import { instant, minute, prices, shiftDate, timeOn, useSchedule, type Schedule } from './schedule'
import { MovieSearch } from './MovieSearch'
import { describeShowtimeError, type ErrorBanner } from './errors'

export interface Editor {
  existing?: Showtime
  copy?: Showtime
  movieId?: string
  roomId?: string
  time?: string
  date: string
}

interface Props {
  editor: Editor
  movies: Movie[]
  rooms: Room[]
  schedule: Schedule
  week: string
  now: number
  onClose: () => void
  onSaved: (show: Showtime) => void
  onReload: (show: Showtime) => void
}

function defaults(editor: Editor, movies: Movie[], rooms: Room[], now: number) {
  const { existing, copy } = editor
  const source = existing ?? copy
  const today = dateKey(new Date(now))
  const next = new Date((Math.floor(now / (15 * minute)) + 1) * 15 * minute)
  let date = editor.date >= today ? editor.date : today
  let time = editor.time ?? '19:00'
  if (source) {
    time = formatTime(source.startsAt)
    const original = dateKey(source.startsAt)
    if (existing) date = original
    else if (date === original || Date.parse(instant(date, time)) <= now) date = shiftDate(date, 1)
  } else if (Date.parse(instant(date, time)) <= now) {
    date = dateKey(next)
    time = formatTime(next.toISOString())
  }
  const room = rooms.find((r) => r.id === (source?.roomId ?? editor.roomId))
  const movie = movies.find((m) => m.id === (source?.movieId ?? editor.movieId))
  const compatible = room && (!movie || movie.supportedFormats.includes(room.format))
  const preferRoom = !!editor.time && !!room
  return {
    date, time, query: '', movieId: preferRoom && !compatible ? '' : movie?.id ?? '',
    roomId: compatible || preferRoom ? room!.id : '',
    pricing: source?.pricingCategory ?? 'WEEKDAY',
    status: source?.status === 'DRAFT' ? 'DRAFT' : 'ACTIVE',
  }
}

// Preserve the browser picker and keyboard editing, independent of the browser's display locale.
function LocalInput({ type, value, ...props }: ComponentProps<typeof Input>) {
  const text = type === 'date' && value ? formatShortDate(instant(String(value))) : value
  return (
    <div className="relative">
      <Input {...props} type={type} value={value}
        className={`${props.className} peer [color-scheme:dark] ${value ? 'not-focus:text-transparent!' : ''}`} />
      <span aria-hidden className="pointer-events-none absolute bottom-0 left-4 flex h-11 items-center peer-focus:hidden">{text}</span>
    </div>
  )
}

export function ScheduleForm({ editor, movies, rooms, schedule, week, now, onClose, onSaved, onReload }: Props) {
  const { existing, copy } = editor
  const [form, set] = useState(() => defaults(editor, movies, rooms, now))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<ErrorBanner>()
  const movie = movies.find((m) => m.id === form.movieId)
  const compatible = rooms.filter((r) => !movie || movie.supportedFormats.includes(r.format))
  const room = compatible.find((r) => r.id === form.roomId)
  const startsAt = instant(form.date, form.time)
  const start = Date.parse(startsAt)
  const end = start + (movie?.durationMinutes ?? 0) * minute
  const covered = !week || (form.date >= week && form.date < shiftDate(week, 7))
  const extra = useSchedule(!covered && form.date ? form.date : null, 2, 0)
  const data = covered ? schedule : extra?.data
  const cleaning = data?.cleaning ?? null
  const until = end + (cleaning ?? 0) * minute
  const valid = !!form.date && !!form.time && Number.isFinite(start)
  const clash = movie && room && valid && data?.items.find((s) =>
    s.id !== existing?.id && s.status !== 'CANCELLED' && s.roomId === room.id &&
    Date.parse(s.startsAt) < until && Date.parse(s.occupiedUntil) > start)
  const fields = error?.fields

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!movie || !room || !valid || start <= now) {
      setError({ code: 'INVALID', title: 'Kiểm tra thông tin suất chiếu', message: 'Chọn phim, phòng phù hợp và giờ bắt đầu trong tương lai.',
        fields: { movieId: !movie ? 'Chọn phim trong danh sách.' : undefined, roomId: !room ? 'Chọn phòng chiếu.' : undefined,
          time: !valid || start <= now ? 'Chọn ngày và giờ trong tương lai.' : undefined } })
      return
    }
    setBusy(true)
    setError(undefined)
    const input = { movieId: movie.id, roomId: room.id, startsAt, pricingCategory: form.pricing }
    try {
      const saved = existing
        ? await updateShowtimeApi(existing.id, { ...input, expectedVersion: existing.version,
            ...(existing.status === 'DRAFT' && form.status === 'ACTIVE' ? { status: 'ACTIVE' as const } : {}) })
        : await createShowtimeApi({ ...input, status: form.status === 'DRAFT' ? 'DRAFT' : 'ACTIVE' })
      onSaved(saved)
    } catch (e) {
      setError(describeShowtimeError(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <FormDialog title={existing ? 'Chỉnh sửa suất chiếu' : copy ? 'Nhân bản suất chiếu' : 'Thêm suất chiếu'}
      closeId="admin-showtime-close" cancelId="admin-showtime-close-form" submitId="admin-showtime-save"
      busy={busy} onSubmit={submit} onClose={onClose} submitLabel={existing ? 'Lưu thay đổi' : 'Tạo suất chiếu'}>
      {error && <Notice tone="error" title={error.title} action={existing && error.code === 'VERSION_CONFLICT'
        ? <Button variant="secondary" size="sm" onClick={() => onReload(existing)}>Tải lại suất chiếu mới nhất</Button> : undefined}>
        {error.message}
      </Notice>}
      <MovieSearch id="admin-showtime-movie" movies={movies} required error={fields?.movieId} value={form.movieId} query={form.query}
        onChange={(movieId, query) => {
          const selected = movies.find((m) => m.id === movieId)
          const keep = !selected || (room && selected.supportedFormats.includes(room.format))
          set({ ...form, movieId, query, roomId: keep ? form.roomId : '' })
        }} />
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="admin-showtime-room" label="Phòng chiếu" required error={fields?.roomId || (movie && !compatible.length ? 'Không có phòng phù hợp.' : undefined)}>
          <Select name="roomId" value={form.roomId} onChange={(e) => set({ ...form, roomId: e.target.value })}>
            <option value="">Chọn phòng</option>
            {compatible.map((r) => <option key={r.id} value={r.id}>{r.name} · {r.format}</option>)}
          </Select>
        </Field>
        <Field id="admin-showtime-pricing" label="Khung giá" required error={fields?.pricingCategory}>
          <Select name="pricingCategory" value={form.pricing} onChange={(e) => set({ ...form, pricing: e.target.value as PricingCategory })}>
            {Object.entries(prices).map(([key, title]) => <option key={key} value={key}>{title}</option>)}
          </Select>
        </Field>
        <Field id="admin-showtime-date" label="Ngày chiếu" required error={fields?.date}>
          <LocalInput type="date" name="date" min={dateKey(new Date(now))} value={form.date} onChange={(e) => set({ ...form, date: e.target.value })} />
        </Field>
        <Field id="admin-showtime-time" label="Giờ bắt đầu (UTC+7)" required error={fields?.time}>
          <LocalInput type="time" name="time" value={form.time} onChange={(e) => set({ ...form, time: e.target.value })} />
        </Field>
      </div>
      {movie && valid && (
        <div className="rounded-control border border-aisle bg-house p-3 text-center text-caption text-dust">
          <div className="relative grid grid-cols-3">
            <div className="absolute inset-x-[16%] top-3 border-t border-seat-line" />
            {[start, end, cleaning === null ? null : until].map((stamp, i) => (
              <div key={i} className="relative">
                <strong className="tabular bg-house px-1 text-base text-screen">{stamp ? timeOn(new Date(stamp).toISOString(), form.date) : '—'}</strong>
                <p>{['Bắt đầu', 'Kết thúc', 'Dọn xong'][i]}</p>
              </div>
            ))}
          </div>
          <p className="mt-2">{movie.durationMinutes} phút chiếu · {cleaning === null ? 'Chưa có thời gian dọn phòng' : `${cleaning} phút dọn phòng`}</p>
        </div>
      )}
      {clash && <p role="alert" className="text-sm text-lamp">Trùng lịch tại {room?.name} với suất {formatTime(clash.startsAt)} ngày {formatShortDate(clash.startsAt)}. Phòng trống lúc {timeOn(clash.occupiedUntil, form.date)}.</p>}
      {!covered && extra?.error && <p role="alert" className="text-sm text-lamp">Chưa tải được lịch để kiểm tra trùng giờ. Máy chủ sẽ kiểm tra khi lưu.</p>}
      {existing?.status !== 'ACTIVE' && (
        <fieldset id="admin-showtime-status" className="flex gap-6">
          <legend className="mb-2 font-semibold">Trạng thái</legend>
          {['DRAFT', 'ACTIVE'].map((status) => (
            <label key={status} className="flex items-center gap-2">
              <input type="radio" className="size-4 accent-lamp" name="status" value={status} checked={form.status === status}
                onChange={() => set({ ...form, status })} />{status === 'DRAFT' ? 'Bản nháp' : 'Mở bán'}
            </label>
          ))}
        </fieldset>
      )}
    </FormDialog>
  )
}
