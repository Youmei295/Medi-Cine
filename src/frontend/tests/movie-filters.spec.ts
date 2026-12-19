import { expect, test } from '@playwright/test'
import type { MovieDetails } from '../src/types/api'
import { apiError, mockApi } from './support/api'

const movie = (id: string, overrides: Partial<MovieDetails> = {}): MovieDetails => ({
  id, version: 1, title: id, genres: ['Hành động'], ageRating: 'T13', supportedFormats: ['2D'],
  averageRating: null, reviewCount: 0, durationMinutes: 100, posterUrl: null, trailerUrl: null,
  status: 'NOW_SHOWING', releaseDate: '2026-12-01', ...overrides,
})
const movies = [
  movie('Alpha', { averageRating: 4.5, reviewCount: 5, supportedFormats: ['2D', 'IMAX'] }),
  movie('Bravo', { genres: ['Hài'], ageRating: 'P', averageRating: 3, releaseDate: '2026-12-02' }),
  movie('Đường về', { genres: ['Hài', 'Tình cảm'], ageRating: 'T16', supportedFormats: ['3D'] }),
  movie('Delta', { genres: ['Tình cảm'], ageRating: 'T16', averageRating: 4, releaseDate: null }),
]

test('multi-select OR, cross-group AND, contextual counts, URL reload and clear', async ({ page }) => {
  const api = await mockApi(page, null, (call) => {
    if (call.path.startsWith('/movies?')) {
      const url = new URL(call.path, 'http://test')
      // Match on a later cursor page to catch first-page-only filtering/counting.
      return { json: url.searchParams.has('cursor') ? { items: movies.slice(2), nextCursor: null } : { items: movies.slice(0, 2), nextCursor: 'page2' } }
    }
  })
  await page.goto('/movies')
  await expect(page.locator('#result-h')).toContainText('4 phim')
  await page.locator('summary').filter({ hasText: 'Thể loại' }).click()
  const comedy = page.getByRole('button', { name: 'Hài (2)', exact: true })
  await comedy.getByText('Hài', { exact: true }).click()
  await expect(comedy).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('[data-movie-title]')).toHaveCount(2)
  await comedy.press('Space')
  await expect(comedy).toHaveAttribute('aria-pressed', 'false')
  await expect(page.locator('[data-movie-title]')).toHaveCount(4)
  await comedy.press('Enter')
  await expect(comedy).toHaveAttribute('aria-pressed', 'true')
  const action = page.getByRole('button', { name: 'Hành động (1)', exact: true })
  await action.click()
  await expect(action).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('[data-movie-title]')).toHaveCount(3)
  await page.locator('summary').filter({ hasText: 'Phân loại tuổi' }).click()
  await expect(comedy).not.toBeVisible()
  const age = page.getByRole('button', { name: 'T16 (1)', exact: true })
  await age.click()
  await expect(age).toHaveAttribute('aria-pressed', 'true')
  await page.keyboard.press('Escape')
  await expect(age).not.toBeVisible()
  await expect(page.locator('summary').filter({ hasText: 'Phân loại tuổi' })).toBeFocused()
  await expect(page.locator('[data-movie-title]')).toHaveCount(1)
  await expect(page.locator('[data-movie-title]')).toHaveAttribute('data-movie-title', 'Đường về')
  await page.reload()
  await expect(page.locator('[data-movie-title]')).toHaveAttribute('data-movie-title', 'Đường về')
  await page.locator('summary').filter({ hasText: 'Đánh giá' }).click()
  await page.getByRole('button', { name: 'Từ 4/5 sao', exact: true }).click()
  await expect(page.getByText('Không tìm thấy phim khớp bộ lọc.', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Xóa lọc', exact: true }).click()
  await expect(page.locator('[data-movie-title]')).toHaveCount(4)
  await expect(page).not.toHaveURL(/genre=|age=|rating=/)
  await page.getByLabel('Tên phim', { exact: true }).fill('duong')
  await expect(page.locator('[data-movie-title]')).toHaveCount(1)
  await expect(page.locator('[data-movie-title]')).toHaveAttribute('data-movie-title', 'Đường về')
  api.expectNoUnexpectedCalls()
})

