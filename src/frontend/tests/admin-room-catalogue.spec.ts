import { expect, test } from '@playwright/test'
import { apiError, mockApi } from './support/api'

const room = {
  id: 'a', name: 'Phòng A', format: '2D', operationalStatus: 'ACTIVE', hasActiveShowtimes: false, version: 3, rows: 2, columns: 3,
  seats: [1, 3, 1, 3].map((number, i) => ({
    id: 's' + i, row: i < 2 ? 1 : 2, number, label: (i < 2 ? 'A' : 'B') + number,
    type: 'REGULAR', operationalStatus: i === 0 ? 'OUT_OF_SERVICE' : 'ACTIVE',
  })),
}

test('seat counts exclude aisles and filters include rooms on later API pages', async ({ page }) => {
  const other = { ...room, id: 'b', name: 'Phòng B', format: 'IMAX', operationalStatus: 'MAINTENANCE', seats: room.seats.slice(1) }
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
  await expect(summary).toContainText('3 ghế khả dụng trong phòng hoạt động')
  await expect(summary).toContainText('1 ghế tạm ngưng')
  await expect(rows.first()).toContainText('3 / 4')
  await expect(rows.first()).toContainText('1 tạm ngưng')
  await page.getByRole('button', { name: /Bảo trì.*1/ }).click()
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

test('mobile retry opens the seating editor and cancelling discard preserves the draft', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 })
  const draft = { ...room, operationalStatus: 'DRAFT' }
  let available = false
  const api = await mockApi(page, 'ADMIN', ({ path }) => {
    if (path.startsWith('/admin/rooms?')) return available
      ? { json: { items: [draft], nextCursor: null } }
      : apiError(503, 'SERVICE_UNAVAILABLE', 'Temporarily unavailable')
    if (path === '/admin/rooms/a') return { json: draft }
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
  await page.getByRole('button', { name: 'Chỉnh sửa sơ đồ' }).click()
  await page.locator('#admin-room-layout-rows').fill('7')
  await page.keyboard.press('Escape')
  const confirm = page.getByRole('dialog', { name: 'Bỏ thay đổi sơ đồ?' })
  await expect(confirm).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(confirm).toHaveCount(0)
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

test('room design preview, activation, maintenance and reopening require explicit actions', async ({ page }) => {
  let current = { ...room, operationalStatus: 'DRAFT' }
  const api = await mockApi(page, 'ADMIN', ({ method, path, body }) => {
    if (path.startsWith('/admin/rooms?')) return { json: { items: [], nextCursor: null } }
    if (path === '/admin/rooms' && method === 'POST') return { json: current, status: 201 }
    if (path === '/admin/rooms/a' && method === 'PATCH') {
      const change = body as { operationalStatus: string }
      current = { ...current, operationalStatus: change.operationalStatus, version: current.version + 1 }
      return { json: current }
    }
  })
  await page.goto('/admin/rooms')
  await page.locator('#admin-room-create').click()
  await expect(page.locator('output')).toContainText('60 ghế thường')
  await page.locator('#admin-room-create-name').fill('Phòng A')
  await page.locator('#admin-room-create-rows').fill('2')
  await page.locator('#admin-room-create-columns').fill('3')
  await expect(page.locator('output')).toContainText('6 ghế thường')
  await page.locator('#admin-room-create-save').click()
  await page.getByRole('button', { name: 'Quay lại sơ đồ' }).click()
  const transition = page.locator('#admin-room-transition')
  await transition.click()
  await page.keyboard.press('Escape')
  expect(api.to('PATCH', '/admin/rooms/a')).toHaveLength(0)
  for (const label of ['Kích hoạt phòng', 'Chuyển sang bảo trì', 'Mở lại phòng']) {
    await expect(transition).toHaveText(label)
    await transition.click()
    await page.locator('#admin-room-transition-confirm').click()
    await expect(page.getByRole('dialog')).toHaveCount(1)
    await expect(page.locator('#admin-room-design')).toHaveCount(label === 'Chuyển sang bảo trì' ? 1 : 0)
  }
  expect(api.to('PATCH', '/admin/rooms/a').map((call) => call.body)).toEqual([
    { expectedVersion: 3, operationalStatus: 'ACTIVE' },
    { expectedVersion: 4, operationalStatus: 'MAINTENANCE' },
    { expectedVersion: 5, operationalStatus: 'ACTIVE' },
  ])
  api.expectNoUnexpectedCalls()
})

test('an occupied room is read-only until a fresh check clears the schedule', async ({ page }) => {
  let locked = true
  const api = await mockApi(page, 'ADMIN', ({ method, path, body }) => {
    const item = { ...room, hasActiveShowtimes: locked }
    if (path.startsWith('/admin/rooms?')) return { json: { items: [item], nextCursor: null } }
    if (path === '/admin/rooms/a') return { json: item }
    if (path === '/admin/rooms/a/layout' && method === 'PUT') return { json: { ...item, ...(body as object), version: 4 } }
  })
  await page.goto('/admin/rooms')
  await page.getByRole('button', { name: 'Sơ đồ ghế Phòng A' }).click()
  await expect(page.locator('#admin-room-transition')).toBeDisabled()
  await expect(page.locator('#admin-room-layout-rows')).toHaveCount(0)
  const first = page.locator('#admin-room-preview-1-1')
  await first.click()
  await expect(page.getByRole('dialog', { name: 'Ghế A1' })).toContainText('Chưa thể đổi trạng thái ghế')
  await expect(page.getByRole('dialog', { name: 'Ghế A1' }).locator('button[type=submit]')).toHaveCount(0)
  await page.keyboard.press('Escape')
  locked = false
  await page.locator('#admin-room-check').click()
  await expect(page.locator('#admin-room-transition')).toBeEnabled()
  await first.click()
  await page.getByRole('button', { name: 'Mở lại ghế' }).click()
  await expect(first).toHaveAttribute('aria-label', /đang hoạt động/)
  expect(api.to('PUT', '/admin/rooms/a/layout')[0].body).toEqual({
    expectedVersion: 3, rows: 2, columns: 3,
    seats: room.seats.map((seat) => ({ ...seat, operationalStatus: 'ACTIVE' })),
  })
  api.expectNoUnexpectedCalls()
})

test('preview follows the filtered numeric order and returns focus to the list', async ({ page }) => {
  const items = [10, 3, 2].map((n) => ({ ...room, id: String(n), name: 'Phòng ' + n, format: n === 3 ? 'IMAX' : '2D' }))
  const api = await mockApi(page, 'ADMIN', ({ path }) => {
    if (path.startsWith('/admin/rooms?')) return { json: { items, nextCursor: null } }
    const item = items.find((r) => path === '/admin/rooms/' + r.id)
    if (item) return { json: item }
  })
  await page.goto('/admin/rooms')
  await page.locator('#admin-rooms-format').selectOption('2D')
  const trigger = page.getByRole('button', { name: 'Sơ đồ ghế Phòng 2' })
  await trigger.click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toHaveAccessibleName('Phòng 2')
  await expect(dialog.getByRole('button', { name: 'Phòng trước' })).toBeDisabled()
  await expect(dialog.getByLabel('Chú giải sơ đồ')).toContainText('Ghế thường 4')
  await dialog.getByRole('button', { name: 'Phòng tiếp theo' }).click()
  await expect(dialog).toHaveAccessibleName('Phòng 10')
  await expect(dialog.getByRole('button', { name: 'Phòng tiếp theo' })).toBeDisabled()
  await page.setViewportSize({ width: 320, height: 620 })
  await expect(dialog.locator('#admin-room-transition')).toBeInViewport({ ratio: 1 })
  await dialog.getByRole('button', { name: 'Phòng trước' }).click()
  await expect(dialog).toHaveAccessibleName('Phòng 2')
  await page.keyboard.press('Escape')
  await expect(trigger).toBeFocused()
  await expect(page.locator('#admin-rooms-format')).toHaveValue('2D')
  api.expectNoUnexpectedCalls()
})

test('room dimensions support step buttons and keyboard entry within bounds', async ({ page }) => {
  const api = await mockApi(page, 'ADMIN', ({ path }) => {
    if (path.startsWith('/admin/rooms?')) return { json: { items: [room], nextCursor: null } }
  })
  await page.setViewportSize({ width: 320, height: 780 })
  await page.goto('/admin/rooms')
  await page.locator('#admin-room-create').click()
  const columns = page.locator('#admin-room-create-columns')
  await page.getByRole('button', { name: 'Tăng số cột' }).click()
  await expect(columns).toHaveValue('11')
  await expect(page.locator('output')).toContainText('66 ghế thường')
  await columns.press('ArrowDown')
  await expect(columns).toHaveValue('10')
  await columns.fill('100')
  await expect(page.getByRole('button', { name: 'Tăng số cột' })).toBeDisabled()
  await columns.fill('1')
  await expect(page.getByRole('button', { name: 'Giảm số cột' })).toBeDisabled()
  await page.getByRole('button', { name: 'Giảm số hàng' }).click()
  await expect(page.locator('#admin-room-create-rows')).toHaveValue('5')
  api.expectNoUnexpectedCalls()
})
