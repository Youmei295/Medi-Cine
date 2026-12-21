import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useLocation, useOutletContext, useParams } from 'react-router'
import { ApiHttpError, generateIdempotencyKey } from '../api/client'
import { getNotificationApi, listNotificationsApi, markNotificationReadApi } from '../api/notifications'
import { getBooking } from '../api/reservations'
import { RequireCustomer } from '../components/RequireCustomer'
import { PushNotificationBanner } from '../components/notifications/PushNotificationBanner'
import { notificationCopy, notificationLabels } from '../components/notifications/notificationCopy'
import { Button, EmptyState, ErrorState, LinkButton, LoadingSkeleton, Notice, StatusBadge } from '../components/ui'
import { getApiErrorMessage } from '../lib/apiErrorMessages'
import { formatShortDate, formatTime } from '../lib/format'
import { usePageTitle } from '../lib/pageTitle'
import { useSession } from '../lib/session'
import type { CursorPage, Notification } from '../types/api'

const FILTERS = [
  { value: undefined, label: 'Tất cả', empty: 'Chưa có thông báo nào', hint: 'Thông báo về đơn đặt vé, suất chiếu và ưu đãi sẽ xuất hiện ở đây.' },
  { value: false, label: 'Chưa đọc', empty: 'Không có thông báo chưa đọc', hint: 'Bạn có thể mở lại thông báo cũ trong danh sách đầy đủ.' },
  { value: true, label: 'Đã đọc', empty: 'Chưa có thông báo đã đọc', hint: 'Thông báo sẽ xuất hiện ở đây sau khi bạn mở nội dung.' },
] as const
const LIST_ERROR = ['Không tải được thông báo', 'Kiểm tra kết nối rồi thử lại.'] as const
type Filter = (typeof FILTERS)[number]
type LoadState<T> = { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready'; value: T }

const inboxUrl = (filter: Filter) => '/notifications' + filterQuery(filter)
const filterQuery = ({ value }: Filter) => value === undefined ? '' : `?read=${value}`

export default function NotificationsPage() {
  const { notificationId } = useParams()
  const { search } = useLocation()
  const { session } = useSession()
  const raw = new URLSearchParams(search).get('read')
  const filter = raw === 'true' ? FILTERS[2] : raw === 'false' ? FILTERS[1] : FILTERS[0]
  usePageTitle(notificationId ? 'Chi tiết thông báo' : 'Thông báo')

  return (
    <div className="mx-auto min-h-[60vh] max-w-4xl px-4 pb-20 pt-10 sm:px-6 sm:pt-14">
      <RequireCustomer what="thông báo" headingLevel={1}>
        {notificationId
          ? <NotificationDetail key={`${session?.user.id}:${notificationId}`} id={notificationId} filter={filter} />
          : <NotificationList key={`${session?.user.id}:${filter.value}`} filter={filter} />}
      </RequireCustomer>
    </div>
  )
}

function useNotificationError() {
  const { verifySession } = useSession()
  return useCallback((error: unknown, fallback: readonly [string, string]) => {
    if (error instanceof ApiHttpError && error.status === 401) void verifySession(true)
    return getApiErrorMessage(error, { fallback })?.message ?? fallback[1]
  }, [verifySession])
}

function NotificationList({ filter }: { filter: Filter }) {
  const [state, setState] = useState<LoadState<CursorPage<Notification>>>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const [more, setMore] = useState<'idle' | 'loading' | 'error'>('idle')
  const moreRequest = useRef<AbortController | null>(null)
  const errorMessage = useNotificationError()

  useEffect(() => {
    const controller = new AbortController()
    listNotificationsApi({ read: filter.value }, controller.signal)
      .then((value) => {
        if (!controller.signal.aborted) setState({ status: 'ready', value })
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) {
          setState({ status: 'error', message: errorMessage(error, LIST_ERROR) })
        }
      })
    return () => {
      controller.abort()
      moreRequest.current?.abort()
      moreRequest.current = null
    }
  }, [attempt, errorMessage, filter.value])

  async function loadMore() {
    if (state.status !== 'ready' || !state.value.nextCursor || moreRequest.current) return
    const controller = new AbortController()
    moreRequest.current = controller
    setMore('loading')
    try {
      const page = await listNotificationsApi({ read: filter.value, cursor: state.value.nextCursor }, controller.signal)
      if (controller.signal.aborted) return
      const known = new Set(state.value.items.map((item) => item.id))
      const items = [...state.value.items, ...page.items.filter((item) => !known.has(item.id))]
      setState({ status: 'ready', value: { items, nextCursor: page.nextCursor } })
      setMore('idle')
    } catch (error) {
      if (!controller.signal.aborted) {
        errorMessage(error, LIST_ERROR)
        setMore('error')
      }
    } finally {
      if (moreRequest.current === controller) moreRequest.current = null
    }
  }

  return (
    <>
      <h1 className="display-wide text-step-4 font-bold sm:text-step-5">Thông báo</h1>
      <PushNotificationBanner />
      <nav aria-label="Lọc thông báo" className="mt-6 inline-flex flex-wrap items-center gap-1 rounded-control border border-seat-line p-1">
        {FILTERS.map((option) => (
          <Link
            key={option.label}
            id={`notifications-filter-${option.value === undefined ? "all" : option.value ? "read" : "unread"}`}
            to={inboxUrl(option)}
            preventScrollReset
            aria-current={filter === option ? 'page' : undefined}
            className={`rounded-control px-3 py-2 text-caption font-semibold sm:px-4 ${filter === option ? 'bg-lamp text-house' : 'text-dust hover:text-screen'}`}
          >
            {option.label}
          </Link>
        ))}
      </nav>
      <div className="mt-7">
        {state.status === 'loading' && <LoadingSkeleton label="Đang tải thông báo" rows={5} layout="text" />}
        {state.status === 'error' && (
          <ErrorState title="Không tải được thông báo" description={state.message} onRetry={() => {
            setState({ status: 'loading' })
            setAttempt((n) => n + 1)
          }} />
        )}
        {state.status === 'ready' && (state.value.items.length === 0 ? (
          <EmptyState
            illustration="bell"
            title={filter.empty}
            description={filter.hint}
            action={filter.value === undefined
              ? <LinkButton to="/movies">Xem phim đang chiếu</LinkButton>
              : <LinkButton to="/notifications" variant="secondary">Xem tất cả thông báo</LinkButton>}
          />
        ) : (
          <>
            <ul aria-label="Danh sách thông báo" className="divide-y divide-aisle border-y border-aisle">
              {state.value.items.map((item) => (
                <NotificationRow key={item.id} item={item} filter={filter} />
              ))}
            </ul>
            {state.value.nextCursor && (
              <div className="mt-5 space-y-3">
                {more === 'error' && <p role="alert" className="text-caption text-velvet">Không tải thêm được thông báo. Thử lại.</p>}
                <Button id="notifications-load-more" variant="secondary" busy={more === 'loading'} busyLabel="Đang tải" onClick={() => void loadMore()}>
                  Xem thêm thông báo
                </Button>
              </div>
            )}
          </>
        ))}
      </div>
    </>
  )
}

