import { expect, test, type Page } from '@playwright/test'
import { mockApi, watchConsole } from './support/api'

const scene = (page: Page) => page.locator('[data-lit]')
const cord = (page: Page) => page.getByRole('button', { name: 'Kéo dây đèn để gọi xe tuần lộc' })
/** True while the sleigh is somewhere over the picture. */
const sleighInSight = (page: Page) => page.locator('.sleigh-sled').evaluate((sled) => {
  const box = sled.getBoundingClientRect()
  return Number(getComputedStyle(sled).opacity) > 0.5 && box.left < innerWidth && box.right > 0
})

test('the star sends Santa out: pulled, tapped or with the keyboard', async ({ page }) => {
  test.slow() // Waits for three whole rides across the sky.
  const clean = watchConsole(page)
  await mockApi(page, null, () => undefined)
  await page.goto('/login')
  // One ride by itself on the first visit, then the sky is empty again.
  await expect.poll(() => sleighInSight(page)).toBe(true)
  await expect.poll(() => sleighInSight(page), { timeout: 15_000 }).toBe(false)

  const star = (await cord(page).boundingBox())!
  const [x, y] = [star.x + star.width / 2, star.y + star.height / 2]
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 6, y + 70, { steps: 6 })
  await expect(scene(page)).toHaveAttribute('data-lit', 'false')
  await page.mouse.up()
  await expect(scene(page)).toHaveAttribute('data-lit', 'true')
  await expect.poll(() => sleighInSight(page)).toBe(true)
  await expect.poll(() => sleighInSight(page), { timeout: 15_000 }).toBe(false)

  await cord(page).focus()
  await page.keyboard.press('Enter')
  await expect.poll(() => sleighInSight(page)).toBe(true)
  await expect(scene(page)).toHaveAttribute('data-lit', 'true')
  clean()
})

test('the form works while the scene plays and the scene never covers it', async ({ page }) => {
  await mockApi(page, null, (call) => call.method === 'POST' && call.path === '/auth/sessions'
    ? { status: 401, json: { code: 'INVALID_CREDENTIALS', message: 'x', requestId: 'r', details: [] } } : undefined)
  for (const [width, height] of [[1440, 900], [1024, 700], [390, 844], [320, 640]]) {
    await page.setViewportSize({ width, height })
    await page.goto('/login')
    await page.locator('#login-email').fill('khach@example.invalid')
    await page.locator('#login-password').fill(crypto.randomUUID())
    await page.locator('#login-submit').click()
    await expect(page.getByRole('alert')).toContainText('Email hoặc mật khẩu không đúng')
    await page.locator('#login-tab-register').click()
    await expect(page.locator('#login-display-name')).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), `${width}px`).toBe(0)
  }
})

test('reduced motion: a still picture without the cord', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await mockApi(page, null, () => undefined)
  await page.goto('/login')
  await expect(page.getByRole('heading', { level: 1, name: 'Đăng nhập' })).toBeVisible()
  await expect(page.locator('#login-cord')).toBeHidden()
  await expect(page.locator('#login-bells')).toBeHidden()
  await page.waitForTimeout(2000)
  expect(await sleighInSight(page)).toBe(false)
})
