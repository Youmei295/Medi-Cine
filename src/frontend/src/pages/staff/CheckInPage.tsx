import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react'
import {
  confirmAdmissionApi,
  generateAdmissionAttemptId,
  isValidOpaqueId,
  listAdmissionShowtimesApi,
  lookupTicketApi,
  previewAdmissionApi,
} from '../../api/admission'
import { ApiHttpError, generateIdempotencyKey } from '../../api/client'
import { listAllMoviesApi } from '../../api/discovery'
import { QrScannerView } from '../../components/staff/QrScannerView'
import {
  ValidationResultPanel,
  type ConfirmAdmissionState,
  type ValidationPanelData,
} from '../../components/staff/ValidationResultPanel'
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
  type Column,
} from '../../components/ui'
import { dateKey, formatTime, formatWeekdayDay } from '../../lib/format'
import { usePageTitle } from '../../lib/pageTitle'
import type {
  AdmissionPreview,
  Movie,
  ScreenFormat,
  Showtime,
  TicketLookup,
} from '../../types/api'

type ActiveTab = 'admission' | 'lookup'

interface SessionAdmissionRecord {
  admissionId: string
  attemptId: string
  ticketId: string
  movieTitle: string
  seatLabel: string
  recordedAt: string
  replayed: boolean
}

const SHOWTIME_PAGE_SIZE = 18
const FORMATS: ScreenFormat[] = ['2D', '3D', 'IMAX']
const WINDOW_BEFORE_MS = 30 * 60_000
const WINDOW_AFTER_MS = 15 * 60_000

type WindowHintKind = 'open' | 'upcoming' | 'closed' | 'blocked'

interface WindowHint {
  kind: WindowHintKind
  label: string
}

function getWindowHint(showtime: Showtime, nowMs: number): WindowHint {
  if (showtime.status === 'CANCELLED' || showtime.cancellationStatus !== 'NONE') {
    return { kind: 'blocked', label: 'Chặn vào rạp' }
  }
  if (showtime.status === 'DRAFT') {
    return { kind: 'upcoming', label: 'Chưa mở bán' }
  }
  if (showtime.status === 'COMPLETED') {
    return { kind: 'closed', label: 'Đã chiếu xong' }
  }
  const startsMs = new Date(showtime.startsAt).getTime()
  const diffMs = nowMs - startsMs
  if (diffMs >= -WINDOW_BEFORE_MS && diffMs < WINDOW_AFTER_MS) {
    return { kind: 'open', label: 'Đang mở soát vé' }
  }
  if (diffMs < -WINDOW_BEFORE_MS) {
    return { kind: 'upcoming', label: 'Chưa mở' }
  }
  return { kind: 'closed', label: 'Đã đóng' }
}

function pickInitialShowtime(items: Showtime[], nowMs: number): Showtime | null {
  if (items.length === 0) return null
  const inWindow = items.find(
    (s) => s.status === 'ACTIVE' && s.cancellationStatus === 'NONE' && getWindowHint(s, nowMs).kind === 'open',
  )
  if (inWindow) return inWindow
  const firstActive = items.find((s) => s.status === 'ACTIVE' && s.cancellationStatus === 'NONE')
  if (firstActive) return firstActive
  return items[0]
}

function formatRecordedTime(iso: string): string {
  return new Intl.DateTimeFormat('vi-VN', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
    timeZone: 'Asia/Ho_Chi_Minh',
  }).format(new Date(iso))
}

function describeShowtimesError(err: unknown): string {
  if (err instanceof ApiHttpError) {
    if (err.status === 401 || err.status === 403) {
      return 'Phiên đăng nhập không có quyền nhân viên soát vé hoặc đã hết hạn.'
    }
    if (err.status === 400) {
      return 'Tham số lọc ngày hoặc định dạng chiếu không hợp lệ.'
    }
    return err.body.message || 'Không thể tải danh sách suất chiếu.'
  }
  return 'Không thể kết nối tới máy chủ để tải danh sách suất chiếu.'
}

function describePreviewRequestError(err: unknown): string {
  if (err instanceof ApiHttpError) {
    if (err.status === 422) {
      return err.body.message || 'Mã vé hoặc suất chiếu không đúng định dạng yêu cầu (3–2048 ký tự).'
    }
    if (err.status === 401 || err.status === 403) {
      return 'Phiên làm việc đã hết hạn hoặc không có quyền soát vé.'
    }
    return `${err.status} ${err.body.code}: ${err.body.message}`
  }
  return 'Không kết nối được tới máy chủ khi kiểm tra vé. Vui lòng thử lại.'
}

