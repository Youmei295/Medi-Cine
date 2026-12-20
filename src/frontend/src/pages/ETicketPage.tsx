import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { Link, Navigate, useLocation, useParams } from 'react-router'
import { ApiHttpError } from '../api/client'
import { getMovieApi } from '../api/discovery'
import { getBooking } from '../api/reservations'
import { getTicketApi, listBookingTicketsApi } from '../api/tickets'
import { SEAT_TYPE_LABEL } from '../components/seat-map/seatVisual'
import { ETicketCard } from '../components/tickets/ETicketCard'
import {
  AmbientGlow,
  Button,
  EmptyState,
  ErrorState,
  LinkButton,
  LoadingSkeleton,
  Panel,
  StatusBadge,
} from '../components/ui'
import { apiErrorSentence, getApiErrorMessage } from '../lib/apiErrorMessages'
import { bookingCode, formatDate, formatTime, formatVnd } from '../lib/format'
import { usePageTitle } from '../lib/pageTitle'
import { defaultRouteForRole } from '../lib/roles'
import { useSession } from '../lib/session'
import type { Booking, Movie, Role, Ticket, TicketPending } from '../types/api'

type BookingTicketsState =
  | { kind: 'ready'; tickets: Ticket[] }
  | { kind: 'pending'; pending: TicketPending; retryAfterSeconds: number; receivedAt: number }
  | { kind: 'unpaid'; booking: Booking | null }
  | { kind: 'not_found' }
  | { kind: 'unauthenticated' }
  | { kind: 'forbidden' }
  | { kind: 'error'; message: string }

type SingleTicketState =
  | { kind: 'ready'; ticket: Ticket }
  | { kind: 'unpaid' }
  | { kind: 'not_found' }
  | { kind: 'unauthenticated' }
  | { kind: 'forbidden' }
  | { kind: 'error'; message: string }

function formatDurationDelta(absMs: number): string {
  const totalMinutes = Math.floor(absMs / 60000)
  const days = Math.floor(totalMinutes / (60 * 24))
  const hours = Math.floor((totalMinutes % (60 * 24)) / 60)
  const minutes = totalMinutes % 60
  if (days > 0) {
    return hours > 0 ? `${days} ngày ${hours} giờ` : `${days} ngày`
  }
  if (hours > 0) {
    return minutes > 0 ? `${hours} giờ ${minutes} phút` : `${hours} giờ`
  }
  return minutes > 0 ? `${minutes} phút` : 'dưới 1 phút'
}

function useLiveNow(): number {
  const [nowMs, setNowMs] = useState(() => Date.now())
  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 30000)
    return () => window.clearInterval(id)
  }, [])
  return nowMs
}

function useMovieDetail(movieId: string | null): Movie | null {
  const [record, setRecord] = useState<{ id: string; movie: Movie } | null>(null)

  useEffect(() => {
    if (!movieId) return
    const controller = new AbortController()
    let active = true

    getMovieApi(movieId, controller.signal)
      .then((movie) => {
        if (!active) return
        setRecord({ id: movieId, movie })
      })
      .catch(() => {
        // Optional enrichment only; ticket card degrades cleanly without movie details.
      })

    return () => {
      active = false
      controller.abort()
    }
  }, [movieId])

  return record?.id === movieId ? record.movie : null
}

type HeroLede =
  | { kind: 'upcoming'; duration: string }
  | { kind: 'checkin_open' }
  | { kind: 'elapsed'; duration: string }
  | { kind: 'plain'; text: string }

