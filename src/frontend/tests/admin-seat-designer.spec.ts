import { expect, test, type Page } from '@playwright/test'
import { mockApi } from './support/api'

const room = {
  id: 'room-a', name: 'Phòng A', format: '2D', operationalStatus: 'DRAFT', hasActiveShowtimes: false,
  rows: 2, columns: 4, version: 4,
  seats: Array.from({ length: 8 }, (_, i) => ({
    id: 'seat-' + i, row: i < 4 ? 1 : 2, number: i % 4 + 1, label: (i < 4 ? 'A' : 'B') + (i % 4 + 1),
    type: 'REGULAR', operationalStatus: 'ACTIVE',
  })),
}
const endpoint = '/admin/rooms/room-a/layout'

async function design(page: Page, fromMovies = false) {
  const api = await mockApi(page, 'ADMIN', ({ method, path, body }) => {
    if (path.startsWith('/admin/movies?')) return { json: { items: [], nextCursor: null } }
    if (path.startsWith('/admin/rooms?')) return { json: { items: [room], nextCursor: null } }
    if (path === '/admin/rooms/room-a') return { json: room }
    if (method === 'PUT' && path === endpoint) return { json: { ...room, ...(body as object), version: 5 } }
  })
  if (fromMovies) {
    await page.goto('/admin/movies')
    await page.locator('.admin-rail a[href="/admin/rooms"]').click()
  } else {
    await page.goto('/admin/rooms')
  }
  await page.getByRole('button', { name: 'Sơ đồ ghế Phòng A' }).click()
  await page.locator('#admin-room-design').click()
  await expect(page.locator('#admin-room-grid')).toBeVisible()
  return api
}

function cell(page: Page, position: string) {
  return page.locator(`#admin-room-grid [data-seat-position="${position}"]`)
}

async function drag(page: Page, from: string, to: string) {
  await cell(page, from).hover()
  await page.mouse.down()
  await cell(page, to).hover({ force: true })
  await expect(cell(page, to)).toHaveAttribute('aria-selected', 'true')
  await page.mouse.up()
}

test('a rectangular drag is one edit, supports undo and redo, and saves by version', async ({ page }) => {
  const api = await design(page)
  const grid = page.locator('#admin-room-grid')
  const panel = page.locator('dialog[open] aside')
  const box = (await grid.boundingBox())!
  expect((await panel.boundingBox())!.x).toBeGreaterThan(box.x + box.width)
  await page.locator('#admin-room-tool-vip').click()
  await drag(page, 'B3', 'A2')
  const vip = grid.getByRole('gridcell', { name: /VIP/ })
  await expect(vip).toHaveCount(4)
  await page.keyboard.press('Control+z')
  await expect(vip).toHaveCount(0)
  await page.keyboard.press('Control+y')
  await expect(vip).toHaveCount(4)
  await page.keyboard.press('Control+s')
  await expect(page.locator('#admin-room-preview')).toBeVisible()
  expect(api.to('PUT', endpoint)).toHaveLength(1)
  const body = api.to('PUT', endpoint)[0].body as typeof room
  expect(body).toMatchObject({ expectedVersion: 4, rows: 2, columns: 4 })
  expect(body.seats.filter((s) => s.type === 'VIP').map((s) => s.label)).toEqual(['A2', 'A3', 'B2', 'B3'])
  expect(body.seats.map((s) => s.id)).toEqual(room.seats.map((s) => s.id))
  api.expectNoUnexpectedCalls()
})

