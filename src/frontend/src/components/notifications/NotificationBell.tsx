import { useEffect, useState } from 'react'
import { Link, useLocation } from 'react-router'
import { listNotificationsApi } from '../../api/notifications'

const COUNT_LIMIT = 100
const POLL_MS = 60_000

async function loadUnreadCount(signal: AbortSignal) {
  const first = await listNotificationsApi({ read: false, limit: 1 }, signal)
  if (first.unreadCount !== undefined) return { count: first.unreadCount, capped: false }
  if (!first.nextCursor) return { count: first.items.length, capped: false }

  const legacy = await listNotificationsApi({ read: false, limit: COUNT_LIMIT }, signal)
  return { count: legacy.nextCursor ? COUNT_LIMIT : legacy.items.length, capped: Boolean(legacy.nextCursor) }
}

export function NotificationBell({ revision }: { revision: number }) {
  const { key, pathname } = useLocation()
  const [unread, setUnread] = useState({ count: 0, capped: false })

  useEffect(() => {
    let request: AbortController | undefined
    const refresh = () => {
      if (document.hidden || request) return
      const controller = new AbortController()
      request = controller
      void loadUnreadCount(controller.signal)
        .then((count) => {
          if (!controller.signal.aborted) setUnread(count)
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
  const badge = unread.count >= COUNT_LIMIT ? '99+' : unread.count
  const label = unread.capped ? 'hơn 99 chưa đọc' : `${unread.count} chưa đọc`
  return (
    <Link
      id="header-notifications"
      to="/notifications"
      aria-label={unread.count ? `Thông báo, ${label}` : 'Thông báo'}
      aria-current={active ? 'page' : undefined}
      title="Thông báo"
      className={`relative grid size-11 shrink-0 place-items-center rounded-control hover:text-screen ${active ? 'text-screen ring-1 ring-seat-line' : 'text-dust'}`}
    >
      <svg aria-hidden="true" viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
        <path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9m-8 12a2 2 0 0 0 4 0" />
      </svg>
      {unread.count > 0 && (
        <span aria-hidden="true" className="absolute -right-1 top-0 min-w-4 rounded-full bg-screen px-1 text-center text-xs font-bold leading-4 tabular text-house">
          {badge}
        </span>
      )}
    </Link>
  )
}