function describeLookupError(err: unknown): { title: string; message: string } {
  if (err instanceof ApiHttpError) {
    if (err.status === 404 && err.body.code === 'TICKET_NOT_FOUND') {
      return {
        title: 'Không tìm thấy vé (404 TICKET_NOT_FOUND)',
        message: 'Không có vé nào khớp với mã định danh bạn vừa nhập. Hãy kiểm tra lại từng ký tự.',
      }
    }
    if (err.status === 422) {
      return {
        title: 'Mã vé không hợp lệ (422 VALIDATION_ERROR)',
        message: 'Mã vé phải gồm 3–64 ký tự chữ cái, số, dấu gạch dưới hoặc gạch ngang và bắt đầu bằng chữ cái hoặc số.',
      }
    }
    if (err.status === 401 || err.status === 403) {
      return {
        title: `Không có quyền tra cứu (${err.status} ${err.body.code})`,
        message: 'Vui lòng đăng nhập lại bằng tài khoản nhân viên hoặc quản trị viên.',
      }
    }
    return {
      title: `Tra cứu thất bại (${err.status} ${err.body.code})`,
      message: err.body.message || 'Máy chủ không thể xử lý yêu cầu tra cứu.',
    }
  }
  return {
    title: 'Lỗi kết nối máy chủ',
    message: 'Không thể kết nối tới máy chủ để tra cứu vé.',
  }
}

