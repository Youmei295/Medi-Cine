import { expect, test, type Page } from '@playwright/test'
import { currentEvents, currentOffers, hasStarted, popupOffer } from '../src/content/campaigns'
import type { Role } from '../src/types/api'
import { mockApi } from './support/api'

const at = (local: string) => Date.parse(`${local}+07:00`)

/** An empty cinema: the shell, the offers and the pop-up do not depend on the catalogue. */
const stub = (page: Page, role: Role | null = null) => mockApi(page, role, (call) =>
  /^\/(movies|showtimes)(\?|$)/.test(call.path) ? { json: { items: [], nextCursor: null } } : undefined)

test('offers appear, open and disappear by date', () => {
  const codes = (now: number) => currentOffers(now).map((offer) => offer.code)
  expect(codes(at('2026-12-19T12:00:00'))).toEqual(['NOEL26', 'GHEDOI', 'CANHA4', 'CHAO2027'])
  expect(codes(at('2026-12-25T23:59:59'))).toContain('NOEL26')
  expect(codes(at('2026-12-26T00:00:00'))).not.toContain('NOEL26')
  expect(codes(at('2027-01-04T00:00:00'))).toEqual([])
  expect(currentEvents(at('2026-12-25T00:00:00'))).toEqual([])
  const [noel] = currentOffers(at('2026-12-19T12:00:00'))
  expect(hasStarted(noel, at('2026-12-19T23:59:59'))).toBe(false)
  expect(hasStarted(noel, at('2026-12-20T00:00:00'))).toBe(true)
  // Announced three days ahead, never after the end; then the New Year code takes over.
  expect(popupOffer(at('2026-12-16T12:00:00'))).toBeUndefined()
  expect(popupOffer(at('2026-12-17T00:00:00'))?.code).toBe('NOEL26')
  expect(popupOffer(at('2026-12-26T00:00:00'))).toBeUndefined()
  expect(popupOffer(at('2026-12-28T00:00:00'))?.code).toBe('CHAO2027')
  expect(popupOffer(at('2027-01-04T00:00:00'))).toBeUndefined()
})

test('the offer pop-up opens once per session, only on Home', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.clock.install({ time: at('2026-12-21T10:00:00') })
  await stub(page)
  const popup = page.getByRole('dialog', { name: 'Giảm 10% vé Giáng sinh' })

  await page.goto('/movies')
  await page.clock.runFor(5000)
  await expect(popup).toBeHidden()

  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Ưu đãi và sự kiện' })).toBeVisible()
  await page.clock.runFor(2000)
  await expect(popup).toBeVisible()
  await expect(page.locator('#offer-popup-title')).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(popup).toBeHidden()

  await page.reload()
  await page.clock.runFor(5000)
  await expect(popup).toBeHidden()

  // `?popup=on` brings it back for a demonstration; the button copies the code and goes to the films.
  await page.goto('/?popup=on')
  await page.clock.runFor(2000)
  await popup.getByRole('button', { name: 'Chép mã và chọn phim' }).click()
  await expect(page).toHaveURL(/\/movies$/)
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('NOEL26')
})

test('?popup=off keeps the pop-up away for the whole session', async ({ page }) => {
  await page.clock.install({ time: at('2026-12-21T10:00:00') })
  await stub(page)
  for (const path of ['/?popup=off', '/']) {
    await page.goto(path)
    await expect(page.getByRole('heading', { name: 'Ưu đãi và sự kiện' })).toBeVisible()
    await page.clock.runFor(5000)
    await expect(page.locator('#offer-popup')).toBeHidden()
  }
})

test('the logo stands in the middle and the catalogue links are in the menu only', async ({ page }) => {
  await stub(page)
  await page.goto('/offers')
  const header = page.getByRole('navigation', { name: 'Điều hướng chính' })
  await expect(header.getByRole('link', { name: /^(Đang chiếu|Sắp chiếu|Ưu đãi)$/ })).toHaveCount(0)
  for (const width of [1440, 1024, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 800 })
    const logo = (await header.locator('a[href="/"]').boundingBox())!
    const middle = await page.evaluate(() => document.documentElement.clientWidth / 2)
    expect(Math.abs(logo.x + logo.width / 2 - middle), `${width} px`).toBeLessThanOrEqual(1)
  }
  await page.locator('#header-menu').click()
  for (const name of ['Phim đang chiếu', 'Phim sắp chiếu', 'Ưu đãi và sự kiện']) {
    await expect(page.getByRole('dialog', { name: 'Menu chính' }).getByRole('link', { name, exact: true })).toBeVisible()
  }
})

