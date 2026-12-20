import { expect, test, type Page } from '@playwright/test'
import type { MovieDetails, Showtime } from '../src/types/api'
import { matchesShowtime, nearestDayWith, readShowDate } from '../src/lib/showtimeFilters'
import { apiError, mockApi } from './support/api'

test.use({ timezoneId: 'America/Los_Angeles' })

const day = '2027-01-02'
const movies: MovieDetails[] = ['Alpha', 'Bravo'].map((id) => ({
  id, title: id, version: 1, genres: ['Hành động'], ageRating: 'T13', supportedFormats: ['2D', 'IMAX'],
  averageRating: null, reviewCount: 0, durationMinutes: 100, posterUrl: null, trailerUrl: null, status: 'NOW_SHOWING',
}))
const show = (id: string, movieId: string, startsAt: string, format: Showtime['format']): Showtime => ({
  id, movieId, startsAt, format, version: 1, roomId: 'room', roomName: 'Phòng 1', endsAt: startsAt, occupiedUntil: startsAt,
  cleaningMinutes: 15, layoutVersion: 1, pricingCategory: 'EARLY', status: 'ACTIVE', cancellationStatus: 'NONE', availableSeats: 20,
})
const shows = [
  show('a-morning', 'Alpha', '2027-01-01T23:00:00Z', '2D'), // Jan 2, 06:00 Vietnam
  show('b-noon', 'Bravo', '2027-01-02T05:00:00Z', 'IMAX'), // 12:00
  show('b-evening', 'Bravo', '2027-01-02T11:00:00Z', 'IMAX'), // 18:00
  show('a-next-day', 'Alpha', '2027-01-03T11:00:00Z', 'IMAX'),
]

async function stub(page: Page, fail: () => boolean = () => false) {
  return mockApi(page, null, (call) => {
    const url = new URL(call.path, 'http://test')
    if (url.pathname === '/movies') return { json: { items: movies, nextCursor: null } }
    if (url.pathname === '/showtimes') {
      if (fail()) return apiError(503, 'SERVICE_UNAVAILABLE', 'Unavailable')
      const selected = shows.filter((s) => !url.searchParams.get('movieId') || s.movieId === url.searchParams.get('movieId'))
      // Return both dates; client also verifies date/format/time against the same showtime.
      return { json: url.searchParams.has('cursor') ? { items: selected.slice(1), nextCursor: null } : { items: selected.slice(0, 1), nextCursor: 'next' } }
    }
    const movie = movies.find((movie) => url.pathname === `/movies/${movie.id}`)
    if (movie) return { json: movie }
    if (/\/movies\/[^/]+\/reviews$/.test(url.pathname)) return { json: { items: [], nextCursor: null } }
    return undefined
  })
}

test('Vietnam date and time boundaries, invalid dates, cancelled showtimes', () => {
  for (const [instant, date, slot] of [
    ['2027-01-01T17:00:00Z', day, 'morning'], // Vietnam midnight
    ['2027-01-02T04:59:00Z', day, 'morning'],
    ['2027-01-02T05:00:00Z', day, 'afternoon'],
    ['2027-01-02T10:59:00Z', day, 'afternoon'],
    ['2027-01-02T11:00:00Z', day, 'evening'],
    ['2027-01-02T16:59:00Z', day, 'evening'],
  ] as const) {
    const item = show('test', 'Alpha', instant, '2D')
    expect(matchesShowtime(item, date, slot)).toBe(true)
    expect(matchesShowtime(item, date, slot, ['IMAX'])).toBe(false)
  }
  expect(matchesShowtime({ ...shows[0], status: 'CANCELLED' }, day, '')).toBe(false)
  expect(matchesShowtime(shows[3], day, '')).toBe(false)
  expect(readShowDate('2027-02-30')).toBe('')
  expect(readShowDate('2027-01-02')).toBe(day)
})

test('a part of the day alone means its nearest day', async ({ page }) => {
  const at = (utc: string) => Date.parse(utc)
  expect(nearestDayWith('morning', at('2027-01-02T04:59:00Z'))).toBe(day) // 11:59 Vietnam
  expect(nearestDayWith('morning', at('2027-01-02T05:00:00Z'))).toBe('2027-01-03')
  expect(nearestDayWith('afternoon', at('2027-01-02T11:00:00Z'))).toBe('2027-01-03')
  expect(nearestDayWith('evening', at('2027-01-02T16:59:00Z'))).toBe(day)

  await page.clock.setFixedTime(new Date('2027-01-02T02:00:00Z'))
  const api = await stub(page)
  await page.goto('/movies?time=evening')
  await expect(page.locator('[data-movie-title]')).toHaveCount(1)
  await expect(page.locator('[data-movie-title]')).toHaveAttribute('data-movie-title', 'Bravo')
  expect(api.to('GET', /\/showtimes/).every((call) => call.path.includes(`date=${day}`))).toBe(true)
  // Without a day there is no part of the day either, so the whole schedule is never read.
  await page.getByRole('button', { name: 'Bỏ lọc Ngày 02/01/2027', exact: true }).click()
  await expect(page.locator('[data-movie-title]')).toHaveCount(2)
  await expect(page).not.toHaveURL(/date=|time=/)
  api.expectNoUnexpectedCalls()
})

