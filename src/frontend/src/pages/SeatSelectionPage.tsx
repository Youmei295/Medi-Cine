import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Link, useLocation, useNavigate, useParams } from 'react-router'
import type { Hold, Id, SeatMap as SeatMapData, SeatType, SeatView } from '../types/api'
import { ApiHttpError, generateIdempotencyKey } from '../api/client'
import { getSeatMapApi } from '../api/discovery'
import { createHold, getHold, getShowtimeContext, releaseHold, type ShowtimeContext } from '../api/reservations'
import { useCapabilities } from '../lib/capabilities'
import { useSession } from '../lib/session'
import { useCountdown } from '../hooks/useCountdown'
import { formatCountdown, formatDate, formatTime, formatVnd } from '../lib/format'
import BookingSteps from '../components/BookingSteps'
import { AmbientGlow, EmptyIllustration, Icon, type IconName } from '../components/ui'
import AgeBadge from '../components/movie/AgeBadge'
import MoviePoster from '../components/movie/MoviePoster'
import HoldUrgency from '../components/HoldUrgency'
import SeatMap from '../components/seat-map/SeatMap'
import { SeatStateLegend, SeatTypeCards } from '../components/seat-map/SeatLegend'
import { SEAT_TYPE_COLOR, SEAT_TYPE_LABEL } from '../components/seat-map/seatVisual'
import { usePageTitle } from '../lib/pageTitle'
import type { SeatPageState } from '../lib/seatPageState'
import { holdLive } from '../lib/holdStatus'
import { newerSnapshot, useRealtimeSeats, type LiveSeatsStatus } from '../lib/realtimeSeats'

const pendingKey = (showtimeId: Id) => `medicine.pendingSeats.${showtimeId}`
// The customer's live hold for this showtime, so coming back from checkout (browser
// Back) shows the seats as theirs with the timer instead of "held by someone".
const holdKey = (showtimeId: Id) => `medicine.hold.${showtimeId}`

// retry: the saved hold could not be checked; offer to check it again.
type Notice = { tone: 'error' | 'info'; text: string; retry?: boolean } | null

function noticeFromState(state: unknown): Notice {
  const n = (state as Partial<SeatPageState> | null)?.seatNotice
  if (!n) return null
  const seats = n.seats.length ? `Ghế ${n.seats.join(', ')}` : 'Các ghế bạn giữ'
  return n.kind === 'released'
    ? { tone: 'info', text: `Đã trả ghế, chưa tạo đơn đặt vé. ${seats} đã được trả lại, mời bạn chọn lại.` }
    : { tone: 'error', text: `Hết thời gian giữ ghế, chưa tạo đơn đặt vé. ${seats} đã được trả lại, mời bạn chọn lại.` }
}