test('the menu keeps focus inside, closes on Esc and lists only what the role may open', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await stub(page)
  await page.goto('/movies')
  const menu = page.getByRole('dialog', { name: 'Menu chính' })
  await page.locator('#header-menu').click()
  await expect(menu).toBeVisible()
  await expect(menu.getByRole('link', { name: 'Vé của tôi' })).toBeVisible()
  await expect(menu.getByRole('link', { name: 'Quản trị' })).toHaveCount(0)
  await expect(menu.getByRole('link', { name: 'Soát vé' })).toHaveCount(0)
  for (let i = 0; i < 12; i++) await page.keyboard.press('Tab')
  expect(await page.evaluate(() => document.activeElement === document.body || Boolean(document.activeElement?.closest('#site-menu')))).toBe(true)
  await page.keyboard.press('Escape')
  await expect(menu).toBeHidden()
  await expect(page.locator('#header-menu')).toBeFocused()
  await page.locator('#header-menu').click()
  await menu.getByRole('link', { name: 'Ưu đãi và sự kiện' }).click()
  await expect(page).toHaveURL(/\/offers$/)
  await expect(menu).toBeHidden()
})

test('the account button opens the personal pages and signs out', async ({ page }) => {
  await stub(page, 'CUSTOMER')
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 800 })
    await page.goto('/offers')
    const button = page.locator('#header-account')
    const menu = page.locator('#account-menu')
    await expect(button).toHaveAttribute('aria-expanded', 'false')
    await expect(page.locator('#header-logout')).toHaveCount(0)
    await button.click()
    await expect(menu.getByRole('link')).toHaveText(['Thông tin cá nhân', 'Vé của tôi'])
    const box = (await menu.boundingBox())!
    expect(box.x).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width).toBeLessThanOrEqual(width)

    await page.keyboard.press('Escape')
    await expect(menu).toHaveCount(0)
    await expect(button).toBeFocused()
    await button.click()
    await page.getByRole('heading', { level: 1 }).click({ position: { x: 5, y: 5 } })
    await expect(menu).toHaveCount(0)
    // Walking out with Tab closes it too: two links, "Đăng xuất", then the page.
    await button.click()
    for (let i = 0; i < 4; i++) await page.keyboard.press('Tab')
    await expect(menu).toHaveCount(0)

    await button.click()
    await page.locator('#header-profile').click()
    await expect(page).toHaveURL(/\/profile$/)
    await expect(menu).toHaveCount(0)
    await button.click()
    await expect(page.locator('#header-profile')).toHaveAttribute('aria-current', 'page')
    await page.locator('#header-bookings').click()
    await expect(page).toHaveURL(/\/bookings$/)
  }
  await page.goto('/offers')
  await page.locator('#header-account').click()
  await page.locator('#header-logout').click()
  await expect(page.locator('#header-login')).toBeVisible()
  await expect(page.locator('#header-account')).toHaveCount(0)
})

test('the header fits every width for guests and customers', async ({ page }) => {
  for (const role of [null, 'CUSTOMER'] as const) {
    await page.unrouteAll({ behavior: 'ignoreErrors' })
    await stub(page, role)
    await page.goto('/offers')
    for (const width of [320, 390, 640, 768, 1024, 1280, 1366, 1440, 1536, 1920]) {
      await page.setViewportSize({ width, height: 800 })
      await expect(page.locator(role ? '#header-notifications' : '#header-login')).toBeVisible()
      await expect(page.locator('#header-snacks')).toBeVisible({ visible: width >= 1280 })
      const fit = await page.locator('header nav').first().evaluate((nav) => ({ page: document.documentElement.scrollWidth - innerWidth, nav: nav.scrollWidth - nav.clientWidth }))
      expect(fit, `${role ?? 'guest'} at ${width}px`).toEqual({ page: 0, nav: 0 })
    }
  }
})
