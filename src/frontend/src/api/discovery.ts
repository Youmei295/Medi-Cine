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

const MAX_AUTO_PAGES = 10
const MAX_PAGE_LIMIT = 100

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

/** Collects cursor pages of public movies up to a bounded cap (used by Home rails and genre options). */
export async function listAllMoviesApi(
  params: Omit<ListMoviesParams, 'limit' | 'cursor'> = {},
  signal?: AbortSignal,
): Promise<Movie[]> {
  const items: Movie[] = []
  let cursor: string | null = null
  for (let page = 0; page < MAX_AUTO_PAGES; page += 1) {
    const res = await listMoviesApi({ ...params, limit: MAX_PAGE_LIMIT, cursor }, signal)
    items.push(...res.items)
    if (!res.nextCursor) break
    cursor = res.nextCursor
  }
  return items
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

/** Collects cursor pages of upcoming active showtimes sorted by start time. */
export async function listAllShowtimesApi(
  params: Omit<ListShowtimesParams, 'limit' | 'cursor'> = {},
  signal?: AbortSignal,
): Promise<Showtime[]> {
  const items: Showtime[] = []
  let cursor: string | null = null
  for (let page = 0; page < MAX_AUTO_PAGES; page += 1) {
    const res = await listShowtimesApi({ ...params, limit: MAX_PAGE_LIMIT, cursor }, signal)
    items.push(...res.items)
    if (!res.nextCursor) break
    cursor = res.nextCursor
  }
  return items
}

/** Public single showtime detail (UC01, operationId: getShowtime). */
export function getShowtimeApi(showtimeId: Id, signal?: AbortSignal): Promise<Showtime> {
  return apiRequest<Showtime>(`/showtimes/${encodeURIComponent(showtimeId)}`, { signal })
}

/** Public seat map snapshot (operationId: getSeatMap), used to determine seat availability. */
export function getSeatMapApi(showtimeId: Id, signal?: AbortSignal): Promise<SeatMap> {
  return apiRequest<SeatMap>(`/showtimes/${encodeURIComponent(showtimeId)}/seats`, { signal })
}
