import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { Link, Navigate, useLocation, useParams } from 'react-router'
import type { Booking, Id, Ticket } from '../types/api'
import { ApiHttpError } from '../api/client'
import { getBooking } from '../api/reservations'
import { listBookingTicketsApi } from '../api/tickets'
import { defaultRouteForRole } from '../lib/roles'
import { useSession } from '../lib/session'
import { useCountdown } from '../hooks/useCountdown'
import { formatCountdown, formatDate, formatTime, formatVnd } from '../lib/format'
import BookingSteps from '../components/BookingSteps'
import PaymentCheckout from '../components/PaymentCheckout'
import { SEAT_TYPE_LABEL } from '../components/seat-map/seatVisual'
import { LinkButton, StatusBadge } from '../components/ui'
import { usePageTitle } from '../lib/pageTitle'

/*
 * Booking/payment follow-up (UC03–UC04), with server-authoritative results.
 * Shows the booking reference, "Chờ thanh toán", the payable amount and the
 * time left to pay. It never shows "Đã thanh toán", a QR ticket or SOLD seats
 * for PENDING bookings (P1, P2): payment is UC04.
 * When the payment time runs out the booking reads EXPIRED (seats released).
 */

type ErrorKind = 'notFound' | 'forbidden' | 'failed'
// sentAt: local time the booking read was sent. The server stamped serverTime after that, so
// serverTime - sentAt never underestimates the server clock (a safe bound for deadline checks).
type State = { status: 'loading' } | { status: 'error'; kind: ErrorKind } | { status: 'ready'; booking: Booking; sentAt: number }

const MAX_AUTO_RECHECKS = 3

export default function BookingPendingPage() {
  const { session, status, retrySession, signOut } = useSession()
  const { pathname, search } = useLocation()
  if (status === 'checking') {
    return (
      <Shell>
        <div aria-busy="true" aria-label="Đang kiểm tra phiên đăng nhập" className="mt-8 h-64 max-w-3xl rounded-panel bg-wall" />
      </Shell>
    )
  }
  if (status === 'error') {
    return (
      <Shell>
        <div role="alert" className="mt-8 max-w-prose rounded-panel border border-aisle bg-wall p-6">
          <h1 className="text-step-2 font-semibold">Không kiểm tra được phiên đăng nhập</h1>
          <p className="mt-2 text-dust">Máy chủ chưa phản hồi nên chưa thể xác nhận tài khoản của bạn. Vui lòng thử lại.</p>
          <div className="mt-5 flex flex-wrap items-center gap-5">
            <button type="button" onClick={() => void retrySession()} className="rounded-control bg-lamp px-5 py-3 font-semibold text-house">
              Thử lại
            </button>
            <Link to="/movies" className="text-screen underline decoration-seat-line underline-offset-4 hover:decoration-lamp">
              Về danh sách phim
            </Link>
          </div>
        </div>
      </Shell>
    )
  }
  if (!session) return <Navigate to={`/login?redirect=${encodeURIComponent(pathname + search)}`} replace />
  if (session.user.role !== 'CUSTOMER') {
    return (
      <Shell>
        <div role="alert" className="mt-8 max-w-prose rounded-panel border border-aisle bg-wall p-6">
          <h1 className="text-step-2 font-semibold">Tài khoản không hỗ trợ xem đơn đặt vé</h1>
          <p className="mt-2 text-dust">Chỉ tài khoản khách hàng mới có thể xem và thanh toán đơn đặt vé này.</p>
          <div className="mt-5 flex flex-wrap items-center gap-5">
            <Link to={defaultRouteForRole(session.user.role)} className="rounded-control bg-lamp px-5 py-3 font-semibold text-house">
              Về trang làm việc
            </Link>
            <button type="button" onClick={() => void signOut()} className="text-screen underline decoration-seat-line underline-offset-4 hover:decoration-lamp">
              Đăng xuất
            </button>
          </div>
        </div>
      </Shell>
    )
  }
  return <PendingBooking key={pathname} />
}

