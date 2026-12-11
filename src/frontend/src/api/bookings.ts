import type { Booking, BookingStatus, CursorPage } from '../types/api'
import { apiRequest } from './client'

export interface BookingHistoryQuery {
  status?: BookingStatus
  cursor?: string
  limit?: number
}

/**
 * listBookings (GET /me/bookings, UC11): the signed-in customer's own bookings,
 * newest first. Read-only: it never expires or changes a booking.
 */
export function listMyBookings(query: BookingHistoryQuery = {}, signal?: AbortSignal): Promise<CursorPage<Booking>> {
  const params = new URLSearchParams({ limit: String(query.limit ?? 20) })
  if (query.status) params.set('status', query.status)
  if (query.cursor) params.set('cursor', query.cursor)
  return apiRequest(`/me/bookings?${params}`, { signal })
}