test('whole rows, columns and rectangular selections protect couple seats', async ({ page }) => {
  const api = await design(page)
  await drag(page, 'A1', 'A3')
  await page.locator('#admin-room-tool-sweetbox').click()
  await expect(page.getByText(/số cột chẵn/)).toBeVisible()
  await expect(page.locator('#admin-room-grid [role=gridcell]')).toHaveCount(8)
  await page.getByRole('button', { name: 'Chọn hàng A' }).click()
  await page.locator('#admin-room-tool-sweetbox').click()
  await expect(page.getByRole('gridcell', { name: /ghế đôi/i })).toHaveCount(2)
  await page.getByRole('button', { name: 'Chọn cột 2' }).click()
  await page.locator('#admin-room-tool-aisle').click()
  await expect(page.getByText(/thuộc ghế đôi/)).toBeVisible()
  await expect(cell(page, 'B2')).toHaveText('B2')
  await page.keyboard.press('Control+z')
  await page.getByRole('button', { name: 'Chọn cột 2' }).click()
  await page.locator('#admin-room-tool-aisle').click()
  await page.locator('#admin-room-more').click()
  await page.locator('#admin-room-layout-relabel').click()
  await expect(page.locator('#admin-room-more')).toBeFocused()
  await expect(cell(page, 'A3')).toHaveText('A2')
  await expect(cell(page, 'B4')).toHaveText('B3')
  expect(api.to('PUT', endpoint)).toHaveLength(0)
  api.expectNoUnexpectedCalls()
})

test('double-click edits properties without painting and rejects duplicate labels', async ({ page }) => {
  const api = await design(page)
  await page.locator('#admin-room-tool-aisle').click()
  await cell(page, 'A1').dblclick()
  const dialog = page.getByRole('dialog', { name: 'Ghế A1' })
  await dialog.locator('#admin-room-seat-label').fill('A2')
  await dialog.getByRole('button', { name: 'Áp dụng' }).click()
  await expect(dialog.getByText(/bị trùng/)).toBeVisible()
  await dialog.locator('#admin-room-seat-label').fill('Z1')
  await dialog.getByRole('button', { name: 'Áp dụng' }).click()
  await expect(cell(page, 'A1')).toHaveText('Z1')
  await page.keyboard.press('Control+z')
  await expect(cell(page, 'A1')).toHaveText('A1')
  await expect(page.locator('#admin-room-layout-save')).toBeDisabled()
  api.expectNoUnexpectedCalls()
})

test('resizing, filling and restoring remain reversible before saving', async ({ page }) => {
  const api = await design(page)
  const columns = page.locator('#admin-room-layout-columns')
  await columns.fill('5')
  await page.locator('#admin-room-layout-apply-size').click()
  await expect(cell(page, 'B5')).toHaveText('Lối đi')
  await page.locator('#admin-room-more').click()
  await page.locator('#admin-room-layout-fill').click()
  await expect(cell(page, 'B5')).toHaveText('B5')
  await page.locator('#admin-room-more').click()
  await page.getByRole('button', { name: 'Khôi phục sơ đồ đã lưu' }).click()
  await expect(columns).toHaveValue('4')
  await page.getByRole('button', { name: 'Hoàn tác', exact: true }).click()
  await expect(columns).toHaveValue('5')
  await expect(cell(page, 'A5')).toHaveText('A5')
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Bỏ thay đổi' }).click()
  await expect(page.locator('#admin-room-preview')).toBeVisible()
  expect(api.to('PUT', endpoint)).toHaveLength(0)
  api.expectNoUnexpectedCalls()
})

test('touch selection fits the mobile viewport and manual zoom can be reset', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 850 })
  const api = await design(page)
  const grid = page.locator('#admin-room-grid')
  const zoom = page.getByRole('group', { name: 'Thu phóng sơ đồ' })
  const percentage = zoom.locator('span.tabular')
  const fit = page.getByRole('button', { name: 'Vừa khung' })
  await expect(fit).toHaveAttribute('aria-pressed', 'true')
  const initial = await percentage.innerText()
  await page.getByRole('button', { name: 'Phóng to' }).click()
  await expect(percentage).not.toHaveText(initial)
  await fit.click()
  await expect(percentage).toHaveText(initial)
  const start = (await cell(page, 'A1').boundingBox())!
  const end = (await cell(page, 'B4').boundingBox())!
  expect(end.x + end.width).toBeLessThan(390)
  const touch = await page.context().newCDPSession(page)
  await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: start.x + 5, y: start.y + 5 }] })
  await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: end.x + 5, y: end.y + 5 }] })
  await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await expect(grid.locator('[aria-selected=true]')).toHaveCount(8)
  await page.locator('#admin-room-tool-vip').click()
  await expect(grid.getByRole('gridcell', { name: /VIP/ })).toHaveCount(8)
  api.expectNoUnexpectedCalls()
})

