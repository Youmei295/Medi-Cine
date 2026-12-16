import { expect, test, type Page } from '@playwright/test'
import { mockApi } from './support/api'

async function openCheckIn(page: Page, withShowtime = true) {
  const now = Date.now()
  const showtime = {
    id: 'st-1', movieId: 'movie-1', movieTitle: 'Phim thử nghiệm có tiêu đề dài trên điện thoại',
    roomId: 'room-1', roomName: 'Phòng 1', format: '2D', status: 'ACTIVE',
    startsAt: new Date(now).toISOString(), endsAt: new Date(now + 7200000).toISOString(),
  }
  const ticket = {
    ticketId: 'ticket-1', showtimeId: showtime.id, roomName: showtime.roomName, movieTitle: showtime.movieTitle,
    startsAt: showtime.startsAt, seatLabel: 'E7', status: 'UNUSED',
  }
  const api = await mockApi(page, 'STAFF', ({ path, method, body }) => {
    if (path.startsWith('/movies')) return { json: { items: [], nextCursor: null } }
    if (path.startsWith('/staff/showtimes')) return { json: { items: withShowtime ? [showtime] : [], nextCursor: null } }
    if (method !== 'POST') return
    if (path === '/staff/ticket-lookups') return { json: ticket }
    if (path === '/staff/admission-validations') {
      return { json: { result: 'VALID', reason: 'NONE', ticket, serverTime: showtime.startsAt, usedAt: null } }
    }
    if (path === '/staff/admissions') {
      return { status: 201, json: {
        id: 'admission-1', attemptId: (body as { attemptId: string }).attemptId, staffId: 'staff-1',
        ticketId: ticket.ticketId, showtimeId: showtime.id, recordedAt: showtime.startsAt, status: 'RECORDED',
      } }
    }
  })
  await page.goto('/staff/check-in')
  await expect(page.locator('#staff-showtime-open')).toBeVisible()
  return api
}

for (const mobile of [true, false]) {
  test(`check-in requires confirmation and records session history on ${mobile ? 'mobile' : 'desktop'}`, async ({ page }) => {
    await page.setViewportSize(mobile ? { width: 390, height: 844 } : { width: 1366, height: 768 })
    const api = await openCheckIn(page)
    const input = page.locator('[name=ticketIdentifier]')
    await expect(input).toBeInViewport({ ratio: 1 })
    await input.fill('ticket-1')
    await input.press('Enter')
    const confirm = page.locator('#staff-confirm-admission')
    await expect(confirm).toBeInViewport({ ratio: 1 })
    await expect(page.getByRole('dialog')).toHaveCount(mobile ? 1 : 0)
    expect(api.to('POST', '/staff/admissions')).toHaveLength(0)
    await confirm.click()
    await page.getByRole('button', { name: 'Quét vé tiếp theo' }).click()
    await expect(input).toHaveValue('')
    await page.locator('#staff-history-toggle').click()
    await expect(page.getByRole('dialog')).toContainText('E7')
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog')).toHaveCount(0)
    expect(api.to('POST', '/staff/admissions')).toHaveLength(1)
    api.expectNoUnexpectedCalls()
  })
}

test('read-only lookup remains available without a showtime', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const api = await openCheckIn(page, false)
  await expect(page.locator('#staff-manual-submit')).toBeDisabled()
  await page.locator('#staff-mode-lookup').click()
  await page.locator('[name=ticketIdentifier]').fill('ticket-1')
  await page.locator('#staff-manual-submit').click()
  await expect(page.getByRole('dialog')).toContainText('E7')
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect(api.to('POST', '/staff/admissions')).toHaveLength(0)
  api.expectNoUnexpectedCalls()
})
