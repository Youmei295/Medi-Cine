import { expect, test, type Page } from '@playwright/test'
import { mockApi } from './support/api'

async function open(page: Page, selectedShows: string[] = []) {
  const day = (offset: number) => new Date(Date.now() + offset * 86400000).toISOString()
  const base = {
    id: 'p1', version: 4, code: 'SAVE10', name: 'Giảm mùa hè', active: true,
    startsAt: day(-1), endsAt: day(1), discountType: 'PERCENTAGE', value: 1000, maxDiscount: 50000,
    conditions: { movieIds: [], showtimeIds: selectedShows, seatTypes: [], minimumSubtotal: 0 },
  }
  const items = [base, { ...base, id: 'p2', code: 'SOON', startsAt: day(2), endsAt: day(3) },
    { ...base, id: 'p3', code: 'OLD', startsAt: day(-3), endsAt: day(-2) },
    { ...base, id: 'p4', code: 'STOP', active: false, discountType: 'FIXED_AMOUNT', value: 20000, maxDiscount: null }]
  const writes: unknown[] = []
  await mockApi(page, 'ADMIN', (call) => {
    const path = call.path.split('?')[0]
    if (call.method !== 'GET' && path.startsWith('/admin/promotions')) {
      writes.push(call.body)
      return { json: { ...base, id: 'saved', ...call.body as object } }
    }
    if (path === '/admin/promotions/p1') return { json: base }
    const lists: Record<string, unknown[]> = {
      '/admin/promotions': items, '/admin/rooms': [],
      '/admin/movies': [{ id: 'a', title: 'Mưa' }, { id: 'b', title: 'Nắng' }],
      '/admin/showtimes': [
        ...['a', 'b'].map((movieId) => ({ id: movieId + '1', movieId, status: 'ACTIVE', cancellationStatus: 'NONE', startsAt: day(1), format: '2D' })),
        { id: 'past', movieId: 'a', status: 'ACTIVE', cancellationStatus: 'NONE', startsAt: day(-1), format: '2D' },
        { id: 'draft', movieId: 'a', status: 'DRAFT', cancellationStatus: 'NONE', startsAt: day(2), format: '2D' },
        { id: 'cancelling', movieId: 'a', status: 'ACTIVE', cancellationStatus: 'PROCESSING', startsAt: day(2), format: '2D' },
      ],
    }
    if (lists[path]) return { json: { items: lists[path], nextCursor: null } }
  })
  await page.goto('/admin/promotions')
  await expect(page.locator('[data-row-key]')).toHaveCount(4)
  return writes
}

