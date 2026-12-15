import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type ReactNode, type RefObject } from 'react'
import { Link, Navigate, useLocation, useNavigate, useSearchParams } from 'react-router'
import type { Hold, Quote } from '../types/api'
import { ApiHttpError, generateIdempotencyKey } from '../api/client'
import {
  createBooking,
  createQuote,
  getHold,
  getShowtimeContext,
  releaseHold,
  type ShowtimeContext,
} from '../api/reservations'
import { defaultRouteForRole } from '../lib/roles'
import { useSession } from '../lib/session'
import { useCountdown } from '../hooks/useCountdown'
import { formatCountdown, formatDate, formatTime, formatVnd } from '../lib/format'
import BookingSteps from '../components/BookingSteps'
import HoldUrgency from '../components/HoldUrgency'
import { SEAT_TYPE_LABEL } from '../components/seat-map/seatVisual'
import { Button, Notice } from '../components/ui'
import { usePageTitle } from '../lib/pageTitle'
import { apiErrorSentence, getApiErrorMessage } from '../lib/apiErrorMessages'
import type { SeatPageState } from '../lib/seatPageState'
import { holdLive } from '../lib/holdStatus'

/*
 * Screen 5: Booking review (UC03, + UC18 discount code).
 * /checkout?holdId=...&showtimeId=... (from the seat page after a successful hold).
 * Every amount comes from the server's quote (createQuote); the page never
 * computes a price (P1). "Tiếp tục thanh toán" creates a PENDING booking
 * (createBooking) and opens screen 5b; payment itself is UC04.
 */

// verifying: the local countdown reached 0 and the server is asked what happened to the hold.
// uncertain: that question got no answer; nothing is claimed about the seats or a booking.
type Phase = 'loading' | 'ready' | 'verifying' | 'uncertain' | 'expired' | 'forbidden' | 'error'
type CodeResult = { tone: 'ok' | 'error'; text: string } | null

const CODE_PATTERN = /^[A-Z0-9_-]{1,40}$/
const BASE_PRICE_UNCHANGED = 'Giá vé giữ nguyên, chưa giảm.'

export default function CheckoutPage() {
  const { session, status, retrySession, signOut } = useSession()
  const { pathname, search } = useLocation()
  if (status === 'checking') return <Shell><CheckoutSkeleton /></Shell>
  if (status === 'error') {
    return (
      <Shell>
        <Problem title="Không kiểm tra được phiên đăng nhập">
          <p className="mt-2 text-dust">Máy chủ chưa phản hồi nên chưa thể xác nhận tài khoản của bạn. Bấm "Thử lại" sau khi kiểm tra kết nối.</p>
          <div className="mt-5 flex flex-wrap items-center gap-5">
            <button type="button" onClick={() => void retrySession()} className={PRIMARY}>
              Thử lại
            </button>
            <Link to="/movies" className={TEXT_LINK}>Về danh sách phim</Link>
          </div>
        </Problem>
      </Shell>
    )
  }
  if (!session) return <Navigate to={`/login?redirect=${encodeURIComponent(pathname + search)}`} replace />
  if (session.user.role !== 'CUSTOMER') {
    return (
      <Shell>
        <Problem title="Tài khoản không hỗ trợ đặt vé">
          <p className="mt-2 text-dust">Chỉ tài khoản khách hàng mới có thể xác nhận và thanh toán đơn đặt vé.</p>
          <div className="mt-5 flex flex-wrap items-center gap-5">
            <Link to={defaultRouteForRole(session.user.role)} className={PRIMARY}>
              Về trang làm việc
            </Link>
            <button type="button" onClick={() => void signOut()} className={TEXT_LINK}>
              Đăng xuất
            </button>
          </div>
        </Problem>
      </Shell>
    )
  }
  return <Checkout />
}