// Screen 4: Seat selection (UC02).
export default function SeatSelectionPage() {
  const { showtimeId = '' } = useParams()
  const { session, verifySession } = useSession()
  const capabilities = useCapabilities()
  const maxSeats = Math.max(1, Math.min(20, capabilities.maxSeatsPerHold || 20))
  const holdMinutes = Math.max(1, Math.round((capabilities.holdTtlSeconds || 600) / 60))
  const navigate = useNavigate()
  const location = useLocation()

  const [context, setContext] = useState<ShowtimeContext | null>(null)
  const [seatMap, setSeatMap] = useState<SeatMapData | null>(null)
  // 'notFound' = no such showtime (404); 'failed' = the server did not answer.
  const [loadError, setLoadError] = useState<'notFound' | 'failed' | null>(null)
  const [attempt, setAttempt] = useState(0)
  usePageTitle(
    loadError === 'notFound'
      ? 'Không tìm thấy suất chiếu'
      : loadError
        ? 'Không tải được sơ đồ ghế'
        : context
          ? `Chọn ghế: ${context.movie.title}`
          : null,
  )
  const [selected, setSelected] = useState<Set<Id>>(() => restorePending(showtimeId))
  const [hold, setHold] = useState<Hold | null>(null)
  const [busy, setBusy] = useState(false)
  // Read by the live-seat effect: during a hold request our own seats turn HELD on the stream
  // before the response arrives, and must not be dropped from the selection.
  const busyRef = useRef(false)
  // The showtime was cancelled while the page was open (stream event showtime_closed).
  const [closed, setClosed] = useState(false)
  const selectedRef = useRef(selected)
  const holdRef = useRef(hold)
  const holdRetry = useRef<{ selection: string; key: string } | null>(null)
  const releaseRetry = useRef<{ holdId: Id; key: string } | null>(null)
  const [notice, setNotice] = useState<Notice>(() => noticeFromState(location.state))
  // Seat type picked on the price cards: SeatMap dims the others.
  const [highlight, setHighlight] = useState<SeatType | null>(null)
  // Seats lost to another customer in the last hold attempt (2.2.2.2): SeatMap pulses them once.
  const [taken, setTaken] = useState<{ ids: ReadonlySet<Id>; key: number } | null>(null)

  useEffect(() => {
    selectedRef.current = selected
  }, [selected])

  useEffect(() => {
    holdRef.current = hold
  }, [hold])

  const fetchMap = useCallback(() => getSeatMapApi(showtimeId), [showtimeId])
  // A slower REST answer never undoes live events already applied (newerSnapshot).
  const refreshMap = useCallback(
    () => fetchMap().then((map) => setSeatMap((prev) => newerSnapshot(prev, map))),
    [fetchMap],
  )

  // The saved selection only bridges one trip to the login page (UC02 alt 2.2.2.1):
  // once restored into state above, it is dropped, so seats the customer later
  // deselects never come back on a later visit.
  useEffect(() => clearPending(showtimeId), [showtimeId])

  // Show the checkout's message once: drop it from history so a reload does not repeat it.
  const arrivedWithNotice = Boolean((location.state as Partial<SeatPageState> | null)?.seatNotice)
  // Checkout already returned (or lost) those seats: never restore that hold here.
  const returnedFromCheckout = useRef(arrivedWithNotice)
  useEffect(() => {
    if (arrivedWithNotice) navigate(location.pathname, { replace: true, state: null })
  }, [arrivedWithNotice, navigate, location.pathname])

  useEffect(() => {
    const controller = new AbortController()
    if (returnedFromCheckout.current) clearStoredHold(showtimeId)
    const storedHoldId = holdRef.current || returnedFromCheckout.current ? null : readStoredHold(showtimeId)
    Promise.all([
      getShowtimeContext(showtimeId, controller.signal),
      getSeatMapApi(showtimeId, controller.signal),
      // Only an answer from the server decides that the saved hold is gone; a lost connection
      // or a server error keeps the saved ID so the customer can check again.
      storedHoldId
        ? getHold(storedHoldId, controller.signal).then(
            (hold): HoldCheck => ({ kind: 'found', hold }),
            (e: unknown): HoldCheck =>
              e instanceof ApiHttpError && !e.network && (e.status === 404 || e.status === 403)
                ? { kind: 'gone' }
                : e instanceof ApiHttpError && e.status === 401
                  ? { kind: 'signedOut' }
                  : { kind: 'unknown' },
          )
        : Promise.resolve<HoldCheck>({ kind: 'gone' }),
    ])
      .then(([ctx, map, check]) => {
        if (controller.signal.aborted) return
        setContext(ctx)
        setSeatMap(map)
        if (storedHoldId) {
          const label = (ids: Id[]) => ids.map((id) => map.seats.find((x) => x.seatId === id)?.label ?? id).join(', ')
          if (check.kind === 'signedOut') {
            // Keep the ID: after signing in again the hold is read once more.
            void verifySession(true)
            return
          }
          if (check.kind === 'unknown') {
            setNotice({
              tone: 'error',
              text: 'Chưa kiểm tra được ghế bạn đang giữ do lỗi kết nối. Ghế của bạn có thể đang hiện là "Người khác đang giữ"; bấm "Kiểm tra lại" trước khi chọn ghế khác.',
              retry: true,
            })
            return
          }
          const stored = check.kind === 'found' ? check.hold : null
          // remainingSeconds is truncated (0 in the last second): compare the exact server timestamps.
          if (stored && stored.status === 'ACTIVE' && !stored.bookingId && stored.showtimeId === showtimeId && holdLive(stored)) {
            setHold(stored)
            setSelected(new Set(stored.seatIds))
            setNotice({ tone: 'info', text: `Ghế ${label(stored.seatIds)} vẫn đang được giữ cho bạn.` })
            return
          }
          clearStoredHold(showtimeId)
          if (stored?.bookingId) {
            setNotice({ tone: 'info', text: `Ghế ${label(stored.seatIds)} đã nằm trong đơn đặt vé của bạn. Xem lại trong "Vé của tôi".` })
          }
        }
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return
        setLoadError(error instanceof ApiHttpError && error.status === 404 ? 'notFound' : 'failed')
      })
    return () => {
      controller.abort()
    }
  }, [showtimeId, attempt, verifySession])

  function retryLoad() {
    setNotice(null)
    setLoadError(null)
    setAttempt((n) => n + 1)
  }

  // Hold expired (UC02 alt 2.2.2.5): clear selection, refresh the map.
  const onHoldExpired = useCallback(() => {
    clearStoredHold(showtimeId)
    setHold(null)
    setSelected(new Set())
    setNotice({ tone: 'error', text: 'Hết thời gian giữ ghế. Các ghế đã được trả lại, mời bạn chọn lại.' })
    void refreshMap().catch(() => setLoadError('failed'))
  }, [refreshMap, showtimeId])
  const remaining = useCountdown(hold?.expiresAt ?? null, hold?.serverTime ?? null, onHoldExpired)

  // Showtime cancelled while open (UC02, STATE_AND_EVENTS showtime_closed): stop selection.
  // The backend's cancellation job returns any held seats; the customer picks another showtime.
  const onShowtimeClosed = useCallback(() => {
    clearStoredHold(showtimeId)
    setHold(null)
    setSelected(new Set())
    setClosed(true)
    setNotice({
      tone: 'error',
      // The ended panel next to it already offers "Xem suất khác".
      text: 'Suất chiếu này không còn nhận đặt vé.',
    })
  }, [showtimeId])
  const live = useRealtimeSeats({
    showtimeId,
    seatMap,
    setSeatMap,
    reload: fetchMap,
    onClosed: onShowtimeClosed,
    enabled: !closed,
  })

  // Seats picked (not yet held) that someone else takes, on load or live: drop them from the
  // selection, pulse them once and say which (UC02 §2.3). Our own hold is never pruned.
  useEffect(() => {
    if (!seatMap || hold || busyRef.current) return
    const current = selectedRef.current
    if (current.size === 0) return
    const byId = new Map(seatMap.seats.map((s) => [s.seatId, s]))
    const lost = [...current].filter((id) => byId.get(id)?.state !== 'AVAILABLE')
    if (lost.length === 0) return
    setSelected(new Set([...current].filter((id) => !lost.includes(id))))
    setTaken({ ids: new Set(lost), key: Date.now() })
    setNotice({
      tone: 'info',
      text: `Ghế ${lost.map((id) => byId.get(id)?.label ?? id).join(', ')} không còn trống nên đã được bỏ chọn.`,
    })
  }, [seatMap, hold])

  const seatById = useMemo(() => new Map((seatMap?.seats ?? []).map((s) => [s.seatId, s])), [seatMap])
  const chosen = [...selected].map((id) => seatById.get(id)).filter((s): s is SeatView => !!s)
  const subtotal = chosen.reduce((sum, s) => sum + (s.price ?? 0), 0)
  const prices = useMemo(() => {
    const out: Partial<Record<SeatType, number>> = {}
    seatMap?.seats.forEach((s) => {
      if (s.price !== null) out[s.type] = s.price
    })
    return out
  }, [seatMap])
  const soldOut = !hold && !!seatMap && seatMap.seats.every((s) => s.state !== 'AVAILABLE')
  // Nothing left to pick here: sold out, or cancelled while the page was open.
  const ended = closed || soldOut
  const mine = useMemo(() => new Set(hold?.seatIds ?? []), [hold])

  function toggle(seat: SeatView) {
    setNotice(null)
    setTaken(null)
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(seat.seatId)) next.delete(seat.seatId)
      else if (next.size < maxSeats) next.add(seat.seatId)
      else setNotice({ tone: 'info', text: `Bạn chỉ chọn được tối đa ${maxSeats} ghế cho một lần đặt.` })
      return next
    })
  }

  async function onHold() {
    if (busy || closed || !selected.size) return
    if (!session) {
      // UC02 alt 2.2.2.1: keep the choice, ask to log in, come back here.
      savePending(showtimeId, selected)
      navigate(`/login?redirect=${encodeURIComponent(location.pathname)}`)
      return
    }
    setBusy(true)
    busyRef.current = true
    setNotice(null)
    const seatIds = [...selected].sort()
    const selection = JSON.stringify([showtimeId, seatIds])
    if (holdRetry.current?.selection !== selection) {
      holdRetry.current = { selection, key: generateIdempotencyKey('hold') }
    }
    try {
      const created = await createHold(showtimeId, seatIds, holdRetry.current.key)
      holdRetry.current = null
      setHold(created)
      saveStoredHold(showtimeId, created.id)
      clearPending(showtimeId)
      await refreshMap().catch(() => undefined)
    } catch (error) {
      if (error instanceof ApiHttpError) {
        const { status, body } = error
        if (status >= 400 && status < 500 && status !== 408 && status !== 429) {
          holdRetry.current = null
        }
        if (status === 401 || body.code === 'UNAUTHENTICATED' || body.code === 'AUTH_REQUIRED') {
          void verifySession(true)
          savePending(showtimeId, selected)
          navigate(`/login?redirect=${encodeURIComponent(location.pathname)}`)
          return
        }
        if (status === 403 || body.code === 'FORBIDDEN') {
          setNotice({ tone: 'error', text: 'Chỉ tài khoản khách hàng mới có thể giữ ghế và đặt vé.' })
          return
        }
        if (body.code === 'SEAT_CONFLICT') {
          const conflicting = body.context?.conflictingSeatIds ?? []
          const labels = conflicting.map((id) => seatById.get(id)?.label ?? id)
          // Refresh first, then change selection, notice and pulse in one render:
          // the taken seats turn HELD exactly when they pulse, the notice follows.
          const refreshed = await refreshMap().then(() => true, () => false)
          setSelected(new Set())
          setTaken({ ids: new Set(conflicting), key: Date.now() })
          setNotice({
            tone: 'error',
            text: `${labels.length ? `Ghế ${labels.join(', ')} vừa có người đặt trước.` : 'Có ghế không còn trống.'} ${refreshed ? 'Sơ đồ đã cập nhật, mời chọn lại.' : 'Hãy tải lại sơ đồ rồi chọn ghế.'}`,
          })
          return
        }
        if (body.code === 'SHOWTIME_NOT_FOUND') {
          setSelected(new Set())
          setNotice({ tone: 'error', text: 'Suất chiếu này không còn trong lịch chiếu. Mời bạn chọn suất khác ("Đổi suất").' })
          return
        }
        if (body.code === 'SHOWTIME_CLOSED') {
          await refreshMap().catch(() => undefined)
          setSelected(new Set())
          setNotice({
            tone: 'error',
            text: 'Suất chiếu này đã bắt đầu hoặc đã đóng nên không còn nhận đặt vé. Mời bạn chọn suất khác ("Đổi suất").',
          })
          return
        }
        if (body.code === 'PRICING_UNAVAILABLE') {
          setNotice({
            tone: 'error',
            text: 'Suất chiếu này chưa có giá vé nên chưa giữ ghế được. Chọn suất khác hoặc quay lại sau.',
          })
          return
        }
        if (body.code === 'LIMIT_EXCEEDED') {
          setNotice({
            tone: 'error',
            text: `Bạn chỉ được giữ tối đa ${maxSeats} ghế cho mỗi lần đặt.`,
          })
          return
        }
        if (body.code === 'VALIDATION_ERROR' || status === 422) {
          await refreshMap().catch(() => undefined)
          setSelected(new Set())
          setNotice({
            tone: 'error',
            text: 'Danh sách ghế đã chọn không còn hợp lệ. Sơ đồ đã được cập nhật, mời bạn chọn lại.',
          })
          return
        }
      }
      setNotice({ tone: 'error', text: 'Không giữ được ghế. Kiểm tra kết nối rồi bấm "Giữ ghế" lần nữa.' })
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  async function onRelease() {
    if (!hold || busy) return
    setBusy(true)
    if (releaseRetry.current?.holdId !== hold.id) {
      releaseRetry.current = { holdId: hold.id, key: generateIdempotencyKey('release') }
    }
    try {
      await releaseHold(hold.id, releaseRetry.current.key)
      releaseRetry.current = null
      clearStoredHold(showtimeId)
      setHold(null)
      setSelected(new Set())
      setNotice({
        tone: 'info',
        text: `Đã trả ghế ${hold.seatIds.map((id) => seatById.get(id)?.label ?? id).join(', ')}, chưa tạo đơn đặt vé. Bạn có thể chọn lại.`,
      })
      await refreshMap().catch(() => setLoadError('failed'))
    } catch (error) {
      if (error instanceof ApiHttpError) {
        const { status, body } = error
        if (status >= 400 && status < 500 && status !== 408 && status !== 429) {
          releaseRetry.current = null
        }
        if (status === 401 || body.code === 'UNAUTHENTICATED' || body.code === 'AUTH_REQUIRED') {
          void verifySession(true)
          navigate(`/login?redirect=${encodeURIComponent(location.pathname)}`)
          return
        }
        if (body.code === 'HOLD_EXPIRED') {
          onHoldExpired()
          return
        }
        // releaseHold codes (backend reservations/hold.rs release): HOLD_CONSUMED, HOLD_HAS_BOOKING, HOLD_EXPIRED.
        if (body.code === 'HOLD_HAS_BOOKING' || body.code === 'HOLD_CONSUMED') {
          clearStoredHold(showtimeId)
          const current = await getHold(hold.id).catch(() => null)
          if (current?.bookingId) {
            navigate(`/bookings/${current.bookingId}`, { replace: true })
            return
          }
          setHold(null)
          setSelected(new Set())
          await refreshMap().catch(() => undefined)
          setNotice({ tone: 'info', text: 'Lượt giữ ghế này đã được xử lý. Sơ đồ đã được cập nhật.' })
          return
        }
      }
      setNotice({ tone: 'error', text: 'Chưa bỏ giữ được ghế. Kiểm tra kết nối rồi bấm "Bỏ giữ ghế" lần nữa.' })
    } finally {
      setBusy(false)
    }
  }

  if (loadError) return <LoadError kind={loadError} onRetry={retryLoad} />
  if (!context || !seatMap)
    return (
      <PageShell>
        <SeatPageSkeleton />
      </PageShell>
    )

  const { movie, showtime } = context
  const backdrop = movie.backdropUrl

  return (
    <div className="relative isolate">
      {/* House lights: the movie's still, blurred, colours the top of the page (brief §2, D36) */}
      <AmbientGlow src={backdrop} />

      <PageShell>
        <BookingSteps current={2} />

        <header className="mt-6 flex gap-4 sm:gap-5">
          <MoviePoster title={movie.title} src={movie.posterUrl} eager className="w-16 shrink-0 self-start sm:w-20" />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
              <h1 className="display-wide text-step-2 font-bold sm:text-step-3">{movie.title}</h1>
              <AgeBadge rating={movie.ageRating} />
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-2 sm:gap-3">
              <dl className="contents">
                <Fact icon="room" label="Phòng chiếu" value={[showtime.roomName?.trim(), showtime.format].filter(Boolean).join(', ')} />
                <Fact icon="calendar" label="Ngày chiếu" value={formatDate(showtime.startsAt)} />
                <Fact icon="clock" label="Giờ chiếu" value={`${formatTime(showtime.startsAt)} đến ${formatTime(showtime.endsAt)}`} />
              </dl>
              <Link to={`/movies/${movie.id}`} className="inline-flex min-h-11 items-center px-1 text-screen underline decoration-seat-line underline-offset-4 hover:decoration-lamp">
                Đổi suất
              </Link>
            </div>
          </div>
        </header>

        {/* Below 1024 px the notice sits above the map (the panel becomes a bottom bar). */}
        {notice && (
          <p
            key={notice.text}
            role={notice.tone === 'error' ? 'alert' : 'status'}
            className={`mt-6 animate-notice-in rounded-control border px-4 py-3 text-caption lg:hidden ${notice.tone === 'error' ? 'border-velvet text-velvet' : 'border-seat-line text-screen'}`}
          >
            {notice.text}
            {notice.retry && <NoticeRetry onRetry={retryLoad} />}
          </p>
        )}

        <div className="mt-6 grid gap-8 pb-28 lg:grid-cols-12 lg:pb-0">
          <section aria-label="Sơ đồ ghế" className="min-w-0 lg:col-span-8">
            <SeatTypeCards prices={prices} active={highlight} onToggle={(type) => setHighlight((now) => (now === type ? null : type))} />
            {/* A solid panel: the season's snow falls behind it, never over the seats (D37). */}
            <div className="mt-3 rounded-panel bg-wall p-3 inset-shadow-edge sm:p-5">
              <SeatMap seatMap={seatMap} selectedIds={selected} mineIds={mine} locked={!!hold || ended} onToggle={toggle} taken={taken} highlight={highlight} />
              <div className="mt-4">
                <SeatStateLegend />
              </div>
            </div>
            <LiveStatus status={live} />
          </section>

          {/* Bottom bar, < 1024 px (brief §7): count, total, countdown, main action */}
          <div className="fixed inset-x-0 bottom-0 z-30 border-t border-aisle bg-wall/95 shadow-float-up px-4 py-3 backdrop-blur lg:hidden">
            <div className="mx-auto flex max-w-content items-center gap-4">
              {ended ? (
                <>
                  <p className="min-w-0 flex-1 font-semibold">{closed ? 'Suất chiếu đã đóng' : 'Suất chiếu đã hết vé'}</p>
                  <Link to={`/movies/${movie.id}`} className="transition-transform duration-150 ease-(--ease-enter) active:scale-[.985] shrink-0 rounded-control bg-lamp px-4 py-3 font-semibold text-house">
                    Xem suất khác
                  </Link>
                </>
              ) : (
                <>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-caption text-dust">
                      {chosen.length === 0 ? 'Chưa chọn ghế' : `${chosen.length} ghế: ${chosen.map((s) => s.label).join(', ')}`}
                    </p>
                    {/* The timer wraps under the total as one piece when the bar is narrow. */}
                    <p className="flex flex-wrap items-baseline gap-x-3">
                      <span className="tabular text-step-1 font-semibold">
                        {/* Keyed on the amount: each change settles in once (brief §8, total updating). */}
                        <span key={subtotal} className="inline-block animate-value-settle">
                          {formatVnd(subtotal)}
                        </span>
                      </span>
                      {hold && (
                        <span
                          role="timer"
                          className={`inline-flex flex-wrap items-baseline gap-x-1 tabular text-caption transition-colors duration-200 ${remaining <= 60 ? 'text-velvet' : 'text-lamp'}`}
                        >
                          {remaining <= 60 ? <HoldUrgency /> : 'Giữ ghế'}
                          <span>{formatCountdown(remaining)}</span>
                        </span>
                      )}
                    </p>
                  </div>
                  {hold ? (
                    <div className="flex shrink-0 gap-2">
                      <button id="seats-release-compact" type="button" onClick={onRelease} disabled={busy} aria-label="Bỏ giữ ghế" className="transition-transform duration-150 ease-(--ease-enter) active:scale-[.985] rounded-control border border-seat-line px-3 py-3 text-screen disabled:opacity-60">
                        Bỏ giữ
                      </button>
                      <button id="seats-continue-compact" type="button" onClick={() => navigate(`/checkout?holdId=${encodeURIComponent(hold.id)}&showtimeId=${encodeURIComponent(showtimeId)}`)} className="transition-transform duration-150 ease-(--ease-enter) active:scale-[.985] rounded-control bg-lamp px-4 py-3 font-semibold text-house">
                        Tiếp tục
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      id="seats-hold-compact"
                      onClick={onHold}
                      disabled={chosen.length === 0 || busy}
                      aria-busy={busy || undefined}
                      className="transition-transform duration-150 ease-(--ease-enter) active:scale-[.985] shrink-0 rounded-control bg-lamp px-4 py-3 font-semibold text-house disabled:cursor-not-allowed disabled:bg-aisle disabled:text-dust"
                    >
                      {busy ? 'Đang giữ…' : session ? 'Giữ ghế' : 'Đăng nhập để giữ'}
                    </button>
                  )}
                </>
              )}
            </div>
          </div>

          <aside className="hidden lg:col-span-4 lg:block">
            <div className="rounded-panel border border-aisle bg-wall p-6 lg:sticky lg:top-6">
              {ended ? (
                <>
                  <h2 className="text-step-1 font-semibold">{closed ? 'Suất chiếu đã đóng' : 'Suất chiếu đã hết vé'}</h2>
                  <p className="mt-2 text-dust">Mời bạn chọn suất khác của phim này.</p>
                  <Link to={`/movies/${movie.id}`} className="transition-transform duration-150 ease-(--ease-enter) active:scale-[.985] mt-5 inline-flex rounded-control bg-lamp px-5 py-3 font-semibold text-house">
                    Xem suất khác
                  </Link>
                </>
              ) : (
                <>
                  <h2 className="text-step-1 font-semibold">Ghế đã chọn</h2>
                  {chosen.length === 0 ? (
                    <div className="mt-3 flex items-center gap-4">
                      <EmptyIllustration kind="seats" className="h-18 w-22" />
                      <p className="text-pretty text-dust">Chọn ghế trên sơ đồ. Mỗi lần đặt tối đa {maxSeats} ghế.</p>
                    </div>
                  ) : (
                    <ul className="mt-3 divide-y divide-aisle">
                      {chosen.map((seat) => (
                        <li key={seat.seatId} className="flex min-h-11 items-center gap-3 py-0.5">
                          <span aria-hidden="true" className="h-6 w-2 shrink-0 rounded-sm border border-seat-line" style={{ background: SEAT_TYPE_COLOR[seat.type] }} />
                          <span className="min-w-0 flex-1">
                            <span className="tabular font-semibold">{seat.label}</span>{' '}
                            <span className="text-dust">{SEAT_TYPE_LABEL[seat.type]}</span>
                          </span>
                          <span className="tabular">{formatVnd(seat.price ?? 0)}</span>
                          {!hold && (
                            <button
                              type="button"
                              aria-label={`Bỏ ghế ${seat.label}`}
                              disabled={busy}
                              onClick={() => toggle(seat)}
                              className="-mr-2 grid size-10 shrink-0 place-items-center rounded-control text-dust hover:text-screen"
                            >
                              <Icon name="close" />
                            </button>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}

                  <div className="mt-4 flex items-baseline justify-between border-t border-seat-line pt-4">
                    <span className="text-dust">Tạm tính</span>
                    {/* The live region stays mounted; only the inner amount is keyed. */}
                    <span className="tabular text-step-2 font-semibold" aria-live="polite">
                      <span key={subtotal} className="inline-block animate-value-settle">
                        {formatVnd(subtotal)}
                      </span>
                    </span>
                  </div>

                  {hold ? (
                    // Timer and actions replace the hold button together, once per hold.
                    <div className="animate-panel-in">
                      <p
                        className={`mt-5 flex flex-wrap items-baseline justify-between gap-x-3 rounded-control px-4 py-3 transition-colors duration-200 ${remaining <= 60 ? 'motion-safe:animate-timer-beat bg-velvet/5 text-velvet' : 'bg-lamp/10 text-lamp'}`}
                      >
                        <span aria-live={remaining <= 60 ? 'polite' : 'off'}>
                          {remaining <= 60 ? <HoldUrgency /> : 'Đang giữ ghế cho bạn'}
                        </span>
                        <span role="timer" className="tabular text-step-1 font-semibold">{formatCountdown(remaining)}</span>
                      </p>
                      <button
                        type="button"
                        id="seats-continue"
                        onClick={() => navigate(`/checkout?holdId=${encodeURIComponent(hold.id)}&showtimeId=${encodeURIComponent(showtimeId)}`)}
                        className="transition-transform duration-150 ease-(--ease-enter) active:scale-[.985] mt-4 w-full rounded-control bg-lamp px-5 py-3 font-semibold text-house"
                      >
                        Tiếp tục
                      </button>
                      <button
                        type="button"
                        id="seats-release"
                        onClick={onRelease}
                        disabled={busy}
                        className="transition-transform duration-150 ease-(--ease-enter) active:scale-[.985] mt-2 w-full rounded-control border border-seat-line px-5 py-3 text-screen disabled:opacity-60"
                      >
                        Bỏ giữ ghế
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      id="seats-hold"
                      onClick={onHold}
                      disabled={chosen.length === 0 || busy}
                      aria-busy={busy || undefined}
                      className="transition-transform duration-150 ease-(--ease-enter) active:scale-[.985] mt-5 w-full rounded-control bg-lamp px-5 py-3 font-semibold text-house disabled:cursor-not-allowed disabled:bg-aisle disabled:text-dust"
                    >
                      {busy ? 'Đang giữ ghế…' : session ? 'Giữ ghế' : 'Đăng nhập để giữ ghế'}
                    </button>
                  )}
                  <p className="mt-3 text-pretty text-caption text-dust">Ghế được giữ {holdMinutes} phút. Giá cuối cùng được xác nhận ở bước sau.</p>
                </>
              )}

              {notice && (
                <p
                  key={notice.text}
                  role={notice.tone === 'error' ? 'alert' : 'status'}
                  className={`mt-4 animate-notice-in rounded-control border px-4 py-3 text-caption ${notice.tone === 'error' ? 'border-velvet text-velvet' : 'border-seat-line text-screen'}`}
                >
                  {notice.text}
                  {notice.retry && <NoticeRetry onRetry={retryLoad} />}
                </p>
              )}
            </div>
          </aside>
        </div>
      </PageShell>
    </div>
  )
}

/**
 * How fresh the map is (UC02 §2.3). Shown in words with a mark, never colour alone. Only the
 * lost-stream message is announced; "live" is quiet so it does not interrupt seat picking.
 */
function LiveStatus({ status }: { status: LiveSeatsStatus }) {
  return (
    <div className="mt-6 text-caption text-dust">
      {status === 'live' && (
        <p className="flex items-center gap-2">
          <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-dust" />
          Sơ đồ ghế đang cập nhật trực tiếp.
        </p>
      )}
      {/* Stays mounted so the lost-stream message is announced when it appears. */}
      <p role="status" className="text-pretty">
        {status === 'polling'
          ? 'Mất kết nối cập nhật trực tiếp. Sơ đồ tự tải lại định kỳ; ghế vẫn được kiểm tra lại khi bạn bấm "Giữ ghế".'
            : status === 'rest'
              ? 'Sơ đồ ghế tự tải lại định kỳ; ghế vẫn được kiểm tra lại khi bạn bấm "Giữ ghế".'
              : ''}
      </p>
    </div>
  )
}

type HoldCheck = { kind: 'found'; hold: Hold } | { kind: 'gone' } | { kind: 'signedOut' } | { kind: 'unknown' }

function NoticeRetry({ onRetry }: { onRetry: () => void }) {
  return (
    <button type="button" onClick={onRetry} className="mt-2 block min-h-6 font-semibold text-screen underline decoration-seat-line underline-offset-4 hover:decoration-lamp">
      Kiểm tra lại
    </button>
  )
}

/** The showtime or its seat map could not be loaded (brief §6): say which, offer the way on. */
function LoadError({ kind, onRetry }: { kind: 'notFound' | 'failed'; onRetry: () => void }) {
  const notFound = kind === 'notFound'
  return (
    <PageShell>
      <div role="alert" className="max-w-prose rounded-panel border border-aisle bg-wall p-6">
        <h1 className="text-step-2 font-semibold">{notFound ? 'Không tìm thấy suất chiếu' : 'Không tải được sơ đồ ghế'}</h1>
        <p className="mt-2 text-pretty text-dust">
          {notFound
            ? 'Suất chiếu này không có trong lịch của rạp. Mời bạn chọn suất khác từ trang phim.'
            : 'Máy chủ của rạp chưa phản hồi nên chưa biết ghế nào còn trống. Kiểm tra kết nối mạng rồi thử lại.'}
        </p>
        <div className="mt-5 flex flex-wrap items-center gap-5">
          {!notFound && (
            <button type="button" onClick={onRetry} className="rounded-control bg-lamp px-5 py-3 font-semibold text-house transition-transform duration-150 ease-(--ease-enter) active:scale-[.985]">
              Thử lại
            </button>
          )}
          <Link
            to="/movies"
            className={
              notFound
                ? 'rounded-control bg-lamp px-5 py-3 font-semibold text-house'
                : 'text-screen underline decoration-seat-line underline-offset-4 hover:decoration-lamp'
            }
          >
            Về danh sách phim
          </Link>
        </div>
      </div>
    </PageShell>
  )
}

/** Loading: the page's real shape (steps, title, seat rows, summary panel), no spinner (brief §6). */
function SeatPageSkeleton() {
  return (
    <div role="status" aria-label="Đang tải sơ đồ ghế">
      <span className="sr-only">Đang tải sơ đồ ghế</span>
      <div aria-hidden="true" className="h-4 w-72 max-w-full rounded-sm bg-wall" />
      <div aria-hidden="true" className="mt-6 h-11 w-96 max-w-full rounded-sm bg-wall" />
      <div aria-hidden="true" className="mt-3 h-5 w-64 max-w-full rounded-sm bg-wall" />
      <div aria-hidden="true" className="mt-8 grid gap-8 lg:grid-cols-12">
        <div className="lg:col-span-8">
          <div className="mx-auto h-1 w-full max-w-[44rem] rounded-full bg-wall" />
          <div className="mx-auto mt-12 grid max-w-[30rem] grid-cols-8 gap-1.5 sm:grid-cols-12">
            {Array.from({ length: 96 }, (_, i) => (
              <div key={i} className={`aspect-square rounded-seat bg-wall ${i >= 64 ? 'hidden sm:block' : ''}`} />
            ))}
          </div>
        </div>
        <div className="hidden h-80 rounded-panel bg-wall lg:col-span-4 lg:block" />
      </div>
    </div>
  )
}

function PageShell({ children }: { children: ReactNode }) {
  return <div className="mx-auto max-w-content px-4 py-8 sm:px-6">{children}</div>
}

function restorePending(showtimeId: Id): Set<Id> {
  try {
    const raw = sessionStorage.getItem(pendingKey(showtimeId))
    return new Set(raw ? (JSON.parse(raw) as Id[]) : [])
  } catch {
    return new Set()
  }
}

function savePending(showtimeId: Id, ids: Set<Id>) {
  try {
    sessionStorage.setItem(pendingKey(showtimeId), JSON.stringify([...ids]))
  } catch {
    /* ignore */
  }
}

function clearPending(showtimeId: Id) {
  try {
    sessionStorage.removeItem(pendingKey(showtimeId))
  } catch {
    /* ignore */
  }
}

function readStoredHold(showtimeId: Id): Id | null {
  try {
    return sessionStorage.getItem(holdKey(showtimeId))
  } catch {
    return null
  }
}

function saveStoredHold(showtimeId: Id, holdId: Id) {
  try {
    sessionStorage.setItem(holdKey(showtimeId), holdId)
  } catch {
    /* ignore */
  }
}

function clearStoredHold(showtimeId: Id) {
  try {
    sessionStorage.removeItem(holdKey(showtimeId))
  } catch {
    /* ignore */
  }
}

/** One fact of the showtime: icon, label, value. On phones a plain line; the label stays for screen readers. */
function Fact({ icon, label, value }: { icon: IconName; label: string; value: string }) {
  return (
    <div className="grid w-full grid-cols-[auto_1fr] items-center gap-x-2.5 rounded-control sm:w-auto sm:border sm:border-aisle sm:bg-wall sm:px-3 sm:py-1.5">
      <Icon name={icon} className="size-5 text-sky sm:row-span-2" />
      <dt className="text-caption leading-tight text-dust max-sm:sr-only">{label}</dt>
      <dd className="tabular wrap-anywhere font-semibold leading-snug">{value}</dd>
    </div>
  )
}
