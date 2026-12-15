import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react'
import {
  cancelShowtimeApi,
  createShowtimeApi,
  getAdminShowtimeApi,
  getCancellationImpactApi,
  listAdminShowtimesApi,
  listReferenceMoviesApi,
  listReferenceRoomsApi,
  updateShowtimeApi,
} from '../../api/adminShowtimes'
import { ApiHttpError } from '../../api/client'
import { FormErrorSummary } from '../../components/ui/StateViews'
import {
  Button,
  CursorPagination,
  DataTable,
  EmptyState,
  ErrorState,
  Field,
  Input,
  LoadingSkeleton,
  Notice,
  Panel,
  Select,
  StatusBadge,
  Textarea,
  type Column,
} from '../../components/ui'
import { apiErrorSentence, getApiErrorMessage } from '../../lib/apiErrorMessages'
import { dateKey, formatDuration, formatTime, formatWeekdayDay } from '../../lib/format'
import { usePageTitle } from '../../lib/pageTitle'
import type {
  CancellationImpact,
  Movie,
  PricingCategory,
  Room,
  ScreenFormat,
  Showtime,
  ShowtimeStatus,
  ShowtimeUpdate,
} from '../../types/api'

const PAGE_SIZE = 20
const DEFAULT_CLEANING_MINUTES = 15
const CANCELLATION_POLL_MS = 5_000
const CANCELLATION_POLL_LIMIT_MS = 120_000
const FORMATS: ScreenFormat[] = ['2D', '3D', 'IMAX']

const PRICING_LABELS: Record<PricingCategory, string> = {
  WEEKDAY: 'Ngày thường',
  WEEKEND: 'Cuối tuần',
  EARLY: 'Suất sớm',
}

const SHOWTIME_STATUS_OPTIONS: { value: ShowtimeStatus; label: string }[] = [
  { value: 'DRAFT', label: 'Bản nháp' },
  { value: 'ACTIVE', label: 'Đang mở bán' },
  { value: 'CANCELLED', label: 'Đã huỷ' },
  { value: 'COMPLETED', label: 'Đã chiếu xong' },
]

interface ErrorBanner {
  code: string
  title: string
  message: string
  validation?: boolean
  fields?: Partial<Record<keyof FormValues | 'reason', string>>
}

interface FormValues {
  movieId: string
  roomId: string
  date: string
  time: string
  pricingCategory: PricingCategory
  createStatus: 'DRAFT' | 'ACTIVE'
  activateDraft: boolean
}

function vietnamTimeInput(iso: string): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: 'Asia/Ho_Chi_Minh',
  }).formatToParts(new Date(iso))
  const hour = parts.find((p) => p.type === 'hour')?.value ?? '09'
  const minute = parts.find((p) => p.type === 'minute')?.value ?? '00'
  return `${hour}:${minute}`
}

/** A showtime that has finished but the backend still lists as ACTIVE (it never marks it COMPLETED). */
function hasEnded(s: Showtime): boolean {
  return s.status === 'ACTIVE' && Date.parse(s.endsAt) <= Date.now()
}

function defaultTomorrowDate(): string {
  const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000)
  return dateKey(tomorrow)
}

function toVietnamRfc3339(date: string, time: string): string {
  return `${date}T${time}:00+07:00`
}

function previewSchedule(date: string, time: string, durationMinutes: number | null, cleaningMinutes: number): string | null {
  if (!date || !time || !durationMinutes) return null
  const start = new Date(toVietnamRfc3339(date, time))
  if (Number.isNaN(start.getTime())) return null
  const end = new Date(start.getTime() + durationMinutes * 60_000)
  const occupied = new Date(end.getTime() + cleaningMinutes * 60_000)
  return `Chiếu ${formatTime(start.toISOString())} đến ${formatTime(end.toISOString())}, chiếm phòng đến ${formatTime(occupied.toISOString())} (kèm ${cleaningMinutes} phút dọn phòng).`
}

const SHOWTIME_ERROR_COPY = {
  SCHEDULE_OVERLAP: ['Trùng lịch chiếu trong phòng', 'Giờ chiếu và thời gian dọn phòng trùng với suất khác. Chọn giờ bắt đầu hoặc phòng khác.'],
  SHOWTIME_HAS_RESERVATIONS: ['Suất chiếu đã có ghế được giữ hoặc đã bán', 'Nếu cần đổi phim, phòng, giờ chiếu hoặc khung giá, hãy huỷ suất chiếu này.'],
  SHOWTIME_TERMINAL: ['Suất chiếu đã kết thúc', 'Suất đã huỷ hoặc chiếu xong không thể sửa. Chọn suất khác.'],
  VERSION_CONFLICT: ['Suất chiếu vừa được người khác cập nhật', 'Tải lại để xem thông tin mới rồi sửa tiếp.'],
  PERMISSION_REQUIRED: ['Thiếu quyền huỷ suất chiếu', 'Liên hệ quản trị viên có quyền để kiểm tra ảnh hưởng hoặc huỷ suất.'],
  CANCELLATION_IMPACT_STALE: ['Thống kê ảnh hưởng đã thay đổi', 'Cập nhật lại số ghế và vé bị ảnh hưởng trước khi xác nhận huỷ.'],
  SHOWTIME_ALREADY_CANCELLED: ['Suất chiếu đã được huỷ trước đó', 'Làm mới danh sách để xem trạng thái mới nhất.'],
  SHOWTIME_COMPLETED: ['Suất chiếu đã chiếu xong', 'Chọn suất khác nếu cần huỷ.'],
} as const