function NotificationTime({ item }: { item: Notification }) {
  return <time dateTime={item.createdAt} className="tabular text-caption text-dust">{formatTime(item.createdAt)}, {formatShortDate(item.createdAt)}</time>
}

function ReadLabel({ item }: { item: Notification }) {
  return (
    <span className={`inline-flex items-center gap-1.5 text-caption ${item.readAt ? 'text-dust' : 'font-semibold text-screen'}`}>
      {!item.readAt && <span aria-hidden="true" className="size-1.5 rounded-full bg-screen" />}
      {item.readAt ? 'Đã đọc' : 'Chưa đọc'}
    </span>
  )
}

function NotificationRow({ item, filter }: { item: Notification; filter: Filter }) {
  const { title, summary } = notificationCopy(item)
  return (
    <li>
      <Link
        data-notification-type={item.type}
        to={`/notifications/${encodeURIComponent(item.id)}${filterQuery(filter)}`}
        className="group grid min-w-0 gap-1 rounded-control px-2 py-4 hover:bg-wall sm:px-4"
      >
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
          <span className="text-caption font-semibold text-dust">{notificationLabels[item.type]}</span>
          <NotificationTime item={item} />
        </div>
        <h2 className={`wrap-anywhere text-step-0 text-screen underline-offset-4 group-hover:underline ${item.readAt ? 'font-medium' : 'font-bold'}`}>
          {title}
        </h2>
        <p className="max-w-prose wrap-anywhere text-caption text-dust">{summary}</p>
        <ReadLabel item={item} />
      </Link>
    </li>
  )
}