function Checkout() {
  const [params] = useSearchParams()
  const holdId = params.get('holdId') ?? ''
  const navigate = useNavigate()
  const { verifySession } = useSession()

  const [phase, setPhase] = useState<Phase>('loading')
  const [hold, setHold] = useState<Hold | null>(null)
  // The hold names its showtime: use it when the link lost ?showtimeId, so
  // "Chọn lại ghế" returns to the right seat map instead of the catalogue.
  const [holdShowtimeId, setHoldShowtimeId] = useState<string | null>(null)
  const showtimeId = params.get('showtimeId') ?? holdShowtimeId
  const seatsUrl = showtimeId ? `/showtimes/${encodeURIComponent(showtimeId)}/seats` : '/movies'
  const [context, setContext] = useState<ShowtimeContext | null>(null)
  const [quote, setQuote] = useState<Quote | null>(null)
  const [attempt, setAttempt] = useState(0)
  const effectivePhase: Phase = !holdId ? 'expired' : phase
  usePageTitle(
    effectivePhase === 'expired'
      ? 'Hết thời gian giữ ghế'
      : effectivePhase === 'forbidden'
        ? 'Không có quyền truy cập lượt giữ ghế'
        : effectivePhase === 'error'
          ? 'Không tải được thông tin đặt vé'
          : 'Xác nhận đặt vé',
  )

  // Load: the hold must still be ACTIVE, then a first quote without a code.
  useEffect(() => {
    if (!holdId) return
    const controller = new AbortController()
    getHold(holdId, controller.signal)
      .then(async (h) => {
        if (controller.signal.aborted) return
        setHoldShowtimeId(h.showtimeId)
        if (h.bookingId) return navigate(`/bookings/${h.bookingId}`, { replace: true }) // already booked
        if (h.status !== 'ACTIVE') return setPhase('expired')
        const [ctx, q] = await Promise.all([
          getShowtimeContext(h.showtimeId, controller.signal).catch((error: unknown) => {
            // An inactive movie can disappear from discovery while the hold remains valid.
            if (error instanceof ApiHttpError && error.status === 404) return null
            throw error
          }),
          createQuote(h.id, null),
        ])
        if (controller.signal.aborted) return
        setHold(h)
        setContext(ctx)
        setQuote(q)
        setPhase('ready')
      })
      .catch(async (e: unknown) => {
        if (controller.signal.aborted) return
        if (e instanceof ApiHttpError) {
          const code = e.body.code
          if (e.status === 401 || code === 'UNAUTHENTICATED' || code === 'AUTH_REQUIRED') {
            void verifySession(true)
            return
          }
          if (e.status === 403 || code === 'FORBIDDEN') {
            setPhase('forbidden')
            return
          }
          if (code === 'HOLD_HAS_BOOKING' || code === 'HOLD_ALREADY_CONSUMED') {
            const current = await getHold(holdId, controller.signal).catch(() => null)
            if (controller.signal.aborted) return
            if (current?.bookingId) {
              navigate(`/bookings/${current.bookingId}`, { replace: true })
              return
            }
            setPhase('expired')
            return
          }
          if (e.status === 404 || code === 'HOLD_EXPIRED' || code === 'RESOURCE_NOT_FOUND') {
            setPhase('expired')
            return
          }
        }
        setPhase('error')
      })
    return () => {
      controller.abort()
    }
  }, [holdId, navigate, attempt, verifySession])

  // The countdown is only a local estimate (D4): a booking may have been created by a request
  // whose answer was lost. Ask the server before saying the seats were returned.
  const verifyRef = useRef<AbortController | null>(null)
  useEffect(() => () => verifyRef.current?.abort(), [])
  // False once the customer leaves checkout; late booking answers then change nothing.
  const checkoutOpenRef = useRef(true)
  useEffect(() => {
    checkoutOpenRef.current = true
    return () => {
      checkoutOpenRef.current = false
    }
  }, [])
  // The booking request in flight or without a known outcome (shared with Review). Its key is
  // kept until the server settles it, so it can be asked again here.
  const bookingAttemptRef = useRef<{ quoteId: string; key: string } | null>(null)
  const verifyExpiry = useCallback(() => {
    if (!holdId) return
    verifyRef.current?.abort()
    const controller = new AbortController()
    verifyRef.current = controller
    setPhase('verifying')
    const attempt = bookingAttemptRef.current
    // A booking request whose outcome is unknown: the hold read may not see a transaction still
    // committing, so replay that same request (same key) and let its answer decide.
    const unresolved = attempt
      ? createBooking(holdId, attempt.quoteId, attempt.key).then(
          (booking) => booking.id as string | null,
          (e: unknown) => {
            if (e instanceof ApiHttpError && !e.network && e.status < 500 && e.body.code !== 'IDEMPOTENCY_IN_PROGRESS'
              && e.status !== 401 && e.status !== 403) return null
            throw e
          },
        )
      : Promise.resolve(null)
    unresolved
      .then((bookingId) => {
        // Checkout was left or a newer check started: that place now decides where the customer
        // is; never pull them back here. The attempt stays for a later check.
        if (controller.signal.aborted) return
        if (bookingId) {
          bookingAttemptRef.current = null
          return navigate(`/bookings/${bookingId}`, { replace: true })
        }
        bookingAttemptRef.current = null
        return getHold(holdId, controller.signal).then((h) => {
          if (controller.signal.aborted) return
          if (h.bookingId) return navigate(`/bookings/${h.bookingId}`, { replace: true })
          if (holdLive(h)) {
            // The local clock ran ahead of the server: keep going with the server's time.
            setHold(h)
            setPhase('ready')
            return
          }
          setPhase('expired')
        })
      })
      .catch((e: unknown) => {
        if (controller.signal.aborted) return
        const err = e instanceof ApiHttpError && !e.network ? e : null
        if (err && (err.status === 401 || err.body.code === 'UNAUTHENTICATED' || err.body.code === 'AUTH_REQUIRED')) {
          void verifySession(true)
        } else if (err && (err.status === 404 || err.body.code === 'HOLD_EXPIRED' || err.body.code === 'RESOURCE_NOT_FOUND')) {
          setPhase('expired')
        } else if (err && err.status === 403) {
          setPhase('forbidden')
        } else {
          setPhase('uncertain')
        }
      })
  }, [holdId, navigate, verifySession])
  const remaining = useCountdown(effectivePhase === 'ready' ? (hold?.expiresAt ?? null) : null, hold?.serverTime ?? null, verifyExpiry)

  if (effectivePhase === 'loading') return <Shell><CheckoutSkeleton /></Shell>
  if (effectivePhase === 'verifying')
    return (
      <Shell>
        <div role="status" className="mt-4 max-w-prose rounded-panel border border-aisle bg-wall p-6">
          <h1 className="text-step-2 font-semibold">Đang kiểm tra lượt giữ ghế</h1>
          <p className="mt-2 text-dust">Thời gian giữ ghế vừa hết. Đang hỏi máy chủ xem đơn đặt vé đã được tạo hay ghế đã được trả lại…</p>
        </div>
      </Shell>
    )
  if (effectivePhase === 'uncertain')
    return (
      <Shell>
        <Problem title="Chưa xác định được kết quả">
          <p className="mt-2 text-dust">
            Thời gian giữ ghế đã hết nhưng chưa nhận được kết quả từ máy chủ, nên chưa biết đơn đặt vé đã được tạo hay chưa. Hãy kiểm tra
            lại, hoặc xem trong "Vé của tôi" trước khi đặt lại để tránh đặt trùng.
          </p>
          <div className="mt-5 flex flex-wrap items-center gap-5">
            <button type="button" onClick={verifyExpiry} className={PRIMARY}>
              Kiểm tra lại
            </button>
            <Link to="/bookings" className={TEXT_LINK}>Mở Vé của tôi</Link>
          </div>
        </Problem>
      </Shell>
    )
  if (effectivePhase === 'expired')
    return (
      <Shell>
        <HoldExpired seats={quote?.items.map((i) => i.seatLabel) ?? []} seatsUrl={seatsUrl} />
      </Shell>
    )
  if (effectivePhase === 'forbidden')
    return (
      <Shell>
        <Problem title="Không có quyền truy cập lượt giữ ghế này">
          <p className="mt-2 text-dust">Lượt giữ ghế này không thuộc tài khoản hiện tại của bạn.</p>
          <div className="mt-5 flex flex-wrap items-center gap-5">
            <Link to={seatsUrl} className={PRIMARY}>Chọn lại ghế</Link>
            <Link to="/movies" className={TEXT_LINK}>Về danh sách phim</Link>
          </div>
        </Problem>
      </Shell>
    )
  if (effectivePhase === 'error' || !hold || !quote)
    return (
      <Shell>
        <Problem title="Không tải được thông tin đặt vé">
          <p className="mt-2 text-dust">Ghế của bạn vẫn đang được giữ nếu chưa hết giờ. Kiểm tra kết nối rồi thử lại.</p>
          <div className="mt-5 flex flex-wrap items-center gap-5">
            <button type="button" onClick={() => { setPhase('loading'); setAttempt((n) => n + 1) }} className={PRIMARY}>
              Thử lại
            </button>
            <Link to={seatsUrl} className={TEXT_LINK}>Quay lại chọn ghế</Link>
          </div>
        </Problem>
      </Shell>
    )

  return (
    <Review
      hold={hold}
      context={context}
      quote={quote}
      setQuote={setQuote}
      remaining={remaining}
      seatsUrl={seatsUrl}
      onHoldExpired={() => setPhase('expired')}
      bookingRetryRef={bookingAttemptRef}
      checkoutOpenRef={checkoutOpenRef}
    />
  )
}

