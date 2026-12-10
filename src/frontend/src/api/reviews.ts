import type { CursorPage, Id, Review, ReviewEligibility, ReviewInput } from '../types/api'
import { apiRequest, generateIdempotencyKey } from './client'

/** Public reviews of a movie, newest first (UC01/UC14, operationId: listMovieReviews). */
export function listMovieReviewsApi(
  movieId: Id,
  params: { limit?: number; cursor?: string | null } = {},
  signal?: AbortSignal,
): Promise<CursorPage<Review>> {
  return apiRequest<CursorPage<Review>>(`/movies/${encodeURIComponent(movieId)}/reviews`, {
    query: { limit: params.limit, cursor: params.cursor ?? undefined },
    token: null,
    signal,
  })
}

/** Whether the signed-in customer may review the movie now (UC14, operationId: getReviewEligibility). */
export function getReviewEligibilityApi(movieId: Id, signal?: AbortSignal): Promise<ReviewEligibility> {
  return apiRequest<ReviewEligibility>(`/movies/${encodeURIComponent(movieId)}/review-eligibility`, { signal })
}

/**
 * Submit a rating and optional text (UC14, operationId: submitMovieReview). The server rechecks
 * eligibility; reuse the same key only for an exact retry of the same payload.
 */
export function submitMovieReviewApi(movieId: Id, input: ReviewInput, idempotencyKey?: string): Promise<Review> {
  return apiRequest<Review>(`/movies/${encodeURIComponent(movieId)}/reviews`, {
    method: 'POST',
    body: input,
    idempotencyKey: idempotencyKey ?? generateIdempotencyKey('review'),
  })
}
