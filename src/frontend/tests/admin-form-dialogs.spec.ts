import { expect, test } from '@playwright/test'
import { mockApi } from './support/api'

test('genre menu aligns with its field and handles pointer, keyboard and Escape', async ({ page }) => {
  const api = await mockApi(page, 'ADMIN', ({ path }) => {
    if (path.startsWith('/admin/movies?')) return { json: { items: [{
      id: 'movie-1', title: 'Phim thử', genres: ['Hài', 'Tâm lý'], durationMinutes: 90,
      status: 'NOW_SHOWING', supportedFormats: ['2D'], ageRating: 'P',
    }], nextCursor: null } }
  })
  await page.goto('/admin/movies')
  await page.locator('#admin-movie-create').click()
  const field = page.getByRole('dialog').getByRole('combobox', { name: 'Thể loại', exact: true })
  const menu = page.getByRole('listbox', { name: 'Thể loại có sẵn' })
  await page.getByRole('button', { name: 'Danh sách thể loại' }).click()
  await expect(menu).toBeVisible()
  expect((await menu.boundingBox())?.width).toBe((await field.locator('../..').boundingBox())?.width)
  await menu.getByRole('option', { name: 'Hài' }).click()
  await expect(menu).toBeHidden()
  await field.click()
  await expect(menu.getByRole('option')).toHaveCount(1)
  await field.press('Escape')
  await expect(menu).toBeHidden()
  await expect(field).toBeFocused()
  await field.press('ArrowDown')
  await field.press('Enter')
  await expect(page.getByRole('button', { name: 'Bỏ thể loại Tâm lý' })).toBeVisible()
  api.expectNoUnexpectedCalls()
})

test('movie preview preserves the form and submits unique genres', async ({ page }) => {
  const api = await mockApi(page, 'ADMIN', ({ method, path, body }) => {
    if (method === 'GET' && path.startsWith('/admin/movies?')) return { json: { items: [], nextCursor: null } }
    if (method === 'POST' && path === '/admin/movies') return { json: { ...body as object, id: 'movie-1', version: 1 } }
  })
  await page.route('https://www.youtube-nocookie.com/**', (route) => route.fulfill({ body: '' }))
  await page.goto('/admin/movies')
  await page.locator('#admin-movie-create').click()
  const dialog = page.getByRole('dialog', { name: 'Thêm phim mới' })
  await dialog.locator('input[name="title"]').fill('Phim thử')
  const genres = dialog.locator('input[name="genres"]')
  await genres.fill('Hài, hài, Tâm lý, Hành động')
  await genres.press('Enter')
  await dialog.getByRole('button', { name: 'Bỏ thể loại Tâm lý' }).click()
  await dialog.locator('input[name="trailerUrl"]').fill('https://youtu.be/abcdef12345')
  await dialog.locator('#movie-trailer-open').click()
  await expect(page.locator('#movie-trailer-close')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.locator('dialog[open]')).toHaveCount(1)
  await dialog.locator('#admin-movie-save').click()
  await expect(dialog).toHaveCount(0)
  expect(api.to('POST', '/admin/movies')[0].body).toMatchObject({ genres: ['Hài', 'Hành động'] })
  api.expectNoUnexpectedCalls()
})

