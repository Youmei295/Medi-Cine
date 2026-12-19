import { expect, test, type Page } from '@playwright/test'
import { apiError, mockApi } from './support/api'

const date = '2026-12-17'
const timestamp = (time: string, day = date) => `${day}T${time}:00+07:00`
const movies = [
  { id: 'm1', title: 'Mẹ Mìn', durationMinutes: 110, supportedFormats: ['2D'], status: 'NOW_SHOWING' },
  { id: 'm2', title: 'Đấu trường', durationMinutes: 100, supportedFormats: ['2D', 'IMAX'], status: 'NOW_SHOWING' },
]
const rooms = [
  { id: 'r1', name: 'Phòng A', format: '2D', operationalStatus: 'ACTIVE' },
  { id: 'r2', name: 'Phòng B', format: 'IMAX', operationalStatus: 'ACTIVE' },
  { id: 'r3', name: 'Phòng C', format: '2D', operationalStatus: 'INACTIVE' },
]
const future = {
  id: 's1', movieId: 'm1', roomId: 'r1', version: 2, format: '2D', pricingCategory: 'WEEKDAY',
  startsAt: timestamp('18:00'), endsAt: timestamp('19:50'), occupiedUntil: timestamp('20:05'),
  cleaningMinutes: 15, status: 'ACTIVE', cancellationStatus: 'NONE',
}
const rows = [
  { ...future, id: 'night', startsAt: timestamp('22:05', '2026-12-16'), endsAt: timestamp('23:55', '2026-12-16'), occupiedUntil: timestamp('00:10') },
  { ...future, id: 'past', movieId: 'm2', startsAt: timestamp('07:00'), endsAt: timestamp('08:40'), occupiedUntil: timestamp('08:55') },
  { ...future, id: 'playing', startsAt: timestamp('10:00'), endsAt: timestamp('11:50'), occupiedUntil: timestamp('12:05') },
  future,
  { ...future, id: 'tomorrow', startsAt: timestamp('18:00', '2026-12-18'), endsAt: timestamp('19:50', '2026-12-18'), occupiedUntil: timestamp('20:05', '2026-12-18') },
]

async function open(page: Page, mobile = false, denyCancel = false) {
  await page.setViewportSize(mobile ? { width: 390, height: 850 } : { width: 1440, height: 900 })
  await page.clock.setFixedTime(new Date(timestamp('11:00')))
  let cancelled = false
  const api = await mockApi(page, 'ADMIN', ({ path, method, body }) => {
    if (path.startsWith('/admin/movies?')) return { json: { items: movies, nextCursor: null } }
    if (path.startsWith('/admin/rooms?')) return { json: { items: rooms, nextCursor: null } }
    if (path.startsWith('/admin/showtimes?')) {
      const next = path.includes('cursor=more')
      const items = next ? rows.slice(2).map((s) => s.id === 's1' && cancelled ? { ...s, status: 'CANCELLED' } : s) : rows.slice(0, 2)
      return { json: { items, cleaningMinutes: 20, serverTime: timestamp('11:00'), nextCursor: next ? null : 'more' } }
    }
    if (path === '/admin/showtimes/s1' && method === 'GET') return { json: future }
    if (path === '/admin/showtimes/s1' && method === 'PATCH') return { json: future }
    if (path === '/admin/showtimes' && method === 'POST') return { status: 201, json: { ...future, id: 'new', ...(body as object) } }
    if (denyCancel && path.endsWith('/cancellation-impact')) return apiError(403, 'PERMISSION_REQUIRED', 'Forbidden')
    if (path === '/admin/showtimes/s1/cancellation-impact') return { json: {
      version: 2, impactToken: 'preview', heldSeats: 2, soldTickets: 4, affectedBookings: 3, expiresAt: timestamp('11:05'),
    } }
    if (path === '/admin/showtimes/s1/cancellations') {
      cancelled = true
      return { status: 202, json: { ...future, status: 'CANCELLED', cancellationStatus: 'COMPLETED' } }
    }
  })
  await page.goto('/admin/showtimes')
  await expect(page.locator('#admin-showtimes-movie')).toBeVisible()
  return api
}

test('timeline includes previous cleaning, empty rooms and blocked filtered screenings', async ({ page }) => {
  const api = await open(page)
  expect(api.to('GET', /cursor=more/)).toHaveLength(1)
  expect(api.to('GET', /^\/admin\/showtimes\?/)[0].path).toContain('date=2026-12-14')
  expect(api.to('GET', /^\/admin\/showtimes\?/)[0].path).toContain('windowDays=8')
  await expect(page.locator('[data-cleaning]')).toHaveCount(4)
  await expect(page.locator('[data-now]')).toHaveCount(1)
  await expect(page.locator('[data-track=r2] button')).toHaveCount(0)
  const input = page.locator('#admin-showtimes-movie')
  await input.fill('dau truong')
  await page.getByRole('option', { name: 'Đấu trường' }).click()
  await expect(page.locator('[data-track=r1] button:disabled')).toHaveCount(3)
  const track = page.locator('[data-track=r2]')
  await page.getByLabel('Cuộn ngang xem lịch trong ngày').evaluate((el) => { el.scrollLeft = 960 })
  const box = (await track.boundingBox())!
  const x = box.x + box.width * 11.55 / 24
  await page.mouse.click(x, box.y + box.height / 2)
  await expect(page.locator('#admin-showtime-room')).toHaveValue('r2')
  await expect(page.locator('#admin-showtime-date')).toHaveValue(date)
  await expect(page.locator('#admin-showtime-time')).toHaveValue('11:30')
  await expect(page.locator('#admin-showtime-movie')).toHaveValue('Đấu trường')
  await expect(page.getByText('13:30', { exact: true })).toBeVisible()
})

