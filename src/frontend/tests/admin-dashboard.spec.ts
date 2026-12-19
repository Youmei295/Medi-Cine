import { expect, test } from '@playwright/test'
import { mockApi } from './support/api'

function dashboard(path: string, empty = false) {
  const query = new URLSearchParams(path.split('?')[1])
  const from = query.get('from')!
  const to = query.get('to')!
  const metrics = {
    capacity: empty ? 0 : 100, soldSeats: empty ? 0 : 25, occupancyPercent: empty ? 0 : 25,
    ticketsSold: empty ? 0 : 25, admissions: empty ? 0 : 20, admissionPercent: empty ? 0 : 80,
    revenue: empty ? 0 : 2500000, collectedAmount: empty ? 0 : 2500000,
    pendingAmount: 0, refundedAmount: 0, pendingRefundAmount: 0,
  }
  const groupId = new Date(Date.parse(to) - 1 + 7 * 3600000).toISOString().slice(0, 10)
  return { json: {
    ...metrics, from, to, asOf: from, groupBy: 'DAY', currency: 'VND', activeShowtimes: empty ? 0 : 1,
    rows: empty ? [] : [{ ...metrics, groupId }],
  } }
}

function highlights(path: string) {
  if (path.startsWith('/admin/movies?')) {
    return { json: { items: ['A', 'B', 'C', 'D', 'E', 'F'].map((id) => ({
      id, title: 'Phim ' + id, genres: ['Hài'], durationMinutes: 90,
      status: 'NOW_SHOWING', supportedFormats: ['2D'], ageRating: 'P',
    })), nextCursor: null } }
  }
  if (path.startsWith('/showtimes?')) {
    return { json: { items: [{
      id: 'show', startsAt: new Date(Date.now() + 600_000).toISOString(), movieId: 'A', roomName: 'Phòng 1', format: 'IMAX',
    }], nextCursor: null } }
  }
  if (path.startsWith('/admin/reports?')) {
    const params = new URLSearchParams(path.split('?')[1])
    const today = Date.parse(params.get('to')!) - Date.parse(params.get('from')!) === 86_400_000
    const rows = ['A', 'B', 'C', 'D', 'E', 'F'].map((groupId, i) => ({
      groupId, ticketsSold: today ? i + 1 : 6 - i, revenue: 600000 - i * 50000,
    }))
    return { json: { rows } }
  }
}

test('empty mobile dashboard offers creation and opens the movie dialog once', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const api = await mockApi(page, 'ADMIN', ({ path }) => {
    if (path.startsWith('/admin/dashboard?')) return dashboard(path, true)
    return highlights(path)
  })
  await page.goto('/admin')
  await expect(page.getByRole('heading', { name: 'Chưa có suất chiếu' })).toBeVisible()
  await expect(page.getByText('—', { exact: true })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Thêm suất chiếu' })).toHaveCount(1)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  const create = page.getByRole('button', { name: 'Tạo mới' })
  await create.click()
  await expect(page.getByRole('navigation', { name: 'Tạo mới' }).getByRole('link')).toHaveCount(4)
  await page.keyboard.press('Escape')
  await expect(create).toHaveAttribute('aria-expanded', 'false')
  await create.click()
  await page.getByRole('link', { name: 'Thêm phim' }).click()
  await expect(page.getByRole('dialog', { name: 'Thêm phim mới' })).toBeVisible()
  await page.keyboard.press('Escape')
  await page.reload()
  await expect(page.locator('#admin-movie-create')).toBeVisible()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  api.expectNoUnexpectedCalls()
})

test('dashboard shows admissions for today and daily revenue and tickets for both multi-day periods', async ({ page }) => {
  const api = await mockApi(page, 'ADMIN', ({ path }) => {
    if (path.startsWith('/admin/dashboard?')) return dashboard(path)
    return highlights(path)
  })
  await page.goto('/admin')
  await expect(page.getByText('80%', { exact: true })).toBeVisible()
  for (const days of [7, 30]) {
    await page.locator(`#dashboard-period-${days}d`).click()
    const bars = page.getByRole('group', { name: 'Doanh thu theo ngày' }).getByRole('button')
    await expect(bars).toHaveCount(days)
    await bars.last().hover()
    await expect(page.getByRole('tooltip')).toContainText('2.500.000')
    await expect(page.getByRole('tooltip')).toContainText('25 vé đã bán')
    await bars.first().focus()
    await expect(page.getByRole('tooltip')).toContainText('Không có suất chiếu')
    await bars.first().press('Escape')
    await expect(page.getByRole('tooltip')).toHaveCount(0)
  }
  api.expectNoUnexpectedCalls()
})

test('showtimes without revenue show a message instead of bars', async ({ page }) => {
  const api = await mockApi(page, 'ADMIN', ({ path }) => {
    if (!path.startsWith('/admin/dashboard?')) return highlights(path)
    const result = dashboard(path)
    result.json.revenue = 0
    result.json.rows[0].revenue = 0
    return result
  })
  await page.goto('/admin')
  await page.locator('#dashboard-period-7d').click()
  await expect(page.getByText(/Chưa phát sinh doanh thu/)).toBeVisible()
  await expect(page.getByRole('group', { name: 'Doanh thu theo ngày' })).toHaveCount(0)
  api.expectNoUnexpectedCalls()
})

