import { expect, test, type Page } from '@playwright/test'
import type { PriceRule } from '../src/types/api'
import { apiError, mockApi, watchConsole } from './support/api'

// UC10 Manage Ticket Pricing: price matrix, validation, confirm-before-edit, create, conflict and role denial.
const rules = (): PriceRule[] => [
  { id: 'pr_regular_weekday', version: 3, seatType: 'REGULAR', category: 'WEEKDAY', amount: 75000, currency: 'VND' },
  { id: 'pr_regular_weekend', version: 1, seatType: 'REGULAR', category: 'WEEKEND', amount: 90000, currency: 'VND' },
  { id: 'pr_vip_weekday', version: 1, seatType: 'VIP', category: 'WEEKDAY', amount: 95000, currency: 'VND' },
]

async function openPricing(page: Page, extra: Parameters<typeof mockApi>[2] = () => undefined, list = rules) {
  const api = await mockApi(page, 'ADMIN', async (call, request) => {
    const answer = await extra(call, request)
    if (answer) return answer
    if (call.method === 'GET' && call.path.startsWith('/admin/price-rules?')) return { json: { items: list(), nextCursor: null } }
    return undefined
  })
  await page.goto('/admin/pricing')
  await expect(page.getByRole('heading', { level: 1, name: 'Quản lý giá vé' })).toBeVisible()
  return api
}

const row = (page: Page, seatType: string) => page.locator(`tr[data-row-key="${seatType}"]`)

test('the matrix shows server prices per seat type and showtime category', async ({ page }) => {
  const clean = watchConsole(page)
  const api = await openPricing(page)
  await expect(row(page, 'REGULAR').getByRole('cell')).toContainText(['75.000 ₫', '90.000 ₫', 'Chưa có giá'])
  await expect(row(page, 'SWEETBOX').getByRole('cell')).toContainText(['Chưa có giá', 'Chưa có giá', 'Chưa có giá'])
  await expect(page.locator('#pricing-regular-weekday')).toHaveAccessibleName('Sửa giá — Ghế thường, Ngày thường')
  await expect(page.locator('#pricing-sweetbox-early')).toHaveAccessibleName('Thêm giá — Ghế đôi, Suất sớm')
  api.expectNoUnexpectedCalls()
  clean()
})