export default function CheckInPage() {
  usePageTitle('Soát vé tại rạp')

  const [dateFilter, setDateFilter] = useState('')
  const [formatFilter, setFormatFilter] = useState<ScreenFormat | ''>('')
  const [showtimesAttempt, setShowtimesAttempt] = useState(0)

  const [showtimes, setShowtimes] = useState<Showtime[]>([])
  const [nextCursor, setNextCursor] = useState<string | null>(null)
  const [loadedQueryKey, setLoadedQueryKey] = useState<string | null>(null)
  const [loadingMore, setLoadingMore] = useState(false)
  const [showtimesError, setShowtimesError] = useState<string | null>(null)
  const [moviesById, setMoviesById] = useState<Map<string, Movie>>(() => new Map())
  const [nowMs, setNowMs] = useState(() => Date.now())

  const [selectedShowtime, setSelectedShowtime] = useState<Showtime | null>(null)
  const hasUserSelectedShowtimeRef = useRef(false)

  const [activeTab, setActiveTab] = useState<ActiveTab>('admission')

  // UC12 preview & confirm state
  const [admissionInput, setAdmissionInput] = useState('')
  const [previewFieldError, setPreviewFieldError] = useState<string | undefined>(undefined)
  const [previewLoading, setPreviewLoading] = useState(false)
  const [previewError, setPreviewError] = useState<string | null>(null)
  const [previewData, setPreviewData] = useState<AdmissionPreview | null>(null)
  const [boundTarget, setBoundTarget] = useState<{ showtimeId: string; ticketIdentifier: string } | null>(null)
  const [confirmState, setConfirmState] = useState<ConfirmAdmissionState | null>(null)

  // UC19 read-only manual lookup state
  const [lookupInput, setLookupInput] = useState('')
  const [lookupFieldError, setLookupFieldError] = useState<string | undefined>(undefined)
  const [lookupLoading, setLookupLoading] = useState(false)
  const [lookupError, setLookupError] = useState<{ title: string; message: string } | null>(null)
  const [lookupData, setLookupData] = useState<TicketLookup | null>(null)

  // In-memory session check-in history (no QR secrets stored)
  const [sessionHistory, setSessionHistory] = useState<SessionAdmissionRecord[]>([])

  const loadMoreControllerRef = useRef<AbortController | null>(null)
  const previewControllerRef = useRef<AbortController | null>(null)
  const lookupControllerRef = useRef<AbortController | null>(null)
  const activeAttemptIdRef = useRef<string | null>(null)

  const dateFilterId = useId()
  const formatFilterId = useId()
  const admissionFieldId = useId()
  const lookupFieldId = useId()
  const tabAdmissionId = useId()
  const tabLookupId = useId()
  const panelAdmissionId = useId()
  const panelLookupId = useId()

  useEffect(() => {
    const timer = window.setInterval(() => {
      setNowMs(Date.now())
    }, 30_000)
    return () => {
      window.clearInterval(timer)
      activeAttemptIdRef.current = null
      loadMoreControllerRef.current?.abort()
      previewControllerRef.current?.abort()
      lookupControllerRef.current?.abort()
    }
  }, [])

  const queryKey = `${dateFilter}|${formatFilter}|${showtimesAttempt}`
  const showtimesLoading = loadedQueryKey !== queryKey

  useEffect(() => {
    const controller = new AbortController()
    loadMoreControllerRef.current?.abort()

    const loadShowtimes = listAdmissionShowtimesApi(
      {
        limit: SHOWTIME_PAGE_SIZE,
        date: dateFilter || undefined,
        format: formatFilter || undefined,
      },
      controller.signal,
    )

    const loadMovies = listAllMoviesApi({}, controller.signal).catch(() => [] as Movie[])

    Promise.all([loadShowtimes, loadMovies])
      .then(([page, movies]) => {
        if (controller.signal.aborted) return
        const fetchedAt = Date.now()
        setNowMs(fetchedAt)
        setShowtimesError(null)
        setShowtimes(page.items)
        setNextCursor(page.nextCursor)
        setMoviesById((prev) => {
          if (movies.length === 0 && prev.size > 0) return prev
          const map = new Map<string, Movie>()
          for (const m of movies) map.set(m.id, m)
          return map
        })

        setSelectedShowtime((prev) => {
          if (prev) {
            const refreshed = page.items.find((s) => s.id === prev.id)
            if (refreshed) return refreshed
            if (hasUserSelectedShowtimeRef.current) return prev
          }
          return pickInitialShowtime(page.items, fetchedAt)
        })
        setLoadedQueryKey(queryKey)
      })
      .catch((err) => {
        if (controller.signal.aborted) return
        setShowtimesError(describeShowtimesError(err))
        setLoadedQueryKey(queryKey)
      })

    return () => controller.abort()
  }, [dateFilter, formatFilter, showtimesAttempt, queryKey])

  async function handleLoadMore() {
    if (!nextCursor || loadingMore) return
    loadMoreControllerRef.current?.abort()
    const controller = new AbortController()
    loadMoreControllerRef.current = controller
    setLoadingMore(true)
    setShowtimesError(null)
    try {
      const page = await listAdmissionShowtimesApi(
        {
          limit: SHOWTIME_PAGE_SIZE,
          cursor: nextCursor,
          date: dateFilter || undefined,
          format: formatFilter || undefined,
        },
        controller.signal,
      )
      if (controller.signal.aborted) return
      setShowtimes((prev) => {
        const seen = new Set(prev.map((s) => s.id))
        const next = [...prev]
        for (const item of page.items) {
          if (!seen.has(item.id)) next.push(item)
        }
        return next
      })
      setNextCursor(page.nextCursor)
    } catch (err) {
      if (controller.signal.aborted) return
      setShowtimesError(describeShowtimesError(err))
    } finally {
      if (!controller.signal.aborted) {
        setLoadingMore(false)
      }
    }
  }

  const runPreview = useCallback(async (showtimeId: string, rawIdentifier: string) => {
    const trimmed = rawIdentifier.trim()
    if (trimmed.length < 3 || trimmed.length > 2048) {
      setPreviewFieldError('Mã vé hoặc chuỗi QR phải dài từ 3 đến 2048 ký tự.')
      return
    }

    previewControllerRef.current?.abort()
    const controller = new AbortController()
    previewControllerRef.current = controller
    activeAttemptIdRef.current = null

    setPreviewFieldError(undefined)
    setPreviewError(null)
    setPreviewData(null)
    setConfirmState(null)
    setBoundTarget({ showtimeId, ticketIdentifier: trimmed })
    setPreviewLoading(true)

    try {
      const preview = await previewAdmissionApi(
        { showtimeId, ticketIdentifier: trimmed },
        controller.signal,
      )
      if (controller.signal.aborted) return
      setPreviewData(preview)
      if (preview.result === 'VALID') {
        const nextAttemptId = generateAdmissionAttemptId()
        activeAttemptIdRef.current = nextAttemptId
        setConfirmState({
          attemptId: nextAttemptId,
          idempotencyKey: generateIdempotencyKey('admission'),
          busy: false,
          error: null,
          result: null,
        })
      } else {
        activeAttemptIdRef.current = null
        setConfirmState(null)
      }
    } catch (err) {
      if (controller.signal.aborted) return
      setPreviewError(describePreviewRequestError(err))
    } finally {
      if (!controller.signal.aborted) {
        setPreviewLoading(false)
      }
    }
  }, [])

  const handleQrDetected = useCallback(
    (decodedText: string) => {
      setAdmissionInput(decodedText)
      setPreviewFieldError(undefined)
      if (!selectedShowtime) {
        setPreviewError('Vui lòng chọn suất chiếu trước khi kiểm tra mã QR.')
        return
      }
      void runPreview(selectedShowtime.id, decodedText)
    },
    [runPreview, selectedShowtime],
  )

  function handlePreviewSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!selectedShowtime) {
      setPreviewError('Vui lòng chọn một suất chiếu ở danh sách phía trên trước khi kiểm tra vé.')
      return
    }
    void runPreview(selectedShowtime.id, admissionInput)
  }

  const getMovieLabel = useCallback(
    (showtimeId: string): string => {
      const found = showtimes.find((s) => s.id === showtimeId)
      if (!found) return `Suất ${showtimeId.slice(0, 8)}`
      return moviesById.get(found.movieId)?.title ?? `Phim ${found.movieId.slice(0, 8)}`
    },
    [moviesById, showtimes],
  )

  const handleConfirmAdmission = useCallback(async () => {
    if (!boundTarget || !confirmState || confirmState.busy || confirmState.result) return
    const currentAttemptId = confirmState.attemptId
    const currentIdempotencyKey = confirmState.idempotencyKey
    const currentTarget = boundTarget
    const ticketInfo = previewData?.ticket

    setConfirmState((prev) =>
      prev && prev.attemptId === currentAttemptId ? { ...prev, busy: true, error: null } : prev,
    )
    try {
      const res = await confirmAdmissionApi(
        {
          attemptId: currentAttemptId,
          showtimeId: currentTarget.showtimeId,
          ticketIdentifier: currentTarget.ticketIdentifier,
        },
        currentIdempotencyKey,
      )
      if (activeAttemptIdRef.current !== currentAttemptId) return
      setConfirmState((prev) =>
        prev && prev.attemptId === currentAttemptId ? { ...prev, busy: false, error: null, result: res } : prev,
      )

      setSessionHistory((prev) => {
        const nextEntry: SessionAdmissionRecord = {
          admissionId: res.admission.id,
          attemptId: res.admission.attemptId,
          ticketId: res.admission.ticketId,
          movieTitle: ticketInfo?.movieTitle ?? getMovieLabel(res.admission.showtimeId),
          seatLabel: ticketInfo?.seatLabel ?? 'Chưa rõ',
          recordedAt: res.admission.recordedAt,
          replayed: res.replayed,
        }
        const filtered = prev.filter((item) => item.admissionId !== nextEntry.admissionId)
        return [nextEntry, ...filtered]
      })
    } catch (err) {
      if (activeAttemptIdRef.current !== currentAttemptId) return
      const httpErr =
        err instanceof ApiHttpError
          ? err
          : new ApiHttpError(503, {
              code: 'SERVICE_UNAVAILABLE',
              message: 'Không thể kết nối tới máy chủ.',
              details: [],
              requestId: generateIdempotencyKey('req_client'),
            })
      setConfirmState((prev) =>
        prev && prev.attemptId === currentAttemptId ? { ...prev, busy: false, error: httpErr } : prev,
      )
    }
  }, [boundTarget, confirmState, getMovieLabel, previewData])

  const handleResetAdmission = useCallback(() => {
    previewControllerRef.current?.abort()
    activeAttemptIdRef.current = null
    setAdmissionInput('')
    setPreviewFieldError(undefined)
    setPreviewError(null)
    setPreviewData(null)
    setBoundTarget(null)
    setConfirmState(null)
  }, [])

  const runLookup = useCallback(async (rawId: string) => {
    const trimmed = rawId.trim()
    if (!isValidOpaqueId(trimmed)) {
      setLookupFieldError(
        'Mã vé không hợp lệ. Mã phải dài 3–64 ký tự (chữ cái, số, "_" hoặc "-") và bắt đầu bằng chữ cái hoặc số.',
      )
      return
    }

    lookupControllerRef.current?.abort()
    const controller = new AbortController()
    lookupControllerRef.current = controller

    setLookupFieldError(undefined)
    setLookupError(null)
    setLookupData(null)
    setLookupLoading(true)

    try {
      const ticket = await lookupTicketApi({ ticketIdentifier: trimmed }, controller.signal)
      if (controller.signal.aborted) return
      setLookupData(ticket)
    } catch (err) {
      if (controller.signal.aborted) return
      setLookupError(describeLookupError(err))
    } finally {
      if (!controller.signal.aborted) {
        setLookupLoading(false)
      }
    }
  }, [])

  function handleLookupSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    void runLookup(lookupInput)
  }

  const handleResetLookup = useCallback(() => {
    lookupControllerRef.current?.abort()
    setLookupInput('')
    setLookupFieldError(undefined)
    setLookupError(null)
    setLookupData(null)
  }, [])

  const handleSwitchLookupToAdmission = useCallback(
    (ticketId: string) => {
      if (!selectedShowtime) return
      setActiveTab('admission')
      setAdmissionInput(ticketId)
      void runPreview(selectedShowtime.id, ticketId)
    },
    [runPreview, selectedShowtime],
  )

  function handleSelectShowtime(showtime: Showtime) {
    hasUserSelectedShowtimeRef.current = true
    previewControllerRef.current?.abort()
    activeAttemptIdRef.current = null
    setSelectedShowtime(showtime)
    setPreviewError(null)
    setPreviewData(null)
    setConfirmState(null)
    setBoundTarget(null)
  }

  const hasFilters = Boolean(dateFilter || formatFilter)

  const admissionPanelData: ValidationPanelData | null = previewData
    ? {
        mode: 'preview',
        preview: previewData,
        confirmState,
        onConfirm: () => void handleConfirmAdmission(),
        onReset: handleResetAdmission,
      }
    : null

  const lookupPanelData: ValidationPanelData | null = lookupData
    ? {
        mode: 'lookup',
        lookup: lookupData,
        hasSelectedShowtime: Boolean(selectedShowtime),
        onCheckAdmission: handleSwitchLookupToAdmission,
        onReset: handleResetLookup,
      }
    : null

  const historyColumns: Column<SessionAdmissionRecord>[] = useMemo(
    () => [
      {
        key: 'ticketId',
        header: 'Mã vé',
        tabular: true,
        render: (row) => <span className="font-semibold text-screen">{row.ticketId}</span>,
      },
      {
        key: 'movieTitle',
        header: 'Phim',
        render: (row) => <span className="text-screen">{row.movieTitle}</span>,
      },
      {
        key: 'seatLabel',
        header: 'Ghế',
        tabular: true,
        render: (row) => <span className="font-semibold text-lamp">{row.seatLabel}</span>,
      },
      {
        key: 'recordedAt',
        header: 'Thời điểm ghi nhận',
        tabular: true,
        render: (row) => <span className="text-dust">{formatRecordedTime(row.recordedAt)}</span>,
      },
      {
        key: 'status',
        header: 'Trạng thái',
        render: (row) => (
          <StatusBadge
            status={row.replayed ? 'PENDING' : 'VALID'}
            labelOverride={row.replayed ? 'Ghi nhận trùng khóa' : 'Ghi nhận mới'}
          />
        ),
      },
    ],
    [],
  )

  const selectedMovieTitle = selectedShowtime
    ? moviesById.get(selectedShowtime.movieId)?.title ?? `Phim (${selectedShowtime.movieId.slice(0, 8)})`
    : null
  const selectedIsCancelled =
    selectedShowtime !== null &&
    (selectedShowtime.status === 'CANCELLED' || selectedShowtime.cancellationStatus !== 'NONE')

  return (
    <div className="grid min-w-0 gap-6">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="display-wide text-step-3 font-bold text-screen">Soát vé tại rạp</h1>
          <p className="mt-1 text-dust">
            Quét mã QR hoặc nhập mã vé để kiểm tra điều kiện vào rạp và tra cứu thông tin vé chỉ đọc.
          </p>
        </div>
        <Button variant="secondary" size="sm" onClick={() => setShowtimesAttempt((n) => n + 1)}>
          Làm mới suất chiếu
        </Button>
      </header>

      {/* Showtime selector strip */}
      <section aria-labelledby="checkin-showtimes-heading" className="grid min-w-0 gap-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 id="checkin-showtimes-heading" className="display-wide text-step-2 font-bold text-screen">
            Suất chiếu soát vé
          </h2>
          <p className="text-caption text-dust">
            Khung giờ vào rạp: 30 phút trước đến trước 15 phút sau giờ chiếu.
          </p>
        </div>

        <Panel compact className="min-w-0">
          <div className="flex flex-wrap items-end gap-3">
            <div className="w-full sm:w-48">
              <Field id={dateFilterId} label="Ngày chiếu">
                <Input
                  type="date"
                  value={dateFilter}
                  onChange={(e) => setDateFilter(e.target.value)}
                />
              </Field>
            </div>
            <div className="w-full sm:w-40">
              <Field id={formatFilterId} label="Định dạng">
                <Select
                  value={formatFilter}
                  onChange={(e) => setFormatFilter(e.target.value as ScreenFormat | '')}
                >
                  <option value="">Tất cả định dạng</option>
                  {FORMATS.map((fmt) => (
                    <option key={fmt} value={fmt}>
                      {fmt}
                    </option>
                  ))}
                </Select>
              </Field>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button variant="secondary" size="sm" onClick={() => setDateFilter(dateKey(new Date()))}>
                Hôm nay
              </Button>
              {hasFilters && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setDateFilter('')
                    setFormatFilter('')
                  }}
                >
                  Xoá bộ lọc
                </Button>
              )}
            </div>
          </div>
        </Panel>

        {showtimesLoading ? (
          <LoadingSkeleton rows={2} label="Đang tải danh sách suất chiếu soát vé" />
        ) : showtimesError ? (
          <ErrorState
            title="Không tải được danh sách suất chiếu"
            description={showtimesError}
            onRetry={() => setShowtimesAttempt((n) => n + 1)}
          />
        ) : showtimes.length === 0 ? (
          <EmptyState
            title="Không có suất chiếu phù hợp"
            description={
              hasFilters
                ? 'Không tìm thấy suất chiếu nào khớp với bộ lọc ngày hoặc định dạng hiện tại.'
                : 'Hiện chưa có suất chiếu nào trong hệ thống.'
            }
            action={
              hasFilters ? (
                <Button
                  variant="secondary"
                  onClick={() => {
                    setDateFilter('')
                    setFormatFilter('')
                  }}
                >
                  Đặt lại bộ lọc
                </Button>
              ) : (
                <Button variant="secondary" onClick={() => setShowtimesAttempt((n) => n + 1)}>
                  Làm mới
                </Button>
              )
            }
          />
        ) : (
          <div className="min-w-0">
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {showtimes.map((showtime) => {
                const isSelected = selectedShowtime?.id === showtime.id
                const movieTitle =
                  moviesById.get(showtime.movieId)?.title ?? `Phim (${showtime.movieId.slice(0, 8)})`
                const windowHint = getWindowHint(showtime, nowMs)
                return (
                  <button
                    key={showtime.id}
                    type="button"
                    aria-pressed={isSelected}
                    onClick={() => handleSelectShowtime(showtime)}
                    className={`min-w-0 rounded-panel border p-3.5 text-left transition-colors duration-150 ${
                      isSelected
                        ? 'border-lamp bg-lamp/10'
                        : 'border-seat-line bg-wall hover:border-lamp'
                    }`}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <p className="min-w-0 flex-1 truncate font-semibold text-screen" title={movieTitle}>
                        {movieTitle}
                      </p>
                      <span className="shrink-0 rounded-control border border-seat-line px-2 py-0.5 text-caption font-semibold text-screen">
                        {showtime.format}
                      </span>
                    </div>

                    <div className="mt-1.5 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                      <p className="tabular text-step-1 font-bold text-lamp">
                        {formatTime(showtime.startsAt)} đến {formatTime(showtime.endsAt)}
                      </p>
                      <p className="text-caption text-dust">{formatWeekdayDay(showtime.startsAt)}</p>
                    </div>

                    <div className="mt-2.5 flex flex-wrap items-center gap-2">
                      <StatusBadge
                        status={showtime.status}
                        labelOverride={showtime.status === 'ACTIVE' ? 'Đang mở bán' : undefined}
                      />
                      <WindowHintBadge hint={windowHint} />
                    </div>
                  </button>
                )
              })}
            </div>
            <CursorPagination
              hasMore={Boolean(nextCursor)}
              loading={loadingMore}
              onLoadMore={() => void handleLoadMore()}
            />
          </div>
        )}
      </section>

      {/* Admission & Lookup workspace */}
      <section aria-labelledby="checkin-workspace-heading" className="grid min-w-0 gap-4">
        <h2 id="checkin-workspace-heading" className="display-wide text-step-2 font-bold text-screen">
          Quầy soát vé
        </h2>

        <div role="tablist" aria-label="Chế độ thao tác soát vé" className="flex flex-wrap gap-6 border-b border-aisle">
          <button
            id={tabAdmissionId}
            role="tab"
            type="button"
            aria-selected={activeTab === 'admission'}
            aria-controls={panelAdmissionId}
            onClick={() => setActiveTab('admission')}
            className={`-mb-px border-b-2 pb-3 text-step-0 font-semibold transition-colors ${
              activeTab === 'admission'
                ? 'border-lamp text-screen'
                : 'border-transparent text-dust hover:text-screen'
            }`}
          >
            Soát vé vào rạp
          </button>
          <button
            id={tabLookupId}
            role="tab"
            type="button"
            aria-selected={activeTab === 'lookup'}
            aria-controls={panelLookupId}
            onClick={() => setActiveTab('lookup')}
            className={`-mb-px border-b-2 pb-3 text-step-0 font-semibold transition-colors ${
              activeTab === 'lookup'
                ? 'border-lamp text-screen'
                : 'border-transparent text-dust hover:text-screen'
            }`}
          >
            Tra cứu mã vé thủ công
          </button>
        </div>

        {/* Tab 1: Staff admission */}
        <div
          id={panelAdmissionId}
          role="tabpanel"
          aria-labelledby={tabAdmissionId}
          hidden={activeTab !== 'admission'}
          className={activeTab === 'admission' ? 'grid min-w-0 gap-5' : 'hidden'}
        >
          {!selectedShowtime ? (
            <Notice tone="warning" title="Chưa chọn suất chiếu soát vé">
              Hãy chọn một suất chiếu ở danh sách phía trên trước khi quét mã QR hoặc nhập mã vé kiểm tra điều kiện vào rạp.
            </Notice>
          ) : selectedIsCancelled ? (
            <Notice tone="error" title={`Suất chiếu đã bị huỷ: ${selectedMovieTitle}`}>
              Suất chiếu lúc <span className="tabular font-semibold">{formatTime(selectedShowtime.startsAt)}</span> ({formatWeekdayDay(selectedShowtime.startsAt)}) đã bị huỷ. Mọi yêu cầu vào rạp cho suất này sẽ bị chặn. Bạn vẫn có thể kiểm tra vé để giải thích cho khách.
            </Notice>
          ) : (
            <div className="animate-panel-in flex flex-wrap items-center justify-between gap-3 rounded-control border border-seat-line bg-wall px-4 py-3">
              <div className="min-w-0">
                <p className="text-caption text-dust">Suất chiếu đang chọn để soát vé</p>
                <p className="font-semibold text-screen">
                  {selectedMovieTitle}, khung giờ{' '}
                  <span className="tabular text-lamp">
                    {formatTime(selectedShowtime.startsAt)} đến {formatTime(selectedShowtime.endsAt)}
                  </span>{' '}
                  ({formatWeekdayDay(selectedShowtime.startsAt)}, {selectedShowtime.format})
                </p>
              </div>
              <WindowHintBadge hint={getWindowHint(selectedShowtime, nowMs)} />
            </div>
          )}

          <div className="grid min-w-0 items-start gap-6 lg:grid-cols-2">
            <Panel className="grid min-w-0 gap-5">
              <QrScannerView
                onDetected={handleQrDetected}
                paused={activeTab !== 'admission' || previewLoading || Boolean(previewData)}
                disabled={!selectedShowtime}
              />

              <form onSubmit={handlePreviewSubmit} className="grid gap-4 border-t border-aisle pt-5">
                <Field
                  id={admissionFieldId}
                  label="Hoặc nhập mã vé / chuỗi QR"
                  hint="Nhập mã vé thủ công hoặc dán nội dung giải mã từ QR (3 đến 2048 ký tự)."
                  error={previewFieldError}
                >
                  <Input
                    value={admissionInput}
                    onChange={(e) => {
                      setAdmissionInput(e.target.value)
                      if (previewFieldError) setPreviewFieldError(undefined)
                    }}
                    placeholder="Ví dụ: tkt_01J... hoặc chuỗi QR"
                    autoComplete="off"
                    spellCheck={false}
                  />
                </Field>

                <div className="flex flex-wrap items-center gap-3">
                  <Button
                    type="submit"
                    variant="primary"
                    disabled={!selectedShowtime}
                    busy={previewLoading}
                    busyLabel="Đang kiểm tra vé…"
                  >
                    Kiểm tra vé
                  </Button>
                  {admissionInput && (
                    <Button
                      variant="secondary"
                      disabled={previewLoading}
                      onClick={() => {
                        setAdmissionInput('')
                        setPreviewFieldError(undefined)
                      }}
                    >
                      Xoá ô nhập
                    </Button>
                  )}
                </div>
              </form>
            </Panel>

            <Panel className="min-w-0">
              <ValidationResultPanel
                loading={previewLoading}
                error={previewError}
                onRetryRequest={
                  selectedShowtime && admissionInput.trim().length >= 3
                    ? () => void runPreview(selectedShowtime.id, admissionInput)
                    : undefined
                }
                data={admissionPanelData}
                emptyTitle="Chờ quét hoặc nhập mã vé"
                emptyDescription="Kết quả kiểm tra hợp lệ và nút xác nhận vào rạp sẽ hiển thị tại đây."
              />
            </Panel>
          </div>
        </div>

        {/* Tab 2: Read-only manual lookup */}
        <div
          id={panelLookupId}
          role="tabpanel"
          aria-labelledby={tabLookupId}
          hidden={activeTab !== 'lookup'}
          className={activeTab === 'lookup' ? 'grid min-w-0 items-start gap-6 lg:grid-cols-2' : 'hidden'}
        >
          <Panel className="grid min-w-0 gap-4">
            <div>
              <h3 className="display-wide text-step-1 font-bold text-screen">Tra cứu thông tin vé thủ công</h3>
              <p className="mt-1 text-caption text-dust">
                Dùng khi khách không mở được mã QR. Thao tác này chỉ đọc dữ liệu và không làm thay đổi trạng thái vé.
              </p>
            </div>

            <form onSubmit={handleLookupSubmit} className="grid gap-4 border-t border-aisle pt-4">
              <Field
                id={lookupFieldId}
                label="Mã định danh vé"
                required
                hint="Gồm 3 đến 64 ký tự chữ cái, số, '_' hoặc '-', bắt đầu bằng chữ cái hoặc số."
                error={lookupFieldError}
              >
                <Input
                  value={lookupInput}
                  onChange={(e) => {
                    setLookupInput(e.target.value)
                    if (lookupFieldError) setLookupFieldError(undefined)
                  }}
                  placeholder="Ví dụ: tkt_demo_01"
                  autoComplete="off"
                  spellCheck={false}
                />
              </Field>

              <div className="flex flex-wrap items-center gap-3">
                <Button type="submit" variant="primary" busy={lookupLoading} busyLabel="Đang tra cứu…">
                  Tra cứu vé
                </Button>
                {(lookupInput || lookupData || lookupError) && (
                  <Button variant="secondary" disabled={lookupLoading} onClick={handleResetLookup}>
                    Làm mới
                  </Button>
                )}
              </div>
            </form>

            {lookupError && (
              <Notice tone="error" title={lookupError.title}>
                {lookupError.message}
              </Notice>
            )}
          </Panel>

          <Panel className="min-w-0">
            <ValidationResultPanel
              loading={lookupLoading}
              data={lookupPanelData}
              emptyTitle="Chưa có dữ liệu tra cứu"
              emptyDescription="Nhập mã định danh vé ở khung bên cạnh và nhấn Tra cứu vé để xem thông tin suất chiếu, ghế và trạng thái vé."
            />
          </Panel>
        </div>
      </section>

      {/* Section 3: In-memory session history */}
      <section aria-labelledby="checkin-history-heading" className="grid min-w-0 gap-4">
        <div>
          <h2 id="checkin-history-heading" className="display-wide text-step-2 font-bold text-screen">
            Lịch sử soát vé trong phiên
          </h2>
          <p className="mt-0.5 text-caption text-dust">
            Lưu tạm trong bộ nhớ trang hiện tại để nhân viên đối chiếu nhanh, không lưu nội dung mã QR.
          </p>
        </div>

        {sessionHistory.length === 0 ? (
          <EmptyState
            title="Chưa có lượt xác nhận nào trong phiên"
            description="Sau khi xác nhận vé hợp lệ vào rạp tại Quầy soát vé, lượt ghi nhận sẽ hiển thị tại đây."
          />
        ) : (
          <DataTable
            columns={historyColumns}
            rows={sessionHistory}
            rowKey={(row) => row.admissionId}
            caption="Danh sách vé đã xác nhận vào rạp trong phiên làm việc"
          />
        )}
      </section>
    </div>
  )
}