function NotificationDetail({ id, filter }: { id: string; filter: Filter }) {
  const { refreshUnreadNotifications } = useOutletContext<{ refreshUnreadNotifications: () => void }>()
  const [state, setState] = useState<LoadState<Notification>>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const [markError, setMarkError] = useState<string | null>(null)
  const markKey = useRef<string | null>(null)
  const opening = useRef<AbortController | null>(null)
  const errorMessage = useNotificationError()

  const markRead = useCallback(async (signal: AbortSignal) => {
    markKey.current ??= generateIdempotencyKey('notification-read')
    setMarkError(null)
    try {
      const value = await markNotificationReadApi(id, markKey.current, signal)
      if (signal.aborted) return
      setState({ status: 'ready', value })
      refreshUnreadNotifications()
    } catch (error) {
      if (!signal.aborted) {
        setMarkError(errorMessage(error, ['Chưa đánh dấu đã đọc', 'Kiểm tra kết nối rồi thử lại.']))
      }
    }
  }, [errorMessage, id, refreshUnreadNotifications])

  useEffect(() => {
    const controller = new AbortController()
    opening.current = controller
    getNotificationApi(id, controller.signal)
      .then((value) => {
        if (controller.signal.aborted) return
        setState({ status: 'ready', value })
        if (value.readAt === null) void markRead(controller.signal)
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) {
          setState({ status: 'error', message: errorMessage(error, ['Không mở được thông báo', 'Quay lại danh sách hoặc thử lại.']) })
        }
      })
    return () => {
      controller.abort()
      opening.current = null
    }
  }, [attempt, errorMessage, id, markRead])

  return (
    <>
      <Link id="notification-back" to={inboxUrl(filter)} className="inline-block rounded-control py-2 text-caption font-semibold text-dust underline decoration-seat-line underline-offset-4 hover:text-screen">
        Về danh sách thông báo
      </Link>
      {state.status === 'loading' && (
        <div className="mt-5">
          <h1 className="sr-only">Chi tiết thông báo</h1>
          <LoadingSkeleton label="Đang tải chi tiết thông báo" rows={4} layout="text" />
        </div>
      )}
      {state.status === 'error' && (
        <div className="mt-5">
          <ErrorState headingLevel={1} title="Không mở được thông báo" description={state.message} onRetry={() => {
            setState({ status: 'loading' })
            setAttempt((n) => n + 1)
          }} />
        </div>
      )}
      {state.status === 'ready' && (
        <NotificationContent item={state.value} markError={markError} retryMark={() => {
          if (opening.current) void markRead(opening.current.signal)
        }} />
      )}
    </>
  )
}