function resolveHeroCopy(
  tickets: Ticket[],
  nowMs: number,
): { heading: string; lede: HeroLede } {
  if (tickets.length === 0) {
    return {
      heading: 'Vé điện tử',
      lede: { kind: 'plain', text: 'Danh sách vé điện tử thuộc đơn đặt vé của bạn.' },
    }
  }
  const hasUnused = tickets.some((t) => t.status === 'UNUSED')
  const allCancelled = tickets.every((t) => t.status === 'CANCELLED')
  const allUsed = tickets.every((t) => t.status === 'USED')

  if (allCancelled) {
    return {
      heading: 'Vé đã bị huỷ',
      lede: {
        kind: 'plain',
        text: 'Các vé thuộc đơn này đã bị huỷ và chỉ còn lưu lại để tra cứu hoặc tải bản PDF.',
      },
    }
  }
  if (allUsed) {
    return {
      heading: 'Vé đã được soát vào rạp',
      lede: {
        kind: 'plain',
        text: 'Vé đã được sử dụng tại cửa rạp. Bạn vẫn có thể xem thông tin và tải tệp PDF lưu trữ.',
      },
    }
  }
  if (hasUnused) {
    const startMs = Date.parse(tickets[0].startsAt)
    if (!Number.isNaN(startMs)) {
      const diffMs = startMs - nowMs
      if (diffMs > 0) {
        return {
          heading: 'Vé của bạn đã sẵn sàng',
          lede: { kind: 'upcoming', duration: formatDurationDelta(diffMs) },
        }
      }
      if (diffMs >= -15 * 60 * 1000) {
        return {
          heading: 'Vé của bạn đã sẵn sàng',
          lede: { kind: 'checkin_open' },
        }
      }
      return {
        heading: 'Vé của bạn đã sẵn sàng',
        lede: { kind: 'elapsed', duration: formatDurationDelta(Math.abs(diffMs)) },
      }
    }
  }
  return {
    heading: 'Vé điện tử',
    lede: { kind: 'plain', text: 'Bạn chỉ cần xuất trình mã QR tại cửa soát vé.' },
  }
}

function HeroLedeText({ lede }: { lede: HeroLede }) {
  if (lede.kind === 'upcoming') {
    return (
      <p className="max-w-prose text-dust">
        Suất chiếu còn <strong className="tabular font-semibold text-screen">{lede.duration}</strong>.
        Bạn chỉ cần xuất trình mã QR tại cửa soát vé.
      </p>
    )
  }
  if (lede.kind === 'checkin_open') {
    return (
      <p className="max-w-prose text-dust">
        Suất chiếu <strong className="font-semibold text-screen">đang mở cửa nhận khách</strong>. Bạn
        chỉ cần xuất trình mã QR tại cửa soát vé.
      </p>
    )
  }
  if (lede.kind === 'elapsed') {
    return (
      <p className="max-w-prose text-dust">
        Suất chiếu đã qua{' '}
        <strong className="tabular font-semibold text-screen">{lede.duration}</strong>. Bạn chỉ cần
        xuất trình mã QR tại cửa soát vé hoặc tải bản PDF để tra cứu.
      </p>
    )
  }
  return <p className="max-w-prose text-dust">{lede.text}</p>
}

export default function ETicketPage() {
  const { session, status, verifySession, retrySession, signOut } = useSession()
  const { pathname, search } = useLocation()
  const { bookingId, ticketId } = useParams()
  const [checked, setChecked] = useState(false)

  useEffect(() => {
    let active = true
    void verifySession().finally(() => {
      if (active) setChecked(true)
    })
    return () => {
      active = false
    }
  }, [verifySession])

  if (!checked || status === 'checking') {
    return <CheckingSessionView />
  }

  if (status === 'error') {
    return <SessionVerifyFailedView onRetry={() => void retrySession()} />
  }

  if (status !== 'authenticated' || !session) {
    return <Navigate to={`/login?redirect=${encodeURIComponent(pathname + search)}`} replace />
  }

  if (session.user.role !== 'CUSTOMER') {
    return <CustomerOnlyDeniedView role={session.user.role} onSignOut={() => void signOut()} />
  }

  if (ticketId) {
    return <SingleTicketView key={ticketId} ticketId={ticketId} />
  }

  if (bookingId) {
    return <BookingTicketsView key={bookingId} bookingId={bookingId} />
  }

  return (
    <Shell>
      <NeutralNotFoundPanel
        title="Không tìm thấy vé điện tử"
        description="Đường dẫn vé điện tử không hợp lệ hoặc không tồn tại."
      />
    </Shell>
  )
}

