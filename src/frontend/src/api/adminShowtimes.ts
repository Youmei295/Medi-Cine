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
import { apiRequest, generateIdempotencyKey } from './client'

export interface ListAdminShowtimesParams {
  limit?: number
  cursor?: string | null
  movieId?: Id
  roomId?: Id
  date?: string
  format?: ScreenFormat
  status?: ShowtimeStatus
}

const MAX_REF_PAGES = 10

/** Admin showtime list (UC09, operationId: listAdminShowtimes). */
export function listAdminShowtimesApi(
  params: ListAdminShowtimesParams = {},
  signal?: AbortSignal,
): Promise<CursorPage<Showtime>> {
  return apiRequest<CursorPage<Showtime>>('/admin/showtimes', {
    query: {
      limit: params.limit,
      cursor: params.cursor ?? undefined,
      movieId: params.movieId || undefined,
      roomId: params.roomId || undefined,
      date: params.date || undefined,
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

/** Loads all admin movies for scheduler labels and dropdowns. */
export async function listReferenceMoviesApi(signal?: AbortSignal): Promise<Movie[]> {
  const items: Movie[] = []
  let cursor: string | null = null
  for (let i = 0; i < MAX_REF_PAGES; i += 1) {
    const page: CursorPage<Movie> = await apiRequest<CursorPage<Movie>>('/admin/movies', {
      query: { limit: 100, cursor: cursor ?? undefined },
      signal,
    })
    items.push(...page.items)
    if (!page.nextCursor) break
    cursor = page.nextCursor
  }
  return items
}

/** Loads all admin rooms for scheduler labels and dropdowns. */
export async function listReferenceRoomsApi(signal?: AbortSignal): Promise<Room[]> {
  const items: Room[] = []
  let cursor: string | null = null
  for (let i = 0; i < MAX_REF_PAGES; i += 1) {
    const page: CursorPage<Room> = await apiRequest<CursorPage<Room>>('/admin/rooms', {
      query: { limit: 100, cursor: cursor ?? undefined },
      signal,
    })
    items.push(...page.items)
    if (!page.nextCursor) break
    cursor = page.nextCursor
  }
  return items
}
