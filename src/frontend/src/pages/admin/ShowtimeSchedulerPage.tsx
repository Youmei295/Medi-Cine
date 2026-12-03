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

function describeShowtimeError(err: unknown): ErrorBanner {
  if (err instanceof ApiHttpError) {
    const code = err.body.code
    if (err.status === 409 && code === 'SCHEDULE_OVERLAP') {
      return {
        code,
        title: 'Trùng lịch chiếu trong phòng (409 SCHEDULE_OVERLAP)',
        message:
          'Khung giờ mới (tính cả thời lượng phim và 15 phút dọn phòng) đang chồng lấn với một suất chiếu khác trong cùng phòng.',
      }
    }
    if (err.status === 409 && code === 'SHOWTIME_HAS_RESERVATIONS') {
      return {
        code,
        title: 'Suất chiếu đã có ghế được giữ hoặc đã bán (409 SHOWTIME_HAS_RESERVATIONS)',
        message:
          'Không thể đổi phim, phòng chiếu, giờ chiếu hoặc bảng giá khi suất chiếu đã có ghế HELD/SOLD. Nếu cần thay đổi, hãy huỷ suất chiếu này.',
      }
    }
    if (err.status === 409 && code === 'SHOWTIME_TERMINAL') {
      return {
        code,
        title: 'Suất chiếu ở trạng thái kết thúc (409 SHOWTIME_TERMINAL)',
        message: 'Không thể chỉnh sửa suất chiếu đã huỷ hoặc đã chiếu xong.',
      }
    }
    if (err.status === 409 && code === 'VERSION_CONFLICT') {
      const v = err.body.context?.currentVersion
      return {
        code,
        title: 'Xung đột phiên bản suất chiếu (409 VERSION_CONFLICT)',
        message:
          v !== undefined
            ? `Suất chiếu vừa được cập nhật lên phiên bản v${v}. Tải lại dữ liệu mới nhất trước khi lưu.`
            : 'Suất chiếu vừa được cập nhật ở nơi khác. Tải lại dữ liệu mới nhất trước khi lưu.',
      }
    }
    if (err.status === 403 && code === 'PERMISSION_REQUIRED') {
      return {
        code,
        title: 'Thiếu quyền huỷ suất chiếu (403 PERMISSION_REQUIRED)',
        message: 'Tài khoản quản trị hiện tại chưa được cấp quyền SHOWTIME_CANCEL để kiểm tra ảnh hưởng hoặc huỷ suất chiếu.',
      }
    }
    if (err.status === 409 && code === 'CANCELLATION_IMPACT_STALE') {
      return {
        code,
        title: 'Thống kê ảnh hưởng đã cũ (409 CANCELLATION_IMPACT_STALE)',
        message:
          'Số ghế đang giữ hoặc vé đã bán vừa thay đổi (hoặc mã xác nhận đã hết hạn). Hãy cập nhật lại thống kê ảnh hưởng trước khi xác nhận huỷ.',
      }
    }
    if (err.status === 409 && code === 'SHOWTIME_ALREADY_CANCELLED') {
      return {
        code,
        title: 'Suất chiếu đã được huỷ trước đó (409 SHOWTIME_ALREADY_CANCELLED)',
        message: 'Hãy làm mới danh sách để xem trạng thái mới nhất.',
      }
    }
    if (err.status === 409 && code === 'SHOWTIME_COMPLETED') {
      return {
        code,
        title: 'Suất chiếu đã hoàn tất (409 SHOWTIME_COMPLETED)',
        message: 'Không thể huỷ suất chiếu đã chiếu xong.',
      }
    }
    return {
      code,
      title: `Không thể thực hiện (${err.status} ${code})`,
      message: err.body.message,
    }
  }
  return {
    code: 'UNKNOWN_ERROR',
    title: 'Không kết nối được tới máy chủ',
    message: 'Kiểm tra kết nối mạng rồi thử lại.',
  }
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
  const [dateFilter, setDateFilter] = useState('')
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

  useEffect(() => {
    let alive = true
    const controller = new AbortController()
    Promise.all([listReferenceMoviesApi(controller.signal), listReferenceRoomsApi(controller.signal)])
      .then(([m, r]) => {
        if (!alive) return
        setMovies(m)
        setRooms(r)
      })
      .catch(() => undefined)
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
          errorMessage: err instanceof ApiHttpError ? err.body.message : 'Không kết nối được tới máy chủ.',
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

  const handleLoadMore = useCallback(() => {
    if (!nextCursor || loadingMore) return
    setLoadingMore(true)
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
      .catch(() => undefined)
      .finally(() => setLoadingMore(false))
  }, [nextCursor, loadingMore, roomFilter, dateFilter, movieFilter, formatFilter, statusFilter, filterKey])

  const openCreate = () => {
    setFeedback(null)
    setFormError(null)
    const firstMovie = schedulableMovies[0]
    const compatibleRoom =
      activeRooms.find((r) => firstMovie?.supportedFormats.includes(r.format)) ?? activeRooms[0]
    setFormValues({
      movieId: firstMovie?.id ?? '',
      roomId: compatibleRoom?.id ?? '',
      date: dateFilter || defaultTomorrowDate(),
      time: '19:00',
      pricingCategory: 'WEEKDAY',
      createStatus: 'ACTIVE',
      activateDraft: false,
    })
    setEditorMode('create')
  }

  const openEdit = useCallback(
    async (showtime: Showtime) => {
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
        message: 'Vui lòng chọn đầy đủ phim, phòng chiếu, ngày và giờ bắt đầu.',
      })
      return
    }

    const selectedMovie = movieById.get(formValues.movieId)
    const selectedRoom = roomById.get(formValues.roomId)
    if (selectedMovie && selectedRoom && !selectedMovie.supportedFormats.includes(selectedRoom.format)) {
      setFormError({
        code: 'FORMAT_MISMATCH',
        title: 'Định dạng phòng không tương thích với phim',
        message: `Phim “${selectedMovie.title}” chỉ hỗ trợ ${selectedMovie.supportedFormats.join(', ')}, không chiếu được ở phòng định dạng ${selectedRoom.format}.`,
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
          message: `Phiên bản mới: v${updated.version}, chiếm phòng đến ${formatTime(updated.occupiedUntil)}.`,
        })
      }
    } catch (err: unknown) {
      setFormError(describeShowtimeError(err))
    } finally {
      setSubmitting(false)
    }
  }

  const openCancelFlow = useCallback(async (showtime: Showtime) => {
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
        message: 'Nhập lý do từ 1 đến 500 ký tự để lưu vào nhật ký vận hành và thông báo khách hàng.',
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
      setFeedback({
        tone: 'success',
        title: 'Đã tiếp nhận yêu cầu huỷ suất chiếu',
        message:
          'Suất chiếu đã chuyển sang trạng thái Đã huỷ (đang xử lý giải phóng ghế giữ và hoàn vé cho khách bị ảnh hưởng).',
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
              <p className="font-semibold text-screen">{movie?.title ?? s.movieId}</p>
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
              <p className="font-semibold text-screen">{room?.name ?? s.roomId}</p>
              <p className="mt-0.5 text-caption text-dust">Sơ đồ v{s.layoutVersion}</p>
            </div>
          )
        },
      },
      {
        key: 'time',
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
        header: 'Trạng thái',
        render: (s) => (
          <div>
            <StatusBadge status={s.status} labelOverride={s.status === 'ACTIVE' ? 'Đang mở bán' : undefined} />
            {s.cancellationStatus === 'PROCESSING' && (
              <p className="mt-1 text-caption text-lamp">Đang xử lý huỷ vé</p>
            )}
          </div>
        ),
      },
      {
        key: 'version',
        header: 'Phiên bản',
        align: 'right',
        tabular: true,
        render: (s) => <span className="text-dust">v{s.version}</span>,
      },
      {
        key: 'actions',
        header: 'Thao tác',
        align: 'right',
        render: (s) => {
          const terminal = s.status === 'CANCELLED' || s.status === 'COMPLETED'
          if (terminal) {
            return <span className="text-caption text-dust">Không thể sửa</span>
          }
          return (
            <div className="flex justify-end gap-2">
              <Button
                variant="secondary"
                size="sm"
                busy={loadingShowtimeId === s.id}
                busyLabel="Đang mở…"
                onClick={() => void openEdit(s)}
              >
                Chỉnh sửa
              </Button>
              <Button
                variant="danger"
                size="sm"
                busy={impactLoadingId === s.id}
                busyLabel="Kiểm tra…"
                onClick={() => void openCancelFlow(s)}
              >
                Huỷ suất chiếu
              </Button>
            </div>
          )
        },
      },
    ],
    [movieById, roomById, loadingShowtimeId, impactLoadingId, openEdit, openCancelFlow],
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

  const roomFilterId = useId()
  const dateFilterId = useId()
  const movieFilterId = useId()
  const formatFilterId = useId()
  const statusFilterId = useId()
  const formMovieId = useId()
  const formRoomId = useId()
  const formDateId = useId()
  const formTimeId = useId()
  const formPricingId = useId()
  const formStatusId = useId()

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
          <Button onClick={openCreate}>Thêm suất chiếu mới</Button>
        </div>
      </div>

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
                  : `Đang chỉnh sửa phiên bản v${editorMode.version} (expectedVersion sẽ được gửi khi lưu).`}
              </p>
            </div>
            <Button variant="ghost" size="sm" disabled={submitting} onClick={() => setEditorMode(null)}>
              Đóng biểu mẫu
            </Button>
          </div>

          {formError && (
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
            <div className="grid gap-5 md:grid-cols-2">
              <Field id={formMovieId} label="Phim chiếu" required>
                <Select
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

              <Field id={formRoomId} label="Phòng chiếu" required>
                <Select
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
              <Field id={formDateId} label="Ngày chiếu" required>
                <Input
                  type="date"
                  value={formValues.date}
                  onChange={(e) => setFormValues((prev) => ({ ...prev, date: e.target.value }))}
                />
              </Field>

              <Field id={formTimeId} label="Giờ bắt đầu (UTC+7)" required>
                <Input
                  type="time"
                  value={formValues.time}
                  onChange={(e) => setFormValues((prev) => ({ ...prev, time: e.target.value }))}
                />
              </Field>

              <Field id={formPricingId} label="Khung giá vé" required>
                <Select
                  value={formValues.pricingCategory}
                  onChange={(e) =>
                    setFormValues((prev) => ({ ...prev, pricingCategory: e.target.value as PricingCategory }))
                  }
                >
                  <option value="WEEKDAY">Ngày thường (WEEKDAY)</option>
                  <option value="WEEKEND">Cuối tuần (WEEKEND)</option>
                  <option value="EARLY">Suất sớm (EARLY)</option>
                </Select>
              </Field>

              {editorMode === 'create' ? (
                <Field id={formStatusId} label="Trạng thái ban đầu" required>
                  <Select
                    value={formValues.createStatus}
                    onChange={(e) =>
                      setFormValues((prev) => ({ ...prev, createStatus: e.target.value as 'DRAFT' | 'ACTIVE' }))
                    }
                  >
                    <option value="ACTIVE">Mở bán ngay (ACTIVE)</option>
                    <option value="DRAFT">Lưu bản nháp (DRAFT)</option>
                  </Select>
                </Field>
              ) : editorMode.status === 'DRAFT' ? (
                <div className="flex items-end pb-2">
                  <label className="flex cursor-pointer items-center gap-2.5 text-screen">
                    <input
                      type="checkbox"
                      checked={formValues.activateDraft}
                      onChange={(e) => setFormValues((prev) => ({ ...prev, activateDraft: e.target.checked }))}
                      className="size-4 accent-lamp"
                    />
                    <span className="font-semibold">Kích hoạt mở bán ngay</span>
                  </label>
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
              <Button variant="secondary" disabled={submitting} onClick={() => setEditorMode(null)}>
                Huỷ
              </Button>
              <Button type="submit" busy={submitting} busyLabel="Đang lưu…">
                {editorMode === 'create' ? 'Tạo suất chiếu' : 'Lưu thay đổi'}
              </Button>
            </div>
          </form>
        </Panel>
      )}

      <Panel compact>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-6 lg:items-end">
          <Field id={roomFilterId} label="Phòng chiếu">
            <Select value={roomFilter} onChange={(e) => setRoomFilter(e.target.value)}>
              <option value="">Tất cả phòng</option>
              {rooms.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name} ({r.format})
                </option>
              ))}
            </Select>
          </Field>

          <Field id={dateFilterId} label="Ngày chiếu">
            <Input type="date" value={dateFilter} onChange={(e) => setDateFilter(e.target.value)} />
          </Field>

          <Field id={movieFilterId} label="Phim">
            <Select value={movieFilter} onChange={(e) => setMovieFilter(e.target.value)}>
              <option value="">Tất cả phim</option>
              {movies.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.title}
                </option>
              ))}
            </Select>
          </Field>

          <Field id={formatFilterId} label="Định dạng">
            <Select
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
            <Select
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
              <Button onClick={openCreate}>Thêm suất chiếu mới</Button>
            )
          }
        />
      ) : (
        <div>
          <p aria-live="polite" className="mb-3 text-caption text-dust">
            {nextCursor !== null
              ? `Đang hiển thị ${showtimes.length} suất chiếu (còn thêm)`
              : `Tổng cộng ${showtimes.length} suất chiếu`}
          </p>
          <DataTable
            columns={columns}
            rows={showtimes}
            rowKey={(s) => s.id}
            caption="Danh sách lịch chiếu trong hệ thống quản trị"
          />
          <CursorPagination hasMore={nextCursor !== null} loading={loadingMore} onLoadMore={handleLoadMore} />
        </div>
      )}

      <CancellationImpactDialog
        showtime={cancelTarget}
        impact={cancelImpact}
        movieTitle={cancelTarget ? movieById.get(cancelTarget.movieId)?.title ?? cancelTarget.movieId : ''}
        roomName={cancelTarget ? roomById.get(cancelTarget.roomId)?.name ?? cancelTarget.roomId : ''}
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
  const reasonId = useId()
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
      onCancel={(e) => {
        e.preventDefault()
        if (!busy) onCancel()
      }}
      className="m-auto w-[min(100%-2rem,34rem)] rounded-panel border border-aisle bg-wall p-6 text-screen backdrop:bg-house/80"
    >
      <h2 id={titleId} className="display-wide text-step-2 font-bold text-velvet">
        Cảnh báo huỷ suất chiếu
      </h2>

      {showtime && impact && (
        <div className="mt-3 grid gap-4">
          <p className="text-dust">
            Bạn sắp huỷ suất chiếu <span className="font-semibold text-screen">{movieTitle}</span> tại{' '}
            <span className="font-semibold text-screen">{roomName}</span> lúc{' '}
            <span className="tabular font-semibold text-lamp">{formatTime(showtime.startsAt)}</span> (
            {formatWeekdayDay(showtime.startsAt)}).
          </p>

          <div className="grid grid-cols-3 gap-3">
            <div className="rounded-control border border-aisle bg-house p-3">
              <p className="text-caption text-dust">Ghế đang giữ (HELD)</p>
              <p className="tabular mt-1 text-step-2 font-bold text-lamp">{impact.heldSeats}</p>
            </div>
            <div className="rounded-control border border-aisle bg-house p-3">
              <p className="text-caption text-dust">Vé đã bán (SOLD)</p>
              <p className="tabular mt-1 text-step-2 font-bold text-velvet">{impact.soldTickets}</p>
            </div>
            <div className="rounded-control border border-aisle bg-house p-3">
              <p className="text-caption text-dust">Đơn ảnh hưởng</p>
              <p className="tabular mt-1 text-step-2 font-bold text-screen">{impact.affectedBookings}</p>
            </div>
          </div>

          <p className="tabular text-caption text-dust">
            Mã xác nhận ảnh hưởng (v{impact.version}) có hiệu lực đến {formatTime(impact.expiresAt)}. Hành động huỷ không thể hoàn tác.
          </p>

          {error && (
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
            hint="Bắt buộc nhập (tối đa 500 ký tự) để lưu nhật ký kiểm toán."
          >
            <Textarea
              value={reason}
              maxLength={500}
              placeholder="Ví dụ: Bảo trì khẩn cấp máy chiếu phòng A"
              onChange={(e) => onReasonChange(e.target.value)}
            />
          </Field>

          <div className="mt-2 flex flex-wrap justify-end gap-3">
            <button
              ref={cancelBtnRef}
              type="button"
              disabled={busy}
              onClick={onCancel}
              className="rounded-control border border-seat-line px-4 py-2.5 font-semibold text-screen hover:border-lamp disabled:cursor-not-allowed disabled:opacity-60"
            >
              Ở lại
            </button>
            <Button variant="danger" busy={busy} busyLabel="Đang huỷ suất…" onClick={onConfirm}>
              Xác nhận huỷ suất chiếu
            </Button>
          </div>
        </div>
      )}
    </dialog>
  )
}