function describeShowtimeError(err: unknown): ErrorBanner {
  const copy = getApiErrorMessage(err, {
    overrides: SHOWTIME_ERROR_COPY,
    fallback: ['Không thể thực hiện', 'Kiểm tra kết nối rồi thử lại.'],
  }) ?? { title: 'Không thể thực hiện', message: 'Thử lại thao tác.' }
  if (!(err instanceof ApiHttpError)) return { ...copy, code: 'UNKNOWN_ERROR' }
  if (err.status !== 422) return { ...copy, code: err.body.code }

  const fields: NonNullable<ErrorBanner['fields']> = {}
  for (const { field } of err.body.details) {
    switch (field) {
      case 'movieId': fields.movieId = 'Chọn phim đang có trong danh mục.'; break
      case 'roomId': fields.roomId = 'Chọn phòng chiếu phù hợp.'; break
      case 'startsAt':
        fields.date = 'Kiểm tra ngày chiếu.'
        fields.time = 'Kiểm tra giờ bắt đầu của suất chiếu.'
        break
      case 'pricingCategory': fields.pricingCategory = 'Chọn khung giá vé hợp lệ.'; break
      case 'status': fields.createStatus = 'Kiểm tra trạng thái mở bán.'; break
      case 'reason': fields.reason = 'Nhập lý do huỷ từ 1 đến 500 ký tự.'; break
    }
  }
  return { ...copy, code: err.body.code, validation: true, fields }
}

function CancellationMark({ completed }: { completed?: boolean }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" className="size-4 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <path d={completed ? 'm3.5 8.5 3 3L12.5 5' : 'M13.5 8a5.5 5.5 0 1 1-11 0 5.5 5.5 0 0 1 11 0ZM8 4.5V8l2 1.5'} />
    </svg>
  )
}

/**
 * FE-12 (UC09) — Quản lý lịch chiếu & Huỷ suất chiếu có cảnh báo (/admin/showtimes).
 * Kết nối listAdminShowtimes, createShowtime, getAdminShowtime, updateShowtime,
 * getCancellationImpact, cancelShowtime.
 */
