import { expect, test, type Page } from '@playwright/test'
import type { AdminRoom } from '../src/types/api'
import { apiError, mockApi } from './support/api'

const room: AdminRoom = {
  id: 'room_one', name: 'Phòng 1', version: 3, format: '2D', operationalStatus: 'ACTIVE', rows: 1, columns: 2,
  seats: [{ id: 'seat_1', row: 1, number: 1, label: 'A1', type: 'VIP', operationalStatus: 'ACTIVE' }],
}
const now = Date.UTC(2025, 0, 1)
const show = (minutes: number) => ({
  roomId: room.id, status: 'ACTIVE', endsAt: new Date(now - 60_000).toISOString(),
  occupiedUntil: new Date(now + minutes * 60_000).toISOString(),
})

async function openEditor(page: Page, schedule: (query: URLSearchParams) => {
  items: unknown[]
  nextCursor?: string
  date?: string
} | null) {
  const api = await mockApi(page, 'ADMIN', call => {
    if (call.path.startsWith('/admin/rooms?')) return { json: { items: [room], nextCursor: null } }
    if (call.path === '/admin/rooms/' + room.id) return { json: room }
    if (call.method === 'PUT' && call.path === '/admin/rooms/' + room.id + '/layout') {
      return apiError(409, 'LAYOUT_IN_USE', 'Room in use')
    }
  })
  await page.route('**/api/v1/admin/showtimes?*', route => {
    const query = new URL(route.request().url()).searchParams
    expect(query.get('roomId')).toBe(room.id)
    expect(query.get('status')).toBe('ACTIVE')
    const result = schedule(query)
    if (!result) return route.fulfill({ status: 503, json: {} })
    return route.fulfill({
      headers: { Date: result.date ?? new Date(now).toUTCString() },
      json: { items: result.items, nextCursor: result.nextCursor ?? null },
    })
  })
  await page.goto('/admin/rooms')
  await page.getByRole('button', { name: 'Sửa sơ đồ', exact: true }).click()
  await expect(page.locator('#admin-room-grid')).toBeVisible()
  return api
}

test('unfinished sessions across pages lock structure, preserve seat identity and surface a rejected save', async ({ page }) => {
  const api = await openEditor(page, query => query.has('cursor')
    ? { items: [show(10), show(120)] }
    : { items: [show(-10), show(0)], nextCursor: 'more' })
  await expect(page.getByText('Phòng có 2 suất chiếu chưa kết thúc')).toBeVisible()
  for (const id of ['layout-rows', 'layout-columns', 'layout-apply-size', 'layout-fill', 'layout-relabel',
    'tool-regular', 'tool-vip', 'tool-sweetbox', 'tool-aisle', 'tool-select']) {
    await expect(page.locator('#admin-room-' + id)).toBeDisabled()
  }
  // Room information lives in its own dialog, which counts the sessions again and locks the same fields.
  await page.locator('[data-row-action="edit-info"]:visible').first().click()
  await expect(page.getByRole('dialog').getByText('Phòng có 2 suất chiếu chưa kết thúc')).toBeVisible()
  for (const id of ['format', 'status']) await expect(page.locator('#admin-room-' + id)).toBeDisabled()
  await expect(page.locator('#admin-room-name')).toBeEnabled()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.locator('#admin-room-tool-out-of-service')).toHaveAttribute('aria-pressed', 'true')
  await page.locator('[data-seat-position="A2"]').click()
  const seat = page.locator('[data-seat-position="A1"]')
  await seat.press('Enter')
  await expect(seat).toHaveAccessibleName(/tạm ngưng/)
  await page.locator('#admin-room-layout-save').click()
  await expect(page.getByText(/Huỷ hoặc chờ các suất đó kết thúc rồi thử lại/)).toBeVisible()
  expect(api.to('PUT', /\/layout$/).map(call => call.body)).toEqual([{
    expectedVersion: room.version, rows: 1, columns: 2,
    seats: [{ ...room.seats[0], operationalStatus: 'OUT_OF_SERVICE' }],
  }])
  await seat.click()
  await expect(seat).toHaveAccessibleName(/đang hoạt động/)
  api.expectNoUnexpectedCalls()
})

test('a failed schedule read locks the room until a retry confirms the last session ended', async ({ page }) => {
  let offline = true
  await openEditor(page, () => offline ? null : { items: [show(0)] })
  await expect(page.getByText('Chưa kiểm tra được lịch chiếu')).toBeVisible()
  await expect(page.locator('#admin-room-layout-rows')).toBeDisabled()
  offline = false
  await page.getByRole('button', { name: 'Tải lại phòng mới nhất' }).click()
  await expect(page.locator('#admin-room-layout-rows')).toBeEnabled()
  await page.locator('#admin-room-tool-select').click()
  await page.locator('[data-seat-position="A1"]').click()
  await expect(page.locator('#admin-room-seat-label')).toBeEditable()
})

test('an invalid server clock never falls back to the browser clock', async ({ page }) => {
  await openEditor(page, () => ({ items: [show(-1)], date: 'invalid' }))
  await expect(page.getByText('Chưa kiểm tra được lịch chiếu')).toBeVisible()
  await expect(page.locator('#admin-room-layout-rows')).toBeDisabled()
  await page.locator('[data-row-action="edit-info"]:visible').first().click()
  await expect(page.locator('#admin-room-format')).toBeDisabled()
})

test('an empty schedule allows resizing a large room with a single keyboard tab stop', async ({ page }) => {
  const api = await openEditor(page, () => ({ items: [] }))
  await page.locator('#admin-room-layout-rows').fill('25')
  await page.locator('#admin-room-layout-columns').fill('25')
  await page.locator('#admin-room-layout-apply-size').click()
  const grid = page.locator('#admin-room-grid')
  await expect(grid).toHaveAttribute('aria-rowcount', '26')
  await expect(grid).toHaveAttribute('aria-colcount', '26')
  await expect(grid.locator('[tabindex="0"]')).toHaveCount(1)
  api.expectNoUnexpectedCalls()
})

test('a repeated cursor cannot make a partial schedule look empty', async ({ page }) => {
  await openEditor(page, () => ({ items: [show(-1)], nextCursor: 'same' }))
  await expect(page.getByText('Chưa kiểm tra được lịch chiếu')).toBeVisible()
  await expect(page.locator('#admin-room-tool-aisle')).toBeDisabled()
})
