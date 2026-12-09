import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import type { Booking, BookingStatus } from '../types/api'
import { ApiHttpError } from '../api/client'
import { listMyBookings } from '../api/bookings'
import { useSession } from '../lib/session'
import { dateKey, formatDate, formatTime, formatVnd } from '../lib/format'
import { usePageTitle } from '../lib/pageTitle'
import { RequireCustomer } from '../components/RequireCustomer'
import { CursorPagination, EmptyState, ErrorState, LinkButton, Notice, StatusBadge } from '../components/ui'

/*
 * UC11 View Booking History (/bookings, FE-16).
 * Lists the customer's own bookings, newest first, as the backend returns
 * them (listBookings). Every status, amount and seat comes from the booking's
 * stored quote; the page decides none of them (D4). A booking opens its detail
 * page (/bookings/:id); a paid one also opens its e-tickets (UC05).
 */

const FILTERS: { value: BookingStatus | null; label: string }[] = [
  { value: null, label: 'Tất cả' },
  { value: 'PENDING', label: 'Chờ thanh toán' },
  { value: 'SUCCESS', label: 'Đã thanh toán' },
  { value: 'FAILED', label: 'Thất bại' },
  { value: 'EXPIRED', label: 'Hết hạn' },
]

const STATUSES = new Set<string>(['PENDING', 'SUCCESS', 'FAILED', 'EXPIRED'])

// Backend failure reasons (booking.rs, payment.rs, modules/payment) in plain Vietnamese.
const REASONS: Record<string, string> = {
  HOLD_EXPIRED: 'Hết thời hạn thanh toán nên ghế đã được trả lại.',
  BOOKING_EXPIRED: 'Hết thời hạn thanh toán nên ghế đã được trả lại.',
  PAYMENT_EXPIRED: 'Hết thời hạn thanh toán nên ghế đã được trả lại.',
  SHOWTIME_CANCELLED: 'Suất chiếu đã bị huỷ nên đơn không còn hiệu lực.',
  PROVIDER_PAYMENT_FAILED: 'Thanh toán không thành công nên ghế đã được trả lại.',
  PAYMENT_DECLINED: 'Giao dịch bị từ chối nên ghế đã được trả lại.',
  BOOKING_FAILED: 'Thanh toán không thành công nên ghế đã được trả lại.',
}

type ListState =
  | { status: 'loading' }
  | { status: 'error'; forbidden: boolean }
  | { status: 'ready'; items: Booking[]; nextCursor: string | null }

export default function BookingHistoryPage() {
  usePageTitle('Vé của tôi')
  return (
    <div className="mx-auto max-w-content px-4 py-8 sm:px-6">
      <h1 className="display-wide text-step-3 font-bold sm:text-step-4">Vé của tôi</h1>
      <p className="mt-2 max-w-prose text-dust">Các đơn đặt vé của bạn, đơn mới nhất ở trên cùng.</p>
      <div className="mt-8">
        <RequireCustomer what="lịch sử đặt vé">
          <History />
        </RequireCustomer>
      </div>
    </div>
  )
}