test('schedule filters are optional, today/tomorrow use Vietnam date, clear restores catalogue', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 })
  await page.clock.setFixedTime(new Date('2027-01-01T18:00:00Z'))
  const api = await stub(page)
  await page.goto('/movies')
  await expect(page.locator('[data-movie-title]')).toHaveCount(2)
  expect(api.to('GET', /\/showtimes/)).toHaveLength(0)
  await page.locator('summary').filter({ hasText: 'Lịch chiếu' }).click()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.getByRole('button', { name: 'Hôm nay', exact: true }).click()
  await expect(page.getByLabel('Ngày chiếu', { exact: true })).toHaveValue(day)
  await expect(page).toHaveURL(/date=2027-01-02/)
  await page.getByLabel('Khung giờ', { exact: true }).selectOption('evening')
  await expect(page.locator('[data-movie-title]')).toHaveCount(1)
  await expect(page.locator('[data-movie-title]')).toHaveAttribute('data-movie-title', 'Bravo')
  expect(api.to('GET', /cursor=next/).length).toBeGreaterThan(0)
  await page.getByRole('button', { name: 'Ngày mai', exact: true }).click()
  await expect(page.locator('[data-movie-title]')).toHaveCount(1)
  await expect(page.locator('[data-movie-title]')).toHaveAttribute('data-movie-title', 'Alpha')
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Xóa lọc', exact: true }).click()
  await expect(page.locator('[data-movie-title]')).toHaveCount(2)
  await expect(page).not.toHaveURL(/date=|time=/)
  api.expectNoUnexpectedCalls()
})

test('format must match the same date/time showtime, URL reload and film link retain conditions', async ({ page }) => {
  const api = await stub(page)
  await page.goto(`/movies?date=${day}&time=morning&format=IMAX`)
  await expect(page.getByText('Không tìm thấy phim khớp bộ lọc.', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Bỏ lọc IMAX', exact: true }).click()
  await expect(page.locator('[data-movie-title]')).toHaveCount(1)
  await expect(page.locator('[data-movie-title]')).toHaveAttribute('data-movie-title', 'Alpha')
  await page.reload()
  await expect(page.locator('[data-movie-title]')).toHaveCount(1)
  await page.locator('[data-movie-title]').click()
  await expect(page).toHaveURL(/\/movies\/Alpha\?date=2027-01-02&time=morning/)
  await expect(page.locator('[data-showtime-time]')).toHaveCount(1)
  await expect(page.locator('[data-showtime-time]')).toHaveAttribute('data-showtime-time', '06:00')
  await page.getByLabel('Khung giờ', { exact: true }).selectOption('evening')
  await expect(page.getByText('Không có suất chiếu phù hợp ngày 02/01/2027.', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Xóa lọc suất chiếu', exact: true }).click()
  await expect(page.locator('[data-showtime-time]')).toHaveCount(1)
  api.expectNoUnexpectedCalls()
})

test('schedule failure is visible, retry works, clearing allows browsing without schedule API', async ({ page }) => {
  let fail = true
  await stub(page, () => fail)
  await page.goto(`/movies?date=${day}&time=evening`)
  await expect(page.locator('#result-h')).toHaveText('Không tải được lịch chiếu để lọc phim')
  fail = false
  await page.getByRole('button', { name: 'Thử lại', exact: true }).click()
  await expect(page.locator('[data-movie-title]')).toHaveCount(1)
  await expect(page.locator('[data-movie-title]')).toHaveAttribute('data-movie-title', 'Bravo')
  fail = true
  await page.goto(`/movies?date=2027-01-03`)
  await expect(page.getByRole('alert')).toBeVisible()
  await page.getByRole('button', { name: 'Xóa lọc', exact: true }).click()
  await expect(page.locator('[data-movie-title]')).toHaveCount(2)
})

test('a click on plain text inside a filter menu keeps it open', async ({ page }) => {
  await stub(page)
  await page.goto('/movies')
  await expect(page.locator('[data-movie-title]')).toHaveCount(2)
  await page.locator('summary').filter({ hasText: 'Thể loại' }).click()
  const heading = page.getByText('Thể loại · Chọn nhiều', { exact: true })
  await heading.click()
  await expect(heading).toBeVisible()
  await page.locator('h1').click()
  await expect(heading).toBeHidden()
})
