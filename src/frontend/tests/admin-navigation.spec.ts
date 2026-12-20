import { expect, test } from '@playwright/test'
import { mockApi } from './support/api'

test('hover overlays content, tolerates brief exits and remembers pinning', async ({ page }) => {
  await mockApi(page, 'ADMIN', ({ path }) => path.startsWith('/admin/') ? { json: { items: [], nextCursor: null } } : undefined)
  await page.mouse.move(600, 300)
  await page.goto('/admin/rooms')
  const rail = page.locator('.admin-rail')
  const main = page.locator('#admin-main')
  const movies = rail.getByRole('link', { name: 'Phim', exact: true })
  await expect(rail).toHaveCSS('width', '72px')
  await expect(rail).toHaveCSS('border-radius', '18px')
  expect(await rail.boundingBox()).toMatchObject({ x: 10, y: 10, height: page.viewportSize()!.height - 20 })
  const left = (await main.boundingBox())!.x
  const top = (await movies.boundingBox())!.y
  await movies.hover()
  await expect(rail).toHaveCSS('width', '240px')
  expect((await main.boundingBox())!.x).toBe(left)
  expect((await movies.boundingBox())!.y).toBe(top)
  await page.mouse.move(600, 300)
  // The rail waits before it closes; read the delay itself, a slow machine misses a 300 ms window.
  await expect(rail).toHaveCSS('transition-delay', '0.3s, 0.3s')
  await expect(rail).toHaveCSS('width', '72px')
  await movies.hover()
  await rail.getByRole('button', { name: 'Ghim thanh bên' }).click()
  await page.mouse.move(600, 300)
  await page.reload()
  await expect(rail).toHaveCSS('width', '240px')
  await rail.getByRole('button', { name: 'Bỏ ghim thanh bên' }).click()
  await page.mouse.move(600, 300)
  await expect(rail).toHaveCSS('width', '72px')
})

test('keyboard focus reveals the rail even with motion disabled', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await mockApi(page, 'ADMIN', ({ path }) => path.startsWith('/admin/') ? { json: { items: [], nextCursor: null } } : undefined)
  await page.mouse.move(600, 300)
  await page.goto('/admin/rooms')
  const rail = page.locator('.admin-rail')
  await expect(rail).toHaveCSS('width', '72px')
  await page.locator('a[href="#admin-main"]').focus()
  await page.keyboard.press('Tab')
  await expect(rail).toHaveCSS('width', '240px')
  await expect(rail.locator('[aria-current="page"]')).toHaveAccessibleName('Phòng chiếu và ghế')
  await expect(rail).toHaveCSS('transition-duration', '0s')
})

test('mobile drawer closes on Escape, navigation and desktop resize', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 667 })
  await mockApi(page, 'ADMIN', ({ path }) => path.startsWith('/admin/') ? { json: { items: [], nextCursor: null } } : undefined)
  await page.goto('/admin/rooms')
  const trigger = page.getByRole('button', { name: 'Mở điều hướng' })
  const drawer = page.getByRole('dialog', { name: 'Điều hướng quản trị' })
  await trigger.click()
  await expect(drawer).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(trigger).toBeFocused()
  await trigger.click()
  await drawer.getByRole('link', { name: 'Phim', exact: true }).click()
  await expect(drawer).toBeHidden()
  await expect(page).toHaveURL(/admin\/movies$/)
  await trigger.click()
  await page.setViewportSize({ width: 1280, height: 720 })
  await expect(drawer).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Ghim thanh bên' })).toBeVisible()
})

test.describe('touch-only tablets', () => {
  test.use({ hasTouch: true, viewport: { width: 1180, height: 820 } })
  test('wide touch devices use the drawer without requiring hover', async ({ page }) => {
    await mockApi(page, 'ADMIN', ({ path }) => path.startsWith('/admin/') ? { json: { items: [], nextCursor: null } } : undefined)
    await page.goto('/admin/rooms')
    await page.getByRole('button', { name: 'Mở điều hướng' }).tap()
    await expect(page.getByRole('link', { name: 'Phòng chiếu và ghế' })).toBeVisible()
  })
})

for (const role of ['STAFF', 'ADMIN'] as const) {
  test(role + ' can open the account menu and sign out on mobile', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 640 })
    const api = await mockApi(page, role, ({ method, path }) => method === 'DELETE'
      ? { status: 204 } : path.startsWith('/auth/') || path === '/capabilities' ? undefined : { json: { items: [], nextCursor: null } })
    await page.goto(role === 'STAFF' ? '/staff/check-in' : '/admin/rooms')
    if (role === 'ADMIN') await page.getByRole('button', { name: 'Mở điều hướng' }).click()
    else await expect(page.getByRole('button', { name: 'Mở điều hướng' })).toHaveCount(0)
    await page.getByRole('button', { name: /^Tài khoản của/ }).click()
    await expect(page.getByRole('link', { name: 'Trang khách hàng' })).toBeVisible()
    await page.locator('#workspace-logout').click()
    await expect(page).toHaveURL(/\/login/)
    expect(api.to('DELETE', /auth\/session$/)).toHaveLength(1)
  })
}
