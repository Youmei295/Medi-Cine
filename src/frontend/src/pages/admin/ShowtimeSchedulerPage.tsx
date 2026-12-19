import { useCallback, useEffect, useMemo, useState } from 'react'
import { useLocation } from 'react-router'
import { getAdminShowtimeApi, listReferenceMoviesApi, listReferenceRoomsApi } from '../../api/adminShowtimes'
import { Button, EmptyState, ErrorState, LoadingSkeleton, Notice } from '../../components/ui'
import { useCreateShortcut } from '../../hooks/useCreateShortcut'
import { dateKey, formatShortDate, formatTime } from '../../lib/format'
import { fold } from '../../lib/movieFilters'
import { usePageTitle } from '../../lib/pageTitle'
import type { Movie, Room, Showtime } from '../../types/api'
import { CatalogueHeader, StatusTabs } from './CatalogueControls'
import { useCancellation, type Feedback } from './schedule/Cancellation'
import { DateNavigation } from './schedule/DateNavigation'
import { MovieSearch } from './schedule/MovieSearch'
import { ScheduleForm, type Editor } from './schedule/ScheduleForm'
import { ScheduleList, ShowDetails } from './schedule/ScheduleList'
import { Timeline } from './schedule/Timeline'
import { day, editable, labels, midnight, monday, phase, useSchedule, type Phase, type Schedule } from './schedule/schedule'
import { describeShowtimeError } from './schedule/errors'

const select = 'h-10 w-full min-w-0 rounded-control border border-seat-line bg-house px-3 text-sm'

