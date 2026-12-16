import { expect, test } from '@playwright/test'
import { apiError, mockApi } from './support/api'

const room = {
  id: 'a', name: 'Phòng A', format: '2D', operationalStatus: 'ACTIVE', version: 3, rows: 2, columns: 3,
  seats: [1, 3, 1, 3].map((number, i) => ({
    id: 's' + i, row: i < 2 ? 1 : 2, number, label: (i < 2 ? 'A' : 'B') + number,
    type: 'REGULAR', operationalStatus: i === 0 ? 'OUT_OF_SERVICE' : 'ACTIVE',
  })),
}

test('seat counts exclude aisles and filters include rooms on later API pages', async ({ page }) => {
  const other = { ...room, id: 'b', name: 'Phòng B', format: 'IMAX', operationalStatus: 'INACTIVE', seats: room.seats.slice(1) }
  const api = await mockApi(page, 'ADMIN', ({ path }) => {
    if (path.startsWith('/admin/rooms?')) {
      return { json: path.includes('cursor=more')
        ? { items: [other], nextCursor: null }
        : { items: [room], nextCursor: 'more' } }
    }
  })
  await page.goto('/admin/rooms')
  const rows = page.locator('tbody tr')
  await expect(rows).toHaveCount(2)
  const summary = page.getByLabel('Thống kê ghế')
  await expect(summary).toContainText('7 ghế')
  await expect(summary).toContainText('6 ghế hoạt động')
  await expect(summary).toContainText('1 ghế tạm ngưng')
  await expect(rows.first()).toContainText('3 / 4')
  await expect(rows.first()).toContainText('1 tạm ngưng')
  await page.getByRole('button', { name: /Đã ngưng.*1/ }).click()
  await expect(rows).toHaveCount(1)
  await expect(rows).toContainText('Phòng B')
  await page.getByRole('combobox', { name: 'Định dạng' }).selectOption('IMAX')
  await page.getByRole('searchbox', { name: 'Tìm theo tên phòng' }).fill('PHÒNG A')
  await expect(page.getByText('Không tìm thấy phòng chiếu')).toBeVisible()
  await page.getByRole('button', { name: 'Xoá bộ lọc' }).click()
  await expect(rows).toHaveCount(2)
  await page.locator('#admin-rooms-format').selectOption('2D')
  await expect(rows).toHaveCount(1)
  await expect(rows).toContainText('Phòng A')
  api.expectNoUnexpectedCalls()
})

test('mobile retry opens the seating editor and revisiting it preserves the draft', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 })
  let available = false
  const api = await mockApi(page, 'ADMIN', ({ path }) => {
    if (path.startsWith('/admin/rooms?')) return available
      ? { json: { items: [room], nextCursor: null } }
      : apiError(503, 'SERVICE_UNAVAILABLE', 'Temporarily unavailable')
    if (path === '/admin/rooms/a') return { json: room }
  })
  await page.goto('/admin/rooms')
  await expect(page.getByText('Không tải được danh sách phòng chiếu', { exact: true })).toBeVisible()
  available = true
  await page.getByRole('button', { name: 'Thử lại' }).click()
  const layout = page.getByRole('button', { name: 'Sơ đồ ghế Phòng A' })
  await expect(layout).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await layout.click()
  const title = page.getByRole('heading', { name: 'Phòng A', exact: true })
  await expect(title).toBeFocused()
  await page.locator('#admin-room-layout-rows').fill('7')
  await layout.click()
  await expect(title).toBeFocused()
  await expect(page.locator('#admin-room-layout-rows')).toHaveValue('7')
  expect(api.to('GET', '/admin/rooms/a')).toHaveLength(1)
  api.expectNoUnexpectedCalls()
})

test('staff cannot access room management', async ({ page }) => {
  const api = await mockApi(page, 'STAFF', () => undefined)
  await page.goto('/admin/rooms')
  await expect(page.getByRole('heading', { name: 'Không có quyền truy cập' })).toBeVisible()
  expect(api.to('GET', /^\/admin\/rooms/)).toHaveLength(0)
  api.expectNoUnexpectedCalls()
})