function WindowHintBadge({ hint }: { hint: WindowHint }) {
  const toneClass =
    hint.kind === 'open'
      ? 'border-moss/60 bg-moss/10 text-moss'
      : hint.kind === 'upcoming'
        ? 'border-lamp/60 bg-lamp/10 text-lamp'
        : hint.kind === 'blocked'
          ? 'border-velvet/60 bg-velvet/10 text-velvet'
          : 'border-seat-line bg-house text-dust'

  return (
    <span className={`inline-flex items-center gap-1.5 rounded-control border px-2.5 py-0.5 text-caption font-semibold ${toneClass}`}>
      <WindowHintIcon kind={hint.kind} />
      <span>{hint.label}</span>
    </span>
  )
}

function WindowHintIcon({ kind }: { kind: WindowHintKind }) {
  if (kind === 'open') {
    return (
      <svg aria-hidden="true" viewBox="0 0 16 16" className="size-3.5 shrink-0" fill="none" stroke="currentColor" strokeWidth="2">
        <path d="M3.5 8.5 6.5 11.5 12.5 4.5" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    )
  }
  if (kind === 'blocked') {
    return (
      <svg aria-hidden="true" viewBox="0 0 16 16" className="size-3.5 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.75">
        <circle cx="8" cy="8" r="6" />
        <path d="M4 12 12 4" strokeLinecap="round" />
      </svg>
    )
  }
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" className="size-3.5 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.75">
      <circle cx="8" cy="8" r="6" />
      <path d="M8 4.5V8l2.5 1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}
