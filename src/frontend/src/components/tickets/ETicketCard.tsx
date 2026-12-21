import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'
import { downloadTicketPdfApi, getTicketApi, getTicketQrImageApi } from '../../api/tickets'
import { apiErrorSentence, getApiErrorMessage } from '../../lib/apiErrorMessages'
import { formatDate, formatDuration, formatTime } from '../../lib/format'
import type { Movie, MovieDetails, Ticket } from '../../types/api'
import { Button, Notice, StatusBadge } from '../ui'

const TIME_ZONE = 'Asia/Ho_Chi_Minh'
const THIRTY_MINUTES_MS = 30 * 60 * 1000
const FIFTEEN_MINUTES_MS = 15 * 60 * 1000
const DEFAULT_SHOW_DURATION_MIN = 120
const TICKET_ERROR_OVERRIDES = {
  RESOURCE_NOT_FOUND: ['Không tìm thấy vé', 'Mở lại vé từ mục Vé của tôi.'],
} as const

function getBackdropCandidates(movie: MovieDetails | null | undefined): string[] {
  const raw = [movie?.backdropUrl, movie?.posterUrl]
  const unique: string[] = []
  for (const item of raw) {
    const trimmed = item?.trim()
    if (trimmed && !unique.includes(trimmed)) {
      unique.push(trimmed)
    }
  }
  return unique
}

function formatTimeWithSeconds(iso: string): string {
  return new Intl.DateTimeFormat('vi-VN', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    timeZone: TIME_ZONE,
  }).format(new Date(iso))
}

function formatIcsUtc(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return (
    `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}` +
    `T${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`
  )
}

function escapeIcsText(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\n/g, '\\n')
}

function buildCalendarIcs(ticket: Ticket, durationMinutes?: number | null): string {
  const start = new Date(ticket.startsAt)
  const end = new Date(start.getTime() + (durationMinutes ?? DEFAULT_SHOW_DURATION_MIN) * 60 * 1000)
  const now = new Date()
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//MEDI-CINE//E-Ticket//VI',
    'BEGIN:VEVENT',
    `UID:medi-cine-ticket-${ticket.id}@medi-cine.local`,
    `DTSTAMP:${formatIcsUtc(now)}`,
    `DTSTART:${formatIcsUtc(start)}`,
    `DTEND:${formatIcsUtc(end)}`,
    `SUMMARY:${escapeIcsText(`${ticket.movieTitle} (Ghế ${ticket.seatLabel})`)}`,
    `LOCATION:${escapeIcsText(`MEDI-CINE, ${ticket.roomName}`)}`,
    `DESCRIPTION:${escapeIcsText(`Mã vé: ${ticket.id}. Bạn nên đến rạp trong khoảng từ 30 phút trước đến 15 phút sau giờ chiếu.`)}`,
    'END:VEVENT',
    'END:VCALENDAR',
  ]
  return `${lines.join('\r\n')}\r\n`
}

function formatArrivalWindow(startsAt: string): { open: string; close: string } | null {
  const startMs = Date.parse(startsAt)
  if (Number.isNaN(startMs)) return null
  return {
    open: formatTime(new Date(startMs - THIRTY_MINUTES_MS).toISOString()),
    close: formatTime(new Date(startMs + FIFTEEN_MINUTES_MS).toISOString()),
  }
}

function buildMovieMetaLine(movie: Movie | null | undefined): string | null {
  if (!movie) return null
  const parts: string[] = []
  if (movie.genres.length > 0) {
    parts.push(movie.genres.slice(0, 2).join(', '))
  }
  if (movie.durationMinutes) {
    parts.push(formatDuration(movie.durationMinutes))
  }
  if (movie.ageRating) {
    parts.push(`Phân loại ${movie.ageRating}`)
  }
  return parts.length > 0 ? parts.join(', ') : null
}

type QrLoadState =
  | { status: 'loading' }
  | { status: 'ready'; url: string }
  | { status: 'error'; message: string }

function buildTicketPdfFilename(ticket: Pick<Ticket, 'id' | 'seatLabel'>): string {
  const safeSeat = ticket.seatLabel.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 12)
  const shortId = ticket.id.replace(/[^A-Za-z0-9]/g, '').slice(0, 8).toLowerCase()
  if (safeSeat && shortId) return `ve-medi-cine-${safeSeat}-${shortId}.pdf`
  if (shortId) return `ve-medi-cine-${shortId}.pdf`
  if (safeSeat) return `ve-medi-cine-${safeSeat}.pdf`
  return 've-medi-cine-ticket.pdf'
}

