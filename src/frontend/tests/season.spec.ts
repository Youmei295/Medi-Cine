import { expect, test, type Page } from '@playwright/test'
import type { MovieDetails, Showtime } from '../src/types/api'
import { mockApi } from './support/api'

const PIXEL = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'
const movie: MovieDetails = {
  id: 'film', version: 1, title: 'Phim thử', genres: ['Hành động'], ageRating: 'T13', supportedFormats: ['2D'],
  averageRating: null, reviewCount: 0, durationMinutes: 100, posterUrl: PIXEL, backdropUrl: PIXEL, trailerUrl: null,
  status: 'NOW_SHOWING', releaseDate: '2026-12-18',
}
const startsAt = '2026-12-21T12:00:00Z'
const showtime: Showtime = {
  id: 'show', movieId: 'film', startsAt, endsAt: startsAt, occupiedUntil: startsAt, format: '2D', version: 1,
  roomId: 'room', roomName: 'Phòng 3', cleaningMinutes: 15, layoutVersion: 1, pricingCategory: 'WEEKDAY',
  status: 'ACTIVE', cancellationStatus: 'NONE', availableSeats: 100,
}

async function open(page: Page, path: string, role: 'ADMIN' | null = null) {
  await page.clock.setFixedTime(new Date('2026-12-21T03:00:00Z'))
  await mockApi(page, role, (call) => {
    if (call.path.startsWith('/showtimes')) return { json: { items: [showtime], nextCursor: null } }
    if (call.path.startsWith('/movies/film')) return { json: call.path === '/movies/film' ? movie : { items: [], nextCursor: null } }
    if (call.path.startsWith('/movies?')) return { json: { items: call.path.includes('COMING_SOON') ? [] : [movie], nextCursor: null } }
    return call.path.startsWith('/admin') ? { json: { items: [], nextCursor: null } } : undefined
  })
  await page.goto(path)
}

test('Santa lands once, the pop-up waits for him, a click sends him round again', async ({ page }) => {
  test.slow() // two whole rides of about ten seconds each
  await open(page, '/?season=on')
  const again = page.getByRole('button', { name: 'Cho ông già Noel bay thêm một vòng' })
  await expect(page.locator('.sleigh-ride')).toHaveCount(1)
  await expect(again).toHaveCount(0)
  await expect(page.locator('#offer-popup')).toBeHidden()
  await expect(again).toBeVisible({ timeout: 20_000 })
  await expect(page.locator('#offer-popup')).toBeVisible()
  await page.keyboard.press('Escape')
  await again.click()
  await expect(again).toHaveCount(0)
  await expect(again).toBeVisible({ timeout: 20_000 })

  // Only the first opening of Home has the ride; coming back finds him parked.
  await page.locator('#home-movie-details').click()
  await page.goBack()
  await expect(again).toBeVisible({ timeout: 1500 })
  await expect(page.locator('#offer-popup')).toBeHidden()
})

test('the bells can be switched off and stay off', async ({ page }) => {
  await open(page, '/?season=on&popup=off')
  const bells = page.getByRole('button', { name: 'Tiếng chuông xe tuần lộc' })
  await expect(bells).toHaveAttribute('aria-pressed', 'true')
  await bells.click()
  await expect(bells).toHaveAttribute('aria-pressed', 'false')
  await page.reload()
  await expect(bells).toHaveAttribute('aria-pressed', 'false')
})

test('reduced motion: Santa stands still, no snow falls, the pop-up still comes', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await open(page, '/?season=on')
  await expect(page.locator('#offer-popup')).toBeVisible()
  await expect(page.locator('#sleigh-again')).toBeHidden()
  const blank = await page.locator('[data-snow]').first().evaluate((canvas: HTMLCanvasElement) =>
    canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data.every((value) => value === 0))
  expect(blank).toBe(true)
})

test('snow lies behind the page and lets every click through', async ({ page }) => {
  await open(page, '/movies?season=on')
  const snow = page.locator('[data-snow]')
  await expect(snow).toHaveCount(1)
  expect(await snow.evaluate((canvas) => [getComputedStyle(canvas).pointerEvents, getComputedStyle(canvas.parentElement!).zIndex])).toEqual(['none', '-20'])
  await expect(page.locator('.sleigh-ride')).toHaveCount(0)
})

test('admin pages get the snow but no sleigh, bells or pop-up', async ({ page }) => {
  await open(page, '/admin/promotions?season=on', 'ADMIN')
  await expect(page.locator('#admin-main h1')).toHaveText(/Quản lý khuyến mãi/)
  await expect(page.locator('[data-snow]')).toHaveCount(1)
  await expect(page.locator('.sleigh-ride, #hero-bells, #offer-popup')).toHaveCount(0)
})

test('outside the season nothing of it is left', async ({ page }) => {
  await open(page, '/?season=off')
  await expect(page.getByRole('heading', { level: 1, name: 'Phim thử' })).toBeVisible()
  await expect(page.locator('[data-snow], .sleigh-ride, #hero-bells, #offer-popup[open]')).toHaveCount(0)
})
