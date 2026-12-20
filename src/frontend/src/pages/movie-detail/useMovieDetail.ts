import { useEffect, useState } from 'react'
import type { MovieDetails, Showtime } from '../../types/api'
import { ApiHttpError } from '../../api/client'
import { getMovieApi, listAllShowtimesApi } from '../../api/discovery'
import { dateKey } from '../../lib/format'

export interface ShowtimeOption {
  showtime: Showtime
  /** Free seats from the showtime list; null when the server does not send the count. */
  availableSeats: number | null
  /** No seat left (UC02 alt 2.2.2.3); the chip is shown disabled with "Hết vé". */
  soldOut: boolean
}

export type MovieDetailState =
  | { status: 'loading' }
  | { status: 'error'; notFound: boolean }
  | { status: 'ready'; movie: MovieDetails; showtimes: ShowtimeOption[]; today: string }

/**
 * Data for screen 2 (UC01): getMovie + listShowtimes({ movieId }), which carries the
 * free-seat count of each showtime. The seat map re-checks the showtime on the next screen.
 */
export function useMovieDetail(movieId: string): [MovieDetailState, () => void] {
  const [attempt, setAttempt] = useState(0)
  // Each result is tagged with the load it answers; an older one reads as loading.
  const key = `${movieId}#${attempt}`
  const [result, setResult] = useState<{ key: string; state: MovieDetailState } | null>(null)

  useEffect(() => {
    let alive = true
    const controller = new AbortController()
    const setState = (state: MovieDetailState) => setResult({ key, state })

    Promise.allSettled([
      getMovieApi(movieId, controller.signal),
      listAllShowtimesApi({ movieId }, controller.signal),
    ])
      .then(([movieOutcome, showtimesOutcome]) => {
        // The movie's own error wins: a 404 there means "not found", not "try again".
        if (movieOutcome.status === 'rejected') throw movieOutcome.reason
        if (showtimesOutcome.status === 'rejected') throw showtimesOutcome.reason
        const showtimes = showtimesOutcome.value.map((showtime): ShowtimeOption => {
          const availableSeats = showtime.availableSeats ?? null
          return { showtime, availableSeats, soldOut: availableSeats === 0 }
        })
        if (alive) setState({ status: 'ready', movie: movieOutcome.value, showtimes, today: dateKey(new Date()) })
      })
      .catch((error: unknown) => {
        if (alive) {
          setState({ status: 'error', notFound: error instanceof ApiHttpError && error.status === 404 })
        }
      })

    return () => {
      alive = false
      controller.abort()
    }
  }, [movieId, key])

  const state: MovieDetailState = result?.key === key ? result.state : { status: 'loading' }
  return [state, () => setAttempt((n) => n + 1)]
}
