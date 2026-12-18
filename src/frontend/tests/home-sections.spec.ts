import { expect, test, type Page } from '@playwright/test'
import type { MovieDetails } from '../src/types/api'
import { mockApi, watchConsole } from './support/api'

const PIXEL = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'
/** The films the team picked (content/picks.ts), in the opposite order, then one it did not pick. */
const IDS = [
  'ecee1067-1960-5a4a-8b26-0f6bc8457e8c', '672f9d17-ab5d-5364-860f-a8d2ab02e7bd', '4a642660-638c-586a-9192-c04cf3880769',
  'eed1a567-9bc3-5773-854f-4cf5fa9f383a', '31c8deca-29ad-5c51-906b-bffb1bc1e481', 'other',
]
const movies: MovieDetails[] = IDS.map((id, i) => ({
  id, version: 1, title: `Phim ${5 - i}`, genres: ['Hành động'], ageRating: 'T13', supportedFormats: ['2D'],
  averageRating: null, reviewCount: 0, durationMinutes: 100, posterUrl: PIXEL, backdropUrl: PIXEL, trailerUrl: null,
  status: 'NOW_SHOWING', releaseDate: '2026-12-18',
}))

async function open(page: Page, path = '/?popup=off&season=off', { films = movies, date = '2026-12-21' } = {}) {
  await page.clock.setFixedTime(new Date(`${date}T03:00:00Z`))
  await mockApi(page, null, (call) => {
    if (call.path.startsWith('/movies?')) return { json: { items: call.path.includes('COMING_SOON') ? [] : films, nextCursor: null } }
    if (call.path.startsWith('/showtimes')) return { json: { items: [], nextCursor: null } }
    return undefined
  })
  await page.goto(path)
  await expect(page.locator('#now-h-list a').first()).toBeVisible()
}
const expanded = (page: Page) => page.locator('#dich-vu button[aria-expanded="true"]')

test('the month\'s picks follow the team\'s order and lead to the film', async ({ page }) => {
  const assertConsole = watchConsole(page)
  await open(page)
  const links = page.getByRole('region', { name: 'Rạp chọn cho tháng 12' }).getByRole('link')
  await expect(links).toHaveText([/Phim 1/, /Phim 2/, /Phim 3/, /Phim 4/, /Phim 5/])
  await expect(links.first()).toHaveAttribute('href', `/movies/${IDS[4]}`)
  assertConsole()
})

test('the picks go away with fewer than three films left or after the month', async ({ page }) => {
  await open(page, undefined, { films: movies.slice(3) })
  await expect(page.locator('#picks-h')).toHaveCount(0)
  await open(page, undefined, { date: '2027-01-05' })
  await expect(page.locator('#picks-h')).toHaveCount(0)
})

test('services walk on with the scroll, from the list and from "Bắp nước" in the header', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await open(page)
  await page.locator('#header-snacks').click()
  await expect(page).toHaveURL(/#bap-nuoc$/)
  await expect(expanded(page)).toHaveText('Bắp nước tại quầy')
  await expect(page.getByText('Mua trực tiếp ở sảnh trước giờ chiếu.')).toBeInViewport()
  await expect(page.locator('#dich-vu [data-on]')).toHaveCount(3)

  await page.getByRole('button', { name: 'Vé điện tử QR' }).press('Enter')
  await expect(expanded(page)).toHaveText('Vé điện tử QR')
  await expect(page.getByRole('link', { name: 'Mở vé của tôi' })).toHaveAttribute('href', '/bookings')
  // What is folded away cannot be reached with the keyboard.
  await page.getByRole('button', { name: 'Phòng IMAX' }).focus()
  await page.keyboard.press('Tab')
  await expect(page.getByRole('button', { name: 'Ghế đôi hàng cuối' })).toBeFocused()
})

test('a visitor sent to the snack counter arrives there, without the sleigh or the pop-up', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await open(page, '/?season=on#bap-nuoc')
  await expect(expanded(page)).toHaveText('Bắp nước tại quầy')
  await page.waitForTimeout(2500)
  await expect(page.locator('#offer-popup')).toBeHidden()
  await expect(expanded(page)).toHaveText('Bắp nước tại quầy')
})

test('on a phone and with reduced motion all four services are simply there', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await open(page)
  await page.locator('#header-menu').click()
  await page.locator('#site-menu').getByRole('link', { name: 'Bắp nước' }).click()
  await expect(page.getByRole('heading', { name: 'Bắp nước tại quầy' })).toBeInViewport()
  const texts = page.locator('#dich-vu li p')
  await expect(texts).toHaveCount(4)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.setViewportSize({ width: 1440, height: 900 })
  await expect(texts).toHaveCount(4)
  await expect(expanded(page)).toHaveCount(0)
})