function BookingTicketsView({ bookingId }: { bookingId: string }) {
  const { session, verifySession, signOut } = useSession()
  const { pathname, search } = useLocation()
  const [attempt, setAttempt] = useState(0)
  const [result, setResult] = useState<{ key: string; state: BookingTicketsState } | null>(null)
  const [selectedTicketId, setSelectedTicketId] = useState<string | null>(null)
  const nowMs = useLiveNow()
  const requestKey = `${bookingId}#${attempt}`

  const reload = useCallback(() => {
    setAttempt((n) => n + 1)
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    let active = true

    async function load() {
      try {
        const res = await listBookingTicketsApi(bookingId, controller.signal)
        if (!active) return
        if (res.kind === 'pending') {
          setResult({
            key: requestKey,
            state: {
              kind: 'pending',
              pending: res.pending,
              retryAfterSeconds: res.retryAfterSeconds,
              receivedAt: Date.now(),
            },
          })
          return
        }
        setResult({ key: requestKey, state: { kind: 'ready', tickets: res.page.items } })
      } catch (error: unknown) {
        if (!active || controller.signal.aborted) return
        if (error instanceof ApiHttpError) {
          if (error.status === 401) {
            void verifySession(true)
            setResult({ key: requestKey, state: { kind: 'unauthenticated' } })
            return
          }
          if (error.status === 403) {
            setResult({ key: requestKey, state: { kind: 'forbidden' } })
            return
          }
          if (error.status === 404) {
            setResult({ key: requestKey, state: { kind: 'not_found' } })
            return
          }
          if (error.status === 409 && error.body.code === 'BOOKING_UNPAID') {
            let booking: Booking | null = null
            try {
              booking = await getBooking(bookingId, controller.signal)
            } catch {
              booking = null
            }
            if (!active || controller.signal.aborted) return
            setResult({ key: requestKey, state: { kind: 'unpaid', booking } })
            return
          }
        }
        const copy = getApiErrorMessage(error)
        if (copy) setResult({ key: requestKey, state: { kind: 'error', message: apiErrorSentence(copy) } })
      }
    }

    void load()
    return () => {
      active = false
      controller.abort()
    }
  }, [bookingId, requestKey, verifySession])

  const isLoadingCurrent = result?.key !== requestKey
  const stickyState =
    result?.key === requestKey
      ? result.state
      : result?.state.kind === 'ready' || result?.state.kind === 'pending'
        ? result.state
        : null

  const firstMovieId =
    stickyState?.kind === 'ready' && stickyState.tickets.length > 0
      ? stickyState.tickets[0].movieId
      : null
  const movie = useMovieDetail(firstMovieId)

  const pageTitle =
    stickyState === null
      ? null
      : stickyState.kind === 'ready'
        ? `Vé điện tử (${bookingCode(bookingId)})`
        : stickyState.kind === 'pending'
          ? 'Đang phát hành vé điện tử'
          : stickyState.kind === 'unpaid'
            ? 'Vé điện tử chưa được phát hành'
            : stickyState.kind === 'not_found'
              ? 'Không tìm thấy vé điện tử'
              : stickyState.kind === 'forbidden'
                ? 'Không có quyền xem vé điện tử'
                : 'Không tải được vé điện tử'

  usePageTitle(pageTitle)

  const handleTicketUpdated = useCallback((updated: Ticket) => {
    setResult((prev) => {
      if (!prev || prev.state.kind !== 'ready') return prev
      return {
        ...prev,
        state: {
          kind: 'ready',
          tickets: prev.state.tickets.map((item) => (item.id === updated.id ? updated : item)),
        },
      }
    })
  }, [])

  if (stickyState === null) {
    return (
      <Shell>
        <h1 className="sr-only">Vé điện tử</h1>
        <LoadingSkeleton rows={3} label="Đang tải vé điện tử" />
      </Shell>
    )
  }

  if (stickyState.kind === 'unauthenticated') {
    return <Navigate to={`/login?redirect=${encodeURIComponent(pathname + search)}`} replace />
  }

  if (stickyState.kind === 'forbidden') {
    return (
      <CustomerOnlyDeniedView
        role={session?.user.role ?? 'STAFF'}
        onSignOut={() => void signOut()}
      />
    )
  }

  if (stickyState.kind === 'not_found') {
    return (
      <Shell>
        <NeutralNotFoundPanel
          title="Không tìm thấy vé điện tử"
          description="Đơn đặt vé không tồn tại hoặc không thuộc tài khoản hiện tại."
        />
      </Shell>
    )
  }

  if (stickyState.kind === 'error') {
    return (
      <Shell>
        <ErrorState
          headingLevel={1}
          title="Không tải được vé điện tử"
          description={stickyState.message}
          onRetry={reload}
          secondaryAction={
            <Link
              to={`/bookings/${encodeURIComponent(bookingId)}`}
              className="text-screen underline decoration-seat-line underline-offset-4 hover:decoration-lamp"
            >
              Xem chi tiết đơn
            </Link>
          }
        />
      </Shell>
    )
  }

  if (stickyState.kind === 'unpaid') {
    return <UnpaidBookingView bookingId={bookingId} booking={stickyState.booking} />
  }

  if (stickyState.kind === 'pending') {
    return (
      // One fixed message: each Retry-After poll must not be announced again (M11).
      <Shell statusMessage="Vé điện tử đang được phát hành.">
        <PendingIssuancePanel
          key={stickyState.receivedAt}
          bookingId={bookingId}
          pending={stickyState.pending}
          retryAfterSeconds={stickyState.retryAfterSeconds}
          isPolling={isLoadingCurrent}
          onPoll={reload}
        />
      </Shell>
    )
  }

  const tickets = stickyState.tickets
  const activeSeatFilter =
    selectedTicketId && tickets.some((t) => t.id === selectedTicketId) ? selectedTicketId : null
  const visibleTickets = activeSeatFilter
    ? tickets.filter((t) => t.id === activeSeatFilter)
    : tickets
  const hero = resolveHeroCopy(tickets, nowMs)

  return (
    <Shell statusMessage={tickets.length > 0 ? 'Vé điện tử đã sẵn sàng để xem.' : undefined} backdrop={movie?.backdropUrl}>
      <div className="space-y-7">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 space-y-2">
            <nav aria-label="Đường dẫn" className="flex flex-wrap items-center gap-2 text-caption text-dust">
              <Link
                to={`/bookings/${encodeURIComponent(bookingId)}`}
                className="inline-flex min-h-6 items-center hover:text-screen hover:underline"
              >
                Chi tiết đơn đặt vé
              </Link>
              <span aria-hidden="true">/</span>
              <span className="tabular text-screen">Đơn {bookingCode(bookingId)}</span>
            </nav>

            <h1 className="display-wide pt-2 text-step-3 font-bold text-screen sm:text-step-4">
              {hero.heading}
            </h1>
            <HeroLedeText lede={hero.lede} />
          </div>

          <Button
            variant="secondary"
            size="sm"
            busy={isLoadingCurrent}
            busyLabel="Đang làm mới…"
            onClick={reload}
          >
            Làm mới danh sách
          </Button>
        </div>

        {tickets.length === 0 ? (
          <EmptyState
            illustration="tickets"
            title="Chưa có vé nào được hiển thị"
            description="Đơn đặt vé chưa có vé điện tử nào trong danh sách. Bạn có thể làm mới lại để kiểm tra."
            action={<Button onClick={reload}>Làm mới</Button>}
          />
        ) : (
          <>
            {tickets.length > 1 && (
              <div
                role="group"
                aria-label="Chọn nhanh theo ghế"
                className="flex flex-wrap items-center gap-2"
              >
                <button
                  type="button"
                  aria-pressed={activeSeatFilter === null}
                  id="tickets-show-all"
                  onClick={() => setSelectedTicketId(null)}
                  className={`rounded-control border px-3.5 py-2 text-caption font-semibold transition-colors ${
                    activeSeatFilter === null
                      ? 'border-lamp bg-lamp text-house'
                      : 'border-seat-line bg-wall text-screen hover:border-lamp'
                  }`}
                >
                  Tất cả ({tickets.length})
                </button>
                {tickets.map((ticket) => {
                  const selected = activeSeatFilter === ticket.id
                  return (
                    <button
                      key={ticket.id}
                      type="button"
                      aria-pressed={selected}
                      data-ticket-filter-seat={ticket.seatLabel}
                      onClick={() => setSelectedTicketId(ticket.id)}
                      className={`tabular rounded-control border px-3.5 py-2 text-caption font-semibold transition-colors ${
                        selected
                          ? 'border-lamp bg-lamp text-house'
                          : 'border-seat-line bg-wall text-screen hover:border-lamp'
                      }`}
                    >
                      Ghế {ticket.seatLabel}
                    </button>
                  )
                })}
              </div>
            )}

            <div className="space-y-8">
              {visibleTickets.map((ticket) => {
                const ticketIndex = tickets.findIndex((t) => t.id === ticket.id)
                return (
                  <ETicketCard
                    key={ticket.id}
                    ticket={ticket}
                    movie={movie}
                    index={ticketIndex >= 0 ? ticketIndex : undefined}
                    totalCount={tickets.length}
                    showStandaloneLink={tickets.length > 1}
                    onTicketUpdated={handleTicketUpdated}
                  />
                )
              })}
            </div>

            <BeforeArrivalChecklist />
          </>
        )}
      </div>
    </Shell>
  )
}