function History() {
  const { verifySession } = useSession()
  const [params, setParams] = useSearchParams()
  const raw = params.get('status')
  const filter = raw && STATUSES.has(raw) ? (raw as BookingStatus) : null
  const [attempt, setAttempt] = useState(0)
  const key = `${filter ?? 'ALL'}#${attempt}`
  const [result, setResult] = useState<{ key: string; state: ListState } | null>(null)
  // "Xem thêm" belongs to one list (filter + attempt): a page that comes back after the
  // customer switched lists is dropped, never merged into or shown over the new one.
  const [moreState, setMoreState] = useState<{ key: string; value: 'idle' | 'loading' | 'error' }>({ key, value: 'idle' })
  const more = moreState.key === key ? moreState.value : 'idle'
  const keyRef = useRef(key)
  const moreRequest = useRef<AbortController | null>(null)
  useEffect(() => {
    keyRef.current = key
    return () => moreRequest.current?.abort()
  }, [key])

  const onError = useCallback(
    (e: unknown): ListState | null => {
      if (e instanceof ApiHttpError && (e.status === 401 || e.body.code === 'AUTH_REQUIRED')) {
        // The session ended: the gate sends the customer to /login and back.
        void verifySession(true)
        return null
      }
      return { status: 'error', forbidden: e instanceof ApiHttpError && e.status === 403 }
    },
    [verifySession],
  )

  useEffect(() => {
    const controller = new AbortController()
    listMyBookings({ status: filter ?? undefined }, controller.signal)
      .then((page) => {
        if (!controller.signal.aborted) setResult({ key, state: { status: 'ready', ...page } })
      })
      .catch((e: unknown) => {
        if (controller.signal.aborted) return
        const state = onError(e)
        if (state) setResult({ key, state })
      })
    return () => controller.abort()
  }, [filter, key, onError])

  const state: ListState = result?.key === key ? result.state : { status: 'loading' }

  function choose(value: BookingStatus | null) {
    setParams(value ? { status: value } : {}, { replace: true })
  }

  async function loadMore() {
    if (state.status !== 'ready' || !state.nextCursor) return
    const listKey = key
    moreRequest.current?.abort()
    const controller = new AbortController()
    moreRequest.current = controller
    const stale = () => controller.signal.aborted || keyRef.current !== listKey
    setMoreState({ key: listKey, value: 'loading' })
    try {
      const page = await listMyBookings({ status: filter ?? undefined, cursor: state.nextCursor }, controller.signal)
      if (stale()) return
      setResult({ key: listKey, state: { status: 'ready', items: [...state.items, ...page.items], nextCursor: page.nextCursor } })
      setMoreState({ key: listKey, value: 'idle' })
    } catch (e) {
      if (stale()) return
      const next = onError(e)
      setMoreState({ key: listKey, value: next ? 'error' : 'idle' })
    }
  }

  const activeLabel = FILTERS.find((f) => f.value === filter)?.label ?? 'Tất cả'

  return (
    <>
      <div role="group" aria-label="Lọc theo trạng thái đơn" className="flex flex-wrap gap-2">
        {FILTERS.map((f) => {
          const active = f.value === filter
          return (
            <button
              key={f.label}
              type="button"
              aria-pressed={active}
              onClick={() => choose(f.value)}
              className={`rounded-control border px-3.5 py-2 text-caption font-semibold transition-colors ${
                active ? 'border-lamp bg-lamp/10 text-screen' : 'border-seat-line text-dust hover:border-lamp hover:text-screen'
              }`}
            >
              {f.label}
            </button>
          )
        })}
      </div>

      <p aria-live="polite" className="sr-only">
        {state.status === 'ready' ? `${activeLabel}: ${state.items.length} đơn` : ''}
      </p>

      <div className="mt-6">
        {state.status === 'loading' ? (
          <div aria-busy="true" aria-label="Đang tải lịch sử đặt vé" className="grid gap-4">
            {[0, 1, 2].map((i) => (
              <div key={i} className="h-40 rounded-panel border border-aisle bg-wall" />
            ))}
          </div>
        ) : state.status === 'error' ? (
          <ErrorState
            title={state.forbidden ? 'Không có quyền xem lịch sử đặt vé' : 'Không tải được lịch sử đặt vé'}
            description={
              state.forbidden
                ? 'Chỉ tài khoản khách hàng mới xem được lịch sử đặt vé của mình.'
                : 'Lịch sử đặt vé chưa tải được lúc này. Kiểm tra kết nối rồi thử lại.'
            }
            onRetry={state.forbidden ? undefined : () => setAttempt((n) => n + 1)}
          />
        ) : state.items.length === 0 ? (
          filter ? (
            <EmptyState
              title="Không có đơn nào ở trạng thái này"
              description={`Bạn chưa có đơn nào ở trạng thái "${activeLabel}".`}
              action={
                <LinkButton to="/bookings" variant="secondary">
                  Xem tất cả đơn
                </LinkButton>
              }
            />
          ) : (
            <EmptyState
              title="Bạn chưa có đơn đặt vé nào"
              description="Chọn một phim đang chiếu để đặt vé. Đơn của bạn sẽ hiện ở đây."
              action={<LinkButton to="/movies">Xem phim đang chiếu</LinkButton>}
            />
          )
        ) : (
          <>
            <ol className="grid gap-4">
              {state.items.map((b) => (
                <li key={b.id}>
                  <BookingCard booking={b} />
                </li>
              ))}
            </ol>
            {more === 'error' && (
              <Notice className="mt-4" title="Chưa tải thêm được đơn">
                Kiểm tra kết nối rồi bấm "Tải thêm" lần nữa.
              </Notice>
            )}
            <CursorPagination hasMore={Boolean(state.nextCursor)} loading={more === 'loading'} onLoadMore={() => void loadMore()} />
          </>
        )}
      </div>
    </>
  )
}

