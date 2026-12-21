import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { listAdminRoomsApi } from '../../api/adminRooms'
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
import {
  AdmissionAlertModal,
  type AdmissionAlertScenario,
} from '../../components/staff/AdmissionAlertModal'
import { CheckInDialog } from '../../components/staff/CheckInDialog'
import { QrScannerView } from '../../components/staff/QrScannerView'
import {
  getShowtimeRoomName,
  getShowtimeMovieTitle,
  MISSING_SHOWTIME_MOVIE_TITLE,
  ShowtimePickerModal,
  WindowHintBadge,
} from '../../components/staff/ShowtimePickerModal'
import {
  ADMISSION_ERROR_COPY,
  ValidationResultPanel,
  type ConfirmAdmissionState,
  type ValidationPanelData,
} from '../../components/staff/ValidationResultPanel'
import {
  Button,
  DataTable,
  ErrorState,
  LoadingSkeleton,
  Notice,
  Panel,
  StatusBadge,
  type Column,
} from '../../components/ui'
import { apiErrorSentence, getApiErrorMessage } from '../../lib/apiErrorMessages'
import { dateKey, formatTime, formatWeekdayDay } from '../../lib/format'
import { usePageTitle } from '../../lib/pageTitle'
import { useSession } from '../../lib/session'
import type {
  AdmissionPreview,
  Movie,
  ScreenFormat,
  Showtime,
  TicketLookup,
} from '../../types/api'

type ManualMode = 'admission' | 'lookup'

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
const WINDOW_BEFORE_MS = 30 * 60_000
const WINDOW_AFTER_MS = 15 * 60_000

const NON_RETRYABLE_ALERT_CODES = new Set([
  'TICKET_ALREADY_USED',
  'SHOWTIME_CANCELLED',
  'OUTSIDE_ADMISSION_WINDOW',
  'WRONG_SHOWTIME',
  'TICKET_CANCELLED',
  'UNPAID_TICKET',
  'TICKET_NOT_FOUND',
])

function isNonRetryableAlertError(err: ApiHttpError): boolean {
  return (err.status === 409 || err.status === 404) && NON_RETRYABLE_ALERT_CODES.has(err.body.code)
}

function isShowtimeInOpenWindow(showtime: Showtime, nowMs: number): boolean {
  if (showtime.status !== 'ACTIVE' || showtime.cancellationStatus !== 'NONE') return false
  const diffMs = nowMs - new Date(showtime.startsAt).getTime()
  return diffMs >= -WINDOW_BEFORE_MS && diffMs < WINDOW_AFTER_MS
}

function isBookable(showtime: Showtime): boolean {
  return showtime.status === 'ACTIVE' && showtime.cancellationStatus === 'NONE'
}

/** Open window first, then the next session still to open, then any active one of the day. */
function pickInitialShowtime(items: Showtime[], nowMs: number): Showtime | null {
  if (items.length === 0) return null
  const inWindow = items.find((s) => isShowtimeInOpenWindow(s, nowMs))
  if (inWindow) return inWindow
  const upcoming = items.find((s) => isBookable(s) && Date.parse(s.startsAt) + WINDOW_AFTER_MS > nowMs)
  if (upcoming) return upcoming
  return items.find(isBookable) ?? items[0]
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
  const copy = getApiErrorMessage(err, {
    fallback: ['Chưa tải được danh sách suất chiếu', 'Kiểm tra kết nối rồi làm mới danh sách.'],
  })
  return copy ? apiErrorSentence(copy) : 'Làm mới danh sách suất chiếu để thử lại.'
}

function describePreviewRequestError(err: unknown): string {
  const copy = getApiErrorMessage(err, {
    overrides: {
      ...ADMISSION_ERROR_COPY,
      VALIDATION_ERROR: ['Không kiểm tra được mã vé', 'Đối chiếu mã vé và suất chiếu rồi thử lại.'],
      SERVICE_UNAVAILABLE: ['Chưa kiểm tra được vé', 'Kiểm tra kết nối rồi thử lại trước khi cho khách vào.'],
    },
    fallback: ['Chưa kiểm tra được vé', 'Kiểm tra kết nối rồi thử lại.'],
  })
  return copy ? apiErrorSentence(copy) : 'Kiểm tra lại mã vé để thử lại.'
}

function describeLookupError(err: unknown): { title: string; message: string } {
  return getApiErrorMessage(err, {
    overrides: {
      ...ADMISSION_ERROR_COPY,
      VALIDATION_ERROR: ['Mã vé không hợp lệ', 'Đối chiếu và nhập lại mã ghi trên vé của khách.'],
      SERVICE_UNAVAILABLE: ['Chưa tra cứu được vé', 'Kiểm tra kết nối rồi thử tra cứu lại.'],
    },
    fallback: ['Chưa tra cứu được vé', 'Kiểm tra kết nối rồi thử tra cứu lại.'],
  }) ?? { title: 'Chưa tra cứu được vé', message: 'Thử tra cứu lại.' }
}