for (const width of [320, 390, 1366]) {
  test('promotion filters and layout at ' + width, async ({ page }) => {
    await page.setViewportSize({ width, height: 820 })
    await open(page)
    await expect(page.locator('#promo-status button').last()).toBeInViewport({ ratio: 1 })
    await expect(page.locator('[data-row-key]')).toContainText(['Đang áp dụng', 'Sắp diễn ra', 'Đã hết hạn', 'Đã ngừng'])
    expect(await page.locator('table').evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBeTruthy()
    await page.locator('#promo-kind').selectOption({ label: 'Số tiền cố định' })
    await expect(page.locator('[data-row-key]')).toHaveText(/STOP/)
    await page.locator('#promo-search').fill('save')
    await page.getByText('Xóa bộ lọc').click()
    await page.locator('#promo-status button[value=future]').click()
    await expect(page.locator('[data-row-key]')).toHaveText(/SOON/)
    await page.locator('#promo-create').click()
    await expect(page.locator('#promo-code')).toBeVisible()
    expect(await page.locator('dialog[open] form *').evaluateAll((els) => els.filter((el) =>
      el.clientWidth > 100 && el.scrollWidth > el.clientWidth + 4 && getComputedStyle(el).overflowY === 'auto').length)).toBe(0)
  })
}

test('scope search preserves selections and formatted VND saves as integers', async ({ page }) => {
  const writes = await open(page)
  await page.locator('#promo-create').click()
  await page.locator('#promo-code').fill('new')
  await page.locator('#promo-name').fill('Test')
  await page.locator('#promo-start').fill('2030-01-01T10:00')
  await page.locator('#promo-end').fill('2030-02-01T10:00')
  await page.locator('#promo-value').fill('20000')
  await expect(page.locator('#promo-value')).toHaveValue('20.000')
  await page.locator('#promo-min').fill('100000')
  await page.getByRole('button', { name: 'Tất cả phim' }).click()
  await page.locator('[value=a]').check()
  await page.getByLabel('Tìm phim').fill('Nắng')
  await page.getByRole('button', { name: 'Tất cả suất chiếu' }).click()
  await expect(page.locator('[name=showtimeIds]')).toHaveCount(1)
  await page.locator('[name=showtimeIds]').check()
  await page.getByRole('button', { name: 'Xong' }).click()
  await page.getByRole('button', { name: 'Ghế VIP' }).click()
  await page.locator('#promo-save').click()
  await expect.poll(() => writes.length).toBe(1)
  expect(writes[0]).toMatchObject({ code: 'NEW', value: 20000, maxDiscount: null, startsAt: '2030-01-01T03:00:00.000Z',
    conditions: { minimumSubtotal: 100000, movieIds: ['a'], showtimeIds: ['a1'], seatTypes: ['VIP'] } })
})

test('percentage edits preserve version and require confirmation', async ({ page }) => {
  const writes = await open(page)
  await page.getByLabel('Chỉnh sửa mã SAVE10').click()
  await page.locator('#promo-value').fill('12.5')
  await page.locator('#promo-save').click()
  await page.locator('#promotion-edit-confirm').click()
  await expect.poll(() => writes.length).toBe(1)
  expect(writes[0]).toMatchObject({ expectedVersion: 4, value: 1250, maxDiscount: 50000 })
})

test('stopping requires confirmation and sends only status and version', async ({ page }) => {
  const writes = await open(page)
  await page.getByLabel('Ngừng mã SAVE10').click()
  expect(writes).toHaveLength(0)
  await page.locator('#promotion-deactivate-confirm').click()
  await expect.poll(() => writes.length).toBe(1)
  expect(writes[0]).toEqual({ active: false, expectedVersion: 4 })
})

test('mobile creation previews generated codes, percentages and seat scope without moving the fields', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 820 })
  await open(page)
  await page.locator('#promo-create').click()
  await page.getByRole('button', { name: 'Tạo mã ngẫu nhiên' }).click()
  await expect(page.locator('#promo-code')).toHaveValue(/^[A-F0-9]{8}$/)
  await page.getByRole('button', { name: /Theo phần trăm/ }).click()
  await page.locator('#promo-value').fill('15')
  await page.locator('#promo-cap').fill('50000')
  const preview = page.getByRole('region', { name: 'Xem trước' })
  await expect(preview).toContainText('Giảm 15%')
  await expect(preview).toContainText('50.000 ₫')
  await preview.scrollIntoViewIfNeeded()
  const vip = page.getByRole('button', { name: 'Ghế VIP' })
  const before = await vip.boundingBox()
  await page.getByRole('button', { name: 'Tất cả phim' }).click()
  await expect(page.getByLabel('Tìm phim')).toBeVisible()
  expect(await vip.boundingBox()).toEqual(before)
  await page.keyboard.press('Escape')
  await vip.click()
  await expect(preview).toContainText('Ghế VIP')
  await page.getByRole('group', { name: 'Loại ghế' }).getByText('Tất cả').click()
  await expect(preview).toContainText('mọi đơn')
})

test('editing preserves a previously selected past showtime', async ({ page }) => {
  const writes = await open(page, ['past'])
  await page.getByLabel('Chỉnh sửa mã SAVE10').click()
  await page.getByRole('button', { name: 'Đã chọn 1 suất chiếu' }).click()
  await expect(page.locator('[name=showtimeIds][value=past]')).toBeChecked()
  await page.getByRole('button', { name: 'Xong' }).click()
  await page.locator('#promo-name').fill('Tên mới')
  await page.locator('#promo-save').click()
  await page.locator('#promotion-edit-confirm').click()
  await expect.poll(() => writes.length).toBe(1)
  expect(writes[0]).toMatchObject({ conditions: { showtimeIds: ['past'] } })
})
