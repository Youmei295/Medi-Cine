import type { CursorPage, Id, Movie, MovieDetails, ScreenFormat, SeatMap, Showtime } from '../types/api'
import { apiRequest } from './client'

export type PublicMovieStatus = 'NOW_SHOWING' | 'COMING_SOON'

export interface ListMoviesParams {
  limit?: number
  cursor?: string | null
  search?: string
  genre?: string
  status?: PublicMovieStatus
}

export interface ListShowtimesParams {
  limit?: number
  cursor?: string | null
  movieId?: Id
  roomId?: Id
  date?: string
  format?: ScreenFormat
}

const MAX_PAGE_LIMIT = 100

/** Reads every cursor page: a busy schedule is never cut short, and a repeated cursor fails instead of looping. */
async function collectPages<T extends { id: Id }>(
  load: (cursor: string | null) => Promise<CursorPage<T>>,
): Promise<T[]> {
  const items = new Map<Id, T>()
  const seen = new Set<string>()
  let cursor: string | null = null
  do {
    const page: CursorPage<T> = await load(cursor)
    page.items.forEach((item) => items.set(item.id, item))
    cursor = page.nextCursor
    if (cursor && seen.has(cursor)) throw new Error('Repeated page cursor')
    if (cursor) seen.add(cursor)
  } while (cursor)
  return [...items.values()]
}

/**
 * Public movie catalogue (UC01, operationId: listMovies).
 * Trims empty filter strings so the backend never rejects whitespace with 400 INVALID_QUERY.
 */
export function listMoviesApi(params: ListMoviesParams = {}, signal?: AbortSignal): Promise<CursorPage<Movie>> {
  const search = params.search?.trim() || undefined
  const genre = params.genre?.trim() || undefined
  return apiRequest<CursorPage<Movie>>('/movies', {
    query: {
      limit: params.limit,
      cursor: params.cursor ?? undefined,
      search,
      genre,
      status: params.status,
    },
    signal,
  })
}

/** Every public movie matching the filters (Home rails, catalogue counts and genre options). */
export function listAllMoviesApi(
  params: Omit<ListMoviesParams, 'limit' | 'cursor'> = {},
  signal?: AbortSignal,
): Promise<Movie[]> {
  return collectPages((cursor) => listMoviesApi({ ...params, limit: MAX_PAGE_LIMIT, cursor }, signal))
}

/** Public movie detail (UC01, operationId: getMovie). */
export function getMovieApi(movieId: Id, signal?: AbortSignal): Promise<MovieDetails> {
  return apiRequest<MovieDetails>(`/movies/${encodeURIComponent(movieId)}`, { signal })
}

/** Public upcoming active showtimes (UC01, operationId: listShowtimes). */
export function listShowtimesApi(
  params: ListShowtimesParams = {},
  signal?: AbortSignal,
): Promise<CursorPage<Showtime>> {
  return apiRequest<CursorPage<Showtime>>('/showtimes', {
    query: {
      limit: params.limit,
      cursor: params.cursor ?? undefined,
      movieId: params.movieId || undefined,
      roomId: params.roomId || undefined,
      date: params.date || undefined,
      format: params.format,
    },
    signal,
  })
}

/**
 * Every upcoming active showtime matching the filters, sorted by start time.
 * Pass `date` or `movieId` where the screen allows it: the whole schedule runs to thousands of rows.
 */
export function listAllShowtimesApi(
  params: Omit<ListShowtimesParams, 'limit' | 'cursor'> = {},
  signal?: AbortSignal,
): Promise<Showtime[]> {
  return collectPages((cursor) => listShowtimesApi({ ...params, limit: MAX_PAGE_LIMIT, cursor }, signal))
}

/** Public single showtime detail (UC01, operationId: getShowtime). */
export function getShowtimeApi(showtimeId: Id, signal?: AbortSignal): Promise<Showtime> {
  return apiRequest<Showtime>(`/showtimes/${encodeURIComponent(showtimeId)}`, { signal })
}

/** Public seat map snapshot (operationId: getSeatMap), used to determine seat availability. */
export function getSeatMapApi(showtimeId: Id, signal?: AbortSignal): Promise<SeatMap> {
  return apiRequest<SeatMap>(`/showtimes/${encodeURIComponent(showtimeId)}/seats`, { signal })
}