function NotificationContent({ item, markError, retryMark }: { item: Notification; markError: string | null; retryMark: () => void }) {
  const { title, details, summary } = notificationCopy(item)
  const booking = item.currentBookingStatus
  const ticket = item.currentTicketStatus
  const showtime = item.currentShowtimeStatus

  return (
    <article className="mt-4">
      <h1 className="display-wide wrap-anywhere text-step-3 font-bold sm:text-step-4">{title}</h1>
      <div className="mt-3 flex flex-wrap items-baseline gap-x-4 gap-y-1">
        <span className="text-caption font-semibold text-dust">{notificationLabels[item.type]}</span>
        <NotificationTime item={item} />
        <ReadLabel item={item} />
      </div>
      <p className="mt-6 max-w-prose whitespace-pre-line wrap-anywhere text-screen">{details || summary}</p>
      {(booking || ticket || showtime) && (
        <section aria-labelledby="notification-status" className="mt-7 border-y border-aisle py-5">
          <h2 id="notification-status" className="font-semibold">Trạng thái hiện tại</h2>
          <dl className="mt-3 flex flex-wrap gap-x-8 gap-y-3">
            {booking && <div><dt className="mb-1 text-caption text-dust">Đơn đặt vé</dt><dd><StatusBadge status={booking} /></dd></div>}
            {ticket && <div><dt className="mb-1 text-caption text-dust">Vé điện tử</dt><dd><StatusBadge status={ticket} /></dd></div>}
            {showtime && <div><dt className="mb-1 text-caption text-dust">Suất chiếu</dt><dd><StatusBadge status={showtime} labelOverride={showtime === 'ACTIVE' ? 'Đang mở' : undefined} /></dd></div>}
          </dl>
        </section>
      )}
      {markError && (
        <Notice className="mt-6" tone="warning" title="Chưa đánh dấu đã đọc"
          action={<Button variant="secondary" size="sm" onClick={retryMark}>Thử đánh dấu lại</Button>}>
          {markError}
        </Notice>
      )}
      <RelatedActions key={item.id} item={item} />
    </article>
  )
}

function RelatedActions({ item }: { item: Notification }) {
  const [ticketsReady, setTicketsReady] = useState(false)
  const { relatedType, relatedId, currentBookingStatus, currentShowtimeStatus } = item
  const id = encodeURIComponent(relatedId)
  const available = Boolean(relatedId) && !/^ref_\d+$/.test(relatedId)
  const checkTickets = available && relatedType === 'BOOKING' && currentBookingStatus === 'SUCCESS'

  useEffect(() => {
    if (!checkTickets) return
    const controller = new AbortController()
    void getBooking(relatedId, controller.signal)
      .then((booking) => {
        if (!controller.signal.aborted) setTicketsReady(booking.ticketIssuanceStatus === 'READY')
      })
      .catch(() => undefined) // The booking link is still available.
    return () => controller.abort()
  }, [checkTickets, relatedId])

  let action
  if (relatedType === 'PROMOTION' || (relatedType === 'SHOWTIME' && currentShowtimeStatus !== 'ACTIVE')) {
    action = <LinkButton to="/movies">Xem phim đang chiếu</LinkButton>
  } else if (!available) {
    return <p className="mt-6 text-caption text-dust">Không còn liên kết đến nội dung liên quan.</p>
  } else if (relatedType === 'BOOKING') {
    action = <LinkButton id="notification-related-booking" to={`/bookings/${id}`}>Xem chi tiết đơn</LinkButton>
  } else if (relatedType === 'TICKET') {
    action = <LinkButton id="notification-related-ticket" to={`/tickets/${id}`}>Xem vé điện tử</LinkButton>
  } else if (relatedType === 'MOVIE') {
    action = <LinkButton id="notification-related-movie" to={`/movies/${id}`}>Xem chi tiết phim</LinkButton>
  } else if (relatedType === 'SHOWTIME') {
    action = <LinkButton id="notification-related-showtime" to={`/showtimes/${id}/seats`}>Xem suất chiếu</LinkButton>
  }
  return (
    <div className="mt-6 flex flex-wrap gap-3">
      {action}
      {checkTickets && ticketsReady && <LinkButton id="notification-booking-tickets" variant="secondary" to={`/bookings/${id}/tickets`}>Xem vé điện tử</LinkButton>}
    </div>
  )
}