export interface ETicketCardProps {
  ticket: Ticket
  movie?: MovieDetails | null
  index?: number
  totalCount?: number
  showStandaloneLink?: boolean
  onTicketUpdated?: (ticket: Ticket) => void
}

export function ETicketCard({
  ticket,
  movie,
  index,
  totalCount,
  showStandaloneLink = false,
  onTicketUpdated,
}: ETicketCardProps) {
  const [qrAttempt, setQrAttempt] = useState(0)
  const [qrResult, setQrResult] = useState<{ key: string; state: QrLoadState } | null>(null)
  const qrKey = `${ticket.id}#${qrAttempt}`

  const [posterOutcome, setPosterOutcome] = useState<{
    url: string
    status: 'loaded' | 'error'
  } | null>(null)
  const [failedBackdropUrls, setFailedBackdropUrls] = useState<string[]>([])
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle')
  const [downloadingPdf, setDownloadingPdf] = useState(false)
  const [pdfError, setPdfError] = useState<string | null>(null)
  const [refreshingTicket, setRefreshingTicket] = useState(false)
  const [refreshError, setRefreshError] = useState<string | null>(null)

  const copyTimerRef = useRef<number | null>(null)
  const pdfControllerRef = useRef<AbortController | null>(null)
  const refreshControllerRef = useRef<AbortController | null>(null)
  const pendingRevokesRef = useRef<Array<{ timer: number; url: string }>>([])

  const posterUrl = movie?.posterUrl?.trim() || null
  const posterStatus = posterUrl && posterOutcome?.url === posterUrl ? posterOutcome.status : 'idle'
  const backdropCandidates = getBackdropCandidates(movie)
  const activeBackdropUrl =
    backdropCandidates.find((candidate) => !failedBackdropUrls.includes(candidate)) ?? null

  useEffect(() => {
    const controller = new AbortController()
    let active = true
    let createdUrl: string | null = null

    getTicketQrImageApi(ticket.id, controller.signal)
      .then((blob) => {
        if (!active) return
        createdUrl = URL.createObjectURL(blob)
        setQrResult({ key: qrKey, state: { status: 'ready', url: createdUrl } })
      })
      .catch((error: unknown) => {
        if (!active || controller.signal.aborted) return
        const copy = getApiErrorMessage(error, {
          overrides: TICKET_ERROR_OVERRIDES,
          fallback: ['Ảnh mã QR chưa tải xong', 'Hãy thử lại.'],
        })
        if (copy) setQrResult({ key: qrKey, state: { status: 'error', message: apiErrorSentence(copy) } })
      })

    return () => {
      active = false
      controller.abort()
      if (createdUrl) {
        URL.revokeObjectURL(createdUrl)
      }
    }
  }, [ticket.id, qrKey])

  useEffect(() => {
    const pendingRevokes = pendingRevokesRef.current
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current)
      }
      pdfControllerRef.current?.abort()
      refreshControllerRef.current?.abort()
      for (const entry of pendingRevokes) {
        window.clearTimeout(entry.timer)
        URL.revokeObjectURL(entry.url)
      }
      pendingRevokes.length = 0
    }
  }, [])

  const triggerBlobDownload = useCallback((blob: Blob, filename: string) => {
    const objectUrl = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = objectUrl
    anchor.download = filename
    anchor.rel = 'noopener'
    document.body.append(anchor)
    anchor.click()
    anchor.remove()
    const entry = {
      url: objectUrl,
      timer: window.setTimeout(() => {
        URL.revokeObjectURL(objectUrl)
        const idx = pendingRevokesRef.current.indexOf(entry)
        if (idx >= 0) pendingRevokesRef.current.splice(idx, 1)
      }, 1000),
    }
    pendingRevokesRef.current.push(entry)
  }, [])

  const qrState: QrLoadState = qrResult?.key === qrKey ? qrResult.state : { status: 'loading' }
  const isVoid = ticket.status === 'USED' || ticket.status === 'CANCELLED'
  const arrivalWindow = formatArrivalWindow(ticket.startsAt)
  const movieMetaLine = buildMovieMetaLine(movie)
  const monogram = ticket.movieTitle.trim().charAt(0).toUpperCase() || 'M'
  const hasLoadedPoster = Boolean(posterUrl) && posterStatus === 'loaded'

  const handleRetryQr = useCallback(() => {
    setQrAttempt((n) => n + 1)
  }, [])

  const handleCopyTicketId = useCallback(async () => {
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current)
    }
    try {
      await navigator.clipboard.writeText(ticket.id)
      setCopyState('copied')
    } catch {
      setCopyState('failed')
    }
    copyTimerRef.current = window.setTimeout(() => {
      setCopyState('idle')
      copyTimerRef.current = null
    }, 3000)
  }, [ticket.id])

  const handleDownloadPdf = useCallback(async () => {
    pdfControllerRef.current?.abort()
    const controller = new AbortController()
    pdfControllerRef.current = controller
    setDownloadingPdf(true)
    setPdfError(null)

    try {
      const blob = await downloadTicketPdfApi(ticket.id, controller.signal)
      if (controller.signal.aborted) return
      triggerBlobDownload(blob, buildTicketPdfFilename(ticket))
    } catch (error: unknown) {
      if (controller.signal.aborted) return
      const copy = getApiErrorMessage(error, {
        overrides: TICKET_ERROR_OVERRIDES,
        fallback: ['Tệp PDF chưa tải xong', 'Bạn vẫn xem được vé ở trang này và có thể thử tải lại.'],
      })
      if (copy) setPdfError(apiErrorSentence(copy))
    } finally {
      if (pdfControllerRef.current === controller) {
        pdfControllerRef.current = null
      }
      if (!controller.signal.aborted) {
        setDownloadingPdf(false)
      }
    }
  }, [ticket, triggerBlobDownload])

  const handleAddToCalendar = useCallback(() => {
    if (Number.isNaN(Date.parse(ticket.startsAt))) return
    const ics = buildCalendarIcs(ticket, movie?.durationMinutes)
    const blob = new Blob([ics], { type: 'text/calendar;charset=utf-8' })
    triggerBlobDownload(blob, `medi-cine-${ticket.seatLabel.toLowerCase()}-${ticket.id.slice(0, 8)}.ics`)
  }, [movie?.durationMinutes, ticket, triggerBlobDownload])

  const handleRefreshTicket = useCallback(async () => {
    refreshControllerRef.current?.abort()
    const controller = new AbortController()
    refreshControllerRef.current = controller
    setRefreshingTicket(true)
    setRefreshError(null)

    try {
      const latest = await getTicketApi(ticket.id, controller.signal)
      if (controller.signal.aborted) return
      onTicketUpdated?.(latest)
    } catch (error: unknown) {
      if (controller.signal.aborted) return
      const copy = getApiErrorMessage(error, {
        overrides: TICKET_ERROR_OVERRIDES,
        fallback: ['Chưa lấy được trạng thái mới', 'Hãy thử cập nhật lại sau.'],
      })
      if (copy) setRefreshError(apiErrorSentence(copy))
    } finally {
      if (refreshControllerRef.current === controller) {
        refreshControllerRef.current = null
      }
      if (!controller.signal.aborted) {
        setRefreshingTicket(false)
      }
    }
  }, [onTicketUpdated, ticket.id])

  const qrCaption =
    ticket.status === 'USED'
      ? 'Vé đã được soát vào rạp, mã QR chỉ còn giá trị tra cứu.'
      : ticket.status === 'CANCELLED'
        ? 'Vé đã bị huỷ, mã QR không còn hiệu lực sử dụng.'
        : 'Đưa mã này cho nhân viên tại cửa soát vé.'

  const stubCountLabel =
    index !== undefined && totalCount !== undefined && totalCount > 1
      ? `Vé ${index + 1}/${totalCount}, ghế ${ticket.seatLabel}`
      : '1 vé, 1 ghế'

  const headingId = `ticket-movie-${ticket.id}`
  const codeLabelId = `ticket-code-${ticket.id}`

  return (
    <div data-ticket-seat={ticket.seatLabel} className="animate-list-in min-w-0 space-y-5">
      <article
        aria-labelledby={headingId}
        className="relative grid min-w-0 rounded-panel border border-seat-line bg-wall md:grid-cols-[minmax(0,1fr)_18rem]"
      >
        {activeBackdropUrl && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 overflow-hidden rounded-panel"
          >
            <img
              src={activeBackdropUrl}
              alt=""
              onError={() =>
                setFailedBackdropUrls((prev) =>
                  prev.includes(activeBackdropUrl) ? prev : [...prev, activeBackdropUrl],
                )
              }
              className="size-full object-cover object-center"
            />
            <div className="absolute inset-0 bg-gradient-to-r from-house/95 to-house/90" />
          </div>
        )}

        <div className="relative z-1 min-w-0 p-6 sm:p-8">
          <div className="flex min-w-0 items-center gap-5 border-b border-aisle pb-6">
            <div className="grid h-24 w-18 flex-none place-items-center overflow-hidden rounded-control border border-seat-line bg-house">
              {posterUrl && posterStatus !== 'error' ? (
                <img
                  src={posterUrl}
                  alt=""
                  onLoad={() => setPosterOutcome({ url: posterUrl, status: 'loaded' })}
                  onError={() => setPosterOutcome({ url: posterUrl, status: 'error' })}
                  className={hasLoadedPoster ? 'size-full object-cover' : 'sr-only'}
                />
              ) : null}
              {!hasLoadedPoster && (
                <span aria-hidden="true" className="display-wide text-step-3 font-bold text-screen">
                  {monogram}
                </span>
              )}
            </div>

            <div className="min-w-0 flex-1 space-y-1.5">
              <div className="flex flex-wrap items-center gap-2.5">
                <StatusBadge status={ticket.status} />
                {index !== undefined && totalCount !== undefined && totalCount > 1 && (
                  <span className="tabular text-caption text-dust">
                    Vé {index + 1}/{totalCount}
                  </span>
                )}
              </div>
              <h2
                id={headingId}
                className="display-wide break-words text-step-2 font-bold text-screen sm:text-step-3"
              >
                {ticket.movieTitle}
              </h2>
              {movieMetaLine && <p className="text-caption text-dust">{movieMetaLine}</p>}
            </div>
          </div>

          <dl className="mt-6 grid grid-cols-2 gap-x-6 gap-y-6 sm:gap-x-8">
            <div className="min-w-0">
              <dt className="text-caption text-dust">Ngày chiếu</dt>
              <dd className="tabular mt-1 text-step-0 font-semibold text-screen sm:text-step-1">
                {formatDate(ticket.startsAt)}
              </dd>
            </div>
            <div className="min-w-0">
              <dt className="text-caption text-dust">Giờ chiếu</dt>
              <dd className="tabular mt-1 text-step-3 font-bold leading-none text-lamp">
                {formatTime(ticket.startsAt)}
              </dd>
            </div>
            <div className="min-w-0">
              <dt className="text-caption text-dust">Phòng chiếu</dt>
              <dd className="mt-1 break-words text-step-0 font-semibold text-screen sm:text-step-1">
                {ticket.roomName.trim() || 'Chưa có thông tin phòng chiếu'}
              </dd>
            </div>
            <div className="min-w-0">
              <dt className="text-caption text-dust">Ghế</dt>
              <dd className="mt-1">
                <span className="tabular inline-grid h-10 min-w-14 place-items-center rounded-control border border-seat-line bg-house px-3 text-step-1 font-bold text-screen">
                  {ticket.seatLabel}
                </span>
              </dd>
            </div>
          </dl>

          {ticket.status === 'UNUSED' && arrivalWindow && (
            <p className="mt-6 rounded-control border border-dashed border-seat-line bg-house/45 px-4 py-3.5 text-caption text-dust sm:text-step-0">
              <strong className="tabular font-semibold text-screen">
                Giờ nhận khách: {arrivalWindow.open} đến {arrivalWindow.close}.
              </strong>{' '}
              Bạn nên đến cửa rạp trong giờ nhận khách để kịp suất chiếu.
            </p>
          )}

          {ticket.status === 'USED' && (
            <div className="mt-6">
              <Notice tone="info" title="Vé đã được soát tại rạp">
                {ticket.usedAt ? (
                  <span className="tabular">
                    Đã soát vào rạp lúc {formatTimeWithSeconds(ticket.usedAt)},{' '}
                    {formatDate(ticket.usedAt)}.
                  </span>
                ) : (
                  <span>Vé đã được đánh dấu đã sử dụng.</span>
                )}
              </Notice>
            </div>
          )}

          {ticket.status === 'CANCELLED' && (
            <div className="mt-6">
              <Notice tone="error" title="Vé đã bị huỷ">
                Vé này đã bị huỷ và không thể sử dụng để vào phòng chiếu.
              </Notice>
            </div>
          )}

          <div className="mt-6 min-w-0">
            <p id={codeLabelId} className="text-caption text-dust">
              Mã vé
            </p>
            <div className="mt-1.5 flex min-w-0 flex-wrap items-center gap-3">
              <div
                role="group"
                aria-labelledby={codeLabelId}
                className="tabular min-w-0 flex-1 basis-56 wrap-anywhere rounded-control border border-seat-line bg-house px-3 py-2.5 text-caption text-screen"
              >
                {ticket.id}
              </div>
              <Button variant="secondary" size="sm" onClick={() => void handleCopyTicketId()}>
                Sao chép
              </Button>
            </div>
            <p
              aria-live="polite"
              aria-atomic="true"
              className={`mt-1.5 min-h-5 text-caption ${
                copyState === 'copied' ? 'text-moss' : 'text-velvet'
              }`}
            >
              {copyState === 'copied'
                ? 'Đã sao chép mã vé.'
                : copyState === 'failed'
                  ? 'Không thể sao chép. Bạn có thể chọn mã vé rồi sao chép thủ công.'
                  : ''}
            </p>
          </div>
        </div>

        <aside
          aria-label={`Mã QR soát vé ghế ${ticket.seatLabel}`}
          className="relative z-1 flex min-w-0 flex-col items-center justify-center gap-3 rounded-b-panel border-t-2 border-dashed border-seat-line/60 bg-house/65 p-6 text-center md:rounded-b-none md:rounded-r-panel md:border-t-0 md:border-l-2 md:p-7"
        >
          <span
            aria-hidden="true"
            className="pointer-events-none hidden size-6 rounded-full border border-seat-line bg-house md:block md:absolute md:-left-3 md:-top-3 md:z-10"
          />
          <span
            aria-hidden="true"
            className="pointer-events-none hidden size-6 rounded-full border border-seat-line bg-house md:block md:absolute md:-bottom-3 md:-left-3 md:z-10"
          />

          {qrState.status === 'loading' && (
            // No live region here: with several tickets each card would announce at once.
            <div className="flex size-52 max-w-full items-center justify-center rounded-panel border border-seat-line bg-screen p-3.5">
              <span className="sr-only">Đang tải mã QR cho ghế {ticket.seatLabel}</span>
              <div aria-hidden="true" className="size-full rounded-seat bg-wall/15" />
            </div>
          )}

          {qrState.status === 'ready' && (
            <div className="rounded-panel border border-seat-line bg-screen p-3.5">
              <img
                src={qrState.url}
                alt={`Mã QR soát vé cho ghế ${ticket.seatLabel}, suất ${formatTime(ticket.startsAt)} ngày ${formatDate(ticket.startsAt)}`}
                className={`size-48 max-w-full object-contain ${isVoid ? 'opacity-50' : ''}`}
              />
            </div>
          )}

          {qrState.status === 'error' && (
            <div
              role="alert"
              className="flex min-h-52 w-full max-w-56 flex-col items-center justify-center gap-3 rounded-panel border border-velvet bg-house p-4 text-center"
            >
              <p className="text-caption font-semibold text-velvet">Không tải được mã QR</p>
              <p className="text-caption text-dust">{qrState.message}</p>
              <Button variant="secondary" size="sm" onClick={handleRetryQr}>
                Tải lại mã QR
              </Button>
            </div>
          )}

          <p className="max-w-52 text-caption text-dust">{qrCaption}</p>
          <p className="tabular text-caption text-dust">{stubCountLabel}</p>
        </aside>
      </article>

      {pdfError && (
        <Notice
          tone="error"
          title="Không tải được vé PDF"
          action={
            <Button variant="secondary" size="sm" onClick={() => void handleDownloadPdf()}>
              Thử lại tải PDF
            </Button>
          }
        >
          {pdfError}
        </Notice>
      )}

      {refreshError && (
        <Notice tone="error" title="Không cập nhật được trạng thái vé">
          {refreshError}
        </Notice>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <Button
          id={totalCount === undefined ? "ticket-download-pdf" : undefined}
          data-ticket-action="download"
          variant={totalCount !== undefined && totalCount > 1 ? 'secondary' : 'primary'}
          busy={downloadingPdf}
          busyLabel="Đang tải vé PDF…"
          onClick={() => void handleDownloadPdf()}
        >
          Tải vé PDF
        </Button>
        <Button data-ticket-action="calendar" variant="secondary" onClick={handleAddToCalendar}>
          Thêm vào lịch
        </Button>
        <Button
          variant="secondary"
          busy={refreshingTicket}
          busyLabel="Đang cập nhật…"
          data-ticket-action="refresh"
          onClick={() => void handleRefreshTicket()}
        >
          Cập nhật trạng thái
        </Button>
        {showStandaloneLink && (
          <Link
            data-ticket-action="open"
            to={`/tickets/${encodeURIComponent(ticket.id)}`}
            className="ml-1 text-caption font-medium text-screen underline decoration-seat-line underline-offset-4 hover:decoration-lamp"
          >
            Mở riêng vé này
          </Link>
        )}
      </div>
    </div>
  )
}
