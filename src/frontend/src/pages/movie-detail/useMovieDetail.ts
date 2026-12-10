import { useEffect, useState } from 'react'
import type { MovieDetails, Showtime } from '../../types/api'
import { ApiHttpError } from '../../api/client'
import { getMovieApi, getSeatMapApi, getShowtimeApi, listAllShowtimesApi } from '../../api/discovery'
import { dateKey } from '../../lib/format'

export interface ShowtimeOption {
  showtime: Showtime
  /** Remaining AVAILABLE seats from getSeatMap. */
  availableSeats: number
  /** No seat left AVAILABLE (UC02 alt 2.2.2.3); the chip is shown disabled with "Hết vé". */
  soldOut: boolean
}

export type MovieDetailState =
  | { status: 'loading' }
  | { status: 'error'; notFound: boolean }
  | { status: 'ready'; movie: MovieDetails; showtimes: ShowtimeOption[]; today: string }

/**
 * Data for screen 2 (UC01): getMovie + listShowtimes({ movieId }),
 * then getShowtime + getSeatMap per showtime to confirm live status and availability
 * without depending on the mock's composite ShowtimeContext.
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
      .then(async ([movieOutcome, showtimesOutcome]) => {
        if (movieOutcome.status === 'rejected') throw movieOutcome.reason
        if (showtimesOutcome.status === 'rejected') throw showtimesOutcome.reason

        const movie = movieOutcome.value as MovieDetails
        const showtimes = showtimesOutcome.value
        let serverTime: string | null = null

        const hydrated = await Promise.all(
          showtimes.map(async (item): Promise<ShowtimeOption | null> => {
            try {
              const [freshShowtime, map] = await Promise.all([
                getShowtimeApi(item.id, controller.signal),
                getSeatMapApi(item.id, controller.signal),
              ])
              if (!serverTime && map.serverTime) serverTime = map.serverTime
              const availableSeats = map.seats.filter((s) => s.state === 'AVAILABLE').length
              const roomName = freshShowtime.roomName?.trim()
                || (freshShowtime.roomId === item.roomId ? item.roomName?.trim() : undefined)
              return {
                showtime: { ...freshShowtime, roomName },
                availableSeats,
                soldOut: availableSeats === 0,
              }
            } catch (error: unknown) {
              // Showtime may have just started or been cancelled between list and detail fetches.
              if (error instanceof ApiHttpError && error.status === 404) return null
              throw error
            }
          }),
        )

        const options = hydrated.filter((o): o is ShowtimeOption => o !== null)
        const today = dateKey(serverTime ?? new Date().toISOString())
        if (alive) setState({ status: 'ready', movie, showtimes: options, today })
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
