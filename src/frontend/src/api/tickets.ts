import type { Id, Ticket, TicketPage, TicketPending } from '../types/api'
import { apiBlob, apiRequest, apiRequestWithMeta } from './client'

export type BookingTicketsResponse =
  | { kind: 'ready'; page: TicketPage }
  | { kind: 'pending'; pending: TicketPending; retryAfterSeconds: number }

export async function listBookingTicketsApi(
  bookingId: Id,
  signal?: AbortSignal,
): Promise<BookingTicketsResponse> {
  const { status, data, retryAfterSeconds } = await apiRequestWithMeta<TicketPage | TicketPending>(
    `/bookings/${encodeURIComponent(bookingId)}/tickets`,
    { signal },
  )

  if (status === 202) {
    const pending = data as TicketPending
    return {
      kind: 'pending',
      pending,
      retryAfterSeconds: Math.min(60, Math.max(1, retryAfterSeconds ?? pending.retryAfterSeconds ?? 3)),
    }
  }

  return { kind: 'ready', page: data as TicketPage }
}

export function getTicketApi(ticketId: Id, signal?: AbortSignal): Promise<Ticket> {
  return apiRequest(`/tickets/${encodeURIComponent(ticketId)}`, { signal })
}

export function getTicketQrImageApi(ticketId: Id, signal?: AbortSignal): Promise<Blob> {
  return apiBlob(`/tickets/${encodeURIComponent(ticketId)}/qr`, 'image/png', signal)
}

export function downloadTicketPdfApi(ticketId: Id, signal?: AbortSignal): Promise<Blob> {
  return apiBlob(`/tickets/${encodeURIComponent(ticketId)}/download`, 'application/pdf', signal)
}