function SingleTicketView({ ticketId }: { ticketId: string }) {
  const { session, verifySession, signOut } = useSession()
  const { pathname, search } = useLocation()
  const [attempt, setAttempt] = useState(0)
  const [result, setResult] = useState<{ key: string; state: SingleTicketState } | null>(null)
  const nowMs = useLiveNow()
  const requestKey = `${ticketId}#${attempt}`

  const reload = useCallback(() => {
    setAttempt((n) => n + 1)
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    let active = true

    getTicketApi(ticketId, controller.signal)
      .then((ticket) => {
        if (!active) return
        setResult({ key: requestKey, state: { kind: 'ready', ticket } })
      })
      .catch((error: unknown) => {
        if (!active || controller.signal.aborted) return
        if (error instanceof ApiHttpError) {
          if (error.status === 401) {
            void verifySession(true)
            setResult({ key: requestKey, state: { kind: 'unauthenticated' } })
            return
          }
          if (error.status === 403) {
            setResult({ key: requestKey, state: { kind: 'forbidden' } })
            return
          }
          if (error.status === 404) {
            setResult({ key: requestKey, state: { kind: 'not_found' } })
            return
          }
          if (error.status === 409 && error.body.code === 'BOOKING_UNPAID') {
            setResult({ key: requestKey, state: { kind: 'unpaid' } })
            return
          }
        }
        const copy = getApiErrorMessage(error)
        if (copy) setResult({ key: requestKey, state: { kind: 'error', message: apiErrorSentence(copy) } })
      })

    return () => {
      active = false
      controller.abort()
    }
  }, [requestKey, ticketId, verifySession])

  const stickyState =
    result?.key === requestKey
      ? result.state
      : result?.state.kind === 'ready'
        ? result.state
        : null

  const movie = useMovieDetail(stickyState?.kind === 'ready' ? stickyState.ticket.movieId : null)

  const pageTitle =
    stickyState === null
      ? null
      : stickyState.kind === 'ready'
        ? `Vé ghế ${stickyState.ticket.seatLabel}`
        : stickyState.kind === 'unpaid'
          ? 'Vé điện tử chưa được phát hành'
          : stickyState.kind === 'not_found'
            ? 'Không tìm thấy vé điện tử'
            : stickyState.kind === 'forbidden'
              ? 'Không có quyền xem vé điện tử'
              : 'Không tải được vé điện tử'

  usePageTitle(pageTitle)

  const handleTicketUpdated = useCallback((updated: Ticket) => {
    setResult((prev) => (prev ? { ...prev, state: { kind: 'ready', ticket: updated } } : prev))
  }, [])

  if (stickyState === null) {
    return (
      <Shell>
        <h1 className="sr-only">Vé điện tử</h1>
        <LoadingSkeleton rows={2} label="Đang tải vé điện tử" />
      </Shell>
    )
  }

  if (stickyState.kind === 'unauthenticated') {
    return <Navigate to={`/login?redirect=${encodeURIComponent(pathname + search)}`} replace />
  }

  if (stickyState.kind === 'forbidden') {
    return (
      <CustomerOnlyDeniedView
        role={session?.user.role ?? 'STAFF'}
        onSignOut={() => void signOut()}
      />
    )
  }

  if (stickyState.kind === 'not_found') {
    return (
      <Shell>
        <NeutralNotFoundPanel
          title="Không tìm thấy vé điện tử"
          description="Vé không tồn tại hoặc không thuộc tài khoản hiện tại."
        />
      </Shell>
    )
  }

  if (stickyState.kind === 'unpaid') {
    return (
      <Shell>
        <Panel role="alert" className="animate-panel-in max-w-prose border-velvet/70">
          <h1 className="display-wide text-step-2 font-bold text-velvet">
            Vé điện tử chưa được phát hành
          </h1>
          <p className="mt-2.5 text-dust">
            Đơn đặt vé chưa hoàn tất thanh toán nên mã QR và vé điện tử chưa được cấp.
          </p>
          <div className="mt-5 flex flex-wrap items-center gap-4">
            <LinkButton to="/movies">Về danh sách phim</LinkButton>
          </div>
        </Panel>
      </Shell>
    )
  }

  if (stickyState.kind === 'error') {
    return (
      <Shell>
        <ErrorState
          headingLevel={1}
          title="Không tải được vé điện tử"
          description={stickyState.message}
          onRetry={reload}
          secondaryAction={
            <Link
              to="/movies"
              className="text-screen underline decoration-seat-line underline-offset-4 hover:decoration-lamp"
            >
              Về danh sách phim
            </Link>
          }
        />
      </Shell>
    )
  }

  const ticket = stickyState.ticket
  const hero = resolveHeroCopy([ticket], nowMs)

  return (
    <Shell backdrop={movie?.backdropUrl}>
      <div className="space-y-7">
        <div className="min-w-0 space-y-2">
          <nav aria-label="Đường dẫn" className="flex flex-wrap items-center gap-2 text-caption text-dust">
            <Link
              to={`/bookings/${encodeURIComponent(ticket.bookingId)}/tickets`}
              className="inline-flex min-h-6 items-center hover:text-screen hover:underline"
            >
              Đơn {bookingCode(ticket.bookingId)}
            </Link>
            <span aria-hidden="true">/</span>
            <Link
              to={`/bookings/${encodeURIComponent(ticket.bookingId)}`}
              className="inline-flex min-h-6 items-center hover:text-screen hover:underline"
            >
              Chi tiết đơn đặt vé
            </Link>
            <span aria-hidden="true">/</span>
            <span className="tabular text-screen">Ghế {ticket.seatLabel}</span>
          </nav>

          <h1 className="display-wide pt-2 text-step-3 font-bold text-screen sm:text-step-4">
            {hero.heading}
          </h1>
          <HeroLedeText lede={hero.lede} />
        </div>

        <ETicketCard
          ticket={ticket}
          movie={movie}
          showStandaloneLink={false}
          onTicketUpdated={handleTicketUpdated}
        />

        <BeforeArrivalChecklist />
      </div>
    </Shell>
  )
}