function BookingCard({ booking: b }: { booking: Booking }) {
  const q = b.quoteSnapshot
  const detailPath = `/bookings/${encodeURIComponent(b.id)}`
  const startsAt = q.startsAt && !Number.isNaN(Date.parse(q.startsAt)) ? q.startsAt : null
  const seats = q.items?.length ? q.items.map((i) => i.seatLabel).join(', ') : q.seatLabel || 'Chưa có thông tin ghế'
  const seatCount = q.items?.length ?? 0
  const canPay = b.status === 'PENDING' && b.remainingSeconds > 0
  const closed = b.status === 'FAILED' || b.status === 'EXPIRED'
  const titleId = `booking-${b.id}`

  return (
    <article aria-labelledby={titleId} className="rounded-panel border border-aisle bg-wall p-5 sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-2">
        <h2 id={titleId} className="min-w-0 text-step-1 font-semibold">
          <Link to={detailPath} className="underline decoration-transparent underline-offset-4 hover:decoration-lamp">
            {q.movieTitle || 'Chưa có thông tin phim'}
          </Link>
        </h2>
        <StatusBadge status={b.status} labelOverride={b.status === 'FAILED' ? 'Thất bại' : undefined} />
      </div>

      <dl className="mt-4 grid gap-x-8 gap-y-3 sm:grid-cols-2 lg:grid-cols-4">
        <div>
          <dt className="text-caption text-dust">Suất chiếu</dt>
          <dd className="mt-0.5 tabular">{startsAt ? `${formatTime(startsAt)}, ${formatDate(startsAt)}` : 'Chưa có thông tin'}</dd>
        </div>
        <div>
          <dt className="text-caption text-dust">Phòng</dt>
          <dd className="mt-0.5">{q.roomName || 'Chưa có thông tin'}</dd>
        </div>
        <div>
          <dt className="text-caption text-dust">{seatCount > 1 ? `Ghế (${seatCount})` : 'Ghế'}</dt>
          <dd className="mt-0.5 break-words tabular">{seats}</dd>
        </div>
        <div>
          <dt className="text-caption text-dust">Tổng tiền</dt>
          <dd className="mt-0.5 font-semibold tabular">{formatVnd(q.total)}</dd>
        </div>
      </dl>

      {closed && (
        <p className="mt-4 max-w-prose text-dust">
          {REASONS[b.failureReason ?? ''] ??
            (b.status === 'EXPIRED' ? 'Hết thời hạn thanh toán nên ghế đã được trả lại.' : 'Thanh toán không thành công nên ghế đã được trả lại.')}{' '}
          Đơn này không có vé.
        </p>
      )}
      {b.status === 'SUCCESS' && b.showtimeStatus === 'CANCELLED' && (
        <p className="mt-4 max-w-prose text-dust">Suất chiếu này đã bị huỷ. Rạp sẽ liên hệ để hoàn tiền.</p>
      )}
      {b.status === 'SUCCESS' && (b.ticketIssuanceStatus === 'PENDING' || b.ticketIssuanceStatus === 'RETRYING') && (
        <p className="mt-4 max-w-prose text-dust">Vé đang được phát hành, mã QR sẽ có trong ít phút.</p>
      )}
      {b.status === 'PENDING' && (
        <p className="mt-4 max-w-prose text-dust">
          {canPay
            ? `Ghế được giữ đến ${holdEnd(b.expiresAt, b.serverTime)}. Thanh toán trước thời điểm này để nhận vé.`
            : 'Đã hết thời hạn thanh toán. Mở đơn để xem trạng thái mới nhất.'}
        </p>
      )}

      <div className="mt-5 flex flex-wrap items-center justify-between gap-x-6 gap-y-3 border-t border-aisle pt-4">
        <p className="text-caption text-dust">
          Mã đơn <span className="font-semibold text-screen tabular">{b.id}</span>, đặt lúc{' '}
          <span className="tabular">
            {formatTime(b.createdAt)}, {formatDate(b.createdAt)}
          </span>
        </p>
        <div className="flex flex-wrap items-center gap-3">
          {b.status === 'SUCCESS' && b.showtimeStatus !== 'CANCELLED' && (
            <LinkButton to={`${detailPath}/tickets`} size="sm">
              Xem vé
            </LinkButton>
          )}
          {canPay && (
            <LinkButton to={detailPath} size="sm">
              Tiếp tục thanh toán
            </LinkButton>
          )}
          <LinkButton to={detailPath} size="sm" variant="secondary" aria-label={`Chi tiết đơn ${b.id}`}>
            Chi tiết đơn
          </LinkButton>
        </div>
      </div>
    </article>
  )
}

/** "14:38", or "14:38, Thứ Tư, 09/12/2026" when the hold ends on another day (server clock). */
function holdEnd(expiresAt: string, serverTime: string) {
  return dateKey(expiresAt) === dateKey(serverTime) ? formatTime(expiresAt) : `${formatTime(expiresAt)}, ${formatDate(expiresAt)}`
}
