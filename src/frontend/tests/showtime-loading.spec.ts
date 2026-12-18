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

test('movie page groups slots by part of the day and names few, sold-out and early ones', async ({ page }) => {
  const shows = schedule('2027-03-02', 1, 10).map((s, i) => (i === 2 ? { ...s, availableSeats: 9 } : s))
  const credited = { ...movie, releaseDate: '2027-03-05', directors: ['Đạo Diễn Một'], cast: ['Diễn Viên Một', 'Diễn Viên Hai'], durationMinutes: null }
  const answer = serve(shows)
  const api = await mockApi(page, null, (call) => (call.path === '/movies/film' ? { json: credited } : answer(call)))
  await page.goto('/movies/film')
  const section = page.getByRole('region', { name: 'Lịch chiếu' })
  await expect(section.getByRole('heading', { level: 3 })).toHaveText([/^Sáng/, /^Chiều/, /^Tối/])
  await expect(section.locator('[data-showtime-time="11:00"]')).toContainText('Chỉ còn 9 ghế')
  await expect(section.getByText('Hết vé', { exact: true })).toHaveCount(1)
  await expect(section.locator('[data-showtime-time="10:00"]')).toHaveCount(0)
  await expect(section.getByText('Suất chiếu sớm. Phim khởi chiếu chính thức ngày 05/03/2027.')).toBeVisible()
  await expect(page.getByText('Thời lượng đang cập nhật')).toBeVisible()
  await expect(page.getByText('Diễn Viên Một, Diễn Viên Hai')).toBeVisible()
  await expect(page.getByText('Từ đủ 13 tuổi trở lên')).toBeVisible()
  api.expectNoUnexpectedCalls()
})

test('a day opened from a link is in view on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await mockApi(page, null, serve(schedule('2027-03-01', 14, 2)))
  await page.goto('/movies/film?date=2027-03-12')
  const day = page.locator('[data-showtime-day="2027-03-12"]')
  await expect(day).toHaveAttribute('aria-pressed', 'true')
  await expect.poll(async () => { const box = await day.boundingBox(); return !!box && box.x >= 0 && box.x + box.width <= 390 }).toBe(true)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
})

test('Home reads one day only, and every page of a busy day', async ({ page }) => {
  const api = await mockApi(page, null, serve(schedule('2027-03-01', 3, 13)))
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Suất chiếu hôm nay' })).toBeVisible()
  // The slide prints five and says how many there are (D37).
  await expect(page.getByText('5 trong 13 suất')).toBeVisible()
  await expect(page.locator('[data-showtime-time]')).toHaveCount(5)
  for (const call of api.to('GET', /^\/showtimes/)) expect(call.path).toContain('date=2027-03-01')
  api.expectNoUnexpectedCalls()
})

test('Home moves to the nearest day when today has no showtime left', async ({ page }) => {
  await mockApi(page, null, serve(schedule('2027-03-03', 2, 6)))
  await page.goto('/')
  await expect(page.getByText(/Chưa còn suất hôm nay/)).toBeVisible()
  await expect(page.getByText('5 trong 6 suất')).toBeVisible()
  await expect(page.locator('[data-showtime-date="2027-03-03"]')).toHaveCount(5)
  await expect(page.locator('[data-showtime-date="2027-03-04"]')).toHaveCount(0)
})

test('Home says so when nothing is scheduled', async ({ page }) => {
  await mockApi(page, null, serve([]))
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Chưa có suất chiếu mới' })).toBeVisible()
})