test('ranks by ticket count and keeps upcoming screenings independent of the report range', async ({ page }) => {
  const api = await mockApi(page, 'ADMIN', ({ path }) => {
    if (path.startsWith('/admin/dashboard?')) return dashboard(path)
    return highlights(path)
  })
  await page.goto('/admin')
  const ranking = page.locator('ol').filter({ hasText: 'vé ·' }).getByRole('listitem')
  await expect(ranking).toHaveCount(5)
  await expect(ranking.first()).toContainText('Phim F')
  await expect(page.getByTitle(/Phòng 1 · IMAX/)).toBeVisible()
  const showtimeCalls = api.to('GET', /^\/showtimes\?/).length
  await page.locator('#dashboard-period-7d').click()
  await expect(ranking.first()).toContainText('Phim A')
  expect(api.to('GET', /^\/showtimes\?/)).toHaveLength(showtimeCalls)
  expect(api.to('GET', /^\/admin\/reports\?.*groupBy=MOVIE/).length).toBeGreaterThanOrEqual(2)
  api.expectNoUnexpectedCalls()
})

test('switches all five charts and computes net collections without deducting pending refunds', async ({ page }) => {
  const api = await mockApi(page, 'ADMIN', ({ path }) => {
    if (path.startsWith('/admin/dashboard?')) {
      const result = dashboard(path)
      result.json.refundedAmount = 100000
      result.json.pendingRefundAmount = 250000
      return result
    }
    if (path.startsWith('/admin/rooms?')) return { json: { items: [{ id: 'r', name: 'Phòng thử' }], nextCursor: null } }
    if (path.startsWith('/admin/showtimes?')) return { json: { items: [
      { id: 'a', startsAt: '2026-12-12T12:15:00Z' }, { id: 'b', startsAt: '2026-12-13T12:45:00Z' },
    ], nextCursor: null } }
    if (path.includes('groupBy=ROOM')) return { json: { rows: [{ groupId: 'r', capacity: 100, soldSeats: 25, occupancyPercent: 25 }] } }
    if (path.includes('groupBy=SHOWTIME')) return { json: { rows: [
      { groupId: 'a', ticketsSold: 15 }, { groupId: 'b', ticketsSold: 10 },
    ] } }
    return highlights(path)
  })
  await page.goto('/admin')
  const select = page.getByLabel('Loại biểu đồ')
  await expect(select).toHaveValue('admissions')
  await expect(page.getByText(/2.400.000/)).toBeVisible()
  await page.locator('#dashboard-period-7d').click()
  await expect(select).toHaveValue('revenue')
  await select.selectOption('tickets')
  await expect(page.getByRole('group', { name: 'Vé bán theo ngày' }).getByRole('button')).toHaveCount(7)
  await select.selectOption('rooms')
  await expect(page.getByText('Phòng thử')).toBeVisible()
  await select.selectOption('hours')
  await expect(page.getByRole('button', { name: '19h · 25 vé đã bán' })).toBeVisible()
  await select.selectOption('admissions')
  await expect(page.getByText('80%', { exact: true })).toBeVisible()
  api.expectNoUnexpectedCalls()
})

test('Back protects an unsaved movie and allows explicit discard', async ({ page }) => {
  await mockApi(page, 'ADMIN', ({ path }) => path.startsWith('/admin/dashboard?') ? dashboard(path) : highlights(path))
  await page.goto('/admin')
  await page.getByRole('button', { name: 'Tạo mới' }).click()
  await page.getByRole('link', { name: 'Thêm phim' }).click()
  const title = page.locator('#admin-movie-title')
  await title.fill('Bản nháp')
  await page.evaluate(() => history.back())
  await page.getByRole('button', { name: 'Ở lại' }).click()
  await expect(title).toHaveValue('Bản nháp')
  await page.evaluate(() => history.back())
  await page.getByRole('button', { name: 'Bỏ thay đổi', exact: true }).click()
  await expect(page).toHaveURL(/admin$/)
})

for (const days of [7, 30]) {
  test('reports inherit the dashboard range of ' + days + ' days', async ({ page }) => {
    await mockApi(page, 'ADMIN', ({ path }) => {
      if (path.startsWith('/admin/dashboard?')) return dashboard(path)
      if (path.startsWith('/admin/rooms?')) return { json: { items: [], nextCursor: null } }
      if (path.startsWith('/admin/reports?') && path.includes('groupBy=DAY')) return dashboard(path)
      return highlights(path)
    })
    await page.goto('/admin')
    await page.locator('#dashboard-period-' + days + 'd').click()
    const request = page.waitForRequest(req => req.url().includes('/admin/reports?') && req.url().includes('groupBy=DAY'))
    await page.getByRole('link', { name: 'Xem báo cáo', exact: true }).click()
    const params = new URL((await request).url()).searchParams
    expect(Date.parse(params.get('to')!) - Date.parse(params.get('from')!)).toBe(days * 86400000)
    await expect(page.getByRole('button', { name: days + ' ngày', exact: true })).toHaveAttribute('aria-pressed', 'true')
  })
}