export default function ShowtimeSchedulerPage() {
  usePageTitle('Quản lý lịch chiếu')

  // Reference catalogues (movies & rooms)
  const [movies, setMovies] = useState<Movie[]>([])
  const [rooms, setRooms] = useState<Room[]>([])

  // Server-side filters
  const [roomFilter, setRoomFilter] = useState('')
  // Opens on today's schedule (Vietnam date), so past sessions do not come first. Clearing the date lists every day.
  const [dateFilter, setDateFilter] = useState(() => dateKey(new Date()))
  const [movieFilter, setMovieFilter] = useState('')
  const [formatFilter, setFormatFilter] = useState<ScreenFormat | ''>('')
  const [statusFilter, setStatusFilter] = useState<ShowtimeStatus | ''>('')
  const [attempt, setAttempt] = useState(0)

  const filterKey = `${roomFilter}|${dateFilter}|${movieFilter}|${formatFilter}|${statusFilter}|${attempt}`
  const [listState, setListState] = useState<{
    key: string
    status: 'ready' | 'error'
    items: Showtime[]
    nextCursor: string | null
    errorMessage?: string
  } | null>(null)
  const [loadingMore, setLoadingMore] = useState(false)
  const [loadMoreError, setLoadMoreError] = useState<{ key: string; message: string } | null>(null)
  const [references, setReferences] = useState<{ attempt: number; error?: ErrorBanner } | null>(null)

  // Editor state: null = hidden, 'create' = new showtime, Showtime = editing existing
  const [editorMode, setEditorMode] = useState<null | 'create' | Showtime>(null)
  const [loadingShowtimeId, setLoadingShowtimeId] = useState<string | null>(null)
  const [formValues, setFormValues] = useState<FormValues>(() => ({
    movieId: '',
    roomId: '',
    date: defaultTomorrowDate(),
    time: '19:00',
    pricingCategory: 'WEEKDAY',
    createStatus: 'ACTIVE',
    activateDraft: false,
  }))
  const [formError, setFormError] = useState<ErrorBanner | null>(null)
  const [submitting, setSubmitting] = useState(false)

  // Page feedback banner
  const [feedback, setFeedback] = useState<{ tone: 'success' | 'error'; title: string; message: string } | null>(null)

  // Cancellation modal state
  const [impactLoadingId, setImpactLoadingId] = useState<string | null>(null)
  const [cancelTarget, setCancelTarget] = useState<Showtime | null>(null)
  const [cancelImpact, setCancelImpact] = useState<CancellationImpact | null>(null)
  const [cancelReason, setCancelReason] = useState('')
  const [cancelError, setCancelError] = useState<ErrorBanner | null>(null)
  const [cancelling, setCancelling] = useState(false)
  const [cancellationPoll, setCancellationPoll] = useState<{ id: string; immediate?: boolean } | null>(null)
  const [cancellationAnnouncement, setCancellationAnnouncement] = useState('')

  useEffect(() => {
    let alive = true
    const controller = new AbortController()
    Promise.all([listReferenceMoviesApi(controller.signal), listReferenceRoomsApi(controller.signal)])
      .then(([m, r]) => {
        if (!alive) return
        setMovies(m)
        setRooms(r)
        setReferences({ attempt })
      })
      .catch((err: unknown) => {
        if (alive) setReferences({ attempt, error: describeShowtimeError(err) })
      })
    return () => {
      alive = false
      controller.abort()
    }
  }, [attempt])

  useEffect(() => {
    let alive = true
    const controller = new AbortController()
    listAdminShowtimesApi(
      {
        limit: PAGE_SIZE,
        roomId: roomFilter || undefined,
        date: dateFilter || undefined,
        movieId: movieFilter || undefined,
        format: formatFilter || undefined,
        status: statusFilter || undefined,
      },
      controller.signal,
    )
      .then((page) => {
        if (!alive) return
        setListState({
          key: filterKey,
          status: 'ready',
          items: page.items,
          nextCursor: page.nextCursor,
        })
      })
      .catch((err: unknown) => {
        if (!alive) return
        setListState({
          key: filterKey,
          status: 'error',
          items: [],
          nextCursor: null,
          errorMessage: apiErrorSentence(describeShowtimeError(err)),
        })
      })
    return () => {
      alive = false
      controller.abort()
    }
  }, [roomFilter, dateFilter, movieFilter, formatFilter, statusFilter, filterKey])

  const movieById = useMemo(() => new Map(movies.map((m) => [m.id, m])), [movies])
  const roomById = useMemo(() => new Map(rooms.map((r) => [r.id, r])), [rooms])

  const schedulableMovies = useMemo(() => movies.filter((m) => m.status !== 'INACTIVE'), [movies])
  const activeRooms = useMemo(() => rooms.filter((r) => r.operationalStatus !== 'INACTIVE'), [rooms])

  const referenceResult = references?.attempt === attempt ? references : null
  const canCreate = Boolean(referenceResult && !referenceResult.error && schedulableMovies.length && activeRooms.length)
  const currentList = listState?.key === filterKey ? listState : null
  const isLoading = currentList === null
  const isError = currentList?.status === 'error'
  const showtimes = useMemo(() => (currentList?.status === 'ready' ? currentList.items : []), [currentList])
  const nextCursor = currentList?.status === 'ready' ? currentList.nextCursor : null

  const upsertShowtime = useCallback((saved: Showtime) => {
    setListState((prev) => {
      if (!prev || prev.status !== 'ready') return prev
      const exists = prev.items.some((s) => s.id === saved.id)
      const nextItems = exists
        ? prev.items.map((s) => (s.id === saved.id ? saved : s))
        : [...prev.items, saved].sort((a, b) => a.startsAt.localeCompare(b.startsAt))
      return { ...prev, items: nextItems }
    })
  }, [])

  useEffect(() => {
    if (!cancellationPoll) return
    const { id } = cancellationPoll
    const controller = new AbortController()
    const deadlineAt = Date.now() + CANCELLATION_POLL_LIMIT_MS
    let timer: number | undefined
    const stop = () => {
      controller.abort()
      window.clearTimeout(timer)
      window.clearTimeout(deadline)
    }
    const finish = () => {
      stop()
      setCancellationPoll((current) => current === cancellationPoll ? null : current)
    }
    const deadline = window.setTimeout(finish, CANCELLATION_POLL_LIMIT_MS)

    async function poll() {
      if (controller.signal.aborted) return
      if (Date.now() >= deadlineAt) {
        finish()
        return
      }
      try {
        const latest = await getAdminShowtimeApi(id, controller.signal)
        if (controller.signal.aborted) return
        if (latest.cancellationStatus === 'COMPLETED') {
          // Update only a row in the current list; the active filter may have changed.
          setListState((prev) => prev?.status === 'ready'
            ? { ...prev, items: prev.items.map((row) => row.id === latest.id ? latest : row) }
            : prev)
          setFeedback((prev) => prev?.title === 'Đã huỷ suất chiếu' ? null : prev)
          setCancellationAnnouncement('Đã huỷ xong suất chiếu.')
          finish()
          return
        }
      } catch {
        // A temporary status-check failure can be retried until the same deadline.
      }
      if (!controller.signal.aborted) timer = window.setTimeout(() => void poll(), CANCELLATION_POLL_MS)
    }

    if (cancellationPoll.immediate) void poll()
    else timer = window.setTimeout(() => void poll(), CANCELLATION_POLL_MS)
    return stop
  }, [cancellationPoll])

  const checkCancellationAgain = useCallback((id: string) => {
    setCancellationAnnouncement('')
    setCancellationPoll((current) => current?.id === id ? current : { id, immediate: true })
  }, [])

  const handleLoadMore = useCallback(() => {
    if (!nextCursor || loadingMore) return
    setLoadingMore(true)
    setLoadMoreError(null)
    listAdminShowtimesApi({
      limit: PAGE_SIZE,
      cursor: nextCursor,
      roomId: roomFilter || undefined,
      date: dateFilter || undefined,
      movieId: movieFilter || undefined,
      format: formatFilter || undefined,
      status: statusFilter || undefined,
    })
      .then((page) => {
        setListState((prev) => {
          if (!prev || prev.key !== filterKey || prev.status !== 'ready') return prev
          const seen = new Set(prev.items.map((s) => s.id))
          const appended = page.items.filter((s) => !seen.has(s.id))
          return {
            ...prev,
            items: [...prev.items, ...appended],
            nextCursor: page.nextCursor,
          }
        })
      })
      .catch((err: unknown) => {
        setLoadMoreError({ key: filterKey, message: apiErrorSentence(describeShowtimeError(err)) })
      })
      .finally(() => setLoadingMore(false))
  }, [nextCursor, loadingMore, roomFilter, dateFilter, movieFilter, formatFilter, statusFilter, filterKey])

  const openCreate = () => {
    if (!canCreate) return
    setCancellationPoll(null)
    setFeedback(null)
    setFormError(null)
    const firstMovie = schedulableMovies[0]
    const compatibleRoom =
      activeRooms.find((r) => firstMovie?.supportedFormats.includes(r.format)) ?? activeRooms[0]
    setFormValues({
      movieId: firstMovie?.id ?? '',
      roomId: compatibleRoom?.id ?? '',
      date: dateFilter > dateKey(new Date()) ? dateFilter : defaultTomorrowDate(),
      time: '19:00',
      pricingCategory: 'WEEKDAY',
      createStatus: 'ACTIVE',
      activateDraft: false,
    })
    setEditorMode('create')
  }

  const openEdit = useCallback(
    async (showtime: Showtime) => {
      setCancellationPoll((current) => current?.id === showtime.id ? current : null)
      setFeedback(null)
      setFormError(null)
      setLoadingShowtimeId(showtime.id)
      try {
        const fresh = await getAdminShowtimeApi(showtime.id)
        upsertShowtime(fresh)
        setFormValues({
          movieId: fresh.movieId,
          roomId: fresh.roomId,
          date: dateKey(fresh.startsAt),
          time: vietnamTimeInput(fresh.startsAt),
          pricingCategory: fresh.pricingCategory,
          createStatus: fresh.status === 'DRAFT' ? 'DRAFT' : 'ACTIVE',
          activateDraft: false,
        })
        setEditorMode(fresh)
      } catch (err: unknown) {
        const desc = describeShowtimeError(err)
        setFeedback({ tone: 'error', title: desc.title, message: desc.message })
      } finally {
        setLoadingShowtimeId(null)
      }
    },
    [upsertShowtime],
  )

  const handleSubmitForm = async (e: FormEvent) => {
    e.preventDefault()
    if (!editorMode) return
    setFormError(null)

    if (!formValues.movieId || !formValues.roomId || !formValues.date || !formValues.time) {
      setFormError({
        code: 'VALIDATION_ERROR',
        title: 'Thiếu thông tin bắt buộc',
        message: 'Chọn đầy đủ phim, phòng chiếu, ngày và giờ bắt đầu.',
        validation: true,
        fields: {
          movieId: formValues.movieId ? undefined : 'Chọn phim chiếu.',
          roomId: formValues.roomId ? undefined : 'Chọn phòng chiếu.',
          date: formValues.date ? undefined : 'Chọn ngày chiếu.',
          time: formValues.time ? undefined : 'Nhập giờ bắt đầu.',
        },
      })
      return
    }

    const selectedMovie = movieById.get(formValues.movieId)
    const selectedRoom = roomById.get(formValues.roomId)
    if (selectedMovie && selectedRoom && !selectedMovie.supportedFormats.includes(selectedRoom.format)) {
      setFormError({
        code: 'FORMAT_MISMATCH',
        title: 'Định dạng phòng không tương thích với phim',
        message: `Phim “${selectedMovie.title}” chỉ hỗ trợ ${selectedMovie.supportedFormats.join(', ')}. Chọn phòng cùng định dạng.`,
        validation: true,
        fields: { roomId: `Chọn phòng hỗ trợ ${selectedMovie.supportedFormats.join(' hoặc ')}.` },
      })
      return
    }

    const startsAt = toVietnamRfc3339(formValues.date, formValues.time)
    setSubmitting(true)
    try {
      if (editorMode === 'create') {
        const created = await createShowtimeApi({
          movieId: formValues.movieId,
          roomId: formValues.roomId,
          startsAt,
          pricingCategory: formValues.pricingCategory,
          status: formValues.createStatus,
        })
        upsertShowtime(created)
        setEditorMode(null)
        setFeedback({
          tone: 'success',
          title: 'Đã tạo suất chiếu mới',
          message: `Chiếu lúc ${formatTime(created.startsAt)} (${formatWeekdayDay(created.startsAt)}), chiếm phòng đến ${formatTime(created.occupiedUntil)}.`,
        })
      } else {
        const payload: ShowtimeUpdate = {
          expectedVersion: editorMode.version,
          movieId: formValues.movieId,
          roomId: formValues.roomId,
          startsAt,
          pricingCategory: formValues.pricingCategory,
        }
        // ShowtimeUpdate schema only accepts status: 'ACTIVE' (never 'DRAFT').
        if (editorMode.status === 'DRAFT' && formValues.activateDraft) {
          payload.status = 'ACTIVE'
        }
        const updated = await updateShowtimeApi(editorMode.id, payload)
        upsertShowtime(updated)
        setEditorMode(null)
        setFeedback({
          tone: 'success',
          title: 'Đã cập nhật suất chiếu',
          message: `Thông tin đã được lưu. Phòng được dùng đến ${formatTime(updated.occupiedUntil)}.`,
        })
      }
    } catch (err: unknown) {
      setFormError(describeShowtimeError(err))
    } finally {
      setSubmitting(false)
    }
  }

  const openCancelFlow = useCallback(async (showtime: Showtime) => {
    setCancellationPoll((current) => current?.id === showtime.id ? current : null)
    setFeedback(null)
    setCancelError(null)
    setImpactLoadingId(showtime.id)
    try {
      const impact = await getCancellationImpactApi(showtime.id)
      setCancelTarget(showtime)
      setCancelImpact(impact)
      setCancelReason('')
    } catch (err: unknown) {
      const desc = describeShowtimeError(err)
      setFeedback({ tone: 'error', title: desc.title, message: desc.message })
    } finally {
      setImpactLoadingId(null)
    }
  }, [])

  const refreshCancellationImpact = async () => {
    if (!cancelTarget) return
    setImpactLoadingId(cancelTarget.id)
    setCancelError(null)
    try {
      const impact = await getCancellationImpactApi(cancelTarget.id)
      setCancelImpact(impact)
    } catch (err: unknown) {
      setCancelError(describeShowtimeError(err))
    } finally {
      setImpactLoadingId(null)
    }
  }

  const handleConfirmCancel = async () => {
    if (!cancelTarget || !cancelImpact) return
    const reason = cancelReason.trim()
    if (!reason || reason.length > 500) {
      setCancelError({
        code: 'VALIDATION_ERROR',
        title: 'Cần nhập lý do huỷ suất chiếu',
        message: 'Nhập lý do huỷ từ 1 đến 500 ký tự.',
        validation: true,
        fields: { reason: 'Nhập lý do huỷ từ 1 đến 500 ký tự.' },
      })
      return
    }
    setCancelling(true)
    setCancelError(null)
    try {
      const cancelled = await cancelShowtimeApi(cancelTarget.id, {
        expectedVersion: cancelImpact.version,
        impactToken: cancelImpact.impactToken,
        confirm: true,
        reason,
      })
      upsertShowtime(cancelled)
      setCancelTarget(null)
      setCancelImpact(null)
      setCancelReason('')
      setCancellationAnnouncement('')
      if (cancelled.cancellationStatus === 'PROCESSING') {
        setCancellationPoll({ id: cancelled.id })
      }
      setFeedback({
        tone: 'success',
        title: 'Đã huỷ suất chiếu',
        message: cancelled.cancellationStatus === 'PROCESSING'
          ? 'Hệ thống đang giải phóng ghế và xử lý vé của khách.'
          : 'Danh sách lịch chiếu đã được cập nhật.',
      })
    } catch (err: unknown) {
      setCancelError(describeShowtimeError(err))
    } finally {
      setCancelling(false)
    }
  }

  const columns: Column<Showtime>[] = useMemo(
    () => [
      {
        key: 'movie',
        header: 'Phim',
        render: (s) => {
          const movie = movieById.get(s.movieId)
          return (
            <div>
              <p className="wrap-anywhere font-semibold text-screen">{movie?.title.trim() || 'Phim chưa có tên'}</p>
              <p className="mt-0.5 text-caption text-dust">
                {s.format}, {PRICING_LABELS[s.pricingCategory]}
                {movie ? `, ${formatDuration(movie.durationMinutes)}` : ''}
              </p>
            </div>
          )
        },
      },
      {
        key: 'room',
        header: 'Phòng chiếu',
        render: (s) => {
          const room = roomById.get(s.roomId)
          return (
            <div>
              <p className="wrap-anywhere font-semibold text-screen">{room?.name.trim() || 'Chưa có tên phòng'}</p>
            </div>
          )
        },
      },
      {
        key: 'time',
        nowrap: true,
        header: 'Giờ chiếu',
        tabular: true,
        render: (s) => (
          <div>
            <p className="font-semibold text-lamp">
              {formatTime(s.startsAt)} đến {formatTime(s.endsAt)}
            </p>
            <p className="mt-0.5 text-caption text-dust">{formatWeekdayDay(s.startsAt)}</p>
          </div>
        ),
      },
      {
        key: 'occupiedUntil',
        header: 'Chiếm phòng đến',
        tabular: true,
        render: (s) => (
          <div>
            <p className="font-semibold text-screen">{formatTime(s.occupiedUntil)}</p>
            <p className="mt-0.5 text-caption text-dust">Gồm {s.cleaningMinutes} phút dọn phòng</p>
          </div>
        ),
      },
      {
        key: 'status',
        nowrap: true,
        header: 'Trạng thái',
        render: (s) => (
          <div>
            {hasEnded(s) ? (
              <StatusBadge status="COMPLETED" />
            ) : (
              <StatusBadge status={s.status} labelOverride={s.status === 'ACTIVE' ? 'Đang mở bán' : undefined} />
            )}
            {s.cancellationStatus === 'PROCESSING' && (
              <div className="mt-1 space-y-1 text-caption text-dust">
                <p className="flex items-center gap-1.5"><CancellationMark />Đang xử lý huỷ vé</p>
                {cancellationPoll?.id !== s.id && (
                  <>
                    <p>Hệ thống vẫn đang xử lý</p>
                    <Button variant="secondary" size="sm" onClick={() => checkCancellationAgain(s.id)}>Kiểm tra lại</Button>
                  </>
                )}
              </div>
            )}
            {s.cancellationStatus === 'COMPLETED' && (
              <p className="mt-1 flex items-center gap-1.5 text-caption text-dust"><CancellationMark completed />Đã huỷ xong</p>
            )}
          </div>
        ),
      },
      {
        key: 'actions',
        nowrap: true,
        header: 'Thao tác',
        align: 'right',
        render: (s) => {
          const terminal = s.status === 'CANCELLED' || s.status === 'COMPLETED' || hasEnded(s)
          if (terminal) {
            return <span className="text-caption text-dust">Không thể sửa</span>
          }
          return (
            <div className="flex justify-end gap-2 lg:max-xl:flex-col">
              <Button
                variant="secondary"
                size="sm"
                busy={loadingShowtimeId === s.id}
                busyLabel="Đang mở…"
                data-row-action="edit"
                onClick={() => void openEdit(s)}
              >
                Chỉnh sửa
              </Button>
              <Button
                variant="danger"
                size="sm"
                busy={impactLoadingId === s.id}
                busyLabel="Kiểm tra…"
                data-row-action="cancel"
                onClick={() => void openCancelFlow(s)}
              >
                Huỷ suất chiếu
              </Button>
            </div>
          )
        },
      },
    ],
    [movieById, roomById, loadingShowtimeId, impactLoadingId, openEdit, openCancelFlow, cancellationPoll, checkCancellationAgain],
  )

  const hasFilters = Boolean(roomFilter || dateFilter || movieFilter || formatFilter || statusFilter)
  const selectedFormMovie = movieById.get(formValues.movieId)
  const cleaningMins =
    editorMode && editorMode !== 'create' ? editorMode.cleaningMinutes : DEFAULT_CLEANING_MINUTES
  const schedulePreview = previewSchedule(
    formValues.date,
    formValues.time,
    selectedFormMovie?.durationMinutes ?? null,
    cleaningMins,
  )

  const roomFilterId = 'admin-showtimes-room'
  const dateFilterId = 'admin-showtimes-date'
  const movieFilterId = 'admin-showtimes-movie'
  const formatFilterId = 'admin-showtimes-format'
  const statusFilterId = 'admin-showtimes-status'
  const formMovieId = 'admin-showtime-movie'
  const formRoomId = 'admin-showtime-room'
  const formDateId = 'admin-showtime-date'
  const formTimeId = 'admin-showtime-time'
  const formPricingId = 'admin-showtime-pricing'
  const formStatusId = 'admin-showtime-status'
  const statusEditable = editorMode === 'create' || editorMode?.status === 'DRAFT'
  const fields = formError?.fields
  const errorLinks = useMemo(() => [
    { id: formMovieId, message: fields?.movieId },
    { id: formRoomId, message: fields?.roomId },
    { id: formDateId, message: fields?.date },
    { id: formTimeId, message: fields?.time },
    { id: formPricingId, message: fields?.pricingCategory },
    { id: formStatusId, message: statusEditable ? fields?.createStatus : undefined },
  ].flatMap(({ id, message }) => message ? [{ id, message }] : []), [
    fields, formMovieId, formRoomId, formDateId, formTimeId, formPricingId, formStatusId, statusEditable,
  ])

  return (
    <div className="grid gap-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="display-wide text-step-3 font-bold">Quản lý lịch chiếu</h1>
          <p className="mt-1 text-dust">
            Xếp lịch chiếu theo phòng và ngày (tự động cộng 15 phút dọn phòng chống trùng giờ) và huỷ suất có cảnh báo ảnh hưởng.
          </p>
        </div>
        <div className="flex flex-wrap gap-3">
          <Button variant="secondary" onClick={() => setAttempt((n) => n + 1)}>
            Làm mới
          </Button>
          <Button id="admin-showtime-create" disabled={!canCreate} onClick={openCreate}>Thêm suất chiếu mới</Button>
        </div>
      </div>

      <p role="status" aria-atomic="true" className="sr-only">{cancellationAnnouncement}</p>

      {referenceResult?.error && (
        <Notice tone="error" title="Chưa tải được danh sách phim và phòng chiếu" action={
          <Button variant="secondary" size="sm" onClick={() => setAttempt((n) => n + 1)}>Thử lại</Button>
        }>
          {apiErrorSentence(referenceResult.error)} Cần đủ danh sách phim và phòng để tạo suất chiếu.
        </Notice>
      )}
      {referenceResult && !referenceResult.error && !canCreate && (
        <p className="text-dust">Cần có phim và phòng chiếu đang hoạt động để tạo suất.</p>
      )}
      {feedback && (
        <Notice tone={feedback.tone} title={feedback.title}>
          {feedback.message}
        </Notice>
      )}

      {editorMode && (
        <Panel>
          <div className="flex flex-wrap items-start justify-between gap-3 border-b border-aisle pb-4">
            <div>
              <h2 className="display-wide text-step-2 font-bold">
                {editorMode === 'create' ? 'Thêm suất chiếu mới' : 'Chỉnh sửa suất chiếu'}
              </h2>
              <p className="mt-1 text-caption text-dust">
                {editorMode === 'create'
                  ? 'Hệ thống tự tính giờ kết thúc và cộng thời gian dọn phòng khi kiểm tra trùng lịch.'
                  : 'Lưu để cập nhật thông tin suất chiếu.'}
              </p>
            </div>
            <Button variant="ghost" size="sm" disabled={submitting} onClick={() => setEditorMode(null)}>
              Đóng biểu mẫu
            </Button>
          </div>

          {formError && !formError.validation && (
            <div className="mt-4">
              <Notice
                tone="error"
                title={formError.title}
                action={
                  formError.code === 'VERSION_CONFLICT' && editorMode !== 'create' ? (
                    <Button
                      variant="secondary"
                      size="sm"
                      busy={loadingShowtimeId === editorMode.id}
                      onClick={() => void openEdit(editorMode)}
                    >
                      Tải lại suất chiếu mới nhất
                    </Button>
                  ) : undefined
                }
              >
                {formError.message}
              </Notice>
            </div>
          )}

          <form onSubmit={(e) => void handleSubmitForm(e)} noValidate className="mt-5 grid gap-5">
            {formError?.validation && (
              <FormErrorSummary errors={errorLinks} message={errorLinks.length === 0 ? formError.message : undefined} />
            )}
            <div className="grid gap-5 md:grid-cols-2">
              <Field id={formMovieId} label="Phim chiếu" required error={fields?.movieId}>
                <Select name="movieId"
                  value={formValues.movieId}
                  onChange={(e) => setFormValues((prev) => ({ ...prev, movieId: e.target.value }))}
                >
                  <option value="">Chọn phim</option>
                  {schedulableMovies.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.title} ({formatDuration(m.durationMinutes)}, {m.supportedFormats.join('/')})
                    </option>
                  ))}
                </Select>
              </Field>

              <Field id={formRoomId} label="Phòng chiếu" required error={fields?.roomId}>
                <Select name="roomId"
                  value={formValues.roomId}
                  onChange={(e) => setFormValues((prev) => ({ ...prev, roomId: e.target.value }))}
                >
                  <option value="">Chọn phòng chiếu</option>
                  {activeRooms.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name} ({r.format})
                    </option>
                  ))}
                </Select>
              </Field>
            </div>

            <div className="grid gap-5 md:grid-cols-4">
              <Field id={formDateId} label="Ngày chiếu" required error={fields?.date}>
                <Input name="date"
                  type="date"
                  value={formValues.date}
                  onChange={(e) => setFormValues((prev) => ({ ...prev, date: e.target.value }))}
                />
              </Field>

              <Field id={formTimeId} label="Giờ bắt đầu (UTC+7)" required error={fields?.time}>
                <Input name="time"
                  type="time"
                  value={formValues.time}
                  onChange={(e) => setFormValues((prev) => ({ ...prev, time: e.target.value }))}
                />
              </Field>

              <Field id={formPricingId} label="Khung giá vé" required error={fields?.pricingCategory}>
                <Select name="pricingCategory"
                  value={formValues.pricingCategory}
                  onChange={(e) =>
                    setFormValues((prev) => ({ ...prev, pricingCategory: e.target.value as PricingCategory }))
                  }
                >
                  <option value="WEEKDAY">Ngày thường</option>
                  <option value="WEEKEND">Cuối tuần</option>
                  <option value="EARLY">Suất sớm</option>
                </Select>
              </Field>

              {editorMode === 'create' ? (
                <Field id={formStatusId} label="Trạng thái ban đầu" required error={fields?.createStatus}>
                  <Select name="status"
                    value={formValues.createStatus}
                    onChange={(e) =>
                      setFormValues((prev) => ({ ...prev, createStatus: e.target.value as 'DRAFT' | 'ACTIVE' }))
                    }
                  >
                    <option value="ACTIVE">Mở bán ngay</option>
                    <option value="DRAFT">Lưu bản nháp</option>
                  </Select>
                </Field>
              ) : editorMode.status === 'DRAFT' ? (
                <div className="flex items-end pb-2">
                  <label className="flex cursor-pointer items-center gap-2.5 text-screen">
                    <input
                      id={formStatusId}
                      name="activateDraft"
                      type="checkbox"
                      aria-invalid={fields?.createStatus ? true : undefined}
                      aria-describedby={fields?.createStatus ? `${formStatusId}-error` : undefined}
                      checked={formValues.activateDraft}
                      onChange={(e) => setFormValues((prev) => ({ ...prev, activateDraft: e.target.checked }))}
                      className="size-4 accent-lamp"
                    />
                    <span className="font-semibold">Kích hoạt mở bán ngay</span>
                  </label>
                  {fields?.createStatus && <p id={`${formStatusId}-error`} className="text-caption text-velvet">{fields.createStatus}</p>}
                </div>
              ) : (
                <div className="flex items-end pb-2">
                  <StatusBadge status={editorMode.status} labelOverride="Đang mở bán" />
                </div>
              )}
            </div>

            {schedulePreview && (
              <p className="tabular rounded-control border border-aisle bg-house px-4 py-3 text-caption text-dust">
                Dự kiến: <span className="text-screen">{schedulePreview}</span>
              </p>
            )}

            <div className="flex justify-end gap-3 border-t border-aisle pt-4">
              <Button id="admin-showtime-close-form" variant="secondary" disabled={submitting} onClick={() => setEditorMode(null)}>
                Huỷ
              </Button>
              <Button id="admin-showtime-save" type="submit" busy={submitting} busyLabel="Đang lưu…">
                {editorMode === 'create' ? 'Tạo suất chiếu' : 'Lưu thay đổi'}
              </Button>
            </div>
          </form>
        </Panel>
      )}

      <Panel compact>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 lg:items-end xl:grid-cols-6">
          <Field id={roomFilterId} label="Phòng chiếu">
            <Select name="roomId" value={roomFilter} onChange={(e) => setRoomFilter(e.target.value)}>
              <option value="">Tất cả phòng</option>
              {rooms.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name} ({r.format})
                </option>
              ))}
            </Select>
          </Field>

          <Field id={dateFilterId} label="Ngày chiếu">
            <Input name="date" type="date" value={dateFilter} onChange={(e) => setDateFilter(e.target.value)} />
          </Field>

          <Field id={movieFilterId} label="Phim">
            <Select name="movieId" value={movieFilter} onChange={(e) => setMovieFilter(e.target.value)}>
              <option value="">Tất cả phim</option>
              {movies.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.title}
                </option>
              ))}
            </Select>
          </Field>

          <Field id={formatFilterId} label="Định dạng">
            <Select name="format"
              value={formatFilter}
              onChange={(e) => setFormatFilter(e.target.value as ScreenFormat | '')}
            >
              <option value="">Tất cả định dạng</option>
              {FORMATS.map((f) => (
                <option key={f} value={f}>
                  {f}
                </option>
              ))}
            </Select>
          </Field>

          <Field id={statusFilterId} label="Trạng thái">
            <Select name="status"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as ShowtimeStatus | '')}
            >
              <option value="">Tất cả trạng thái</option>
              {SHOWTIME_STATUS_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </Select>
          </Field>

          <div className="flex items-end">
            {hasFilters && (
              <Button
                variant="secondary"
                className="w-full"
                onClick={() => {
                  setRoomFilter('')
                  setDateFilter('')
                  setMovieFilter('')
                  setFormatFilter('')
                  setStatusFilter('')
                }}
              >
                Xoá bộ lọc
              </Button>
            )}
          </div>
        </div>
      </Panel>

      {isLoading ? (
        <LoadingSkeleton rows={5} label="Đang tải danh sách lịch chiếu" />
      ) : isError ? (
        <ErrorState
          title="Không tải được lịch chiếu"
          description={currentList.errorMessage ?? 'Không thể kết nối máy chủ.'}
          onRetry={() => setAttempt((n) => n + 1)}
        />
      ) : showtimes.length === 0 ? (
        <EmptyState
          illustration={hasFilters ? 'search' : 'schedule'}
          title={hasFilters ? 'Không có suất chiếu khớp bộ lọc' : 'Chưa có suất chiếu nào'}
          description={
            hasFilters
              ? 'Thử chọn ngày hoặc phòng chiếu khác, hoặc xoá bộ lọc.'
              : 'Bắt đầu xếp lịch bằng cách tạo suất chiếu mới.'
          }
          action={
            hasFilters ? (
              <Button
                variant="secondary"
                onClick={() => {
                  setRoomFilter('')
                  setDateFilter('')
                  setMovieFilter('')
                  setFormatFilter('')
                  setStatusFilter('')
                }}
              >
                Xoá bộ lọc
              </Button>
            ) : (
              <Button id="admin-showtime-create-empty" data-create-showtime="true" disabled={!canCreate} onClick={openCreate}>Thêm suất chiếu mới</Button>
            )
          }
        />
      ) : (
        <div className="min-w-0 lg:max-xl:[&_th]:px-2 lg:max-xl:[&_td]:px-2">
          <p aria-live="polite" className="mb-3 text-caption text-dust">
            {nextCursor !== null
              ? `Đang hiển thị ${showtimes.length} suất chiếu (còn thêm)`
              : `Tổng cộng ${showtimes.length} suất chiếu`}
          </p>
          <DataTable
            columns={columns}
            rows={showtimes}
            rowKey={(s) => s.id}
            dataRowKey={(s) => [dateKey(s.startsAt), formatTime(s.startsAt), roomById.get(s.roomId)?.name.trim(), movieById.get(s.movieId)?.title.trim()].join(" · ")}
            caption="Danh sách lịch chiếu trong hệ thống quản trị"
          />
          <CursorPagination buttonId="admin-showtimes-load-more" hasMore={nextCursor !== null} loading={loadingMore} onLoadMore={handleLoadMore} />
          {loadMoreError?.key === filterKey && (
            <Notice tone="error" title="Chưa tải được trang lịch chiếu tiếp theo" action={
              <Button variant="secondary" size="sm" busy={loadingMore} onClick={handleLoadMore}>Thử lại</Button>
            }>
              {loadMoreError.message}
            </Notice>
          )}
        </div>
      )}

      <CancellationImpactDialog
        showtime={cancelTarget}
        impact={cancelImpact}
        movieTitle={cancelTarget ? movieById.get(cancelTarget.movieId)?.title.trim() || 'Phim chưa có tên' : ''}
        roomName={cancelTarget ? roomById.get(cancelTarget.roomId)?.name.trim() || 'Chưa có tên phòng' : ''}
        reason={cancelReason}
        error={cancelError}
        busy={cancelling}
        refreshingImpact={cancelTarget !== null && impactLoadingId === cancelTarget.id}
        onReasonChange={setCancelReason}
        onRefreshImpact={() => void refreshCancellationImpact()}
        onCancel={() => {
          if (cancelling) return
          setCancelTarget(null)
          setCancelImpact(null)
          setCancelError(null)
          setCancelReason('')
        }}
        onConfirm={() => void handleConfirmCancel()}
      />
    </div>
  )
}

