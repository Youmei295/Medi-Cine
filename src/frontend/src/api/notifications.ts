import type { CursorPage, Id, Notification } from '../types/api'
import { apiRequest } from './client'

const inboxPath = '/me/notifications'

export function listNotificationsApi(
  params: { read?: boolean; limit?: number; cursor?: string } = {},
  signal?: AbortSignal,
): Promise<CursorPage<Notification>> {
  return apiRequest(inboxPath, { query: params, signal })
}

export function getNotificationApi(id: Id, signal?: AbortSignal): Promise<Notification> {
  return apiRequest(`${inboxPath}/${encodeURIComponent(id)}`, { signal })
}

export function markNotificationReadApi(id: Id, idempotencyKey: string, signal?: AbortSignal): Promise<Notification> {
  return apiRequest(`${inboxPath}/${encodeURIComponent(id)}/read`, { method: 'PUT', idempotencyKey, signal })
}