test('movie form sends the credits and leaves an unannounced length open', async ({ page }) => {
  const api = await mockApi(page, 'ADMIN', ({ method, path, body }) => {
    if (method === 'GET' && path.startsWith('/admin/movies?')) return { json: { items: [], nextCursor: null } }
    if (method === 'POST' && path === '/admin/movies') return { json: { ...body as object, id: 'movie-1', version: 1 } }
  })
  await page.goto('/admin/movies')
  await page.locator('#admin-movie-create').click()
  const dialog = page.getByRole('dialog', { name: 'Thêm phim mới' })
  await dialog.locator('#admin-movie-title').fill('Phim chưa công bố')
  await dialog.locator('#admin-movie-genres').fill('Hài')
  await dialog.locator('#admin-movie-genres').press('Enter')
  await dialog.locator('#admin-movie-directors').fill(' Victor Vũ ')
  await dialog.locator('#admin-movie-cast').fill('Quốc Huy, Ngọc Diệp, quốc huy,')
  await dialog.locator('#admin-movie-duration').fill('')
  // A movie that is showing needs its length; one that is coming soon does not.
  await dialog.locator('#admin-movie-status').selectOption('NOW_SHOWING')
  await dialog.locator('#admin-movie-save').click()
  await expect(dialog.getByText('Nhập thời lượng. Chỉ phim chưa chiếu mới được để trống.').first()).toBeVisible()
  expect(api.to('POST', '/admin/movies')).toHaveLength(0)
  await dialog.locator('#admin-movie-status').selectOption('COMING_SOON')
  await dialog.locator('#admin-movie-save').click()
  await expect(dialog).toHaveCount(0)
  expect(api.to('POST', '/admin/movies')[0].body).toMatchObject({
    directors: ['Victor Vũ'], cast: ['Quốc Huy', 'Ngọc Diệp'], durationMinutes: null, status: 'COMING_SOON',
  })
  api.expectNoUnexpectedCalls()
})

test('movie dialog keeps the draft until discard is confirmed on mobile', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const api = await mockApi(page, 'ADMIN', ({ method, path }) => {
    if (method === 'GET' && path.startsWith('/admin/movies?')) return { json: { items: [], nextCursor: null } }
  })
  await page.goto('/admin/movies')
  const trigger = page.locator('#admin-movie-create')
  await trigger.click()
  const dialog = page.getByRole('dialog', { name: 'Thêm phim mới' })
  await expect(dialog.locator('#admin-movie-save')).toBeInViewport({ ratio: 1 })
  await dialog.locator('input[name="title"]').fill('Phim thử')
  await page.keyboard.press('Escape')
  const confirm = page.getByRole('dialog', { name: 'Bỏ thay đổi chưa lưu?' })
  await confirm.getByText('Tiếp tục chỉnh sửa').click()
  await expect(dialog.locator('input[name="title"]')).toHaveValue('Phim thử')
  await dialog.locator('#admin-movie-cancel').click()
  await confirm.getByRole('button', { name: 'Bỏ thay đổi' }).click()
  await expect(dialog).toHaveCount(0)
  await expect(trigger).toBeFocused()
  api.expectNoUnexpectedCalls()
})

test('saving room information keeps the unsaved seating layout open', async ({ page }) => {
  const room = {
    id: 'room-a', name: 'Phòng A', format: '2D', operationalStatus: 'ACTIVE',
    version: 2, rows: 3, columns: 4, seats: [],
  }
  const api = await mockApi(page, 'ADMIN', ({ method, path }) => {
    if (path.startsWith('/admin/rooms?')) return { json: { items: [room], nextCursor: null } }
    if (path === '/admin/rooms/room-a' && method === 'GET') return { json: room }
    if (path === '/admin/rooms/room-a' && method === 'PATCH') {
      return { json: { ...room, name: 'Phòng B', version: 3 } }
    }
  })
  // No unfinished showtimes, so the room structure stays editable.
  await page.route('**/api/v1/admin/showtimes?*', route => route.fulfill({ json: { items: [], nextCursor: null } }))
  await page.goto('/admin/rooms')
  await page.locator('[data-row-action="edit"]:visible').first().click()
  const rows = page.locator('#admin-room-layout-rows')
  await rows.fill('5')
  await page.locator('[data-row-action="edit-info"]:visible').first().click()
  await page.locator('#admin-room-name').fill('Phòng B')
  await page.locator('#admin-room-save').click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(rows).toHaveValue('5')
  await expect(page.getByRole('heading', { name: 'Phòng B', exact: true })).toBeVisible()
  expect(api.to('PATCH', '/admin/rooms/room-a')[0].body).toMatchObject({ expectedVersion: 2, name: 'Phòng B' })
  api.expectNoUnexpectedCalls()
})
