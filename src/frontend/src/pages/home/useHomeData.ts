import { useCallback, useEffect, useState } from 'react'
import type { CursorPage, MovieDetails, Showtime } from '../../types/api'
import { listAllMoviesApi, listAllShowtimesApi, listShowtimesApi } from '../../api/discovery'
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

/** Movies of one day with their showtimes; newest release first, then earliest showtime. */
function moviesOfDay(nowShowing: MovieDetails[], ofDay: Showtime[]): MovieOfDay[] {
  return nowShowing
    .map((movie) => ({ movie, showtimes: ofDay.filter((s) => s.movieId === movie.id) }))
    .filter((m) => m.showtimes.length > 0)
    .sort(
      (a, b) =>
        (b.movie.releaseDate ?? '').localeCompare(a.movie.releaseDate ?? '') ||
        a.showtimes[0].startsAt.localeCompare(b.showtimes[0].startsAt),
    )
}

/** The nearest day with a showtime of a movie on release; null when nothing is scheduled. */
async function nearestDay(nowIds: ReadonlySet<string>, signal: AbortSignal): Promise<string | null> {
  let cursor: string | null = null
  do {
    const page: CursorPage<Showtime> = await listShowtimesApi({ limit: 100, cursor }, signal)
    const next = page.items.find((s) => nowIds.has(s.movieId)) // sorted by start time
    if (next) return dateKey(next.startsAt)
    cursor = page.nextCursor
  } while (cursor)
  return null
}

async function loadHome(signal: AbortSignal): Promise<HomeData> {
  const today = dateKey(new Date())
  const [now, soon, todayShowtimes] = await Promise.all([
    listAllMoviesApi({ status: 'NOW_SHOWING' }, signal),
    listAllMoviesApi({ status: 'COMING_SOON' }, signal),
    listAllShowtimesApi({ date: today }, signal),
  ])
  const nowShowing = now.sort(byNewestRelease)
  const comingSoon = soon.sort(bySoonestRelease)
  let day: string | null = today
  let showing = moviesOfDay(nowShowing, todayShowtimes)
  if (showing.length === 0) {
    day = await nearestDay(new Set(nowShowing.map((m) => m.id)), signal)
    showing = day ? moviesOfDay(nowShowing, await listAllShowtimesApi({ date: day }, signal)) : []
  }
  return { showing, day, isToday: day === today, nowShowing, comingSoon }
}

export type HomeState = { status: 'loading' } | { status: 'error' } | { status: 'ready'; data: HomeData }

/**
 * Data for screen 0 (Home, UC01): listMovies + one day of listShowtimes.
 * Returns the state and a retry; a failed load is shown, never left loading.
 */
export function useHomeData(): [HomeState, () => void] {
  const [attempt, setAttempt] = useState(0)
  const [result, setResult] = useState<{ attempt: number; state: HomeState } | null>(null)

  useEffect(() => {
    let alive = true
    const controller = new AbortController()
    loadHome(controller.signal)
      .then((data) => alive && setResult({ attempt, state: { status: 'ready', data } }))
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
