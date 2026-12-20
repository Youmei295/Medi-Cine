import { expect, test, type Page } from '@playwright/test'
import type { AdminRoom } from '../src/types/api'
import { apiError, mockApi } from './support/api'

const room: AdminRoom = {
  id: 'room_one', name: 'Phòng 1', version: 3, format: '2D', operationalStatus: 'ACTIVE', hasActiveShowtimes: false, rows: 1, columns: 2,
  seats: [
    { id: 'seat_1', row: 1, number: 1, label: 'A1', type: 'VIP', operationalStatus: 'ACTIVE' },
    { id: 'seat_2', row: 1, number: 2, label: 'A2', type: 'REGULAR', operationalStatus: 'ACTIVE' },
  ],
}

// The room response now includes the authoritative occupancy check, including cleaning time.
async function preview(page: Page, read: () => Partial<AdminRoom> | null, context?: Record<string, unknown>) {
  const api = await mockApi(page, 'ADMIN', call => {
    if (call.path.startsWith('/admin/rooms?')) return { json: { items: [room], nextCursor: null } }
    if (call.path === '/admin/rooms/' + room.id) {
      const result = read()
      return result ? { json: { ...room, ...result } } : apiError(503, 'UNAVAILABLE', 'Offline')
    }
    if (call.method === 'PUT' && call.path === '/admin/rooms/' + room.id + '/layout') {
      return apiError(409, 'LAYOUT_IN_USE', 'Room in use', context)
    }
  })
  await page.goto('/admin/rooms')
  await page.getByRole('button', { name: 'Sơ đồ ghế Phòng 1' }).click()
  return api
}

test('a fresh occupied room overrides a stale list: structure is locked, a seat can still leave service', async ({ page }) => {
  const api = await preview(page, () => ({ hasActiveShowtimes: true }), {
    conflictingSeatIds: ['seat_1'], conflictingShowtimeIds: ['show_1', 'show_2'],
  })
  await expect(page.locator('#admin-room-transition')).toBeDisabled()
  await expect(page.locator('#admin-room-design')).toHaveCount(0)
  await page.locator('#admin-room-preview-1-1').click()
  await expect(page.getByText(/ngừng bán ở mọi suất chưa bắt đầu/)).toBeVisible()
  await page.getByRole('button', { name: 'Tạm ngưng ghế' }).click()
  // The server knows who holds or bought the seat; the page names the seat and how many showtimes.
  await expect(page.getByText('Ghế A1 đang được giữ hoặc đã bán ở 2 suất chưa kết thúc.', { exact: false })).toBeVisible()
  expect(api.to('PUT', /\/layout$/).map(call => call.body)).toEqual([{
    expectedVersion: room.version, rows: 1, columns: 2,
    seats: [{ ...room.seats[0], operationalStatus: 'OUT_OF_SERVICE' }, room.seats[1]],
  }])
  api.expectNoUnexpectedCalls()
})

test('failed checks keep the lock until the server confirms the room is free', async ({ page }) => {
  let response: Partial<AdminRoom> | null = { hasActiveShowtimes: true }
  await preview(page, () => response)
  await expect(page.locator('#admin-room-check')).toBeVisible()
  response = null
  await page.locator('#admin-room-check').click()
  await expect(page.getByText('Không tải được chi tiết phòng chiếu').first()).toBeVisible()
  await expect(page.locator('#admin-room-transition')).toBeDisabled()
  response = { hasActiveShowtimes: false }
  await page.locator('#admin-room-check').click()
  await expect(page.locator('#admin-room-transition')).toBeEnabled()
  await expect(page.locator('#admin-room-design')).toHaveCount(0)
})

test('missing occupancy never falls back to the browser clock', async ({ page }) => {
  await preview(page, () => ({ hasActiveShowtimes: undefined }))
  await expect(page.getByText(/Chưa kiểm tra được lịch chiếu/)).toBeVisible()
  await expect(page.locator('#admin-room-transition')).toBeDisabled()
  await expect(page.locator('#admin-room-design')).toHaveCount(0)
})

test('maintenance permits large layout edits with a single keyboard tab stop', async ({ page }) => {
  const api = await preview(page, () => ({ operationalStatus: 'MAINTENANCE' }))
  await page.locator('#admin-room-design').click()
  await page.locator('#admin-room-layout-rows').fill('25')
  await page.locator('#admin-room-layout-columns').fill('25')
  await page.locator('#admin-room-layout-apply-size').click()
  const grid = page.locator('#admin-room-grid')
  await expect(grid).toHaveAttribute('aria-rowcount', '26')
  await expect(grid).toHaveAttribute('aria-colcount', '26')
  await expect(grid.locator('[tabindex="0"]')).toHaveCount(1)
  api.expectNoUnexpectedCalls()
})

test('a concurrent schedule rejects service changes without changing seat identity', async ({ page }) => {
  const api = await preview(page, () => ({ hasActiveShowtimes: false }))
  await page.locator('#admin-room-preview-1-1').click()
  await page.getByRole('button', { name: 'Tạm ngưng ghế' }).click()
  await expect(page.getByText(/Chờ hết lịch chiếu/)).toBeVisible()
  expect(api.to('PUT', /\/layout$/).map(call => call.body)).toEqual([{
    expectedVersion: room.version, rows: 1, columns: 2,
    seats: [{ ...room.seats[0], operationalStatus: 'OUT_OF_SERVICE' }, room.seats[1]],
  }])
  api.expectNoUnexpectedCalls()
})