export default function CheckInPage() {
  usePageTitle('Soát vé vào rạp')
  const { session } = useSession()
  const isAdmin = session?.user.role === 'ADMIN'

  // Admission only opens 30 min before to 15 min after the start (D7), so the default list is
  // today's (Vietnam date). The server filters by date: one request, however long the history.
  const [todayKey] = useState(() => dateKey(new Date()))
  const [dateFilter, setDateFilter] = useState(todayKey)
  const [formatFilter, setFormatFilter] = useState<ScreenFormat | ''>('')
  const [showtimesAttempt, setShowtimesAttempt] = useState(0)

  const [showtimes, setShowtimes] = useState<Showtime[]>([])
  const [nextCursor, setNextCursor] = useState<string | null>(null)
  const [loadedQueryKey, setLoadedQueryKey] = useState<string | null>(null)
  const [loadingMore, setLoadingMore] = useState(false)
  const [showtimesError, setShowtimesError] = useState<string | null>(null)
  const [moviesById, setMoviesById] = useState<Map<string, Movie>>(() => new Map())
  const [ticketMovieTitles, setTicketMovieTitles] = useState<Map<string, string>>(() => new Map())
  const [roomsById, setRoomsById] = useState<Map<string, string>>(() => new Map())
  const [roomNamesByShowtimeId, setRoomNamesByShowtimeId] = useState<Map<string, string>>(() => new Map())
  const [nowMs, setNowMs] = useState(() => Date.now())

  const [selectedShowtime, setSelectedShowtime] = useState<Showtime | null>(null)
  const [switchingShowtime, setSwitchingShowtime] = useState(false)
  const hasUserSelectedShowtimeRef = useRef(false)
  const [pickerOpen, setPickerOpen] = useState(false)
  const pickerTriggerRef = useRef<HTMLButtonElement>(null)
  const restorePickerTriggerRef = useRef(false)

  const [manualMode, setManualMode] = useState<ManualMode>('admission')
  const [decodingFile, setDecodingFile] = useState(false)

  // UC12 preview & confirm state
  const [admissionInput, setAdmissionInput] = useState('')
  const [previewFieldError, setPreviewFieldError] = useState<string | undefined>(undefined)
  const [previewLoading, setPreviewLoading] = useState(false)
  const [previewError, setPreviewError] = useState<string | null>(null)
  const [previewData, setPreviewData] = useState<AdmissionPreview | null>(null)
  const [boundTarget, setBoundTarget] = useState<{ showtimeId: string; ticketIdentifier: string } | null>(null)
  const [confirmState, setConfirmState] = useState<ConfirmAdmissionState | null>(null)

  // Alert guidance dialog state
  const [alertOpen, setAlertOpen] = useState(false)
  const [alertScenario, setAlertScenario] = useState<AdmissionAlertScenario | null>(null)

  // UC19 read-only manual lookup state
  const [lookupInput, setLookupInput] = useState('')
  const [lookupFieldError, setLookupFieldError] = useState<string | undefined>(undefined)
  const [lookupLoading, setLookupLoading] = useState(false)
  const [lookupError, setLookupError] = useState<{ title: string; message: string } | null>(null)
  const [lookupData, setLookupData] = useState<TicketLookup | null>(null)

  // In-memory session check-in history (no QR secrets stored)
  const [sessionHistory, setSessionHistory] = useState<SessionAdmissionRecord[]>([])
  const [historyExpanded, setHistoryExpanded] = useState(false)

  const loadMoreControllerRef = useRef<AbortController | null>(null)
  const previewControllerRef = useRef<AbortController | null>(null)
  const lookupControllerRef = useRef<AbortController | null>(null)
  const switchShowtimeControllerRef = useRef<AbortController | null>(null)
  const activeAttemptIdRef = useRef<string | null>(null)
  const manualInputRef = useRef<HTMLInputElement | null>(null)
  const qrFileTriggerRef = useRef<(() => void) | null>(null)

  const showtimesRef = useRef<Showtime[]>(showtimes)
  const moviesByIdRef = useRef<Map<string, Movie>>(moviesById)
  const ticketMovieTitlesRef = useRef(ticketMovieTitles)
  const roomsByIdRef = useRef<Map<string, string>>(roomsById)
  const roomNamesByShowtimeIdRef = useRef<Map<string, string>>(roomNamesByShowtimeId)

  useEffect(() => {
    showtimesRef.current = showtimes
    moviesByIdRef.current = moviesById
    ticketMovieTitlesRef.current = ticketMovieTitles
    roomsByIdRef.current = roomsById
    roomNamesByShowtimeIdRef.current = roomNamesByShowtimeId
  }, [showtimes, moviesById, ticketMovieTitles, roomsById, roomNamesByShowtimeId])

  const manualInputId = 'staff-manual-code'
  const [compactScreen, setCompactScreen] = useState(() => window.matchMedia('(width < 64rem)').matches)
  const [resultDismissed, setResultDismissed] = useState(false)
  useEffect(() => {
    const media = window.matchMedia('(width < 64rem)')
    const update = () => setCompactScreen(media.matches)
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [])
  const manualHelpId = `${manualInputId}-help`
  const manualErrorId = `${manualInputId}-error`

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
      switchShowtimeControllerRef.current?.abort()
    }
  }, [])

  // Load room names if user has ADMIN role (staff lacks /admin/rooms permission and learns rooms from ticket results)
  useEffect(() => {
    if (!isAdmin) return
    const controller = new AbortController()
    listAdminRoomsApi({ limit: 100 }, controller.signal)
      .then((page) => {
        if (controller.signal.aborted) return
        setRoomsById((prev) => {
          const next = new Map(prev)
          for (const room of page.items) {
            next.set(room.id, room.name)
          }
          return next
        })
      })
      .catch(() => {
        /* Fallback cleanly to start time + format badge when room listing is unavailable. */
      })
    return () => controller.abort()
  }, [isAdmin])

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

  const learnShowtimeFromTicket = useCallback((ticket: TicketLookup | null) => {
    if (!ticket) return
    const title = ticket.movieTitle.trim()
    if (title) {
      setTicketMovieTitles((prev) =>
        prev.get(ticket.showtimeId) === title ? prev : new Map(prev).set(ticket.showtimeId, title),
      )
    }
    if (!ticket.roomName) return
    setRoomNamesByShowtimeId((prev) => {
      if (prev.get(ticket.showtimeId) === ticket.roomName) return prev
      const next = new Map(prev)
      next.set(ticket.showtimeId, ticket.roomName)
      return next
    })
    // Other showtimes in the same room can show the name too (STAFF cannot list rooms).
    const matchedShowtime = showtimesRef.current.find((s) => s.id === ticket.showtimeId)
    if (matchedShowtime) {
      setRoomsById((prev) => {
        if (prev.get(matchedShowtime.roomId) === ticket.roomName) return prev
        const next = new Map(prev)
        next.set(matchedShowtime.roomId, ticket.roomName)
        return next
      })
    }
  }, [])

  const getShowtimeSummary = useCallback((showtimeId: string): string => {
    const found = showtimesRef.current.find((s) => s.id === showtimeId)
    if (!found) return 'Suất chiếu chưa có thông tin'
    const title = getShowtimeMovieTitle(found, moviesByIdRef.current, ticketMovieTitlesRef.current) ?? MISSING_SHOWTIME_MOVIE_TITLE
    const room = getShowtimeRoomName(found, roomNamesByShowtimeIdRef.current, roomsByIdRef.current)
    return room
      ? `${title}, ${formatTime(found.startsAt)}, ${room}`
      : `${title}, ${formatTime(found.startsAt)}, ${found.format}`
  }, [])

  const getMovieLabel = useCallback((showtimeId: string): string => {
    const found = showtimesRef.current.find((s) => s.id === showtimeId)
    if (!found) return 'Suất chiếu chưa có thông tin'
    return getShowtimeMovieTitle(found, moviesByIdRef.current, ticketMovieTitlesRef.current) ?? MISSING_SHOWTIME_MOVIE_TITLE
  }, [])

  const focusManualInput = useCallback(() => {
    window.requestAnimationFrame(() => {
      manualInputRef.current?.focus()
    })
  }, [])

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

  const runPreview = useCallback(
    async (showtimeId: string, rawIdentifier: string) => {
      const trimmed = rawIdentifier.trim()
      if (trimmed.length < 3 || trimmed.length > 2048) {
        setPreviewFieldError('Mã vé còn thiếu hoặc chưa đúng. Nhập mã ghi trên vé hoặc quét lại mã QR.')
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
      setAlertOpen(false)
      setAlertScenario(null)
      setBoundTarget({ showtimeId, ticketIdentifier: trimmed })
      setResultDismissed(false)
      setPreviewLoading(true)

      try {
        const preview = await previewAdmissionApi(
          { showtimeId, ticketIdentifier: trimmed },
          controller.signal,
        )
        if (controller.signal.aborted) return
        learnShowtimeFromTicket(preview.ticket)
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
          setAlertScenario({
            kind: 'preview',
            preview,
            ticketIdentifier: trimmed,
            selectedShowtimeSummary: getShowtimeSummary(showtimeId),
          })
          setAlertOpen(true)
        }
      } catch (err) {
        if (controller.signal.aborted) return
        setPreviewError(describePreviewRequestError(err))
      } finally {
        if (!controller.signal.aborted) {
          setPreviewLoading(false)
        }
      }
    },
    [getShowtimeSummary, learnShowtimeFromTicket],
  )

  const handleQrDetected = useCallback(
    (decodedText: string) => {
      setManualMode('admission')
      setAdmissionInput(decodedText)
      setPreviewFieldError(undefined)
      if (!selectedShowtime) {
        setPreviewError('Chọn suất chiếu trước khi kiểm tra mã QR.')
        return
      }
      void runPreview(selectedShowtime.id, decodedText)
    },
    [runPreview, selectedShowtime],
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
      if (isNonRetryableAlertError(httpErr)) {
        setAlertScenario({
          kind: 'confirm_error',
          error: httpErr,
          preview: previewData,
          ticketIdentifier: currentTarget.ticketIdentifier,
          selectedShowtimeSummary: getShowtimeSummary(currentTarget.showtimeId),
        })
        setAlertOpen(true)
      }
    }
  }, [boundTarget, confirmState, getMovieLabel, getShowtimeSummary, previewData])

  const handleResetAdmission = useCallback(() => {
    previewControllerRef.current?.abort()
    activeAttemptIdRef.current = null
    setAdmissionInput('')
    setPreviewFieldError(undefined)
    setPreviewError(null)
    setPreviewData(null)
    setBoundTarget(null)
    setConfirmState(null)
    setAlertOpen(false)
    setAlertScenario(null)
    focusManualInput()
  }, [focusManualInput])

  const runLookup = useCallback(
    async (rawId: string) => {
      const trimmed = rawId.trim()
      if (!isValidOpaqueId(trimmed)) {
        setLookupFieldError(
          'Mã vé không hợp lệ. Kiểm tra mã trên vé của khách rồi nhập lại.',
        )
        return
      }

      lookupControllerRef.current?.abort()
      const controller = new AbortController()
      lookupControllerRef.current = controller

      setLookupFieldError(undefined)
      setLookupError(null)
      setLookupData(null)
      setResultDismissed(false)
      setLookupLoading(true)

      try {
        const ticket = await lookupTicketApi({ ticketIdentifier: trimmed }, controller.signal)
        if (controller.signal.aborted) return
        learnShowtimeFromTicket(ticket)
        setLookupData(ticket)
      } catch (err) {
        if (controller.signal.aborted) return
        setLookupError(describeLookupError(err))
      } finally {
        if (!controller.signal.aborted) {
          setLookupLoading(false)
        }
      }
    },
    [learnShowtimeFromTicket],
  )

  const handleResetLookup = useCallback(() => {
    lookupControllerRef.current?.abort()
    setLookupInput('')
    setLookupFieldError(undefined)
    setLookupError(null)
    setLookupData(null)
    focusManualInput()
  }, [focusManualInput])

  const switchToTicketShowtime = useCallback(
    async (ticket: TicketLookup, ticketIdentifierForPreview: string) => {
      switchShowtimeControllerRef.current?.abort()
      const controller = new AbortController()
      switchShowtimeControllerRef.current = controller
      setSwitchingShowtime(true)

      try {
        learnShowtimeFromTicket(ticket)
        let target: Showtime | undefined = showtimesRef.current.find((s) => s.id === ticket.showtimeId)

        if (!target) {
          const ticketDate = dateKey(ticket.startsAt)
          let cursor: string | null = null
          for (let pageIndex = 0; pageIndex < 4; pageIndex += 1) {
            const page = await listAdmissionShowtimesApi(
              { limit: 50, date: ticketDate, cursor },
              controller.signal,
            )
            if (controller.signal.aborted) return
            target = page.items.find((s) => s.id === ticket.showtimeId)
            if (target) {
              setShowtimes((prev) => {
                const seen = new Set(prev.map((s) => s.id))
                const next = [...prev]
                for (const item of page.items) {
                  if (!seen.has(item.id)) next.push(item)
                }
                return next
              })
              if (dateFilter !== ticketDate) {
                setDateFilter(ticketDate)
              }
              break
            }
            if (!page.nextCursor) break
            cursor = page.nextCursor
          }
        }

        if (controller.signal.aborted) return

        if (!target) {
          setAlertOpen(false)
          setDateFilter(dateKey(ticket.startsAt))
          setFormatFilter('')
          setPickerOpen(true)
          setPreviewError('Không tìm thấy suất chiếu tương ứng của vé. Chọn suất chiếu thủ công trong danh sách.')
          return
        }

        hasUserSelectedShowtimeRef.current = true
        setSelectedShowtime(target)
        setAlertOpen(false)
        setAlertScenario(null)
        setManualMode('admission')
        setAdmissionInput(ticketIdentifierForPreview)
        setPreviewFieldError(undefined)
        setPreviewError(null)
        void runPreview(target.id, ticketIdentifierForPreview)
      } catch (err) {
        if (controller.signal.aborted) return
        setPreviewError(describeShowtimesError(err))
        setAlertOpen(false)
      } finally {
        if (!controller.signal.aborted) {
          setSwitchingShowtime(false)
        }
      }
    },
    [dateFilter, learnShowtimeFromTicket, runPreview],
  )

  const handleSwitchLookupToAdmission = useCallback(
    (ticketId: string) => {
      if (!selectedShowtime) return
      setManualMode('admission')
      setAdmissionInput(ticketId)
      void runPreview(selectedShowtime.id, ticketId)
    },
    [runPreview, selectedShowtime],
  )

  const handleSwitchLookupAndCheck = useCallback(
    (lookup: TicketLookup) => {
      void switchToTicketShowtime(lookup, lookup.ticketId)
    },
    [switchToTicketShowtime],
  )

  const handleLookupFromPreview = useCallback(
    (ticketId: string) => {
      setAlertOpen(false)
      setManualMode('lookup')
      setLookupInput(ticketId)
      void runLookup(ticketId)
    },
    [runLookup],
  )

  function handleManualSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (manualMode === 'lookup') {
      void runLookup(lookupInput)
      return
    }
    if (!selectedShowtime) {
      setPreviewError('Chọn suất chiếu ở thanh phía trên rồi kiểm tra vé.')
      return
    }
    void runPreview(selectedShowtime.id, admissionInput)
  }

  function handleSelectShowtime(showtime: Showtime) {
    hasUserSelectedShowtimeRef.current = true
    restorePickerTriggerRef.current = false
    previewControllerRef.current?.abort()
    activeAttemptIdRef.current = null
    setSelectedShowtime(showtime)
    setPreviewError(null)
    setPreviewData(null)
    setConfirmState(null)
    setBoundTarget(null)
    setAlertOpen(false)
    setAlertScenario(null)
    setPickerOpen(false)
    focusManualInput()
  }

  function handleClosePicker() {
    setPickerOpen(false)
    if (restorePickerTriggerRef.current) {
      restorePickerTriggerRef.current = false
      window.requestAnimationFrame(() => (pickerTriggerRef.current ?? manualInputRef.current)?.focus())
    } else {
      focusManualInput()
    }
  }

  function handleOpenPickerFromHeader() {
    restorePickerTriggerRef.current = true
    setPickerOpen(true)
  }

  const handleOpenShowtimePickerFromModal = useCallback(() => {
    setAlertOpen(false)
    setPickerOpen(true)
  }, [])

  const handleCloseAlertModal = useCallback(() => {
    setAlertOpen(false)
    focusManualInput()
  }, [focusManualInput])

  const handleFocusManualFromAlert = useCallback(() => {
    setAlertOpen(false)
    setManualMode('admission')
    focusManualInput()
  }, [focusManualInput])

  const handleReopenAlertModal = useCallback(() => {
    if (alertScenario) {
      setAlertOpen(true)
      return
    }
    if (previewData && previewData.result !== 'VALID' && boundTarget) {
      setAlertScenario({
        kind: 'preview',
        preview: previewData,
        ticketIdentifier: boundTarget.ticketIdentifier,
        selectedShowtimeSummary: getShowtimeSummary(boundTarget.showtimeId),
      })
      setAlertOpen(true)
    }
  }, [alertScenario, boundTarget, getShowtimeSummary, previewData])

  const hasFilters = dateFilter !== todayKey || Boolean(formatFilter)

  const selectedMovieTitle = selectedShowtime
    ? getShowtimeMovieTitle(selectedShowtime, moviesById, ticketMovieTitles) ?? MISSING_SHOWTIME_MOVIE_TITLE
    : null
  const selectedRoomLabel = selectedShowtime
    ? getShowtimeRoomName(selectedShowtime, roomNamesByShowtimeId, roomsById)
    : null
  const selectedIsCancelled =
    selectedShowtime !== null &&
    (selectedShowtime.status === 'CANCELLED' || selectedShowtime.cancellationStatus !== 'NONE')
  const selectedIsClosed =
    selectedShowtime !== null &&
    (selectedShowtime.status === 'COMPLETED' ||
      Date.parse(selectedShowtime.startsAt) + WINDOW_AFTER_MS <= nowMs)

  const nextSuggestedShowtime = useMemo(() => {
    if (!selectedShowtime || (!selectedIsClosed && !selectedIsCancelled)) return null
    const candidates = showtimes.filter(
      (s) =>
        s.id !== selectedShowtime.id &&
        isBookable(s) &&
        Date.parse(s.startsAt) + WINDOW_AFTER_MS > nowMs,
    )
    if (candidates.length === 0) return null
    const sameRoom = candidates.filter((s) => s.roomId === selectedShowtime.roomId)
    const pool = sameRoom.length > 0 ? sameRoom : candidates
    return pool.find((s) => isShowtimeInOpenWindow(s, nowMs)) ?? pool[0]
  }, [nowMs, selectedIsCancelled, selectedIsClosed, selectedShowtime, showtimes])

  const selectedShowtimeSummary = selectedShowtime
    ? selectedRoomLabel
      ? `${selectedMovieTitle}, ${formatTime(selectedShowtime.startsAt)}, ${selectedRoomLabel}`
      : `${selectedMovieTitle}, ${formatTime(selectedShowtime.startsAt)}, ${selectedShowtime.format}`
    : null

  const openWindowIso = selectedShowtime
    ? new Date(new Date(selectedShowtime.startsAt).getTime() - WINDOW_BEFORE_MS).toISOString()
    : null
  const closeWindowIso = selectedShowtime
    ? new Date(new Date(selectedShowtime.startsAt).getTime() + WINDOW_AFTER_MS).toISOString()
    : null

  const resultStatusTag =
    manualMode === 'lookup'
      ? lookupLoading
        ? 'Đang kiểm tra'
        : lookupError
          ? 'Không tìm thấy'
          : lookupData
            ? 'Tra cứu chỉ đọc'
            : 'Chưa có kết quả'
      : previewLoading
        ? 'Đang kiểm tra'
        : previewError
          ? 'Không thể kiểm tra'
          : confirmState?.result
            ? 'Đã xác nhận'
            : previewData?.result === 'VALID'
              ? 'Chờ xác nhận'
              : previewData
                ? 'Không thể xác nhận'
                : 'Chưa có kết quả'

  const admissionPanelData: ValidationPanelData | null = previewData
    ? {
        mode: 'preview',
        preview: previewData,
        ticketIdentifier: boundTarget?.ticketIdentifier ?? admissionInput.trim(),
        selectedShowtimeSummary,
        confirmState,
        switchingShowtime,
        onConfirm: () => void handleConfirmAdmission(),
        onReset: handleResetAdmission,
        onOpenShowtimePicker: () => setPickerOpen(true),
        onSwitchToTicketShowtime: (ticket, identifier) => void switchToTicketShowtime(ticket, identifier),
        onLookupTicket: handleLookupFromPreview,
        onFocusManualInput: focusManualInput,
        onOpenAlertModal: handleReopenAlertModal,
      }
    : null

  const lookupPanelData: ValidationPanelData | null = lookupData
    ? {
        mode: 'lookup',
        lookup: lookupData,
        hasSelectedShowtime: Boolean(selectedShowtime),
        selectedShowtimeId: selectedShowtime?.id ?? null,
        switchingShowtime,
        onCheckAdmission: handleSwitchLookupToAdmission,
        onSwitchAndCheckAdmission: handleSwitchLookupAndCheck,
        onReset: handleResetLookup,
      }
    : null

  const activeInputValue = manualMode === 'admission' ? admissionInput : lookupInput
  const activeFieldError = manualMode === 'admission' ? previewFieldError : lookupFieldError
  const activeLoading = manualMode === 'admission' ? previewLoading : lookupLoading
  const resultHasPrimaryAction = manualMode === 'lookup' ? Boolean(lookupData) : previewData?.result === 'VALID'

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
        nowrap: true,
        header: 'Ghế',
        tabular: true,
        render: (row) => <span className="font-semibold text-screen">{row.seatLabel}</span>,
      },
      {
        key: 'recordedAt',
        nowrap: true,
        header: 'Thời điểm ghi nhận',
        tabular: true,
        render: (row) => <span className="text-dust">{formatRecordedTime(row.recordedAt)}</span>,
      },
      {
        key: 'status',
        nowrap: true,
        header: 'Trạng thái',
        render: (row) => (
          <StatusBadge
            status={row.replayed ? 'PENDING' : 'VALID'}
            labelOverride={row.replayed ? 'Ghi nhận trùng khoá' : 'Ghi nhận mới'}
          />
        ),
      },
    ],
    [],
  )

  const hasResult = manualMode === 'lookup' ? Boolean(lookupData || lookupError) : Boolean(previewData || previewError)
  const showResultDialog = compactScreen && hasResult && !resultDismissed && !alertOpen && !pickerOpen &&
    !historyExpanded && (manualMode === 'lookup' || (!alertScenario && !previewLoading))
  const scannerPaused = historyExpanded || pickerOpen || alertOpen || showResultDialog || previewLoading || Boolean(previewData)
  const resultPanel = (
    manualMode === 'admission' ? (
      <ValidationResultPanel
        loading={previewLoading}
        confirmationInDialog={alertScenario?.kind === 'confirm_error'}
        error={previewError ? { message: previewError } : null}
        onRetryRequest={
          selectedShowtime && admissionInput.trim().length >= 3
            ? () => void runPreview(selectedShowtime.id, admissionInput)
            : undefined
        }
        data={admissionPanelData}
      />
    ) : (
      <ValidationResultPanel
        lookupMode
        loading={lookupLoading}
        error={lookupError}
        onRetryRequest={
          lookupInput.trim().length >= 3 ? () => void runLookup(lookupInput) : undefined
        }
        data={lookupPanelData}
      />
    )
  )

  return (
    <div className="grid min-w-0 gap-4">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="display-wide text-step-1 font-bold sm:text-step-2">Soát vé vào rạp</h1>
        <div className="flex items-center gap-2">
          <Button id="staff-history-toggle" variant="secondary" size="sm" aria-haspopup="dialog"
            onClick={() => setHistoryExpanded(true)}>
            Lịch sử ({sessionHistory.length})
          </Button>
          <Button variant="ghost" size="sm" aria-label="Làm mới suất chiếu" busy={showtimesLoading}
            onClick={() => setShowtimesAttempt((n) => n + 1)}>
            Làm mới
          </Button>
        </div>
      </header>

      <section aria-label="Suất chiếu đang chọn" className="grid min-w-0 gap-3">
        {showtimesLoading && showtimes.length === 0 ? (
          <LoadingSkeleton rows={1} label="Đang tải danh sách suất chiếu soát vé" />
        ) : showtimesError && showtimes.length === 0 ? (
          <ErrorState
            title="Không tải được danh sách suất chiếu"
            description={showtimesError}
            onRetry={() => setShowtimesAttempt((n) => n + 1)}
          />
        ) : !selectedShowtime ? (
          <Panel compact className="flex min-w-0 flex-wrap items-center justify-between gap-4">
            <div className="min-w-0">
              <p className="font-semibold">Chưa có suất chiếu phù hợp</p>
              <p className="text-caption text-dust">
                {hasFilters ? 'Thử đổi ngày hoặc định dạng chiếu.' : 'Hôm nay chưa có suất chiếu. Hãy chọn ngày khác.'}
              </p>
            </div>
            <Button id="staff-showtime-open" ref={pickerTriggerRef} size="sm" onClick={handleOpenPickerFromHeader}>
              Chọn suất chiếu
            </Button>
          </Panel>
        ) : (
          <Panel compact className="grid min-w-0 grid-cols-[1fr_auto] items-center gap-x-3 gap-y-2 sm:grid-cols-[auto_minmax(0,1fr)_auto_auto]">
            <div className="flex flex-wrap items-center gap-2 font-bold text-lamp">
              {selectedRoomLabel && <span className="wrap-anywhere">{selectedRoomLabel}</span>}
              <span className="tabular rounded-control bg-house px-2 py-1">{formatTime(selectedShowtime.startsAt)}</span>
              <span className="text-caption text-dust">{selectedShowtime.format}</span>
            </div>
            <div className="col-span-full row-start-2 min-w-0 sm:col-auto sm:row-auto">
              <p className="wrap-anywhere font-bold sm:text-step-1">{selectedMovieTitle}</p>
              {openWindowIso && closeWindowIso && (
                <p className="tabular text-caption text-dust">
                  {formatWeekdayDay(selectedShowtime.startsAt)} · Nhận khách {formatTime(openWindowIso)}–{formatTime(closeWindowIso)}
                </p>
              )}
            </div>
            <div className="w-fit"><WindowHintBadge showtime={selectedShowtime} nowMs={nowMs} /></div>
            <div className="col-start-2 row-start-1 flex flex-wrap items-center justify-end gap-2 sm:col-auto sm:row-auto">
              {nextSuggestedShowtime && (
                <Button
                  id="staff-showtime-next"
                  size="sm"
                  onClick={() => handleSelectShowtime(nextSuggestedShowtime)}
                >
                  Suất tiếp theo: {formatTime(nextSuggestedShowtime.startsAt)}
                </Button>
              )}
              <Button id="staff-showtime-open" ref={pickerTriggerRef} variant="secondary" size="sm"
                onClick={handleOpenPickerFromHeader}>
                Đổi suất chiếu
              </Button>
            </div>
          </Panel>
        )}

        {selectedShowtime && selectedIsCancelled && (
          <Notice tone="error" title={`Suất chiếu đã bị huỷ: ${selectedMovieTitle}`}>
            Suất chiếu lúc <span className="tabular font-semibold">{formatTime(selectedShowtime.startsAt)}</span> (
            {formatWeekdayDay(selectedShowtime.startsAt)}) đã bị huỷ. Mọi yêu cầu vào rạp cho suất này đều bị chặn.
          </Notice>
        )}
      </section>

      <div className="grid min-w-0 items-stretch gap-4 lg:grid-cols-2">
        <Panel compact className="flex min-w-0 flex-col gap-3">
          <div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label htmlFor={manualInputId} className="font-semibold text-screen">
                Nhập mã vé
              </label>

              <div
                role="group"
                aria-label="Chế độ nhập thủ công"
                className="inline-flex rounded-control border border-seat-line bg-house p-0.5"
              >
                <button
                  type="button"
                  aria-pressed={manualMode === 'admission'}
                  id="staff-mode-admission"
                  onClick={() => setManualMode('admission')}
                  className={`rounded-control px-2.5 py-1 text-caption font-semibold transition-colors ${
                    manualMode === 'admission' ? 'bg-lamp text-house' : 'text-dust hover:text-screen'
                  }`}
                >
                  Soát vào rạp
                </button>
                <button
                  type="button"
                  aria-pressed={manualMode === 'lookup'}
                  id="staff-mode-lookup"
                  onClick={() => setManualMode('lookup')}
                  className={`rounded-control px-2.5 py-1 text-caption font-semibold transition-colors ${
                    manualMode === 'lookup' ? 'bg-lamp text-house' : 'text-dust hover:text-screen'
                  }`}
                >
                  Tra cứu chỉ đọc
                </button>
              </div>
            </div>

            <form onSubmit={handleManualSubmit} className="mt-2">
              <div className="flex flex-wrap items-center gap-2 sm:flex-nowrap">
                <input
                  ref={manualInputRef}
                  id={manualInputId}
                  name="ticketIdentifier"
                  type="text"
                  value={activeInputValue}
                  onChange={(e) => {
                    if (manualMode === 'admission') {
                      setAdmissionInput(e.target.value)
                      if (previewFieldError) setPreviewFieldError(undefined)
                    } else {
                      setLookupInput(e.target.value)
                      if (lookupFieldError) setLookupFieldError(undefined)
                    }
                  }}
                  aria-invalid={activeFieldError ? true : undefined}
                  aria-describedby={activeFieldError ? `${manualHelpId} ${manualErrorId}` : manualHelpId}
                  placeholder={
                    manualMode === 'admission'
                      ? 'Nhập mã vé'
                      : 'Nhập mã ghi trên vé'
                  }
                  autoComplete="off"
                  spellCheck={false}
                  className={`h-11 min-w-0 flex-1 rounded-control border bg-house px-3.5 text-screen focus:border-lamp focus-visible:outline-hidden placeholder:text-dust/70 disabled:cursor-not-allowed disabled:bg-aisle/50 disabled:text-dust ${
                    activeFieldError ? 'border-velvet' : 'border-seat-line'
                  }`}
                />
                <Button
                  id="staff-manual-submit"
                  type="submit"
                  variant={resultHasPrimaryAction || (!activeInputValue && manualMode === 'admission') ? 'secondary' : 'primary'}
                  className="h-11 shrink-0"
                  disabled={manualMode === 'admission' && !selectedShowtime}
                  busy={activeLoading}
                  busyLabel={manualMode === 'admission' ? 'Đang kiểm tra…' : 'Đang tra cứu…'}
                >
                  {manualMode === 'admission' ? 'Kiểm tra vé' : 'Tra cứu vé'}
                </Button>
              </div>

              <p id={manualErrorId} role="alert" aria-atomic="true" className="text-caption text-velvet empty:sr-only not-empty:mt-1.5">
                {activeFieldError}
              </p>

              <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-caption text-dust">
                <span id={manualHelpId}>
                  {manualMode === 'admission'
                    ? 'Nhấn Enter để kiểm tra.'
                    : 'Chỉ đọc dữ liệu, không đổi trạng thái vé.'}
                </span>
                <div className="flex flex-wrap items-center gap-3">
                  {activeInputValue.length > 0 && (
                    <button
                      type="button"
                      id="staff-clear-manual-code"
                      disabled={activeLoading}
                      onClick={() => {
                        if (manualMode === 'admission') {
                          setAdmissionInput('')
                          setPreviewFieldError(undefined)
                        } else {
                          setLookupInput('')
                          setLookupFieldError(undefined)
                        }
                      }}
                      className="inline-flex min-h-6 items-center font-semibold text-dust hover:text-screen disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      Xoá
                    </button>
                  )}
                </div>
              </div>
            </form>
          </div>
          {manualMode === 'admission' && (
            <div className="grid gap-3 border-t border-aisle pt-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-semibold">Quét mã QR</h2>
                <Button id="staff-choose-qr-image" variant="secondary" size="sm"
                  disabled={!selectedShowtime || decodingFile || scannerPaused} onClick={() => qrFileTriggerRef.current?.()}>
                  {decodingFile ? 'Đang đọc ảnh…' : 'Chọn ảnh mã QR'}
                </Button>
              </div>
              <QrScannerView
                onDetected={handleQrDetected}
                paused={scannerPaused}
                disabled={!selectedShowtime}
                startButtonVariant={resultHasPrimaryAction || activeInputValue ? 'secondary' : 'primary'}
                onDecodingFileChange={setDecodingFile}
                fileTriggerRef={qrFileTriggerRef}
              />
            </div>
          )}
        </Panel>

        {showResultDialog ? (
          <CheckInDialog title="Kết quả kiểm tra" busy={confirmState?.busy} onClose={() => setResultDismissed(true)}>
            {resultPanel}
          </CheckInDialog>
        ) : (
          <Panel compact className={`min-w-0 flex-col gap-3 ${hasResult || activeLoading ? 'flex' : 'hidden lg:flex'}`}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="display-wide text-step-1 font-bold">Kết quả kiểm tra</h2>
              {(hasResult || activeLoading) && <span className="text-caption text-dust">{resultStatusTag}</span>}
            </div>
            {resultPanel}
          </Panel>
        )}
      </div>

      {historyExpanded && (
        <CheckInDialog title="Lịch sử soát vé trong phiên" onClose={() => setHistoryExpanded(false)}>
          {sessionHistory.length === 0 ? (
            <p className="text-caption text-dust">
              Chưa có lượt xác nhận nào trong phiên làm việc hiện tại. Lịch sử chỉ lưu tạm trên trang và không lưu nội dung mã QR.
            </p>
          ) : (
            <DataTable
              columns={historyColumns}
              rows={sessionHistory}
              rowKey={(row) => row.admissionId}
              caption="Danh sách vé đã xác nhận vào rạp trong phiên làm việc"
            />
          )}
        </CheckInDialog>
      )}

      {/* Modals: render AdmissionAlertModal first so its close() effect runs before ShowtimePickerModal.showModal() on transition */}
      <AdmissionAlertModal
        open={alertOpen}
        scenario={alertScenario}
        switchingShowtime={switchingShowtime}
        onClose={handleCloseAlertModal}
        onResetScan={handleResetAdmission}
        onOpenShowtimePicker={handleOpenShowtimePickerFromModal}
        onSwitchToTicketShowtime={(ticket, identifier) => void switchToTicketShowtime(ticket, identifier)}
        onFocusManualInput={handleFocusManualFromAlert}
      />

      <ShowtimePickerModal
        open={pickerOpen}
        onClose={handleClosePicker}
        showtimes={showtimes}
        loading={showtimesLoading}
        loadingMore={loadingMore}
        error={showtimesError}
        nextCursor={nextCursor}
        selectedShowtimeId={selectedShowtime?.id ?? null}
        moviesById={moviesById}
        ticketMovieTitles={ticketMovieTitles}
        roomsById={roomsById}
        roomNamesByShowtimeId={roomNamesByShowtimeId}
        nowMs={nowMs}
        dateFilter={dateFilter}
        todayKey={todayKey}
        formatFilter={formatFilter}
        // An emptied date field returns to today instead of listing every session ever scheduled.
        onDateFilterChange={(date) => setDateFilter(date || todayKey)}
        onFormatFilterChange={setFormatFilter}
        onClearFilters={() => {
          setDateFilter(todayKey)
          setFormatFilter('')
        }}
        onRefresh={() => setShowtimesAttempt((n) => n + 1)}
        onLoadMore={() => void handleLoadMore()}
        onSelectShowtime={handleSelectShowtime}
      />
    </div>
  )
}