function Review({
  hold,
  context,
  quote,
  setQuote,
  remaining,
  seatsUrl,
  onHoldExpired,
  bookingRetryRef,
  checkoutOpenRef,
}: {
  hold: Hold
  context: ShowtimeContext | null
  quote: Quote
  setQuote: (q: Quote) => void
  remaining: number
  seatsUrl: string
  onHoldExpired: () => void
  bookingRetryRef: RefObject<{ quoteId: string; key: string } | null>
  checkoutOpenRef: RefObject<boolean>
}) {
  const navigate = useNavigate()
  const { verifySession } = useSession()
  const backdropUrl = context?.movie.backdropUrl
  const [busy, setBusy] = useState(false)
  const [promotionBusy, setPromotionBusy] = useState(false)
  const [promotionNeedsReset, setPromotionNeedsReset] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const [refreshNeeded, setRefreshNeeded] = useState(false)
  /** 3.2.2.3: the total the customer saw before the server changed it. */
  const [previousTotal, setPreviousTotal] = useState<number | null>(null)
  const [droppedPromoCode, setDroppedPromoCode] = useState<string | null>(null)
  const dialogRef = useRef<HTMLDialogElement>(null)
  const [releasing, setReleasing] = useState(false)
  const [releaseFailure, setReleaseFailure] = useState(false)
  const releaseKey = useRef<string | null>(null)
  const confirming = useRef(false)

  async function recoverBooking(): Promise<boolean> {
    try {
      const current = await getHold(hold.id)
      if (current.bookingId) {
        // The destination reads the durable booking before rendering its status.
        navigate(`/bookings/${current.bookingId}`, { replace: true })
        return true
      }
      if (current.status !== 'ACTIVE') {
        onHoldExpired()
        return true
      }
      return false
    } catch (error) {
      if (error instanceof ApiHttpError) {
        if (error.status === 401 || error.body.code === 'UNAUTHENTICATED' || error.body.code === 'AUTH_REQUIRED') {
          void verifySession(true)
          return true
        }
        if (error.status === 404 || error.body.code === 'HOLD_EXPIRED' || error.body.code === 'RESOURCE_NOT_FOUND') {
          onHoldExpired()
          return true
        }
      }
      return false
    }
  }

  async function refreshQuote(currentQuote?: Quote) {
    setRefreshNeeded(true)
    let fellBackPromo: string | null = null
    try {
      let next: Quote
      if (currentQuote) {
        next = currentQuote
        if (quote.promotionCode && !currentQuote.promotionCode) {
          fellBackPromo = quote.promotionCode
        }
      } else {
        next = await createQuote(hold.id, quote.promotionCode).catch((error: unknown) => {
          if (quote.promotionCode && error instanceof ApiHttpError && error.status === 422) {
            fellBackPromo = quote.promotionCode
            return createQuote(hold.id, null)
          }
          throw error
        })
      }
      setPreviousTotal((total) => total ?? quote.total)
      setDroppedPromoCode(fellBackPromo)
      setQuote(next)
      setPromotionNeedsReset(false)
      setRefreshNeeded(false)
    } catch (error) {
      if (error instanceof ApiHttpError) {
        if (error.status === 401 || error.body.code === 'UNAUTHENTICATED' || error.body.code === 'AUTH_REQUIRED') {
          void verifySession(true)
          return
        }
        if (error.body.code === 'HOLD_EXPIRED') {
          onHoldExpired()
          return
        }
        if (error.body.code === 'HOLD_HAS_BOOKING' || error.body.code === 'HOLD_ALREADY_CONSUMED') {
          if (await recoverBooking()) return
        }
      }
      setFailure('Kiểm tra kết nối rồi bấm “Thử lại” để lấy giá mới.')
    }
  }

  async function confirm() {
    if (confirming.current || promotionBusy || promotionNeedsReset || releasing) return
    confirming.current = true
    setBusy(true)
    setFailure(null)
    try {
      if (refreshNeeded) return await refreshQuote()
      if (bookingRetryRef.current?.quoteId !== quote.id) {
        bookingRetryRef.current = { quoteId: quote.id, key: generateIdempotencyKey('booking') }
      }
      const booking = await createBooking(hold.id, quote.id, bookingRetryRef.current.key)
      bookingRetryRef.current = null
      // Answer after the customer left checkout: leave them where they went. (Review itself may
      // be unmounted by the expiry check while checkout is still open; that still navigates.)
      if (!checkoutOpenRef.current) return
      navigate(`/bookings/${booking.id}`)
    } catch (e) {
      const apiErr = e instanceof ApiHttpError ? e : null
      const body = apiErr?.body ?? null
      if (apiErr && (apiErr.status === 401 || body?.code === 'UNAUTHENTICATED' || body?.code === 'AUTH_REQUIRED')) {
        void verifySession(true)
      } else if (body?.code === 'QUOTE_STALE' || body?.code === 'QUOTE_EXPIRED') {
        bookingRetryRef.current = null
        await refreshQuote(body.context?.currentQuote)
      } else if (body?.code === 'HOLD_EXPIRED') {
        bookingRetryRef.current = null
        onHoldExpired()
      } else if (body?.code === 'HOLD_HAS_BOOKING' || body?.code === 'HOLD_ALREADY_CONSUMED') {
        bookingRetryRef.current = null
        if (await recoverBooking()) return
        setFailure('Các ghế này đã được xử lý. Kiểm tra đơn trong mục Vé của tôi.')
      } else {
        if (await recoverBooking()) return
        setFailure('Kiểm tra kết nối rồi bấm “Thử lại” để tiếp tục.')
      }
    } finally {
      confirming.current = false
      setBusy(false)
    }
  }

  async function releaseAndGoBack() {
    setReleasing(true)
    setReleaseFailure(false)
    releaseKey.current ??= generateIdempotencyKey('release')
    try {
      await releaseHold(hold.id, releaseKey.current)
      releaseKey.current = null
      navigate(seatsUrl, { state: seatNotice('released', quote) })
    } catch (error) {
      if (error instanceof ApiHttpError && (error.status === 401 || error.body.code === 'UNAUTHENTICATED' || error.body.code === 'AUTH_REQUIRED')) {
        void verifySession(true)
        return
      }
      if (error instanceof ApiHttpError && error.body.code === 'HOLD_EXPIRED') {
        releaseKey.current = null
        navigate(seatsUrl, { state: seatNotice('expired', quote) })
      } else if (!(await recoverBooking())) {
        setReleaseFailure(true)
      }
    } finally {
      setReleasing(false)
    }
  }

  const priceChanged = previousTotal !== null
  const lowTime = remaining <= 60
  // One name for the action in the button and the note under it (brief §6).
  const confirmLabel = priceChanged ? 'Đồng ý giá mới và tiếp tục' : 'Tiếp tục thanh toán'
  const confirmReasonId = useId()
  const blockedReason = busy ? null : (
    (releasing && 'Đang trả ghế về sơ đồ…')
    || (promotionBusy && 'Đang kiểm tra mã giảm giá…')
    || (promotionNeedsReset && 'Hãy lấy lại giá vé chưa giảm trước khi tiếp tục.')
    || null
  )

  return (
    <div className="relative isolate">
      {backdropUrl && (
        <div aria-hidden="true" className="absolute inset-x-0 top-0 -z-10 h-[28rem] overflow-hidden">
          <img src={backdropUrl} alt="" className="size-full scale-110 object-cover opacity-25 blur-2xl" />
          <div className="absolute inset-0 bg-linear-to-b from-house/40 to-house" />
        </div>
      )}

      <Shell>
        <BookingSteps current={3} />

        <div className="mt-8 grid gap-10 lg:grid-cols-12">
          <div className="min-w-0 lg:col-span-8">
            {/* The step bar above already says "Xác nhận"; no label over the title (Phase 7 polish). */}
            <h1 className="display-wide text-step-3 font-bold sm:text-step-4">
              <span className="sr-only">Xác nhận đặt vé: </span>
              {quote.movieTitle}
            </h1>
            <p className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-1 text-dust">
              <span>{quote.roomName}</span>
              <span className="tabular">
                {formatTime(quote.startsAt)}, {formatDate(quote.startsAt)}
              </span>
              {context && (
                <span className="rounded-control border border-seat-line px-2 text-caption leading-6 text-screen">{context.showtime.format}</span>
              )}
            </p>

            {/* Phones: the hold time stays near the top (brief §7). */}
            <p role="timer" className={`tabular mt-4 transition-colors duration-200 lg:hidden ${lowTime ? 'text-velvet' : 'text-lamp'}`}>
              {lowTime ? <HoldUrgency /> : 'Còn giữ ghế'} {formatCountdown(remaining)}
            </p>

            {/* Not "vé": no ticket exists before payment (P1, brief §5). */}
            <h2 className="mt-10 text-step-1 font-semibold">Ghế đã giữ ({quote.items.length} ghế)</h2>
            <PriceLines quote={quote} />

            <DiscountCode
              holdId={hold.id}
              quote={quote}
              setQuote={setQuote}
              disabled={busy || priceChanged || refreshNeeded || releasing}
              onHoldExpired={onHoldExpired}
              onUnauthenticated={() => void verifySession(true)}
              onRecoverBooking={recoverBooking}
              onBusyChange={setPromotionBusy}
              needsReset={promotionNeedsReset}
              setNeedsReset={setPromotionNeedsReset}
            />
          </div>

          <aside className="lg:col-span-4">
            <div className="rounded-panel border border-aisle bg-wall p-6 lg:sticky lg:top-6">
              {/* Shown at every width: on phones this panel is where the customer decides,
                  far below the timer line under the title. */}
              <p
                className={`flex flex-wrap items-baseline justify-between gap-x-3 rounded-control px-4 py-3 transition-colors duration-200 ${lowTime ? 'motion-safe:animate-timer-beat bg-velvet/5 text-velvet' : 'bg-lamp/10 text-lamp'}`}
              >
                <span aria-live={lowTime ? 'polite' : 'off'}>{lowTime ? <HoldUrgency /> : 'Còn giữ ghế'}</span>
                <span role="timer" className="tabular text-step-1 font-semibold">{formatCountdown(remaining)}</span>
              </p>

              <dl className="mt-5 grid grid-cols-[1fr_auto] gap-y-2 lg:mt-5">
                <dt className="text-dust">Tạm tính</dt>
                <dd className="tabular text-right">{formatVnd(quote.subtotal)}</dd>
                <dt className="text-dust">Giảm giá{quote.promotionCode ? ` (${quote.promotionCode})` : ''}</dt>
                <dd className="tabular text-right"><DiscountAmount amount={quote.discount} /></dd>
                {/* One rule across both columns; label and amount sit on one baseline. */}
                <div className="col-span-2 mt-2 grid grid-cols-subgrid items-baseline border-t border-seat-line pt-3">
                  <dt className="font-semibold">Phải trả</dt>
                  <dd className="tabular text-right text-step-2 font-semibold" aria-live="polite">
                    {/* Discount applied or price changed: the new total settles in once (brief §8). */}
                    <span key={quote.total} className="inline-block animate-value-settle">
                      {formatVnd(quote.total)}
                    </span>
                  </dd>
                </div>
              </dl>

              {previousTotal !== null && (
                <Notice tone="warning" title="Giá vé vừa thay đổi" className="mt-5">
                  <dl className="grid grid-cols-2 gap-x-3">
                    <div>
                      <dt>Tổng cũ</dt>
                      <dd><s className="tabular">{formatVnd(previousTotal)}</s></dd>
                    </div>
                    <div>
                      <dt>Tổng mới</dt>
                      <dd className="tabular font-semibold text-screen">{formatVnd(quote.total)}</dd>
                    </div>
                  </dl>
                  {droppedPromoCode && <p className="mt-2">Giá mới chưa áp dụng mã <strong>{droppedPromoCode}</strong>.</p>}
                  <p className="mt-2">Kiểm tra tổng mới rồi bấm “Đồng ý giá mới và tiếp tục”.</p>
                </Notice>
              )}

              {failure && (
                <Notice tone="error" title={refreshNeeded ? 'Chưa lấy được giá vé mới' : 'Chưa xác nhận được đơn đặt vé'} className="mt-5">
                  {failure}
                </Notice>
              )}

              <Button
                id="checkout-confirm"
                type="button"
                onClick={confirm}
                disabled={busy || promotionBusy || promotionNeedsReset || releasing}
                aria-busy={busy || undefined}
                aria-describedby={blockedReason ? confirmReasonId : undefined}
                className={`mt-5 w-full ${busy ? 'disabled:cursor-wait!' : ''}`}
              >
                {busy ? 'Đang xử lý…' : failure ? 'Thử lại' : confirmLabel}
              </Button>
              {blockedReason && <p id={confirmReasonId} className="mt-2 text-caption text-dust">{blockedReason}</p>}
              <button
                type="button"
                id="checkout-back-to-seats"
                onClick={() => dialogRef.current?.showModal()}
                disabled={busy || promotionBusy}
                className="mt-2 w-full rounded-control border border-seat-line px-5 py-3 text-screen transition-colors hover:border-lamp disabled:opacity-60"
              >
                Quay lại chọn ghế
              </button>
              <p className="mt-4 text-pretty text-caption text-dust">
                Bấm “{confirmLabel}” để tạo đơn chờ thanh toán. Đơn chưa phải vé: vé chỉ có sau khi thanh toán thành
                công.
              </p>
            </div>
          </aside>
        </div>
      </Shell>

      {/* 3.2.2.2: leaving releases the hold, so ask first. Native dialog: focus trap and Esc for free. */}
      <dialog
        ref={dialogRef}
        aria-labelledby="leave-h"
        className="m-auto w-[min(28rem,calc(100%-2rem))] rounded-panel border border-aisle bg-wall shadow-float inset-shadow-edge p-6 text-screen backdrop:bg-house/80"
      >
        <h2 id="leave-h" className="text-step-1 font-semibold">
          Bỏ giữ ghế và quay lại?
        </h2>
        <p className="mt-2 text-dust">
          Ghế <span className="tabular text-screen">{quote.items.map((i) => i.seatLabel).join(', ')}</span> sẽ được trả lại để
          người khác có thể chọn. Bạn sẽ chọn lại ghế ở bước trước.
        </p>
        {releaseFailure && <p role="alert" className="mt-2 text-velvet">Chưa bỏ giữ được ghế. Kiểm tra kết nối rồi bấm "Bỏ giữ ghế" lần nữa.</p>}
        <div className="mt-6 flex flex-wrap justify-end gap-3">
          <button id="checkout-release-cancel" type="button" autoFocus onClick={() => dialogRef.current?.close()} className="rounded-control border border-seat-line px-5 py-3 text-screen hover:border-lamp">
            Ở lại trang này
          </button>
          <button id="checkout-release-confirm" type="button" onClick={releaseAndGoBack} disabled={releasing} aria-busy={releasing || undefined} className={PRIMARY}>
            {releasing ? 'Đang bỏ giữ…' : 'Bỏ giữ ghế'}
          </button>
        </div>
      </dialog>
    </div>
  )
}

