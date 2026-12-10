import { useEffect, useState } from 'react'
import { Link, useLocation } from 'react-router'
import { listNotificationsApi } from '../../api/notifications'

const COUNT_LIMIT = 100
const POLL_MS = 60_000

export function NotificationBell({ revision }: { revision: number }) {
  const { key, pathname } = useLocation()
  const [unread, setUnread] = useState(0)

  useEffect(() => {
    let request: AbortController | undefined
    const refresh = () => {
      if (document.hidden || request) return
      const controller = new AbortController()
      request = controller
      void listNotificationsApi({ read: false, limit: COUNT_LIMIT }, controller.signal)
        .then(({ items, nextCursor }) => {
          if (!controller.signal.aborted) setUnread(nextCursor ? COUNT_LIMIT : items.length)
        })
        .catch(() => undefined) // Keep the last confirmed count through a temporary outage.
        .finally(() => {
          if (request === controller) request = undefined
        })
    }

    const onVisibility = () => {
      if (document.hidden) {
        request?.abort()
        request = undefined
      } else {
        refresh()
      }
    }
    refresh()
    const interval = window.setInterval(refresh, POLL_MS)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      request?.abort()
      window.clearInterval(interval)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [key, revision])

  const active = pathname === '/notifications' || pathname.startsWith('/notifications/')
  const badge = unread >= COUNT_LIMIT ? '99+' : unread
  const label = unread >= COUNT_LIMIT ? 'hơn 99 chưa đọc' : `${unread} chưa đọc`
  return (
    <Link
      to="/notifications"
      aria-label={unread ? `Thông báo, ${label}` : 'Thông báo'}
      aria-current={active ? 'page' : undefined}
      title="Thông báo"
      className={`relative grid size-11 shrink-0 place-items-center rounded-control hover:text-screen ${active ? 'text-screen ring-1 ring-seat-line' : 'text-dust'}`}
    >
      <svg aria-hidden="true" viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
        <path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9m-8 12a2 2 0 0 0 4 0" />
      </svg>
      {unread > 0 && (
        <span aria-hidden="true" className="absolute -right-1 top-0 min-w-4 rounded-full bg-screen px-1 text-center text-xs font-bold leading-4 tabular text-house">
          {badge}
        </span>
      )}
    </Link>
  )
}