function PendingBooking() {
  const { bookingId = '' } = useParams()
  const { verifySession } = useSession()
  const [result, setResult] = useState<{ key: string; state: State } | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [autoRecheckCount, setAutoRecheckCount] = useState(0)
  const [rechecking, setRechecking] = useState(false)
  const [syncWarning, setSyncWarning] = useState('')
  const reload = useCallback(() => setAttempt((n) => n + 1), [])
  const recheckTimerRef = useRef<number | null>(null)
  const key = `${bookingId}#${attempt}`

  useEffect(() => {
    return () => {
      if (recheckTimerRef.current !== null) {
        window.clearTimeout(recheckTimerRef.current)
      }
    }
  }, [])

  useEffect(() => {
    if (!bookingId) return
    const controller = new AbortController()
    let pollTimer: number | undefined
    let shouldPoll = false
    const sentAt = Date.now()
    getBooking(bookingId, controller.signal)
      .then((booking) => {
        if (controller.signal.aborted) return
        setRechecking(false)
        setSyncWarning('')
        shouldPoll = booking.status === 'PENDING'
        setResult({ key, state: { status: 'ready', booking, sentAt } })
      })
      .catch((e: unknown) => {
        if (controller.signal.aborted) return
        setRechecking(false)
        if (e instanceof ApiHttpError) {
          if (e.status === 401 || e.body.code === 'UNAUTHENTICATED' || e.body.code === 'AUTH_REQUIRED') {
            void verifySession(true)
            return
          }
          if (e.status === 403 || e.body.code === 'FORBIDDEN') {
            setResult({ key, state: { status: 'error', kind: 'forbidden' } })
            return
          }
          if (e.status === 404 || e.body.code === 'RESOURCE_NOT_FOUND' || e.body.code === 'BOOKING_NOT_FOUND') {
            setResult({ key, state: { status: 'error', kind: 'notFound' } })
            return
          }
        }
        shouldPoll = true
        setSyncWarning('Chưa cập nhật được trạng thái mới nhất. Kiểm tra kết nối rồi thử lại; kết quả thanh toán chưa được xác nhận.')
        setResult((previous) => previous?.state.status === 'ready'
          ? previous : { key, state: { status: 'error', kind: 'failed' } })
      })
      .finally(() => {
        if (!controller.signal.aborted && shouldPoll)
          pollTimer = window.setTimeout(() => { if (!document.hidden) reload() }, 3000)
      })
    return () => {
      controller.abort()
      window.clearTimeout(pollTimer)
    }
  }, [bookingId, key, verifySession, reload])

  useEffect(() => {
    const onReturn = () => { if (!document.hidden) reload() }
    window.addEventListener('focus', onReturn)
    window.addEventListener('medi-cine-payment-return', reload)
    document.addEventListener('visibilitychange', onReturn)
    return () => {
      window.removeEventListener('focus', onReturn)
      window.removeEventListener('medi-cine-payment-return', reload)
      document.removeEventListener('visibilitychange', onReturn)
    }
  }, [reload])

  const onExpire = useCallback(() => {
    if (autoRecheckCount >= MAX_AUTO_RECHECKS) {
      setRechecking(false)
      return
    }
    if (recheckTimerRef.current !== null) {
      window.clearTimeout(recheckTimerRef.current)
    }
    setRechecking(true)
    recheckTimerRef.current = window.setTimeout(() => {
      recheckTimerRef.current = null
      setAutoRecheckCount((n) => n + 1)
      reload()
    }, 1000)
  }, [autoRecheckCount, reload])

  function manualRecheck() {
    if (recheckTimerRef.current !== null) {
      window.clearTimeout(recheckTimerRef.current)
      recheckTimerRef.current = null
    }
    setRechecking(true)
    reload()
  }

  const state: State = !bookingId
    ? { status: 'error', kind: 'notFound' }
    : result?.key === key
      ? result.state
      : result?.state.status === 'ready'
        ? result.state
        : { status: 'loading' }
  const booking = state.status === 'ready' ? state.booking : null
  usePageTitle(
    booking
      ? booking.status === 'EXPIRED'
        ? `Đơn ${booking.id} đã hết hạn`
        : booking.status === 'FAILED'
          ? `Đơn ${booking.id} thanh toán thất bại`
          : `Đơn ${booking.id}`
      : state.status === 'error'
        ? state.kind === 'notFound'
          ? 'Không tìm thấy đơn đặt vé'
          : state.kind === 'forbidden'
            ? 'Không có quyền xem đơn đặt vé'
            : 'Không tải được đơn đặt vé'
        : null,
  )
  const remaining = useCountdown(
    booking?.status === 'PENDING' ? booking.expiresAt : null,
    booking?.serverTime ?? null,
    onExpire,
  )

  if (state.status === 'loading')
    return (
      <Shell>
        <div aria-busy="true" aria-label="Đang tải đơn đặt vé" className="mt-8 h-64 max-w-3xl rounded-panel bg-wall" />
      </Shell>
    )
  if (state.status === 'error')
    return (
      <Shell>
        <div role="alert" className="mt-8 max-w-prose rounded-panel border border-aisle bg-wall p-6">
          <h1 className="text-step-2 font-semibold">
            {state.kind === 'notFound'
              ? 'Không tìm thấy đơn đặt vé'
              : state.kind === 'forbidden'
                ? 'Không có quyền xem đơn đặt vé'
                : 'Không tải được đơn đặt vé'}
          </h1>
          <p className="mt-2 text-dust">
            {state.kind === 'notFound'
              ? 'Không tìm thấy đơn này trong tài khoản của bạn.'
              : state.kind === 'forbidden'
                ? 'Đơn đặt vé này không thuộc tài khoản hiện tại của bạn.'
                : 'Kiểm tra kết nối rồi thử lại.'}
          </p>
          <div className="mt-5 flex flex-wrap items-center gap-5">
            {state.kind === 'failed' && (
              <button type="button" onClick={reload} className="rounded-control bg-lamp px-5 py-3 font-semibold text-house">
                Thử lại
              </button>
            )}
            <Link to="/movies" className="text-screen underline decoration-seat-line underline-offset-4 hover:decoration-lamp">
              Về danh sách phim
            </Link>
          </div>
        </div>
      </Shell>
    )

  const b = state.booking
  const q = b.quoteSnapshot
  const expired = b.status === 'EXPIRED'
  const failed = b.status === 'FAILED'
  const pending = b.status === 'PENDING'
  const statusLabel = b.status === 'SUCCESS' ? 'Đã thanh toán' : failed ? 'Thanh toán thất bại' : 'Chờ thanh toán'
  const lowTime = remaining <= 60
  const retryPath = q.showtimeId ? `/showtimes/${encodeURIComponent(q.showtimeId)}/seats` : '/movies'
  const retryLabel = q.showtimeId ? 'Chọn ghế lại' : 'Về danh sách phim'
  const startsAtValid = Boolean(q.startsAt && !Number.isNaN(Date.parse(q.startsAt)))
  // Prices saved with the booking (UCS 11.2.1 step 5); old snapshots only have the seat list.
  const lines = q.items && q.items.length > 0 ? q.items : null

  return (
    <Shell>
      <BookingSteps current={4} />

      <div className="mt-8 max-w-3xl">
        {expired ? (
          <>
            <h1 className="display-wide text-step-3 font-bold sm:text-step-4">Đơn {b.id} đã hết hạn thanh toán</h1>
            <p className="mt-3 max-w-prose text-dust">
              {expiredMessage(b)}
            </p>
            {b.paymentProviderOutcome === 'SUCCESS' && (
              <p className="mt-2 max-w-prose text-dust">{resolutionMessage(b.resolutionStatus)}</p>
            )}
            <Link to={retryPath} className="mt-5 inline-flex rounded-control bg-lamp px-5 py-3 font-semibold text-house">
              {retryLabel}
            </Link>
          </>
        ) : failed ? (
          <>
            <h1 className="display-wide text-step-3 font-bold sm:text-step-4">Đơn {b.id} thanh toán không thành công</h1>
            <p className="mt-3 max-w-prose text-dust">
              {failedMessage(b.failureReason)}
            </p>
            <Link to={retryPath} className="mt-5 inline-flex rounded-control bg-lamp px-5 py-3 font-semibold text-house">
              {retryLabel}
            </Link>
          </>
        ) : (
          <>
            <h1 className="display-wide text-step-4 font-bold sm:text-step-5">
              <span className="sr-only">Mã đơn </span>
              {/* The text face: in the wide display face O and 0 look alike in a code people read out. */}
              <span className="break-all tabular font-sans font-semibold tracking-wide">{b.id}</span>
            </h1>
            <p className="mt-1 text-dust">{b.status === 'SUCCESS' ? 'Thanh toán thành công.' : 'Đơn đặt vé đã được tạo.'}</p>

            {/* Status in words plus an icon, never colour alone. */}
            <dl className="mt-6 grid gap-4 sm:grid-cols-3">
              <Fact label="Trạng thái">
                <span className="inline-flex items-center gap-2">
                  {pending && <ClockIcon />}
                  {statusLabel}
                </span>
              </Fact>
              <Fact label="Số tiền phải trả">
                <span className="tabular">{formatVnd(q.total)}</span>
              </Fact>
              {pending && (
                <Fact label="Thời hạn thanh toán">
                  <span
                    role="timer"
                    aria-live="off"
                    className={`tabular transition-colors duration-200 ${lowTime ? 'text-velvet' : 'text-lamp'}`}
                  >
                    còn {formatCountdown(remaining)}
                  </span>
                  {/* Announced twice at most (last minute, deadline), never every second. */}
                  <span role="status" className="sr-only">
                    {remaining === 0 ? 'Đã hết thời hạn thanh toán.' : lowTime ? 'Còn dưới một phút để thanh toán.' : ''}
                  </span>
                </Fact>
              )}
            </dl>

            {pending && remaining === 0 && (
              <div role="status" className="mt-5 flex flex-wrap items-center gap-4 rounded-control border border-seat-line px-4 py-3 text-caption">
                <p className="min-w-0 flex-1 text-dust">
                  {rechecking
                    ? 'Đang kiểm tra trạng thái mới nhất từ máy chủ…'
                    : 'Đã hết thời hạn thanh toán dự kiến. Bấm để cập nhật trạng thái đơn mới nhất.'}
                </p>
                <button
                  type="button"
                  onClick={manualRecheck}
                  disabled={rechecking}
                  aria-busy={rechecking || undefined}
                  className="shrink-0 rounded-control border border-seat-line px-4 py-2 font-semibold text-screen transition-colors hover:border-lamp disabled:opacity-60"
                >
                  {rechecking ? 'Đang cập nhật…' : 'Cập nhật trạng thái'}
                </button>
              </div>
            )}
          </>
        )}

        <section aria-labelledby="detail-h" className="mt-10 rounded-panel border border-aisle bg-wall p-6">
          <h2 id="detail-h" className="text-step-1 font-semibold">
            Chi tiết đơn
          </h2>
          <dl className="mt-4 grid grid-cols-[auto_1fr] gap-x-6 gap-y-2">
            <dt className="text-dust">Phim</dt>
            <dd className="min-w-0">{q.movieTitle || 'Chưa có thông tin phim'}</dd>
            <dt className="text-dust">Suất chiếu</dt>
            <dd className="min-w-0 tabular">
              {startsAtValid && q.startsAt ? `${formatTime(q.startsAt)}, ${formatDate(q.startsAt)}` : 'Chưa có thông tin suất chiếu'}
            </dd>
            <dt className="text-dust">Phòng</dt>
            <dd className="min-w-0">{q.roomName || 'Chưa có thông tin phòng'}</dd>
            <dt className="text-dust">{lines ? 'Ghế và thành tiền' : 'Ghế'}</dt>
            <dd className="min-w-0">
              {lines ? (
                <ul className="flex flex-col gap-1">
                  {lines.map((i) => (
                    <li key={i.seatId} className="flex flex-wrap items-baseline gap-x-4">
                      <span className="min-w-44">
                        <span className="tabular font-semibold">{i.seatLabel}</span>{' '}
                        <span className="text-dust">({SEAT_TYPE_LABEL[i.seatType] ?? i.seatType})</span>
                      </span>
                      {/* Thành tiền = the server-saved payable; never recomputed here (D4, UCS 11.2.1). */}
                      <span className="tabular">
                        <span className="sr-only">Thành tiền </span>
                        <span className="font-semibold">{formatVnd(i.payable)}</span>
                        {i.discount > 0 && (
                          <span className="text-dust"> (giá {formatVnd(i.unitPrice)}, giảm {formatVnd(i.discount)})</span>
                        )}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <>
                  <span className="tabular">{q.seatLabel || 'Chưa có thông tin ghế'}</span>
                  <span className="mt-1 block text-caption text-dust">Đơn này không lưu giá từng ghế; xem tổng tiền bên dưới.</span>
                </>
              )}
            </dd>
            <dt className="text-dust">Tạm tính</dt>
            <dd className="min-w-0 tabular">{formatVnd(q.subtotal)}</dd>
            <dt className="text-dust">Giảm giá</dt>
            <dd className="min-w-0 tabular">
              {q.discount > 0
                ? q.promotionCode
                  ? `−${formatVnd(q.discount)} (mã ${q.promotionCode})`
                  : `−${formatVnd(q.discount)}`
                : 'Không dùng mã'}
            </dd>
            {/* The amount to pay is the row that matters: ruled off and one step larger. */}
            <div className="col-span-2 mt-2 grid grid-cols-subgrid items-baseline border-t border-seat-line pt-3">
              <dt className="font-semibold">Phải trả</dt>
              <dd className="tabular text-step-1 font-semibold">{formatVnd(q.total)}</dd>
            </div>
          </dl>
        </section>

        {syncWarning && <p role="alert" className="mt-5 max-w-prose text-caption text-velvet">{syncWarning}</p>}

        {pending && <PaymentCheckout booking={b} serverOffsetMs={Date.parse(b.serverTime) - state.sentAt} expired={remaining === 0} onRefresh={reload} />}

        {b.status === 'SUCCESS' && <TicketStatuses bookingId={b.id} />}

        {b.status === 'SUCCESS' && (
          <div className="mt-8 flex flex-col items-start gap-3">
            <LinkButton to={`/bookings/${encodeURIComponent(b.id)}/tickets`}>
              Xem vé điện tử
            </LinkButton>
            {(b.ticketIssuanceStatus === 'PENDING' || b.ticketIssuanceStatus === 'RETRYING') && (
              <p className="max-w-prose text-pretty text-caption text-dust">
                Vé đang được hệ thống phát hành. Bạn có thể theo dõi tiến trình và nhận mã QR tại màn hình vé điện tử.
              </p>
            )}
          </div>
        )}
      </div>
    </Shell>
  )
}

// Booking reasons from the backend (booking.rs, payment.rs, hold.rs, jobs/cancellation.rs),
// in words a customer understands; an unknown value gets the general sentence.
function expiredMessage(b: Booking): string {
  if (b.paymentProviderOutcome === 'SUCCESS')
    return 'Khoản thanh toán được ghi nhận sau thời hạn của đơn nên rạp không phát hành vé và ghế đã được trả lại.'
  if (b.failureReason === 'SHOWTIME_CANCELLED')
    return 'Suất chiếu này đã bị huỷ nên đơn kết thúc và ghế đã được trả lại. Bạn có thể chọn suất chiếu khác.'
  return 'Đơn đã hết thời hạn thanh toán nên ghế đã được trả lại. Bạn có thể chọn ghế và đặt lại.'
}

function resolutionMessage(status: Booking['resolutionStatus']): string {
  if (status === 'RESOLVED') return 'Rạp đã xử lý xong khoản thanh toán này.'
  if (status === 'IN_PROGRESS') return 'Rạp đang xử lý hoàn tiền cho khoản thanh toán này.'
  return 'Rạp sẽ đối soát và hoàn tiền; nếu cần hỗ trợ, liên hệ quầy vé kèm mã đơn.'
}

function failedMessage(reason: string | null): string {
  if (reason === 'PROVIDER_PAYMENT_FAILED')
    return 'Cổng thanh toán báo giao dịch không thành công nên ghế đã được trả lại; bạn có thể chọn ghế và đặt lại.'
  return 'Giao dịch thanh toán cho đơn này không thành công nên ghế đã được trả lại. Bạn có thể chọn ghế và đặt lại.'
}

type TicketsState =
  | { status: 'loading' }
  | { status: 'issuing' }
  | { status: 'error' }
  | { status: 'ready'; tickets: Ticket[] }

/** Admission status of each ticket, as the server reports it (UCS 11.2.1 step 5; D4). */
function TicketStatuses({ bookingId }: { bookingId: Id }) {
  const [result, setResult] = useState<{ id: Id; state: TicketsState } | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    listBookingTicketsApi(bookingId, controller.signal)
      .then((r) => {
        if (controller.signal.aborted) return
        setResult({ id: bookingId, state: r.kind === 'ready' ? { status: 'ready', tickets: r.page.items } : { status: 'issuing' } })
      })
      .catch(() => {
        if (!controller.signal.aborted) setResult({ id: bookingId, state: { status: 'error' } })
      })
    return () => controller.abort()
  }, [bookingId])
  const state: TicketsState = result?.id === bookingId ? result.state : { status: 'loading' }

  return (
    <section aria-labelledby="tickets-h" aria-busy={state.status === 'loading' || undefined} className="mt-6 rounded-panel border border-aisle bg-wall p-6">
      <h2 id="tickets-h" className="text-step-1 font-semibold">
        Vé của đơn
      </h2>
      {state.status === 'loading' && <p className="mt-3 text-caption text-dust">Đang tải trạng thái vé…</p>}
      {state.status === 'issuing' && (
        <p className="mt-3 max-w-prose text-pretty text-caption text-dust">
          Vé đang được phát hành nên chưa có trạng thái soát vé. Mở màn hình vé điện tử để theo dõi.
        </p>
      )}
      {state.status === 'error' && (
        <p className="mt-3 max-w-prose text-pretty text-caption text-dust">
          Chưa tải được trạng thái vé. Mở màn hình vé điện tử để xem lại.
        </p>
      )}
      {state.status === 'ready' && (
        state.tickets.length === 0 ? (
          <p className="mt-3 text-caption text-dust">Chưa có vé nào cho đơn này.</p>
        ) : (
          <ul className="mt-3 flex flex-col gap-2">
            {state.tickets.map((t) => (
              <li key={t.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
                <span>
                  Ghế <span className="tabular font-semibold">{t.seatLabel}</span>
                </span>
                <StatusBadge status={t.status} />
              </li>
            ))}
          </ul>
        )
      )}
    </section>
  )
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt className="text-caption text-dust">{label}</dt>
      <dd className="mt-1 text-step-1 font-semibold">{children}</dd>
    </div>
  )
}

function ClockIcon() {
  return (
    <svg viewBox="0 0 20 20" aria-hidden="true" className="size-5 shrink-0">
      <circle cx="10" cy="10" r="7.25" fill="none" stroke="currentColor" strokeWidth="1.6" />
      <path d="M10 6v4.2l2.6 1.6" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  )
}

function Shell({ children }: { children: ReactNode }) {
  return <div className="mx-auto max-w-content px-4 py-8 sm:px-6">{children}</div>
}
