import { expect, test, type Page } from '@playwright/test'
import type { MovieDetails, Showtime } from '../src/types/api'
import { mockApi, watchConsole } from './support/api'

const PIXEL = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'

/** Ten films on release (six of them this December, the newest first) and eight coming soon. */
const movies: MovieDetails[] = Array.from({ length: 18 }, (_, i) => ({
  id: `film-${i}`, version: 1, title: `Phim số ${i}`, genres: ['Hành động'], ageRating: 'T13', supportedFormats: ['2D'],
  averageRating: null, reviewCount: 0, durationMinutes: 100, posterUrl: PIXEL, backdropUrl: PIXEL, trailerUrl: null,
  status: i < 10 ? 'NOW_SHOWING' : 'COMING_SOON',
  releaseDate: i < 6 ? `2026-12-${20 - i}` : i < 10 ? '2026-11-20' : '2027-01-20',
}))
const showtimes: Showtime[] = movies.slice(0, 10).map((movie, i) => {
  const startsAt = `2026-12-21T${String(5 + i).padStart(2, '0')}:00:00Z`
  return {
    id: `show-${i}`, movieId: movie.id, startsAt, endsAt: startsAt, occupiedUntil: startsAt, format: '2D', version: 1,
    roomId: 'room', roomName: 'Phòng 3', cleaningMinutes: 15, layoutVersion: 1, pricingCategory: 'WEEKDAY',
    status: 'ACTIVE', cancellationStatus: 'NONE', availableSeats: 100,
  }
})

/** Home on Monday 21/12/2026, 10:00 in Vietnam, inside the season and without the pop-up. */
async function openHome(page: Page) {
  await page.clock.setFixedTime(new Date('2026-12-21T03:00:00Z'))
  const api = await mockApi(page, null, (call) => {
    const url = new URL(call.path, 'http://test')
    if (url.pathname === '/movies') return { json: { items: movies.filter((movie) => movie.status === url.searchParams.get('status')), nextCursor: null } }
    if (url.pathname === '/showtimes') return { json: { items: showtimes, nextCursor: null } }
    return undefined
  })
  await page.goto('/?popup=off')
  await expect(page.getByRole('heading', { level: 1, name: 'Phim hot tháng 12' })).toBeVisible()
  return api
}
const title = (page: Page) => page.getByRole('region', { name: 'Phim và sự kiện nổi bật' }).getByRole('heading', { level: 1 })
/** The hero's clock is a CSS animation; this lets its seven seconds pass at once. */
const finishClock = (page: Page) => page.evaluate(() => document.getAnimations().find((a) => (a as CSSAnimation).animationName === 'hero-clock')?.finish())
const clockState = (page: Page) => page.evaluate(() => document.getAnimations().find((a) => (a as CSSAnimation).animationName === 'hero-clock')?.playState)

test('the hero runs through the month, films, event and offer, then starts again', async ({ page }) => {
  const assertConsole = watchConsole(page)
  const api = await openHome(page)
  await expect(page.getByText('6 phim đang chiếu ra mắt trong tháng này')).toBeVisible()
  await expect(page.locator('a.stamp')).toHaveCount(6)
  for (const next of ['Phim số 0', 'Đêm Giáng sinh ở MEDI-CINE', 'Phim số 1', 'Phim số 2', 'Giảm 10% vé Giáng sinh', 'Phim hot tháng 12']) {
    await finishClock(page)
    await expect(title(page)).toHaveText(next)
  }
  api.expectNoUnexpectedCalls()
  assertConsole()
})

test('the hero shows the films the team chose first, and the list is as narrow on every slide', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  // HERO_FILMS: the second one has no screening today, so the newest other film takes the last turn.
  const chosen = { 'film-9': '31c8deca-29ad-5c51-906b-bffb1bc1e481', 'film-8': '79d26e8a-fdcd-5fcf-8a65-aa2590e20b4e' }
  const swap = (body: string) => Object.entries(chosen).reduce((text, [from, to]) => text.replaceAll(`"${from}"`, `"${to}"`), body)
  await page.clock.setFixedTime(new Date('2026-12-21T03:00:00Z'))
  await mockApi(page, null, ({ path }) => {
    const url = new URL(path, 'http://test')
    const items = url.pathname === '/movies' ? movies.filter((movie) => movie.status === url.searchParams.get('status')) : showtimes
    return ['/movies', '/showtimes'].includes(url.pathname) ? { json: { items: JSON.parse(swap(JSON.stringify(items))), nextCursor: null } } : undefined
  })
  await page.goto('/?popup=off')
  await page.locator('#hero-stop').click()
  const list = page.getByRole('list', { name: 'Chọn phim hoặc sự kiện' })
  const titles: string[] = []
  const boxes = new Set<string>()
  for (const pick of await list.getByRole('button').all()) {
    await pick.click()
    await expect(title(page)).toHaveText((await pick.getAttribute('title'))!)
    titles.push((await title(page).innerText()).replace(/\s+/g, ' '))
    const box = (await list.boundingBox())!
    boxes.add(`${Math.round(box.x)} ${Math.round(box.width)}`)
    expect(box.width).toBeLessThan(80)
  }
  expect(titles).toEqual(['Phim hot tháng 12', 'Phim số 9', 'Đêm Giáng sinh ở MEDI-CINE', 'Phim số 8', 'Phim số 0', 'Giảm 10% vé Giáng sinh'])
  expect(boxes.size).toBe(1)
})