test('the properties dialog shows position and type without offering a type selector', async ({ page }) => {
  await design(page)
  await cell(page, 'A3').click()
  const dialog = page.getByRole('dialog', { name: 'Ghế A3' })
  await expect(dialog.locator('#admin-room-seat-position')).toHaveText('Hàng A, cột 3')
  await expect(dialog.locator('#admin-room-seat-type')).toHaveText('Ghế thường')
  await expect(dialog.locator('select[name=seatType]')).toHaveCount(0)
  await dialog.locator('#admin-room-seat-status').selectOption('OUT_OF_SERVICE')
  await dialog.getByRole('button', { name: 'Áp dụng' }).click()
  await page.locator('#admin-room-tool-sweetbox').click()
  await cell(page, 'A2').click()
  await expect(cell(page, 'A2')).toHaveAccessibleName(/ghế đôi.*tạm ngưng/i)
  await page.locator('#admin-room-tool-regular').click()
  await cell(page, 'A2').click()
  for (const pos of ['A2', 'A3']) await expect(cell(page, pos)).toHaveAccessibleName(/ghế thường.*tạm ngưng/i)
})

test('pair preview, one-click merge and VIP split respect boundaries and undo', async ({ page }) => {
  await design(page)
  await page.locator('#admin-room-tool-sweetbox').click()
  const first = cell(page, 'A3')
  const second = cell(page, 'A4')
  await second.hover()
  await expect(second).toHaveAttribute('data-pair-preview', /bên phải/)
  await second.click()
  await expect(page.getByRole('alert')).toContainText('bên phải')
  await expect(page.locator('#admin-room-layout-save')).toBeDisabled()
  await first.hover()
  for (const item of [first, second]) await expect(item).toHaveAttribute('data-pair-preview', 'valid')
  await first.click()
  await expect(first).toHaveAttribute('aria-colspan', '2')
  await expect(second).toHaveCount(0)
  await cell(page, 'A2').hover()
  await expect(cell(page, 'A2')).toHaveAttribute('data-pair-preview', /cắt ngang/)
  await cell(page, 'A2').click()
  await expect(page.getByRole('alert')).toContainText('cắt ngang')
  await page.locator('#admin-room-tool-vip').click()
  await first.click()
  for (const item of [first, second]) await expect(item).toHaveAccessibleName(/VIP/)
  await page.keyboard.press('Control+z')
  await expect(first).toHaveAttribute('aria-colspan', '2')
  await page.keyboard.press('Control+z')
  await expect(second).toHaveText('A4')
  await expect(page.locator('#admin-room-layout-save')).toBeDisabled()
})

test('large layouts start at a usable size and fit on demand', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 850 })
  await design(page)
  await page.locator('#admin-room-layout-rows').fill('25')
  await page.locator('#admin-room-layout-columns').fill('25')
  await page.locator('#admin-room-layout-apply-size').click()
  await expect(cell(page, 'Y25')).toHaveCount(1)
  expect((await cell(page, 'A1').boundingBox())!.height).toBeGreaterThanOrEqual(40)
  await page.getByRole('button', { name: 'Vừa khung' }).click()
  await expect(cell(page, 'A1')).toBeInViewport({ ratio: 1 })
  await expect(cell(page, 'Y25')).toBeInViewport({ ratio: 1 })
})

test('Back keeps pending room dimensions when the admin stays', async ({ page }) => {
  await design(page, true)
  const columns = page.locator('#admin-room-layout-columns')
  await columns.fill('8')
  await page.evaluate(() => history.back())
  await page.getByRole('button', { name: 'Ở lại' }).click()
  await expect(columns).toHaveValue('8')
  await page.locator('#admin-room-layout-apply-size').click()
  await page.evaluate(() => history.back())
  await page.getByRole('button', { name: 'Ở lại' }).click()
  await expect(cell(page, 'B8')).toBeVisible()
})