const CHECKING_ISSUANCE = 'Đang kiểm tra trạng thái phát hành vé…'

function PendingIssuancePanel({
  bookingId,
  pending,
  retryAfterSeconds,
  isPolling,
  onPoll,
}: {
  bookingId: string
  pending: TicketPending
  retryAfterSeconds: number
  isPolling: boolean
  onPoll: () => void
}) {
  const [secondsLeft, setSecondsLeft] = useState(retryAfterSeconds)
  const onPollRef = useRef(onPoll)

  useEffect(() => {
    onPollRef.current = onPoll
  }, [onPoll])

  useEffect(() => {
    if (isPolling || secondsLeft <= 0) return
    const timer = window.setTimeout(() => {
      if (secondsLeft <= 1) {
        setSecondsLeft(0)
        onPollRef.current()
      } else {
        setSecondsLeft((prev) => Math.max(0, prev - 1))
      }
    }, 1000)
    return () => window.clearTimeout(timer)
  }, [isPolling, secondsLeft])

  const isRetrying = pending.ticketIssuanceStatus === 'RETRYING'

  return (
    <Panel className="animate-panel-in max-w-2xl space-y-5">
      <div className="flex flex-wrap items-center gap-3">
        <StatusBadge status="SUCCESS" />
        <span className="tabular text-caption text-dust">Mã đơn {bookingCode(bookingId)}</span>
      </div>

      <div className="space-y-2">
        <h1 className="display-wide text-step-3 font-bold text-screen">
          Đang phát hành vé điện tử
        </h1>
        <p className="max-w-prose text-dust">
          {isRetrying
            ? 'Hệ thống đang thử phát hành lại vé của bạn. Đơn đặt vé và ghế đã bán vẫn được giữ nguyên.'
            : 'Thanh toán đã được xác nhận, hệ thống đang tạo mã QR cho từng ghế.'}
        </p>
      </div>

      {isPolling ? (
        <p className="text-step-0 font-semibold text-screen">{CHECKING_ISSUANCE}</p>
      ) : (
        <p className="tabular text-step-0 font-semibold text-lamp">
          Tự kiểm tra lại sau {secondsLeft} giây
        </p>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <Button busy={isPolling} busyLabel="Đang kiểm tra…" onClick={onPoll}>
          Kiểm tra ngay
        </Button>
        <LinkButton variant="secondary" to={`/bookings/${encodeURIComponent(bookingId)}`}>
          Xem chi tiết đơn
        </LinkButton>
      </div>
    </Panel>
  )
}

function isValidTimestamp(iso: string | undefined): iso is string {
  return typeof iso === 'string' && !Number.isNaN(Date.parse(iso))
}

function formatBookingSeats(booking: Booking): string | null {
  const snapshot = booking.quoteSnapshot
  if (Array.isArray(snapshot.items) && snapshot.items.length > 0) {
    return snapshot.items
      .map((item) => `${item.seatLabel} (${SEAT_TYPE_LABEL[item.seatType]})`)
      .join(', ')
  }
  if (typeof snapshot.seatLabel === 'string' && snapshot.seatLabel.trim().length > 0) {
    return snapshot.seatLabel.trim()
  }
  return null
}

function UnpaidBookingView({ bookingId, booking }: { bookingId: string; booking: Booking | null }) {
  const reason =
    booking?.status === 'EXPIRED'
      ? 'Đơn đặt vé đã hết thời hạn thanh toán và ghế đã được trả lại nên không thể phát hành vé điện tử.'
      : booking?.status === 'FAILED'
        ? 'Giao dịch thanh toán chưa thành công nên vé điện tử chưa được phát hành.'
        : 'Đơn đặt vé đang chờ thanh toán hoàn tất. Vé điện tử chỉ được cấp sau khi thanh toán được xác nhận.'

  const snapshot = booking?.quoteSnapshot
  const showtimeId =
    typeof snapshot?.showtimeId === 'string' && snapshot.showtimeId.length > 0
      ? snapshot.showtimeId
      : null
  const canReselectSeats =
    booking !== null &&
    (booking.status === 'EXPIRED' || booking.status === 'FAILED') &&
    showtimeId !== null
  const seatsSummary = booking ? formatBookingSeats(booking) : null
  const hasValidStartsAt = isValidTimestamp(snapshot?.startsAt)

  return (
    <Shell>
      <Panel role="alert" className="animate-panel-in max-w-2xl space-y-5 border-velvet/70">
        {booking && (
          <div className="flex flex-wrap items-center gap-3">
            <StatusBadge status={booking.status} />
            <span className="tabular text-caption text-dust">Mã đơn {bookingCode(booking.id)}</span>
          </div>
        )}

        <div className="space-y-2">
          <h1 className="display-wide text-step-3 font-bold text-velvet">
            Vé điện tử chưa được phát hành
          </h1>
          <p className="max-w-prose text-dust">{reason}</p>
        </div>

        {booking && snapshot && (
          <dl className="grid grid-cols-1 gap-3 border-t border-aisle pt-4 sm:grid-cols-2">
            {snapshot.movieTitle && (
              <div className="min-w-0">
                <dt className="text-caption text-dust">Phim</dt>
                <dd className="mt-1 font-semibold text-screen">{snapshot.movieTitle}</dd>
              </div>
            )}
            {hasValidStartsAt && snapshot.startsAt && (
              <div className="min-w-0">
                <dt className="text-caption text-dust">Suất chiếu</dt>
                <dd className="tabular mt-1 font-semibold text-screen">
                  {formatTime(snapshot.startsAt)}, {formatDate(snapshot.startsAt)}
                </dd>
              </div>
            )}
            {seatsSummary && (
              <div className="min-w-0">
                <dt className="text-caption text-dust">Ghế</dt>
                <dd className="tabular mt-1 font-semibold text-screen">{seatsSummary}</dd>
              </div>
            )}
            {typeof snapshot.total === 'number' && (
              <div className="min-w-0">
                <dt className="text-caption text-dust">Tổng tiền</dt>
                <dd className="tabular mt-1 font-semibold text-screen">
                  {formatVnd(snapshot.total)}
                </dd>
              </div>
            )}
          </dl>
        )}

        <div className="flex flex-wrap items-center gap-3">
          <LinkButton to={`/bookings/${encodeURIComponent(bookingId)}`}>
            Xem trạng thái đơn
          </LinkButton>
          {canReselectSeats && showtimeId ? (
            <LinkButton
              variant="secondary"
              to={`/showtimes/${encodeURIComponent(showtimeId)}/seats`}
            >
              Chọn lại ghế
            </LinkButton>
          ) : (
            <LinkButton variant="secondary" to="/movies">
              Về danh sách phim
            </LinkButton>
          )}
        </div>
      </Panel>
    </Shell>
  )
}

function CheckingSessionView() {
  usePageTitle('Đang kiểm tra phiên đăng nhập')
  return (
    <Shell>
      <h1 className="sr-only">Vé điện tử</h1>
      <p role="status" className="text-dust">
        Đang kiểm tra phiên đăng nhập…
      </p>
    </Shell>
  )
}

function SessionVerifyFailedView({ onRetry }: { onRetry: () => void }) {
  usePageTitle('Chưa kiểm tra được phiên đăng nhập')
  return (
    <Shell>
      <ErrorState
        headingLevel={1}
        title="Chưa kiểm tra được phiên đăng nhập"
        description="Máy chủ chưa phản hồi nên chưa thể xác nhận quyền truy cập vé điện tử. Kiểm tra kết nối rồi thử lại."
        onRetry={onRetry}
        secondaryAction={
          <Link
            to="/login"
            className="text-dust underline decoration-seat-line underline-offset-4 hover:text-screen"
          >
            Về trang đăng nhập
          </Link>
        }
      />
    </Shell>
  )
}

function CustomerOnlyDeniedView({ role, onSignOut }: { role: Role; onSignOut: () => void }) {
  usePageTitle('Không có quyền xem vé điện tử')
  return (
    <Shell>
      <Panel role="alert" className="max-w-prose border-velvet/70">
        <h1 className="display-wide text-step-3 font-bold text-velvet">
          Không có quyền xem vé điện tử
        </h1>
        <p className="mt-2.5 text-dust">
          Chỉ tài khoản khách hàng sở hữu đơn đặt vé mới có thể xem và tải vé điện tử. Quay về trang
          phù hợp với vai trò hiện tại hoặc đăng xuất để đổi tài khoản.
        </p>
        <div className="mt-6 flex flex-wrap items-center gap-4">
          <LinkButton to={defaultRouteForRole(role)}>Quay lại trang chính</LinkButton>
          <Button variant="secondary" onClick={onSignOut}>
            Đăng xuất
          </Button>
        </div>
      </Panel>
    </Shell>
  )
}

function NeutralNotFoundPanel({ title, description }: { title: string; description: string }) {
  return (
    <Panel role="alert" className="max-w-prose">
      <h1 className="display-wide text-step-2 font-bold text-screen">{title}</h1>
      <p className="mt-2 text-dust">{description}</p>
      <div className="mt-5">
        <LinkButton to="/movies">Về danh sách phim</LinkButton>
      </div>
    </Panel>
  )
}

function BeforeArrivalChecklist() {
  return (
    <section aria-labelledby="before-arrival-title" className="max-w-2xl pt-2">
      <h2 id="before-arrival-title" className="text-step-0 font-semibold text-screen">
        Trước khi đến rạp
      </h2>
      <ul className="mt-2 list-disc space-y-1.5 pl-5 text-pretty text-dust">
        <li>Mang theo mã QR (trên màn hình hoặc tệp PDF đã tải).</li>
        <li>Đến rạp trong khung 30 phút trước đến 15 phút sau giờ chiếu.</li>
        <li>Không chia sẻ ảnh chụp mã QR với người khác.</li>
      </ul>
    </section>
  )
}

function Shell({ children, statusMessage, backdrop }: { children: ReactNode; statusMessage?: string; backdrop?: string | null }) {
  return (
    <div className="relative isolate">
      <AmbientGlow src={backdrop} />
      <div className="mx-auto max-w-content px-4 py-8 sm:px-6">
      <p role="status" aria-atomic="true" className="sr-only">{statusMessage}</p>
      {children}
      </div>
    </div>
  )
}
