import type {
  CancellationImpact,
  CancelShowtimeInput,
  CursorPage,
  Id,
  Movie,
  Room,
  ScreenFormat,
  Showtime,
  ShowtimeInput,
  ShowtimeStatus,
  ShowtimeUpdate,
} from '../types/api'
import { collectPages } from './adminPromotions'
import { apiRequest, generateIdempotencyKey } from './client'

export interface ListAdminShowtimesParams {
  limit?: number
  cursor?: string | null
  movieId?: Id
  roomId?: Id
  date?: string
  windowDays?: number
  format?: ScreenFormat
  status?: ShowtimeStatus
}

interface SchedulePage extends CursorPage<Showtime> {
  cleaningMinutes: number | null
  serverTime: string
}

/** Admin showtime list (UC09, operationId: listAdminShowtimes). */
export function listAdminShowtimesApi(
  params: ListAdminShowtimesParams = {},
  signal?: AbortSignal,
): Promise<SchedulePage> {
  return apiRequest<SchedulePage>('/admin/showtimes', {
    query: {
      limit: params.limit,
      cursor: params.cursor ?? undefined,
      movieId: params.movieId || undefined,
      roomId: params.roomId || undefined,
      date: params.date || undefined,
      windowDays: params.windowDays,
      format: params.format,
      status: params.status,
    },
    signal,
  })
}

/** Admin showtime detail (UC09, operationId: getAdminShowtime). */
export function getAdminShowtimeApi(showtimeId: Id, signal?: AbortSignal): Promise<Showtime> {
  return apiRequest<Showtime>(`/admin/showtimes/${encodeURIComponent(showtimeId)}`, { signal })
}

/** Create showtime (UC09, operationId: createShowtime). */
export function createShowtimeApi(input: ShowtimeInput, idempotencyKey?: string): Promise<Showtime> {
  return apiRequest<Showtime>('/admin/showtimes', {
    method: 'POST',
    body: input,
    idempotencyKey: idempotencyKey ?? generateIdempotencyKey('st_create'),
  })
}

/** Update showtime (UC09, operationId: updateShowtime). */
export function updateShowtimeApi(
  showtimeId: Id,
  input: ShowtimeUpdate,
  idempotencyKey?: string,
): Promise<Showtime> {
  return apiRequest<Showtime>(`/admin/showtimes/${encodeURIComponent(showtimeId)}`, {
    method: 'PATCH',
    body: input,
    idempotencyKey: idempotencyKey ?? generateIdempotencyKey('st_update'),
  })
}

/** Pre-cancellation impact snapshot (UC09, operationId: getCancellationImpact). Requires SHOWTIME_CANCEL permission. */
export function getCancellationImpactApi(showtimeId: Id, signal?: AbortSignal): Promise<CancellationImpact> {
  return apiRequest<CancellationImpact>(`/admin/showtimes/${encodeURIComponent(showtimeId)}/cancellation-impact`, {
    signal,
  })
}

/** Confirm showtime cancellation (UC09, operationId: cancelShowtime, returns 202 Accepted). */
export function cancelShowtimeApi(
  showtimeId: Id,
  input: CancelShowtimeInput,
  idempotencyKey?: string,
): Promise<Showtime> {
  return apiRequest<Showtime>(`/admin/showtimes/${encodeURIComponent(showtimeId)}/cancellations`, {
    method: 'POST',
    body: input,
    idempotencyKey: idempotencyKey ?? generateIdempotencyKey('st_cancel'),
  })
}

export function listReferenceMoviesApi(signal?: AbortSignal) {
  return collectPages((cursor) => apiRequest<CursorPage<Movie>>('/admin/movies', {
    query: { limit: 100, cursor }, signal,
  }))
}

export function listReferenceRoomsApi(signal?: AbortSignal) {
  return collectPages((cursor) => apiRequest<CursorPage<Room>>('/admin/rooms', {
    query: { limit: 100, cursor }, signal,
  }))
}

export async function loadSchedule(date: string, windowDays: number, signal: AbortSignal) {
  const meta: { cleaning: number | null; clockOffset: number } = { cleaning: null, clockOffset: 0 }
  const items = await collectPages(async (cursor) => {
    const page = await listAdminShowtimesApi({
      date, windowDays: date ? windowDays : undefined, limit: 100, cursor,
    }, signal)
    if (!cursor) {
      meta.cleaning = page.cleaningMinutes ?? null
      if (Number.isFinite(Date.parse(page.serverTime))) meta.clockOffset = Date.parse(page.serverTime) - Date.now()
    }
    return page
  })
  return { items, ...meta }
}