test('mobile list uses derived status, preserves filters across dates and avoids overflow', async ({ page }) => {
  await open(page, true)
  await expect(page.getByRole('table').getByRole('row')).toHaveCount(3)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy()
  await page.locator('#admin-showtimes-status').getByText('Đang chiếu').click()
  await expect(page.getByRole('row')).toHaveCount(1)
  await expect(page.getByRole('row')).toContainText('10:00')
  await page.locator('#admin-showtimes-status').getByText('Tất cả').click()
  await page.locator('#admin-showtimes-room').selectOption('r1')
  await page.locator('#admin-showtimes-movie').fill('me min')
  await page.getByRole('button', { name: 'Ngày tiếp theo' }).click()
  await expect(page.locator('#admin-showtimes-room')).toHaveValue('r1')
  await expect(page.locator('#admin-showtimes-movie')).toHaveValue('me min')
  await expect(page.getByRole('row')).toHaveCount(1)
  await page.getByRole('button', { name: 'Tất cả ngày' }).click()
  await expect(page.getByRole('row')).toHaveCount(4)
})

test('duplicate checks collisions, uses configured cleaning and reloads without inserting unrelated rows', async ({ page }) => {
  const api = await open(page, true)
  await page.getByRole('button', { name: /Thao tác khác.*18:00/ }).click()
  await page.getByText('Nhân bản suất').click()
  await expect(page.locator('#admin-showtime-room option')).toHaveCount(2)
  await expect(page.locator('#admin-showtime-date')).toHaveValue('2026-12-18')
  await expect(page.getByText(/Trùng lịch tại/)).toBeVisible()
  await page.locator('#admin-showtime-time').fill('20:05')
  await expect(page.getByText(/Trùng lịch tại/)).toHaveCount(0)
  await expect(page.getByText('22:15')).toBeVisible()
  await page.locator('#admin-showtime-save').click()
  await expect(page.getByRole('row')).toHaveCount(3)
  expect(api.to('POST', '/admin/showtimes')[0].body).toMatchObject({
    roomId: 'r1', movieId: 'm1', startsAt: timestamp('20:05', '2026-12-18'),
  })
  expect(api.to('GET', /cursor=more/)).toHaveLength(2)
})

test('edit preserves version and cancellation requires impact, reason and confirmation', async ({ page }) => {
  const api = await open(page, true)
  await page.locator('[data-row-action=edit]').click()
  await page.locator('#admin-showtime-time').fill('19:00')
  await page.locator('#admin-showtime-save').click()
  await expect(page.locator('#admin-showtime-save')).toHaveCount(0)
  expect(api.to('PATCH', '/admin/showtimes/s1')[0].body).toMatchObject({ expectedVersion: 2, startsAt: timestamp('19:00') })
  await page.getByRole('button', { name: /Thao tác khác.*18:00/ }).click()
  await page.locator('[data-row-action=cancel]').click()
  await expect(page.getByText('Vé đã bán')).toBeVisible()
  expect(api.to('POST', '/admin/showtimes/s1/cancellations')).toHaveLength(0)
  await page.locator('#admin-showtime-cancel-reason').fill('Bảo trì')
  await page.locator('#admin-showtime-cancel-confirm').click()
  await expect(page.getByRole('row').filter({ hasText: 'Đã huỷ' })).toHaveCount(1)
  expect(api.to('POST', '/admin/showtimes/s1/cancellations')[0].body).toMatchObject({
    expectedVersion: 2, impactToken: 'preview', confirm: true, reason: 'Bảo trì',
  })
})

test('a denied impact check cannot open the cancellation dialog or send a write', async ({ page }) => {
  const api = await open(page, true, true)
  await page.getByRole('button', { name: /Thao tác khác.*18:00/ }).click()
  await page.locator('[data-row-action=cancel]').click()
  await expect(page.getByText('Thiếu quyền huỷ suất chiếu')).toBeVisible()
  await expect(page.locator('#admin-showtime-cancel-confirm')).toHaveCount(0)
  expect(api.to('POST', '/admin/showtimes/s1/cancellations')).toHaveLength(0)
  api.expectNoUnexpectedCalls()
})

test('a filter preselects the film and room and a draft stays out of the on-sale list', async ({ page }) => {
  const api = await open(page, true)
  await page.locator('#admin-showtimes-room').selectOption('r1')
  await page.locator('#admin-showtimes-movie').fill('me min')
  await page.getByRole('option', { name: 'Mẹ Mìn' }).click()
  await page.locator('#admin-showtimes-status').getByText('Đang mở bán').click()
  await page.locator('#admin-showtime-create').click()
  await expect(page.locator('#admin-showtime-movie')).toHaveValue('Mẹ Mìn')
  await expect(page.locator('#admin-showtime-room')).toHaveValue('r1')
  await expect(page.locator('#admin-showtime-date')).toHaveValue(date)
  await page.locator('#admin-showtime-time').fill('21:00')
  await page.getByRole('radio', { name: 'Bản nháp' }).check()
  await page.locator('#admin-showtime-save').click()
  await expect(page.getByRole('row')).toHaveCount(1)
  expect(api.to('POST', '/admin/showtimes')[0].body).toMatchObject({ status: 'DRAFT', startsAt: timestamp('21:00') })
  api.expectNoUnexpectedCalls()
})

test('narrow screens keep room and format labels readable with filters applied', async ({ page }) => {
  await open(page, true)
  await page.setViewportSize({ width: 320, height: 780 })
  const room = page.locator('#admin-showtimes-room')
  await page.locator('#admin-showtimes-format').selectOption('2D')
  await expect(room).toBeVisible()
  expect((await room.boundingBox())!.width).toBeGreaterThanOrEqual(150)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
})