export default function ShowtimeSchedulerPage() {
  usePageTitle('Lịch chiếu')
  const initialMovieId: string = useLocation().state?.movieId ?? ''
  const [clock, setClock] = useState(Date.now)
  const [date, setDate] = useState<string | undefined>(initialMovieId ? '' : undefined)
  const [timeline, setTimeline] = useState(() => !initialMovieId && window.matchMedia('(min-width: 1024px)').matches)
  const [movieId, setMovieId] = useState(initialMovieId)
  const [query, setQuery] = useState('')
  const [roomId, setRoomId] = useState('')
  const [format, setFormat] = useState('')
  const [status, setStatus] = useState<Phase | 'ALL'>('ALL')
  const [attempt, setAttempt] = useState(0)
  const [catalogue, setCatalogue] = useState<{ attempt: number; movies: Movie[]; rooms: Room[]; error?: string }>()
  const [feedback, setFeedback] = useState<Feedback | null>(null)
  const [editor, setEditor] = useState<Editor & { schedule: Schedule; week: string }>()
  const [details, setDetails] = useState<Showtime>()
  const [loadingEdit, setLoadingEdit] = useState(false)
  const refresh = useCallback(() => { setClock(Date.now()); setAttempt((n) => n + 1) }, [])
  const cancellation = useCancellation(refresh, setFeedback)

  useEffect(() => {
    const timer = window.setInterval(() => setClock(Date.now()), 15_000)
    return () => window.clearInterval(timer)
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    Promise.all([listReferenceMoviesApi(controller.signal), listReferenceRoomsApi(controller.signal)])
      .then(([movies, rooms]) => {
        if (!controller.signal.aborted) setCatalogue({ attempt, movies, rooms })
      }).catch((err) => {
        if (!controller.signal.aborted) setCatalogue({ attempt, movies: [], rooms: [], error: describeShowtimeError(err).message })
      })
    return () => controller.abort()
  }, [attempt])

  const focus = date ?? dateKey(new Date(clock))
  const week = focus ? monday(focus) : ''
  // One extra day covers cleaning and conflicts for late Sunday screenings.
  const result = useSchedule(week, 8, attempt)
  const schedule = result?.data
  const now = clock + (schedule?.clockOffset ?? 0)
  const today = dateKey(new Date(now))
  const movies = useMemo(() => catalogue?.movies ?? [], [catalogue])
  const rooms = catalogue?.rooms ?? []
  const movieById = useMemo(() => new Map(movies.map((m) => [m.id, m])), [movies])
  const nameOf = (s: Showtime) => s.roomName ?? rooms.find((r) => r.id === s.roomId)?.name ?? 'Phòng chưa có tên'
  const error = result?.error || (catalogue?.attempt === attempt && catalogue.error)
  const ready = !!schedule && catalogue?.attempt === attempt && !error
  const active = rooms.filter((r) => r.operationalStatus === 'ACTIVE')
  // A film without an announced length has no end time, so it cannot be scheduled yet.
  const films = movies.filter((m) => m.status !== 'INACTIVE' && m.durationMinutes !== null)
  const canCreate = ready && active.some((room) => films.some((m) => m.supportedFormats.includes(room.format)))
  const hasFilters = !!(query || movieId || roomId || format || status !== 'ALL')
  const needle = fold(query.trim())
  const roomMatches = (room: Room) => (!roomId || room.id === roomId) && (!format || room.format === format)
  const filtered = (schedule?.items ?? []).filter((s) =>
    (!roomId || s.roomId === roomId) && (!format || s.format === format) &&
    (movieId ? s.movieId === movieId : !needle || fold(movieById.get(s.movieId)?.title ?? '').includes(needle)))
  const matches = (s: Showtime) => status === 'ALL' || phase(s, now) === status
  const counts = new Map<string, number>()
  if (week) {
    for (const s of filtered) {
      if (!matches(s)) continue
      const key = dateKey(s.startsAt)
      counts.set(key, (counts.get(key) ?? 0) + 1)
      // The timeline also shows the previous day's occupied minutes after midnight.
      if (timeline) {
        for (let next = midnight(key) + day; next < Date.parse(s.occupiedUntil); next += day) {
          const carry = dateKey(new Date(next))
          counts.set(carry, (counts.get(carry) ?? 0) + 1)
        }
      }
    }
  }
  const start = focus ? midnight(focus) : 0
  const onDate = filtered.filter((s) => !focus || (timeline
    ? Date.parse(s.startsAt) < start + day && Date.parse(s.occupiedUntil) > start
    : dateKey(s.startsAt) === focus))
  const shows = onDate.filter(matches)
  const tabs = [
    { value: 'ALL' as const, label: 'Tất cả', total: onDate.length },
    ...(Object.keys(labels) as Phase[]).map((value) => ({
      value, label: labels[value], total: onDate.filter((s) => phase(s, now) === value).length,
    })),
  ]

  function clear() {
    setStatus('ALL')
    setQuery('')
    setRoomId('')
    setFormat('')
    setMovieId('')
  }

  function create(options: Partial<Editor> = {}) {
    if (!canCreate || !schedule) return
    setFeedback(null)
    setDetails(undefined)
    const suggestions = needle ? films.filter((m) => fold(m.title).includes(needle)) : []
    const selected = movieId || (suggestions.length === 1 ? suggestions[0].id : '')
    setEditor({ date: focus || today, movieId: selected, roomId, ...options, schedule, week })
  }
  useCreateShortcut(canCreate, create)

  async function edit(show: Showtime) {
    if (!schedule) return
    setLoadingEdit(true)
    setFeedback(null)
    setDetails(undefined)
    try {
      const fresh = await getAdminShowtimeApi(show.id)
      if (!editable(fresh, Date.now() + (schedule?.clockOffset ?? 0))) {
        setEditor(undefined)
        refresh()
        setFeedback({ tone: 'error', title: 'Suất chiếu đã thay đổi', message: 'Không thể chỉnh sửa suất đã bắt đầu hoặc đã đóng.' })
      } else setEditor({ date: focus, existing: fresh, schedule, week })
    } catch (e) {
      setFeedback({ tone: 'error', ...describeShowtimeError(e) })
    } finally {
      setLoadingEdit(false)
    }
  }

  const actions = {
    now, busy: loadingEdit || !!cancellation.impactLoadingId, canCreate,
    polling: cancellation.polling, check: cancellation.checkCancellationAgain,
    details: setDetails, edit, copy: (copy: Showtime) => create({ copy }),
    cancel: (s: Showtime) => { setDetails(undefined); void cancellation.openCancelFlow(s) },
  }
  const target = cancellation.cancelTarget
  const tracks = rooms.filter(roomMatches)

  return (
    <div className="min-w-0 space-y-5">
      <CatalogueHeader title="Lịch chiếu" count={ready ? shows.length : undefined} unit="suất chiếu"
        loading={!ready && !error} onRefresh={refresh} createId="admin-showtime-create"
        createLabel="Thêm suất chiếu" onCreate={() => create()} createDisabled={!canCreate} />
      {feedback && <Notice tone={feedback.tone} title={feedback.title}>{feedback.message}</Notice>}
      <DateNavigation date={focus} today={today} counts={ready ? counts : undefined} timeline={timeline}
        onDate={(value) => { setDate(value); if (!value) setTimeline(false) }}
        onView={(value) => { setTimeline(value); if (value && !focus) setDate(today) }} />
      {error ? <ErrorState title="Không tải được lịch chiếu" description={error} onRetry={refresh} />
        : !ready ? <LoadingSkeleton rows={5} label="Đang tải lịch chiếu" /> : (
          <>
            {!canCreate && <p className="text-dust">Cần phim và phòng hoạt động có cùng định dạng để xếp lịch.</p>}
            <div className="space-y-3">
              <StatusTabs compact prefix="admin-showtimes" statuses={tabs} status={status} onStatus={setStatus} />
              <div className="flex flex-wrap items-center gap-2">
                <div className="min-w-0 basis-full sm:flex-1">
                  <MovieSearch id="admin-showtimes-movie" movies={movies} query={query} value={movieId}
                    onChange={(id, text) => { setMovieId(id); setQuery(text) }} />
                </div>
                <select className={`${select} flex-[1_1_9.5rem] sm:max-w-56`} aria-label="Phòng chiếu" name="roomId" id="admin-showtimes-room"
                  value={roomId} onChange={(e) => setRoomId(e.target.value)}>
                  <option value="">Tất cả phòng</option>
                  {rooms.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
                </select>
                <select className={`${select} flex-[1_1_7.5rem] sm:max-w-48`} aria-label="Định dạng" name="format" id="admin-showtimes-format"
                  value={format} onChange={(e) => setFormat(e.target.value)}>
                  <option value="">Định dạng</option>
                  {['2D', '3D', 'IMAX'].map((fmt) => <option key={fmt}>{fmt}</option>)}
                </select>
                {hasFilters && <Button variant="ghost" size="sm" className="max-sm:basis-full" onClick={clear}>Xoá bộ lọc</Button>}
              </div>
            </div>
            {timeline && tracks.length ? (
              <Timeline date={focus} rooms={tracks} movies={movieById} now={now} shows={schedule.items}
                visible={new Set(shows.map((s) => s.id))} onDetails={setDetails} canCreate={canCreate}
                onCreate={(room, time) => create({ roomId: room.id, time })} />
            ) : shows.length ? (
              <ScheduleList shows={shows} movies={movieById} nameOf={nameOf} actions={actions} allDates={!focus} />
            ) : (
              <EmptyState illustration={hasFilters ? 'search' : 'schedule'} title={hasFilters ? 'Không có suất chiếu khớp bộ lọc' : 'Chưa có suất chiếu'}
                description="Thử chọn ngày khác hoặc thêm suất chiếu."
                action={canCreate && <Button id="admin-showtime-create-empty" onClick={() => create()}>Thêm suất chiếu</Button>} />
            )}
          </>
        )}
      {details && <ShowDetails show={details} movie={movieById.get(details.movieId)} room={nameOf(details)}
        actions={actions} onClose={() => setDetails(undefined)} />}
      {editor && <ScheduleForm key={editor.existing?.version ?? 'create'} editor={editor} movies={films} rooms={active}
        week={editor.week} schedule={editor.schedule} now={now} onClose={() => setEditor(undefined)} onReload={edit}
        onSaved={(s) => {
          setEditor(undefined)
          setFeedback({ tone: 'success', title: editor.existing ? 'Đã cập nhật suất chiếu' : 'Đã tạo suất chiếu',
            message: `${nameOf(s)} · ${formatTime(s.startsAt)} ngày ${formatShortDate(s.startsAt)}` })
          refresh()
        }} />}
      {cancellation.dialog(target ? movieById.get(target.movieId)?.title ?? '' : '', target ? nameOf(target) : '')}
    </div>
  )
}
