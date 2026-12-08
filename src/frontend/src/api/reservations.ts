import type { Booking, Hold, Id, MovieDetails, Payment, Quote, Showtime } from '../types/api'
import { apiRequest, generateIdempotencyKey } from './client'
import { getMovieApi, getShowtimeApi } from './discovery'

export interface ShowtimeContext {
  showtime: Showtime
  movie: MovieDetails
}

export async function getShowtimeContext(id: Id, signal?: AbortSignal): Promise<ShowtimeContext> {
  const showtime = await getShowtimeApi(id, signal)
  return { showtime, movie: await getMovieApi(showtime.movieId, signal) }
}

const holdPath = (id: Id) => `/seat-holds/${encodeURIComponent(id)}`

export function createHold(showtimeId: Id, seatIds: Id[], idempotencyKey: string): Promise<Hold> {
  return apiRequest('/seat-holds', { method: 'POST', body: { showtimeId, seatIds }, idempotencyKey })
}

export function getHold(id: Id, signal?: AbortSignal): Promise<Hold> {
  return apiRequest(holdPath(id), { signal })
}

export function releaseHold(id: Id, idempotencyKey: string): Promise<void> {
  return apiRequest(holdPath(id), { method: 'DELETE', idempotencyKey })
}

export function createQuote(
  holdId: Id,
  promotionCode: string | null,
  idempotencyKey = generateIdempotencyKey('quote'),
): Promise<Quote> {
  return apiRequest(`${holdPath(holdId)}/quotes`, {
    method: 'POST',
    body: { promotionCode },
    idempotencyKey,
  })
}

export function createBooking(holdId: Id, quoteId: Id, idempotencyKey: string): Promise<Booking> {
  return apiRequest('/bookings', { method: 'POST', body: { holdId, quoteId }, idempotencyKey })
}

export function getBooking(id: Id, signal?: AbortSignal): Promise<Booking> {
  return apiRequest(`/bookings/${encodeURIComponent(id)}`, { signal })
}

export function initiatePayment(bookingId: Id, idempotencyKey: string, signal?: AbortSignal): Promise<Payment> {
  return apiRequest(`/bookings/${encodeURIComponent(bookingId)}/payments`, {
    method: 'POST', body: {}, idempotencyKey, signal,
  })
}

export function getPayment(id: Id, signal?: AbortSignal): Promise<Payment> {
  return apiRequest(`/payments/${encodeURIComponent(id)}`, { signal })
}
