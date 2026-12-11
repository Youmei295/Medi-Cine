import type { CursorPage, Id, Movie, MovieDetails, MovieInput, MovieUpdate } from '../types/api'
import { apiRequest, generateIdempotencyKey } from './client'

export interface ListAdminMoviesParams {
  limit?: number
  cursor?: string | null
}

/**
 * Admin movie list (UC07, operationId: listAdminMovies).
 * Backend only accepts `limit` and `cursor` on `/admin/movies`.
 */
export function listAdminMoviesApi(
  params: ListAdminMoviesParams = {},
  signal?: AbortSignal,
): Promise<CursorPage<Movie>> {
  return apiRequest<CursorPage<Movie>>('/admin/movies', {
    query: {
      limit: params.limit,
      cursor: params.cursor ?? undefined,
    },
    signal,
  })
}

/** Admin movie detail (UC07, operationId: getAdminMovie). */
export function getAdminMovieApi(movieId: Id, signal?: AbortSignal): Promise<MovieDetails> {
  return apiRequest<MovieDetails>(`/admin/movies/${encodeURIComponent(movieId)}`, { signal })
}

/** Create movie (UC07, operationId: createMovie). */
export function createMovieApi(input: MovieInput, idempotencyKey?: string): Promise<Movie> {
  return apiRequest<Movie>('/admin/movies', {
    method: 'POST',
    body: input,
    idempotencyKey: idempotencyKey ?? generateIdempotencyKey('mv_create'),
  })
}

/** Update or soft-deactivate movie (UC07, operationId: updateMovie). */
export function updateMovieApi(movieId: Id, input: MovieUpdate, idempotencyKey?: string): Promise<Movie> {
  return apiRequest<Movie>(`/admin/movies/${encodeURIComponent(movieId)}`, {
    method: 'PATCH',
    body: input,
    idempotencyKey: idempotencyKey ?? generateIdempotencyKey('mv_update'),
  })
}
