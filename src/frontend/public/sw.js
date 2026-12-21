// MEDI-CINE Web Push Service Worker (UC20).
//
// Contract rules (docs/api/STATE_AND_EVENTS.md):
// - Never cache /api/v1/* responses or pretend offline payment/admission works.
// - Never mark notifications read from the Service Worker; clicking opens the
//   in-app notification detail page where the authenticated app fetches the
//   latest authoritative state and performs explicit mark-read.

const DEFAULT_TITLE = 'MEDI-CINE'
const DEFAULT_BODY = 'Bạn có thông báo mới từ MEDI-CINE.'
const ICON_PATH = '/favicon-medi-cine.svg'
const NOTIFICATION_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{2,63}$/

self.addEventListener('install', () => {
  self.skipWaiting()
})

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim())
})

function safeString(value, fallback) {
  if (typeof value !== 'string') return fallback
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : fallback
}

function buildNotificationPath(notificationId) {
  if (typeof notificationId === 'string' && NOTIFICATION_ID_PATTERN.test(notificationId)) {
    return `/notifications/${encodeURIComponent(notificationId)}`
  }
  return '/notifications'
}

self.addEventListener('push', (event) => {
  let payload = null
  if (event.data) {
    try {
      payload = event.data.json()
    } catch {
      const text = event.data.text()
      if (text) payload = { summary: text }
    }
  }

  const record = payload && typeof payload === 'object' ? payload : {}
  const notificationId = typeof record.notificationId === 'string' ? record.notificationId.trim() : ''
  const title = safeString(record.title, DEFAULT_TITLE)
  const body = safeString(record.summary, DEFAULT_BODY)
  const tag = notificationId || 'medi-cine-notification'

  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      tag,
      icon: ICON_PATH,
      badge: ICON_PATH,
      data: {
        notificationId,
        type: typeof record.type === 'string' ? record.type : null,
        relatedType: typeof record.relatedType === 'string' ? record.relatedType : null,
        relatedId: typeof record.relatedId === 'string' ? record.relatedId : null,
      },
    }),
  )
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()

  const data = event.notification.data && typeof event.notification.data === 'object'
    ? event.notification.data
    : {}
  const targetPath = buildNotificationPath(data.notificationId)
  const targetUrl = new URL(targetPath, self.location.origin).href

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async (clientList) => {
      for (const client of clientList) {
        if (typeof client.url !== 'string' || !client.url.startsWith(self.location.origin)) {
          continue
        }
        if ('navigate' in client && typeof client.navigate === 'function') {
          try {
            await client.navigate(targetUrl)
          } catch {
            // Focus the existing tab even if navigation is blocked by browser state.
          }
        }
        if ('focus' in client && typeof client.focus === 'function') {
          return client.focus()
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl)
      }
      return undefined
    }),
  )
})
