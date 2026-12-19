import { expect, test } from '@playwright/test'
import { mockApi } from './support/api'

const movie = {
  id: 'm1', version: 4, title: 'Mưa hè', durationMinutes: 110, ageRating: 'P',
  supportedFormats: ['2D', '3D'], genres: ['Hài'], status: 'NOW_SHOWING', posterUrl: null,
}

test('search, counts and filters include movies beyond the first cursor page', async ({ page }) => {
  const first = Array.from({ length: 10 }, (_, index) => ({
    ...movie, id: 'a' + index, title: 'Phim ' + index,
  }))
  const last = [
    { ...movie, status: 'COMING_SOON', genres: ['Chính kịch'] },
    { ...movie, id: 'm2', title: 'Mưa xuân', status: 'INACTIVE' },
  ]
  const api = await mockApi(page, 'ADMIN', ({ path }) => {
    if (path.startsWith('/admin/movies?')) {
      return { json: path.includes('cursor=more')
        ? { items: last, nextCursor: null }
        : { items: first, nextCursor: 'more' } }
    }
  })
  await page.goto('/admin/movies')
  const rows = page.locator('tbody tr')
  await expect(rows).toHaveCount(10)
  await expect(page.getByText('1–10 trong 12 phim')).toBeVisible()
  await page.getByRole('button', { name: 'Trang sau' }).click()
  await expect(rows).toHaveCount(2)
  await expect(page.getByRole('button', { name: 'Trang sau' })).toBeDisabled()
  await page.getByRole('button', { name: 'Trang trước' }).click()
  await page.getByRole('searchbox', { name: 'Tìm theo tên phim' }).fill('MƯA')
  await expect(rows).toHaveCount(2)
  await page.getByRole('combobox', { name: 'Thể loại' }).selectOption('Chính kịch')
  await expect(rows).toHaveCount(1)
  await expect(rows).toContainText('Mưa hè')
  await page.getByRole('button', { name: /Đang chiếu.*0/ }).click()
  await expect(page.getByText('Không tìm thấy phim khớp bộ lọc')).toBeVisible()
  await page.getByRole('button', { name: 'Xoá bộ lọc' }).click()
  await expect(rows).toHaveCount(10)
  await page.getByRole('button', { name: /Ngưng hoạt động.*1/ }).click()
  await expect(rows).toContainText('Mưa xuân')
  await rows.getByRole('button', { name: /Thao tác khác/ }).click()
  await expect(page.getByRole('link', { name: 'Xem lịch chiếu' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Vô hiệu hoá' })).toHaveCount(0)
  api.expectNoUnexpectedCalls()
})

test('mobile movie actions show details and require confirmation before deactivation', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 760 })
  const api = await mockApi(page, 'ADMIN', ({ path, method }) => {
    if (path.startsWith('/admin/movies?')) return { json: { items: [movie], nextCursor: null } }
    if (path === '/admin/movies/m1' && method === 'GET') return { json: { ...movie, synopsis: 'Một buổi chiều mùa hè.' } }
    if (path === '/admin/movies/m1' && method === 'PATCH') return { json: { ...movie, version: 5, status: 'INACTIVE' } }
  })
  await page.goto('/admin/movies')
  const trigger = page.getByRole('button', { name: 'Thao tác khác cho Mưa hè' })
  await trigger.click()
  await expect(page.getByRole('button', { name: 'Xem chi tiết' })).toBeInViewport()
  await page.keyboard.press('Escape')
  await expect(trigger).toHaveAttribute('aria-expanded', 'false')
  await trigger.click()
  await page.getByRole('button', { name: 'Xem chi tiết' }).click()
  await expect(page.getByRole('dialog')).toContainText('Một buổi chiều mùa hè.')
  await page.keyboard.press('Escape')
  await trigger.click()
  await page.getByRole('button', { name: 'Vô hiệu hoá' }).click()
  await page.locator('#admin-movie-deactivate-cancel').click()
  expect(api.to('PATCH', '/admin/movies/m1')).toHaveLength(0)
  await trigger.click()
  await page.getByRole('button', { name: 'Vô hiệu hoá' }).click()
  await page.locator('#admin-movie-deactivate-confirm').click()
  await expect(page.locator('tbody')).toContainText('Ngưng hoạt động')
  expect(api.to('PATCH', '/admin/movies/m1').map((call) => call.body)).toEqual([{ expectedVersion: 4, status: 'INACTIVE' }])
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  api.expectNoUnexpectedCalls()
})