test('editing a price checks the amount, asks for confirmation and sends the version it read', async ({ page }) => {
  const clean = watchConsole(page)
  const api = await openPricing(page, (call) => {
    if (call.method !== 'PATCH' || call.path !== '/admin/price-rules/pr_regular_weekday') return undefined
    return { json: { ...rules()[0], version: 4, amount: (call.body as { amount: number }).amount } }
  })
  await page.locator('#pricing-regular-weekday').click()
  const amount = page.locator('#price-amount')
  await amount.fill('0')
  await page.locator('#price-save').click()
  await expect(page.getByText('Nhập số nguyên từ 1 đến')).toBeVisible()
  await expect(amount).toBeFocused()
  expect(api.to('PATCH', /^\/admin\/price-rules\//)).toHaveLength(0)

  await amount.fill('80000')
  await page.locator('#price-save').click()
  const confirm = page.getByRole('dialog', { name: 'Xác nhận sửa giá vé' })
  await expect(confirm).toContainText('Ghế thường, ngày thường: đổi từ 75.000 ₫ thành 80.000 ₫.')
  expect(api.to('PATCH', /^\/admin\/price-rules\//)).toHaveLength(0)
  await confirm.locator('#price-edit-confirm').click()
  await expect(page.getByText('Đã lưu giá 80.000 ₫ cho ghế thường, ngày thường.')).toBeVisible()
  await expect(row(page, 'REGULAR').getByRole('cell').first()).toContainText('80.000 ₫')
  expect(api.to('PATCH', '/admin/price-rules/pr_regular_weekday')).toHaveLength(1)
  const [patch] = api.to('PATCH', '/admin/price-rules/pr_regular_weekday')
  expect(patch.body).toEqual({ expectedVersion: 3, amount: 80000 })
  expect(patch.idempotencyKey).toBeTruthy()
  api.expectNoUnexpectedCalls()
  clean()
})

test('an empty cell creates a price without a confirmation step', async ({ page }) => {
  const clean = watchConsole(page)
  const api = await openPricing(page, (call) => {
    if (call.method !== 'POST' || call.path !== '/admin/price-rules') return undefined
    return { status: 201, json: { id: 'pr_sweetbox_early', version: 1, ...(call.body as object) } }
  })
  await page.locator('#pricing-sweetbox-early').click()
  await page.locator('#price-amount').fill('150000')
  await page.locator('#price-save').click()
  await expect(page.getByText('Đã lưu giá 150.000 ₫ cho ghế đôi, suất sớm.')).toBeVisible()
  expect(api.to('POST', '/admin/price-rules')).toHaveLength(1)
  expect(api.to('POST', '/admin/price-rules')[0].body).toEqual({ seatType: 'SWEETBOX', category: 'EARLY', amount: 150000, currency: 'VND' })
  api.expectNoUnexpectedCalls()
  clean()
})

test('a price changed by someone else is reloaded and shown before saving again', async ({ page }) => {
  const clean = watchConsole(page, [409])
  let changed = false
  const current = () => rules().map((rule) => (changed && rule.id === 'pr_regular_weekday' ? { ...rule, version: 4, amount: 78000 } : rule))
  const api = await openPricing(page, (call) => {
    if (call.method === 'PATCH') {
      changed = true
      return apiError(409, 'VERSION_CONFLICT', 'Version changed')
    }
    if (call.method === 'GET' && call.path === '/admin/price-rules/pr_regular_weekday') return { json: current()[0] }
    return undefined
  }, current)
  await page.locator('#pricing-regular-weekday').click()
  await page.locator('#price-amount').fill('80000')
  await page.locator('#price-save').click()
  await page.locator('#price-edit-confirm').click()
  await expect(page.getByText('Giá vừa được người khác sửa thành 78.000 ₫.')).toBeVisible()
  api.expectNoUnexpectedCalls()
  await expect(page.locator('#price-amount')).toHaveValue('78.000')
  clean()
})

test('a customer session never sees the price matrix', async ({ page }) => {
  const clean = watchConsole(page)
  const api = await mockApi(page, 'CUSTOMER', () => undefined)
  await page.goto('/admin/pricing')
  await expect(page.getByRole('heading', { level: 1, name: 'Không có quyền truy cập' })).toBeVisible()
  await expect(page.locator('#pricing-regular-weekday')).toHaveCount(0)
  api.expectNoUnexpectedCalls()
  expect(api.to('GET', /^\/admin\//)).toHaveLength(0)
  clean()
})

test('mobile groups fit and show the category even for a missing price', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 780 })
  const api = await openPricing(page)
  await expect(page.getByText('Còn 6 mức giá chưa thiết lập')).toBeVisible()
  await expect(page.locator('#pricing-sweetbox-early').getByText('Suất sớm')).toBeVisible()
  await page.getByRole('button', { name: /Cách áp dụng khung giá/ }).click()
  await expect(page.locator('#pricing-help')).toBeVisible()
  const region = page.getByRole('region', { name: 'Bảng giá vé' })
  expect(await region.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  api.expectNoUnexpectedCalls()
})

test('quick adjustments show the difference and unchanged prices cannot be submitted', async ({ page }) => {
  const api = await openPricing(page)
  await page.locator('#pricing-regular-weekday').click()
  const amount = page.locator('#price-amount')
  const save = page.locator('#price-save')
  await expect(save).toBeDisabled()
  await page.getByRole('button', { name: '+10.000', exact: true }).click()
  await expect(amount).toHaveValue('85.000')
  await expect(page.getByText(/13,33%/)).toBeVisible()
  await page.getByRole('button', { name: '−10.000', exact: true }).click()
  await expect(save).toBeDisabled()
  await amount.fill('')
  await amount.pressSequentially('125000')
  await expect(amount).toHaveValue('125.000')
  await amount.press('Home')
  await amount.press('ArrowRight')
  await amount.press('Delete')
  await expect(amount).toHaveValue('15.000')
  await expect(page.getByText(/-80%/)).toBeVisible()
  await save.click()
  await expect(page.locator('#price-edit-confirm')).toBeVisible()
  expect(api.to('PATCH', /^\/admin\/price-rules/)).toHaveLength(0)
  api.expectNoUnexpectedCalls()
})

test('landscape price editor keeps actions visible while scrolling', async ({ page }) => {
  await page.setViewportSize({ width: 740, height: 360 })
  await openPricing(page)
  await page.locator('#pricing-regular-weekday').click()
  await expect(page.locator('#price-save')).toBeInViewport({ ratio: 1 })
  await page.locator('#price-amount').scrollIntoViewIfNeeded()
  await expect(page.locator('#price-cancel')).toBeInViewport({ ratio: 1 })
})
