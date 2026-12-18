import { expect, test } from '@playwright/test'
import type { MovieDetails, Showtime } from '../src/types/api'
import { mockApi } from './support/api'

const movie: MovieDetails = {
  id: 'film', title: 'Phim đông suất', version: 1, genres: ['Hành động'], ageRating: 'T13', supportedFormats: ['2D'],
  averageRating: null, reviewCount: 0, durationMinutes: 100, posterUrl: null, trailerUrl: null, status: 'NOW_SHOWING',
}
const HOUR = 3_600_000
const vietnamDay = (instant: string) => new Date(Date.parse(instant) + 7 * HOUR).toISOString().slice(0, 10)
/** `days` days of `perDay` showtimes, 09:00 Vietnam time onwards. */
const schedule = (firstDay: string, days: number, perDay: number): Showtime[] =>
  Array.from({ length: days * perDay }, (_, i) => {
    const startsAt = new Date(Date.parse(`${firstDay}T02:00:00Z`) + Math.floor(i / perDay) * 24 * HOUR + (i % perDay) * HOUR).toISOString()
    return {
      id: `show-${i}`, movieId: 'film', startsAt, endsAt: startsAt, occupiedUntil: startsAt, format: '2D', version: 1,
      roomId: 'room', roomName: `Phòng ${i}`, cleaningMinutes: 15, layoutVersion: 1, pricingCategory: 'WEEKDAY',
      status: 'ACTIVE', cancellationStatus: 'NONE', availableSeats: i % perDay === 1 ? 0 : 103 - i,
    }
  })

/** Answers like the server: filters by date and movie, then pages by `limit`. */
function serve(items: Showtime[]) {
  return (call: { path: string }) => {
    const url = new URL(call.path, 'http://test')
    const q = url.searchParams
    if (url.pathname === '/movies') return { json: { items: q.get('status') === 'COMING_SOON' ? [] : [movie], nextCursor: null } }
    if (url.pathname === '/movies/film') return { json: movie }
    if (url.pathname === '/movies/film/reviews') return { json: { items: [], nextCursor: null } }
    if (url.pathname !== '/showtimes') return undefined
    const found = items.filter((s) => (!q.get('date') || vietnamDay(s.startsAt) === q.get('date')) && (!q.get('movieId') || s.movieId === q.get('movieId')))
    const from = Number(q.get('cursor') ?? 0)
    const to = from + Number(q.get('limit') ?? 20)
    return { json: { items: found.slice(from, to), nextCursor: to < found.length ? String(to) : null } }
  }
}

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date('2027-03-01T01:00:00Z')) // 08:00 in Vietnam
})

test('a film with 140 showtimes opens with a handful of calls and the server seat counts', async ({ page }) => {
  const api = await mockApi(page, null, serve(schedule('2027-03-01', 14, 10)))
  await page.goto('/movies/film')
  await expect(page.locator('[data-showtime-day]')).toHaveCount(14)
  await expect(page.locator('[data-showtime-time="09:00"]')).toContainText('Còn 103 ghế')
  await expect(page.getByText('Hết vé', { exact: true })).toHaveCount(1)
  await expect(page.locator('[data-showtime-time]')).toHaveCount(9) // the sold-out one is not a link
  await page.locator('[data-showtime-day="2027-03-14"]').click()
  await expect(page.locator('[data-showtime-time="18:00"]')).toBeVisible()
  // 2 list pages, each twice because of StrictMode in development.
  expect(api.to('GET', /^\/showtimes/).length).toBeLessThanOrEqual(4)
  expect(api.to('GET', /^\/showtimes\//)).toHaveLength(0)
  api.expectNoUnexpectedCalls()
})

test('Home reads one day only, and every page of a busy day', async ({ page }) => {
  const api = await mockApi(page, null, serve(schedule('2027-03-01', 3, 13)))
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Suất chiếu hôm nay' })).toBeVisible()
  await expect(page.locator('[data-showtime-time]')).toHaveCount(13)
  for (const call of api.to('GET', /^\/showtimes/)) expect(call.path).toContain('date=2027-03-01')
  api.expectNoUnexpectedCalls()
})

test('Home moves to the nearest day when today has no showtime left', async ({ page }) => {
  await mockApi(page, null, serve(schedule('2027-03-03', 2, 6)))
  await page.goto('/')
  await expect(page.getByText(/Chưa còn suất hôm nay/)).toBeVisible()
  await expect(page.locator('[data-showtime-date="2027-03-03"]')).toHaveCount(6)
  await expect(page.locator('[data-showtime-date="2027-03-04"]')).toHaveCount(0)
})

test('Home says so when nothing is scheduled', async ({ page }) => {
  await mockApi(page, null, serve([]))
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Chưa có suất chiếu mới' })).toBeVisible()
})