test('rating excludes unrated, format multi-select, sorting and mobile layout', async ({ page }) => {
  await mockApi(page, null, (call) => call.path.startsWith('/movies?') ? { json: { items: movies, nextCursor: null } } : undefined)
  await page.setViewportSize({ width: 375, height: 812 })
  await page.goto('/movies?format=IMAX&format=3D')
  await expect(page.locator('[data-movie-title]')).toHaveCount(2)
  await page.getByRole('button', { name: 'Bỏ lọc IMAX', exact: true }).click()
  await expect(page.locator('[data-movie-title]')).toHaveCount(1)
  await page.locator('summary').filter({ hasText: 'Định dạng' }).click()
  const imax = page.getByRole('button', { name: 'IMAX (1)', exact: true })
  await imax.click()
  await expect(imax).toHaveAttribute('aria-pressed', 'true')
  await page.locator('h1').click()
  await expect(imax).not.toBeVisible()
  const rating = page.locator('summary').filter({ hasText: 'Đánh giá' })
  await rating.click()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  const fourStars = page.getByRole('button', { name: 'Từ 4/5 sao', exact: true })
  await fourStars.press('Enter')
  await expect(fourStars).toHaveAttribute('aria-pressed', 'true')
  // The list re-renders after the URL changes; toHaveAttribute fails at once while two films are still shown.
  await expect(page.locator('[data-movie-title]')).toHaveCount(1)
  await expect(page.locator('[data-movie-title]')).toHaveAttribute('data-movie-title', 'Alpha')
  await page.getByRole('button', { name: 'Từ 4.5/5 sao', exact: true }).click()
  await expect(fourStars).toHaveAttribute('aria-pressed', 'false')
  await expect.poll(() => new URL(page.url()).searchParams.getAll('rating')).toEqual(['4.5'])
  await page.getByRole('button', { name: 'Tất cả', exact: true }).click()
  await expect(page).not.toHaveURL(/rating=/)
  await expect(page.locator('[data-movie-title]')).toHaveCount(2)
  await page.keyboard.press('Escape')
  await expect(rating).toBeFocused()
  await page.getByRole('button', { name: 'Xóa lọc', exact: true }).click()
  // The next choice builds on the URL on screen, so let the cleared list arrive first.
  await expect(page.locator('[data-movie-title]')).toHaveCount(4)
  const sort = page.getByLabel(/^Sắp xếp,/)
  await expect(sort).toHaveText('Ngày khởi chiếu')
  await sort.click()
  await expect(page.getByRole('button', { name: 'Ngày khởi chiếu', exact: true })).toHaveAttribute('aria-pressed', 'true')
  const alphabetical = page.getByRole('button', { name: 'Tên phim A–Z', exact: true })
  await alphabetical.click()
  // Sorting re-renders after the URL changes, so poll the order instead of reading it once.
  const titles = () => page.locator('[data-movie-title]').evaluateAll((els) => els.map((el) => el.getAttribute('data-movie-title')))
  await expect.poll(titles).toEqual(['Alpha', 'Bravo', 'Delta', 'Đường về'])
  await expect(sort).toHaveText('Tên phim A–Z')
  const highestRated = page.getByRole('button', { name: 'Đánh giá cao nhất', exact: true })
  await highestRated.press('Enter')
  await expect.poll(titles).toEqual(['Alpha', 'Delta', 'Bravo', 'Đường về'])
  await expect(sort).toHaveText('Đánh giá cao nhất')
  await expect(highestRated).toHaveAttribute('aria-pressed', 'true')
  await expect(alphabetical).toHaveAttribute('aria-pressed', 'false')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  await page.screenshot({ path: 'test-results/movie-filters-mobile.png', fullPage: true })
  await page.setViewportSize({ width: 1440, height: 1000 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  await page.screenshot({ path: 'test-results/movie-filters-desktop.png', fullPage: true })
})

test('retry, tab change and local pagination', async ({ page }) => {
  let fail = true
  await mockApi(page, null, (call) => {
    if (!call.path.startsWith('/movies?')) return undefined
    if (fail) return apiError(503, 'SERVICE_UNAVAILABLE', 'Unavailable')
    const coming = call.path.includes('COMING_SOON')
    return { json: { items: coming ? [movie('Soon', { status: 'COMING_SOON' })] : Array.from({ length: 30 }, (_, i) => movie(`Phim ${i}`)), nextCursor: null } }
  })
  await page.goto('/movies')
  await expect(page.getByRole('alert')).toBeVisible()
  fail = false
  await page.getByRole('button', { name: 'Thử lại' }).click()
  await expect(page.locator('[data-movie-title]')).toHaveCount(24)
  await page.locator('#movies-load-more').click()
  await expect(page.locator('[data-movie-title]')).toHaveCount(30)
  await page.locator('#movies-tab-coming-soon').click()
  // Wait for the new list first: toHaveAttribute fails at once while 30 films are still shown.
  await expect(page.locator('[data-movie-title]')).toHaveCount(1)
  await expect(page.locator('[data-movie-title]')).toHaveAttribute('data-movie-title', 'Soon')
  await page.locator('#movies-tab-now-showing').click()
  await expect(page.locator('[data-movie-title]')).toHaveCount(24)
})
