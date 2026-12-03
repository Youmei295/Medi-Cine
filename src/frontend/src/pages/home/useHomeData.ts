import { useCallback, useEffect, useState } from 'react'
import type { MovieDetails, Showtime } from '../../types/api'
import { listAllMoviesApi, listAllShowtimesApi } from '../../api/discovery'
import { dateKey } from '../../lib/format'
import { byNewestRelease, bySoonestRelease } from '../../lib/movieOrder'

export interface MovieOfDay {
  movie: MovieDetails
  /** This movie's remaining showtimes on `HomeData.day`. */
  showtimes: Showtime[]
}

export interface HomeData {
  /**
   * Hero (D25): every NOW_SHOWING movie with a showtime still to come today.
   * When today has none left, the nearest day that has some.
   */
  showing: MovieOfDay[]
  /** Vietnam calendar day of `showing`, "YYYY-MM-DD"; null when nothing is scheduled. */
  day: string | null
  isToday: boolean
  nowShowing: MovieDetails[]
  comingSoon: MovieDetails[]
}

/** Movies on the first day that still has showtimes; newest release first, then earliest showtime. */
function moviesOfDay(nowShowing: MovieDetails[], upcoming: Showtime[]): { day: string | null; showing: MovieOfDay[] } {
  const nowIds = new Set(nowShowing.map((m) => m.id))
  const eligible = upcoming.filter((s) => nowIds.has(s.movieId))
  if (eligible.length === 0) return { day: null, showing: [] }
  const day = dateKey(eligible[0].startsAt) // listShowtimes is sorted ascending by startsAt
  const showing = nowShowing
    .map((movie) => ({
      movie,
      showtimes: eligible.filter((s) => s.movieId === movie.id && dateKey(s.startsAt) === day),
    }))
    .filter((m) => m.showtimes.length > 0)
    .sort(
      (a, b) =>
        (b.movie.releaseDate ?? '').localeCompare(a.movie.releaseDate ?? '') ||
        a.showtimes[0].startsAt.localeCompare(b.showtimes[0].startsAt),
    )
  return { day, showing }
}

export type HomeState = { status: 'loading' } | { status: 'error' } | { status: 'ready'; data: HomeData }

/**
 * Data for screen 0 (Home, UC01): listMovies + listShowtimes only.
 * Returns the state and a retry; a failed load is shown, never left loading.
 */
export function useHomeData(): [HomeState, () => void] {
  const [attempt, setAttempt] = useState(0)
  const [result, setResult] = useState<{ attempt: number; state: HomeState } | null>(null)

  useEffect(() => {
    let alive = true
    const controller = new AbortController()
    Promise.all([
      listAllMoviesApi({ status: 'NOW_SHOWING' }, controller.signal),
      listAllMoviesApi({ status: 'COMING_SOON' }, controller.signal),
      listAllShowtimesApi({}, controller.signal),
    ])
      .then(([now, soon, upcoming]) => {
        if (!alive) return
        const nowShowing = (now as MovieDetails[]).slice().sort(byNewestRelease)
        const comingSoon = (soon as MovieDetails[]).slice().sort(bySoonestRelease)
        const { day, showing } = moviesOfDay(nowShowing, upcoming)
        const data = { showing, day, isToday: day === dateKey(new Date().toISOString()), nowShowing, comingSoon }
        setResult({ attempt, state: { status: 'ready', data } })
      })
      .catch(() => alive && setResult({ attempt, state: { status: 'error' } }))
    return () => {
      alive = false
      controller.abort()
    }
  }, [attempt])

  const retry = useCallback(() => setAttempt((n) => n + 1), [])
  // A new attempt shows the loading state until its own result arrives.
  return [result?.attempt === attempt ? result.state : { status: 'loading' }, retry]
}
