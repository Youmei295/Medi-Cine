import { expect, test, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { mockApi } from './support/api'
import { dateKey } from '../src/lib/format'

async function open(page: Page, empty = false) {
  const queries: URLSearchParams[] = []
  const movies = [{ id: 'a', title: 'Mưa, "Hè"' }, { id: 'b', title: '=Phim' }]
  const rooms = [{ id: 'r1', name: 'Phòng 1' }, { id: 'r2', name: 'Phòng 2' }]
  const shows = movies.map((movie, i) => ({
    id: 's' + i, movieId: movie.id, roomId: rooms[i].id, startsAt: new Date().toISOString(),
  }))
  await mockApi(page, 'ADMIN', ({ path }) => {
    const data = (items: unknown[]) => ({ json: { items, nextCursor: null } })
    if (path.startsWith('/admin/movies?')) return data(movies)
    if (path.startsWith('/admin/rooms?')) return data(rooms)
    if (path.startsWith('/admin/showtimes?')) return data(shows)
    if (!path.startsWith('/admin/reports?')) return
    const params = new URLSearchParams(path.split('?')[1])
    queries.push(params)
    const from = params.get('from')!
    const to = params.get('to')!
    const groupBy = params.get('groupBy')!
    const ids = groupBy === 'DAY' ? [...new Set([dateKey(from), dateKey(new Date(Date.parse(to) - 1))])] :
      (groupBy === 'ROOM' ? rooms : groupBy === 'MOVIE' ? movies : shows).map((item) => item.id)
    const rows = ids.map((groupId, i) => ({
      groupId, revenue: empty ? 0 : (i + 1) * 100000, ticketsSold: empty ? 0 : i + 1,
      occupancyPercent: empty ? 0 : 10 + i, admissions: empty ? 0 : 1 - i,
    }))
    return { json: { from, to, groupBy, asOf: from, rows, revenue: empty ? 0 : 300000,
      ticketsSold: empty ? 0 : 3, occupancyPercent: empty ? 0 : 10.8, admissions: empty ? 0 : 1 } }
  })
  await page.goto('/admin/reports')
  await expect(page.locator('tbody tr')).toHaveCount(1)
  queries.splice(0, queries.length - 1)
  return queries
}

test('presets and custom dates use Vietnam days and reject invalid periods', async ({ page }) => {
  const queries = await open(page)
  const chart = page.getByLabel('Chỉ số biểu đồ')
  await expect(chart).toHaveCount(0)
  await page.getByText('7 ngày', { exact: true }).click()
  await expect(chart).toHaveCount(0)
  await page.getByRole('button', { name: 'Xem biểu đồ' }).click()
  await expect(chart).toBeVisible()
  expect(Date.parse(queries[1].get('to')!) - Date.parse(queries[1].get('from')!)).toBe(7 * 86400000)
  await expect(page.getByRole('img', { name: /Biểu đồ doanh thu theo ngày/ })).toBeVisible()
  await chart.selectOption('admissions')
  await expect(page.getByText('Lượt vào rạp theo ngày')).toBeVisible()
  await page.getByRole('button', { name: 'Ẩn biểu đồ' }).click()
  await expect(chart).toHaveCount(0)
  await page.getByText('Tùy chỉnh').click()
  await page.fill('#report-start', '2026-12-02')
  await page.fill('#report-end', '2026-12-01')
  await page.click('#report-submit')
  await expect(page.getByText(/Chọn khoảng từ/)).toBeVisible()
  expect(queries).toHaveLength(2)
  await page.fill('#report-end', '2026-12-05')
  await page.click('#report-submit')
  await expect.poll(() => queries.length).toBe(3)
  expect(queries[2].get('from')).toBe('2026-12-01T17:00:00.000Z')
  expect(queries[2].get('to')).toBe('2026-12-05T17:00:00.000Z')
})

test('advanced filters clear mismatched screenings and support removal', async ({ page }) => {
  const queries = await open(page)
  await page.getByText('Bộ lọc nâng cao').click()
  await page.selectOption('#report-showtime', 's1')
  await page.selectOption('#report-movie', 'a')
  await expect(page.locator('#report-showtime')).toHaveValue('')
  await page.selectOption('#report-room', 'r1')
  await page.getByText('Áp dụng', { exact: true }).click()
  await expect.poll(() => queries.length).toBe(2)
  expect(queries[1].get('movieId')).toBe('a')
  expect(queries[1].get('roomId')).toBe('r1')
  await page.getByLabel('Bỏ lọc Phòng 1').click()
  await expect.poll(() => queries.length).toBe(3)
  expect(queries[2].has('roomId')).toBe(false)
})

test('CSV follows sorted movie rows, quotes names and uses server totals', async ({ page }) => {
  await open(page)
  await page.click('#report-group [value=MOVIE]')
  const first = page.locator('tbody tr').first()
  await expect(first).toContainText('=Phim')
  await expect(first).toContainText('66,67%')
  await expect(page.locator('tfoot')).toContainText('100%')
  await expect(page.locator('tfoot')).toContainText('10,8%')
  const share = page.getByRole('button', { name: 'Tỉ trọng' })
  await share.click()
  await share.click()
  await expect(first).toContainText('Mưa')
  const download = page.waitForEvent('download')
  await page.getByText('Xuất CSV').click()
  const csv = await readFile(await (await download).path(), 'utf8')
  expect(csv.split('\r\n').slice(1)).toEqual([
    '"Mưa, ""Hè""",100000,33.33,1,10,1', `"'=Phim",200000,66.67,2,11,0`, 'Tổng,300000,100,3,10.8,1',
  ])
})

test('mobile report cards sort without overflowing and hide zero charts', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 820 })
  await open(page, true)
  for (const group of ['ROOM', 'SHOWTIME']) {
    await page.click('#report-group [value=' + group + ']')
    await expect(page.getByText(group === 'ROOM' ? /Chi tiết theo phòng/ : /Chi tiết theo suất chiếu/)).toBeVisible()
    const first = group === 'ROOM' ? 'Phòng 1' : 'Phòng 2'
    await expect(page.locator('tbody tr').first()).toContainText(first)
    await expect(page.getByLabel('Chỉ số biểu đồ')).toHaveCount(0)
    await expect(page.getByText('Xem biểu đồ')).toHaveCount(0)
    await expect(page.locator('tfoot')).toContainText('Tỉ trọng—')
    await page.getByLabel('Sắp xếp theo').selectOption('label')
    await page.getByRole('button', { name: /Tăng dần/ }).click()
    await expect(page.locator('tbody tr').first()).not.toContainText(first)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  }
})
