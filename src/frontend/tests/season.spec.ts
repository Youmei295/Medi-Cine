import { expect, test, type Page } from '@playwright/test'
import type { MovieDetails, Showtime } from '../src/types/api'
import { mockApi } from './support/api'

const PIXEL = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'
const movie: MovieDetails = {
  id: 'film', version: 1, title: 'Phim thử', genres: ['Hành động'], ageRating: 'T13', supportedFormats: ['2D'],
  averageRating: null, reviewCount: 0, durationMinutes: 100, posterUrl: PIXEL, backdropUrl: PIXEL, trailerUrl: 'https://youtu.be/abcdef12345',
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

/** Keeps hold of the page's music player; the result tells whether it is really playing. */
async function watchTrack(page: Page) {
  await page.addInitScript(() => {
    const Original = window.Audio
    window.Audio = function (src?: string) { return ((window as unknown as { track: HTMLAudioElement }).track = new Original(src)) } as unknown as typeof Audio
  })
  return () => page.evaluate(() => { const t = (window as unknown as { track?: HTMLAudioElement }).track; return !!t && !t.paused && t.currentTime > 0 })
}

test('the pop-up comes first, then Santa flies once, a click sends him round again', async ({ page }) => {
  test.slow() // two whole rides of about ten seconds each
  await open(page, '/?season=on')
  const again = page.getByRole('button', { name: 'Cho ông già Noel bay thêm một vòng' })
  await expect(page.locator('#offer-popup')).toBeVisible()
  await expect(page.locator('.sleigh-ride')).toHaveCount(1)
  await expect(page.locator('.sleigh-ride')).toBeHidden()
  await page.locator('#offer-popup-close').click()
  await expect(page.locator('#offer-popup')).toBeHidden()
  await expect(page.locator('.sleigh-ride')).toHaveCSS('visibility', 'visible')
  await expect(page.locator('#sleigh-again')).toHaveCount(0) // in the air
  await expect(again).toBeVisible({ timeout: 20_000 })
  await again.click()
  await expect(again).toHaveCount(0)
  await expect(again).toBeVisible({ timeout: 20_000 })

  // Only the first opening of Home has the ride; coming back finds him parked.
  await page.locator('#home-movie-details').click()
  await page.goBack()
  await expect(again).toBeVisible({ timeout: 1500 })
  await expect(page.locator('#offer-popup')).toBeHidden()
})

test('taking the code keeps Santa for the return to Home', async ({ page }) => {
  await open(page, '/?season=on')
  await page.locator('#offer-popup-take').click()
  await expect(page).toHaveURL(/\/movies/)
  await page.goBack()
  await expect(page.locator('.sleigh-ride')).toHaveCSS('visibility', 'visible')
  await expect(page.locator('#offer-popup')).toBeHidden()
  await expect(page.locator('#sleigh-again')).toHaveCount(0) // in the air
  await expect(page.locator('#sleigh-again')).toBeVisible({ timeout: 20_000 })
})

test('a click while Santa is still flying starts his bells', async ({ page }) => {
  // Simulated: a real sound device can take seconds to open, and Chrome counts Playwright's own scripts as a click.
  await page.addInitScript(() => {
    let clicked = false
    window.addEventListener('pointerup', () => { clicked = true }, true)
    const Original = window.AudioContext
    window.AudioContext = class extends Original {
      #state: AudioContextState = 'suspended' // a first visit: silent until a resume() that follows a click
      get state() {
        document.documentElement.dataset.bells = this.#state
        return this.#state
      }
      async resume() {
        if (!clicked) return
        this.#state = 'running'
        this.dispatchEvent(new Event('statechange'))
      }
    }
  })
  await open(page, '/?season=on&popup=off')
  const html = page.locator('html')
  await expect(html).toHaveAttribute('data-bells', 'suspended')
  await page.locator('#hero-stop').click()
  await expect(html).toHaveAttribute('data-bells', 'running')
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

test('the music waits for Santa to land, follows from page to page and stays off once switched off', async ({ page }) => {
  test.slow() // a whole ride first
  const track = await watchTrack(page)
  await open(page, '/?season=on&popup=off')
  const button = page.getByRole('button', { name: 'Nhạc Giáng sinh' })
  const parked = page.locator('#sleigh-again')
  await page.locator('#hero-stop').click()
  await expect(parked).toHaveCount(0)
  expect(await track()).toBe(false)
  await expect(parked).toBeVisible({ timeout: 20_000 })
  expect(await track()).toBe(false)
  // A busy machine can take seconds to open its sound device.
  await expect.poll(track, { timeout: 15_000 }).toBe(true)
  await expect(button).toHaveAttribute('aria-pressed', 'true')

  // Another round: quiet again while the bells ring.
  await parked.click()
  await expect.poll(track).toBe(false)

  await page.locator('#header-book').click()
  await expect(page).toHaveURL(/\/movies/)
  await expect.poll(track).toBe(true)
  await button.click()
  await expect(button).toHaveAttribute('aria-pressed', 'false')
  expect(await track()).toBe(false)

  await page.reload()
  await page.getByRole('heading', { level: 1 }).click()
  await expect(button).toHaveAttribute('aria-pressed', 'false')
  await button.click()
  await expect(button).toHaveAttribute('aria-pressed', 'true')
  await page.goto('/?season=off&popup=off')
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
  await expect(button).toHaveCount(0)
})

test('the music stops for a trailer and comes back after it', async ({ page }) => {
  const track = await watchTrack(page)
  await page.route('**://www.youtube-nocookie.com/**', (route) => route.fulfill({ contentType: 'text/html', body: '' }))
  await open(page, '/movies/film?season=on')
  await page.getByRole('heading', { level: 1 }).click()
  await expect.poll(track, { timeout: 15_000 }).toBe(true)
  await page.locator('#movie-trailer-open').click()
  await expect.poll(track).toBe(false)
  await page.locator('#movie-trailer-close').click()
  await expect.poll(track, { timeout: 15_000 }).toBe(true)
})

test('the music can be switched off on admin pages too', async ({ page }) => {
  await open(page, '/admin/movies?season=on', 'ADMIN')
  const button = page.getByRole('button', { name: 'Nhạc Giáng sinh' })
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 })
    await expect(button).toHaveCount(1)
    if ((await button.getAttribute('aria-pressed')) === 'false') await button.click()
    await expect(button).toHaveAttribute('aria-pressed', 'true')
    await button.click()
    await expect(button).toHaveAttribute('aria-pressed', 'false')
    await page.screenshot({ path: test.info().outputPath(`admin-${width}.png`) })
  }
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