function DiscountAmount({ amount }: { amount: number }) {
  return amount > 0 ? `−${formatVnd(amount)}` : (
    <>
      <span aria-hidden="true">—</span><span className="sr-only">Không giảm</span>
    </>
  )
}

/** Itemized prices from the quote: a table from 640 px, a list on phones. */
function PriceLines({ quote }: { quote: Quote }) {
  return (
    <>
      <table className="mt-4 hidden w-full text-left sm:table">
        <caption className="sr-only">Giá từng ghế</caption>
        <thead className="text-caption text-dust">
          <tr className="border-b border-seat-line">
            <th scope="col" className="py-2 pr-4 font-normal">Ghế</th>
            <th scope="col" className="py-2 pr-4 font-normal">Loại</th>
            <th scope="col" className="py-2 pr-4 text-right font-normal">Đơn giá</th>
            <th scope="col" className="py-2 pr-4 text-right font-normal">Giảm</th>
            <th scope="col" className="py-2 text-right font-normal">Thành tiền</th>
          </tr>
        </thead>
        <tbody className="tabular divide-y divide-aisle">
          {quote.items.map((line) => (
            <tr key={line.seatId}>
              <th scope="row" className="py-3 pr-4 font-semibold">{line.seatLabel}</th>
              <td className="py-3 pr-4 text-dust">{SEAT_TYPE_LABEL[line.seatType]}</td>
              <td className="py-3 pr-4 text-right">{formatVnd(line.unitPrice)}</td>
              <td className="py-3 pr-4 text-right text-dust"><DiscountAmount amount={line.discount} /></td>
              <td className="py-3 text-right font-semibold">{formatVnd(line.payable)}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <ul className="tabular mt-4 divide-y divide-aisle border-y border-aisle sm:hidden">
        {quote.items.map((line) => (
          <li key={line.seatId} className="flex items-baseline justify-between gap-4 py-3">
            <span>
              <span className="font-semibold">{line.seatLabel}</span>{' '}
              <span className="text-dust">{SEAT_TYPE_LABEL[line.seatType]}</span>
              <span className="block text-caption text-dust">
                Đơn giá {formatVnd(line.unitPrice)}
                {line.discount > 0 && `, giảm ${formatVnd(line.discount)}`}
              </span>
            </span>
            <span className="font-semibold">{formatVnd(line.payable)}</span>
          </li>
        ))}
      </ul>
    </>
  )
}

function promotionErrorResult(error: unknown, priceNote = BASE_PRICE_UNCHANGED): CodeResult {
  const apiError = error instanceof ApiHttpError ? error : null
  const checkAgain = 'Kiểm tra mã hoặc dùng mã khác.'
  // The backend sends only the code: PROMOTION_INVALID covers unknown, inactive and out-of-window
  // codes, PROMOTION_INELIGIBLE covers movie, showtime, seat type and minimum order. Say no more.
  const invalid = 'Mã giảm giá không dùng được'
  const ineligible = 'Đơn này chưa đủ điều kiện giảm giá'
  const service = ['Chưa kiểm tra được mã giảm giá', 'Thử lại sau.'] as const
  const copy = getApiErrorMessage(error, {
    overrides: {
      PROMOTION_INVALID: [invalid, checkAgain],
      PROMOTION_INELIGIBLE: [ineligible, 'Xem điều kiện của mã hoặc dùng mã khác.'],
      PROMOTION_SERVICE_UNAVAILABLE: service,
      SERVICE_UNAVAILABLE: apiError?.network
        ? [service[0], 'Kiểm tra kết nối mạng rồi thử lại.']
        : service,
      PAYMENT_BELOW_GATEWAY_MINIMUM: ['Số tiền sau giảm thấp hơn mức chấp nhận để thanh toán', 'Hãy dùng mã khác.'],
      ZERO_PAYABLE_UNSUPPORTED: [`Mã đưa tổng thanh toán về ${formatVnd(0)}`, 'Hãy dùng mã khác.'],
      VALIDATION_ERROR: ['Mã giảm giá chưa đúng định dạng', checkAgain],
      LIMIT_EXCEEDED: ['Mã giảm giá đã vượt giới hạn cho phép', 'Kiểm tra độ dài của mã rồi thử lại.'],
    },
    fallback: service,
  })
  return copy ? { tone: 'error', text: `${apiErrorSentence(copy)} ${priceNote}` } : null
}

/** UC18: one code per booking; an invalid code keeps the base price (brief §6). */
function DiscountCode({
  holdId,
  quote,
  setQuote,
  disabled,
  onHoldExpired,
  onUnauthenticated,
  onRecoverBooking,
  onBusyChange,
  needsReset,
  setNeedsReset,
}: {
  holdId: string
  quote: Quote
  setQuote: (q: Quote) => void
  disabled: boolean
  onHoldExpired: () => void
  onUnauthenticated: () => void
  onRecoverBooking: () => Promise<boolean>
  onBusyChange: (busy: boolean) => void
  needsReset: boolean
  setNeedsReset: (needed: boolean) => void
}) {
  const [text, setText] = useState('')
  const [result, setResult] = useState<CodeResult>(null)
  const [busy, setBusy] = useState(false)
  const id = 'checkout-discount-code'
  const messageId = `${id}-message`

  async function requote(code: string | null): Promise<Quote> {
    const next = await createQuote(holdId, code)
    setQuote(next)
    setNeedsReset(false)
    return next
  }

  async function apply(event: FormEvent) {
    event.preventDefault()
    if (busy || disabled) return
    const code = text.trim().toUpperCase()
    if (!code) return setResult({ tone: 'error', text: `Nhập mã giảm giá rồi bấm “Áp dụng”. ${BASE_PRICE_UNCHANGED}` })
    if (!CODE_PATTERN.test(code))
      return setResult({ tone: 'error', text: `Mã chỉ gồm chữ không dấu, số, “-” hoặc “_”. ${BASE_PRICE_UNCHANGED}` })
    setBusy(true)
    onBusyChange(true)
    try {
      const next = await requote(code)
      setResult({ tone: 'ok', text: `Đã áp dụng mã ${code}: giảm ${formatVnd(next.discount)}.` })
      setText('')
    } catch (e) {
      const apiErr = e instanceof ApiHttpError ? e : null
      const body = apiErr?.body ?? null
      if (apiErr && (apiErr.status === 401 || body?.code === 'UNAUTHENTICATED' || body?.code === 'AUTH_REQUIRED')) {
        onUnauthenticated()
        return
      }
      if (body?.code === 'HOLD_EXPIRED') return onHoldExpired()
      if (body?.code === 'HOLD_HAS_BOOKING' || body?.code === 'HOLD_ALREADY_CONSUMED') {
        await onRecoverBooking()
        return
      }
      const is422 =
        apiErr?.status === 422 ||
        body?.code === 'PROMOTION_INVALID' ||
        body?.code === 'PROMOTION_INELIGIBLE' ||
        body?.code === 'PAYMENT_BELOW_GATEWAY_MINIMUM' ||
        body?.code === 'ZERO_PAYABLE_UNSUPPORTED' ||
        body?.code === 'VALIDATION_ERROR'
      if (is422) {
        let priceNote = BASE_PRICE_UNCHANGED
        if (quote.promotionCode) {
          setNeedsReset(true)
          const resetQuote = await requote(null).catch(() => undefined)
          if (resetQuote && resetQuote.total !== quote.total) {
            priceNote = 'Tổng tiền đã cập nhật theo giá vé chưa giảm.'
          } else if (!resetQuote) {
            priceNote = 'Tổng tiền đang hiển thị vẫn giữ nguyên.'
          }
        }
        setResult(promotionErrorResult(e, priceNote))
        return
      }
      setResult(promotionErrorResult(e))
    } finally {
      setBusy(false)
      onBusyChange(false)
    }
  }

  async function remove() {
    if (busy || disabled) return
    setBusy(true)
    onBusyChange(true)
    try {
      await requote(null)
      setResult({ tone: 'ok', text: 'Đã bỏ mã giảm giá.' })
    } catch (e) {
      const apiErr = e instanceof ApiHttpError ? e : null
      const body = apiErr?.body ?? null
      if (apiErr && (apiErr.status === 401 || body?.code === 'UNAUTHENTICATED' || body?.code === 'AUTH_REQUIRED')) {
        onUnauthenticated()
        return
      }
      if (body?.code === 'HOLD_EXPIRED') return onHoldExpired()
      if (body?.code === 'HOLD_HAS_BOOKING' || body?.code === 'HOLD_ALREADY_CONSUMED') {
        await onRecoverBooking()
        return
      }
      setResult({ tone: 'error', text: 'Chưa bỏ được mã. Tổng tiền đang hiển thị vẫn giữ nguyên. Hãy thử lại.' })
    } finally {
      setBusy(false)
      onBusyChange(false)
    }
  }

  return (
    <form onSubmit={apply} noValidate className="mt-10 max-w-md">
      <label htmlFor={id} className="block font-semibold">
        Mã giảm giá
      </label>
      {quote.promotionCode ? (
        <p className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-2">
          <span>
            <span aria-hidden="true">✓ </span>Đang dùng mã <span className="font-semibold">{quote.promotionCode}</span>, giảm{' '}
            <span className="tabular">{formatVnd(quote.discount)}</span>
          </span>
          <button id="checkout-remove-discount" type="button" onClick={remove} disabled={busy || disabled} className="text-dust underline underline-offset-4 hover:text-screen">
            Bỏ mã
          </button>
        </p>
      ) : (
        <div className="mt-1.5 flex gap-3">
          <input
            id={id}
            name="code"
            value={text}
            onChange={(e) => {
              setText(e.target.value)
              setResult(null)
            }}
            maxLength={40}
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            aria-invalid={result?.tone === 'error' || undefined}
            aria-describedby={result ? messageId : undefined}
            className={`h-12 min-w-0 flex-1 rounded-control border bg-house px-4 uppercase text-screen ${
              result?.tone === 'error' ? 'border-velvet' : 'border-seat-line'
            }`}
          />
          <button
            id="checkout-apply-discount"
            type="submit"
            disabled={busy || disabled}
            aria-busy={busy || undefined}
            className="shrink-0 rounded-control border border-seat-line px-5 font-semibold text-screen transition-colors hover:border-lamp disabled:opacity-60"
          >
            {busy ? 'Đang kiểm tra…' : 'Áp dụng'}
          </button>
        </div>
      )}
      {result && (
        // A success is already shown by the "Đang dùng mã" line: spoken only, not shown twice.
        <p
          id={messageId}
          role={result.tone === 'error' ? 'alert' : 'status'}
          className={result.tone === 'error' ? 'mt-2 text-caption text-velvet' : 'sr-only'}
        >
          {result.text}
        </p>
      )}
      {needsReset && (
        <button id="checkout-reset-discount" type="button" onClick={remove} disabled={busy || disabled} className={`mt-2 ${TEXT_LINK}`}>
          Lấy lại báo giá không có mã
        </button>
      )}
    </form>
  )
}

/** 3.2.2.1: the hold ran out before the booking was created. */
/** Tells the seat page why the customer is back and which seats were returned (UCS 3.2.2.2). */
function seatNotice(kind: 'released' | 'expired', quote: Quote): SeatPageState {
  return { seatNotice: { kind, seats: quote.items.map((i) => i.seatLabel) } }
}

function HoldExpired({ seats, seatsUrl }: { seats: string[]; seatsUrl: string }) {
  return (
    <Problem title="Hết thời gian giữ ghế">
      <p className="mt-2 text-dust">
        {seats.length > 0 ? `Ghế ${seats.join(', ')} đã được trả lại` : 'Lượt giữ ghế này không còn'} và chưa có đơn đặt vé nào
        được tạo. Mời bạn chọn lại ghế.
      </p>
      <Link to={seatsUrl} state={{ seatNotice: { kind: 'expired', seats } } satisfies SeatPageState} className={`${PRIMARY} mt-5 inline-flex`}>
        Chọn lại ghế
      </Link>
    </Problem>
  )
}

function Problem({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div role="alert" className="mt-4 max-w-prose rounded-panel border border-aisle bg-wall p-6">
      <h1 className="text-step-2 font-semibold">{title}</h1>
      {children}
    </div>
  )
}

function CheckoutSkeleton() {
  return (
    <div role="status" aria-label="Đang tải đơn đặt vé">
      <span className="sr-only">Đang tải đơn đặt vé</span>
      <div aria-hidden="true" className="h-5 w-72 max-w-full rounded-sm bg-wall" />
      <div aria-hidden="true" className="mt-8 grid gap-10 lg:grid-cols-12">
        <div className="space-y-4 lg:col-span-8">
          <div className="h-12 w-2/3 rounded-sm bg-wall" />
          <div className="h-5 w-1/2 rounded-sm bg-wall" />
          <div className="mt-10 h-40 rounded-sm bg-wall" />
        </div>
        <div className="h-72 rounded-panel bg-wall lg:col-span-4" />
      </div>
    </div>
  )
}

function Shell({ children }: { children: ReactNode }) {
  return <div className="mx-auto max-w-content px-4 py-8 sm:px-6">{children}</div>
}

const PRIMARY =
  'rounded-control bg-lamp px-5 py-3 font-semibold text-house transition-transform duration-150 ease-(--ease-enter) active:scale-[.985]'
const TEXT_LINK = 'text-screen underline decoration-seat-line underline-offset-4 hover:decoration-lamp'