function CancellationImpactDialog({
  showtime,
  impact,
  movieTitle,
  roomName,
  reason,
  error,
  busy,
  refreshingImpact,
  onReasonChange,
  onRefreshImpact,
  onCancel,
  onConfirm,
}: {
  showtime: Showtime | null
  impact: CancellationImpact | null
  movieTitle: string
  roomName: string
  reason: string
  error: ErrorBanner | null
  busy: boolean
  refreshingImpact: boolean
  onReasonChange: (value: string) => void
  onRefreshImpact: () => void
  onCancel: () => void
  onConfirm: () => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const cancelBtnRef = useRef<HTMLButtonElement>(null)
  const titleId = useId()
  const descriptionId = useId()
  const reasonId = 'admin-showtime-cancel-reason'
  const reasonLinks = useMemo(() => error?.fields?.reason ? [{ id: reasonId, message: error.fields.reason }] : [], [error, reasonId])
  const open = showtime !== null && impact !== null

  useEffect(() => {
    const dialog = ref.current
    if (!dialog) return
    if (open && !dialog.open) {
      dialog.showModal()
      cancelBtnRef.current?.focus()
    } else if (!open && dialog.open) {
      dialog.close()
    }
  }, [open])

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      aria-describedby={open ? descriptionId : undefined}
      onCancel={(e) => {
        e.preventDefault()
        if (!busy) onCancel()
      }}
      className="m-auto w-[min(100%-2rem,34rem)] rounded-panel border border-aisle bg-wall shadow-float inset-shadow-edge p-6 text-screen backdrop:bg-house/80"
    >
      <h2 id={titleId} className="display-wide text-step-2 font-bold text-velvet">
        Cảnh báo huỷ suất chiếu
      </h2>

      {showtime && impact && (
        <div className="mt-3 grid gap-4">
          <p id={descriptionId} className="wrap-anywhere text-dust">
            Bạn sắp huỷ suất chiếu <span className="font-semibold text-screen">{movieTitle}</span> tại{' '}
            <span className="font-semibold text-screen">{roomName}</span> lúc{' '}
            <span className="tabular font-semibold text-lamp">{formatTime(showtime.startsAt)}</span> (
            {formatWeekdayDay(showtime.startsAt)}).
          </p>

          <div className="grid grid-cols-3 gap-3">
            <div className="rounded-control border border-aisle bg-house p-3">
              <p className="text-caption text-dust">Ghế đang giữ</p>
              <p className="tabular mt-1 text-step-2 font-bold text-screen">{impact.heldSeats}</p>
            </div>
            <div className="rounded-control border border-aisle bg-house p-3">
              <p className="text-caption text-dust">Vé đã bán</p>
              <p className="tabular mt-1 text-step-2 font-bold text-velvet">{impact.soldTickets}</p>
            </div>
            <div className="rounded-control border border-aisle bg-house p-3">
              <p className="text-caption text-dust">Đơn ảnh hưởng</p>
              <p className="tabular mt-1 text-step-2 font-bold text-screen">{impact.affectedBookings}</p>
            </div>
          </div>

          <p className="tabular text-caption text-dust">
            Thông tin ảnh hưởng có hiệu lực đến {formatTime(impact.expiresAt)}. Hành động huỷ không thể hoàn tác.
          </p>

          {error?.validation && <FormErrorSummary errors={reasonLinks} message={reasonLinks.length === 0 ? error.message : undefined} />}
          {error && !error.validation && (
            <Notice
              tone="error"
              title={error.title}
              action={
                error.code === 'CANCELLATION_IMPACT_STALE' ? (
                  <Button
                    variant="secondary"
                    size="sm"
                    busy={refreshingImpact}
                    busyLabel="Đang cập nhật…"
                    onClick={onRefreshImpact}
                  >
                    Cập nhật thống kê ảnh hưởng
                  </Button>
                ) : undefined
              }
            >
              {error.message}
            </Notice>
          )}

          <Field
            id={reasonId}
            label="Lý do huỷ suất chiếu"
            required
            hint="Nhập tối đa 500 ký tự."
            error={error?.fields?.reason}
          >
            <Textarea name="reason"
              value={reason}
              maxLength={500}
              placeholder="Ví dụ: Bảo trì khẩn cấp máy chiếu phòng A"
              onChange={(e) => onReasonChange(e.target.value)}
            />
          </Field>

          <div className="mt-2 flex flex-wrap justify-end gap-3">
            <Button id="admin-showtime-cancel-back" ref={cancelBtnRef} variant="secondary" disabled={busy} onClick={onCancel}>
              Ở lại
            </Button>
            <Button id="admin-showtime-cancel-confirm" variant="danger" busy={busy} busyLabel="Đang huỷ suất…" onClick={onConfirm}>
              Xác nhận huỷ suất chiếu
            </Button>
          </div>
        </div>
      )}
    </dialog>
  )
}