test('the hero waits for focus, stops on request and answers the arrow keys', async ({ page }) => {
  await openHome(page)
  await expect.poll(() => clockState(page)).toBe('running')
  const picks = page.getByRole('list', { name: 'Chọn phim hoặc sự kiện' }).getByRole('button')
  await picks.first().focus()
  await page.keyboard.press('ArrowDown')
  await expect(title(page)).toHaveText('Phim số 0')
  await expect(picks.nth(1)).toBeFocused()
  await expect(picks.nth(1)).toHaveAttribute('aria-current', 'true')
  await expect.poll(() => clockState(page)).toBe('paused')
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('ArrowUp')
  await expect(title(page)).toHaveText('Giảm 10% vé Giáng sinh')

  const stop = page.getByRole('button', { name: 'Dừng tự chuyển' })
  await stop.click()
  await expect(stop).toHaveAttribute('aria-pressed', 'true')
  await page.mouse.move(5, 5)
  await page.evaluate(() => (document.activeElement as HTMLElement).blur())
  await expect.poll(() => clockState(page)).toBe('paused')
  await stop.click()
  await page.mouse.move(5, 5)
  await page.evaluate(() => (document.activeElement as HTMLElement).blur())
  await expect.poll(() => clockState(page)).toBe('running')
})

test('quick arrow keys count every press, also while a picture is still loading', async ({ page }) => {
  await openHome(page)
  // Decoding never ends by itself here, so each change waits for the hero's own limit.
  await page.evaluate(() => { HTMLImageElement.prototype.decode = () => new Promise(() => undefined) })
  await page.getByRole('list', { name: 'Chọn phim hoặc sự kiện' }).getByRole('button').first().focus()
  for (const key of ['ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowUp']) await page.keyboard.press(key)
  await expect(title(page)).toHaveText('Đêm Giáng sinh ở MEDI-CINE')
  // Back to the start, then away and back again at once: the last pick wins.
  for (const key of ['ArrowUp', 'ArrowDown']) await page.keyboard.press(key)
  await page.waitForTimeout(1800)
  await expect(title(page)).toHaveText('Đêm Giáng sinh ở MEDI-CINE')
})

test('reduced motion: nothing moves by itself, slides still change on request', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await openHome(page)
  expect(await clockState(page)).toBeUndefined()
  await expect(page.locator('#hero-stop')).toBeHidden()
  await page.locator('[data-hero-slide="noel26"]').click()
  await expect(title(page)).toHaveText('Giảm 10% vé Giáng sinh')
  await expect(page.getByRole('link', { name: 'Xem ưu đãi', exact: true })).toHaveAttribute('href', '/offers')
})

test('a film slide leads to its seats and its page', async ({ page }) => {
  await openHome(page)
  await page.locator('[data-hero-slide="film-0"]').click()
  await expect(page.getByRole('heading', { name: 'Suất chiếu hôm nay' })).toBeVisible()
  await expect(page.locator('[data-showtime-time="12:00"]')).toHaveAttribute('href', '/showtimes/show-0/seats')
  await expect(page.locator('#home-movie-details')).toHaveAttribute('href', '/movies/film-0')
})

test('a poster rail can be dragged, a drag never opens a film, a click does', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await openHome(page)
  const rail = page.locator('#now-h-list')
  await rail.scrollIntoViewIfNeeded()
  const box = (await rail.boundingBox())!
  const y = box.y + 120
  await page.mouse.move(box.x + 900, y)
  await page.mouse.down()
  await page.mouse.move(box.x + 500, y, { steps: 8 })
  await page.mouse.up()
  await expect.poll(() => rail.evaluate((el) => el.scrollLeft)).toBeGreaterThan(300)
  await expect(page).toHaveURL(/\/\?popup=off$/)
  await expect(rail).not.toHaveAttribute('data-dragging')
  await page.locator('#now-h-list a').last().focus()
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/\/movies\/film-/)
})

test('rails move on by themselves and "Dừng tự chuyển" stops them too', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.clock.install({ time: new Date('2026-12-21T03:00:00Z') })
  await openHome(page)
  const left = () => page.locator('#now-h-list').evaluate((el) => el.scrollLeft)
  await page.mouse.move(5, 5)
  await page.locator('#now-h-list').scrollIntoViewIfNeeded()
  await page.waitForTimeout(300) // the observer reports on the next real frames
  await page.clock.runFor(5300)
  await expect.poll(left).toBeGreaterThan(100)

  await page.locator('#hero-stop').click()
  await page.mouse.move(5, 5)
  await page.locator('#now-h-list').scrollIntoViewIfNeeded()
  await page.waitForTimeout(600)
  const before = await left()
  await page.clock.runFor(12_000)
  await page.waitForTimeout(300)
  expect(await left()).toBe(before)
})

test('Home fits every width, the hero keeps its height on every slide', async ({ page }) => {
  await openHome(page)
  for (const width of [320, 390, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 900 })
    const heights = new Set<number>()
    for (const pick of await page.locator('[data-hero-slide]').all()) {
      await pick.evaluate((button: HTMLButtonElement) => button.click())
      await expect(pick).toHaveAttribute('aria-current', 'true')
      heights.add(await page.getByRole('region', { name: 'Phim và sự kiện nổi bật' }).evaluate((el) => el.clientHeight))
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), `${width}px`).toBe(0)
    }
    expect(heights.size, `hero heights at ${width}px: ${[...heights]}`).toBe(1)
  }
})
