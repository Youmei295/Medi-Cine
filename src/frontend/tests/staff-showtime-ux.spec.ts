import { expect, test, type Page } from '@playwright/test'
import { watchConsole } from './support/api'

const STAFF_USER = {
  id: 'usr_staff_ux',
  displayName: 'Nhân viên soát vé',
  email: 'staff@example.invalid',
  role: 'STAFF' as const,
  active: true,
}

const CUSTOMER_USER = {
  id: 'usr_customer_pdf',
  displayName: 'Khách đặt vé',
  email: 'customer@example.invalid',
  role: 'CUSTOMER' as const,
  active: true,
}

interface StaffApiCall {
  method: string
  path: string
  body: Record<string, unknown> | undefined
}

async function setupStaffShowtimeFixtures(page: Page) {
  const now = Date.now()
  const closedShowtime = {
    id: 'st_closed_r1',
    version: 1,
    movieId: 'mov_doraemon',
    movieTitle: 'Doraemon: Bản Giao Hưởng',
    roomId: 'room_1',
    roomName: 'Phòng 1',
    format: '2D',
    pricingCategory: 'WEEKDAY',
    layoutVersion: 1,
    cleaningMinutes: 15,
    status: 'ACTIVE',
    cancellationStatus: 'NONE',
    startsAt: new Date(now - 90 * 60_000).toISOString(),
    endsAt: new Date(now - 5 * 60_000).toISOString(),
    occupiedUntil: new Date(now + 10 * 60_000).toISOString(),
  }
  const openRoom1Showtime = {
    id: 'st_open_r1',
    version: 1,
    movieId: 'mov_latmat',
    movieTitle: 'Lật Mặt 7: Một Điều Ước',
    roomId: 'room_1',
    roomName: 'Phòng 1',
    format: '2D',
    pricingCategory: 'WEEKDAY',
    layoutVersion: 1,
    cleaningMinutes: 15,
    status: 'ACTIVE',
    cancellationStatus: 'NONE',
    startsAt: new Date(now + 10 * 60_000).toISOString(),
    endsAt: new Date(now + 140 * 60_000).toISOString(),
    occupiedUntil: new Date(now + 155 * 60_000).toISOString(),
  }
  const openRoom2Showtime = {
    id: 'st_open_r2',
    version: 1,
    movieId: 'mov_mai',
    movieTitle: 'Mai',
    roomId: 'room_2',
    roomName: 'Phòng 2',
    format: '2D',
    pricingCategory: 'WEEKDAY',
    layoutVersion: 1,
    cleaningMinutes: 15,
    status: 'ACTIVE',
    cancellationStatus: 'NONE',
    startsAt: new Date(now + 15 * 60_000).toISOString(),
    endsAt: new Date(now + 145 * 60_000).toISOString(),
    occupiedUntil: new Date(now + 160 * 60_000).toISOString(),
  }
  const upcomingShowtime = {
    id: 'st_upcoming_r6',
    version: 1,
    movieId: 'mov_denhong',
    movieTitle: 'Đèn Hồng Ma Âm',
    roomId: 'room_6',
    roomName: 'Phòng 6',
    format: 'IMAX',
    pricingCategory: 'WEEKDAY',
    layoutVersion: 1,
    cleaningMinutes: 15,
    status: 'ACTIVE',
    cancellationStatus: 'NONE',
    startsAt: new Date(now + 120 * 60_000).toISOString(),
    endsAt: new Date(now + 240 * 60_000).toISOString(),
    occupiedUntil: new Date(now + 255 * 60_000).toISOString(),
  }

  const ticketForRoom2 = {
    ticketId: 'tkt_mai_001',
    showtimeId: openRoom2Showtime.id,
    movieTitle: openRoom2Showtime.movieTitle,
    roomName: openRoom2Showtime.roomName,
    startsAt: openRoom2Showtime.startsAt,
    seatLabel: 'E7',
    status: 'UNUSED',
  }

  const calls: StaffApiCall[] = []

  await page.route('**/api/v1/**', async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    const path = url.pathname.replace('/api/v1', '')
    const body = req.postDataJSON() ?? undefined
    calls.push({ method: req.method(), path, body })
    const fulfill = (json: unknown, status = 200) => route.fulfill({ status, json })

    if (path === '/capabilities') {
      return fulfill({
        aiEnabled: false,
        pushEnabled: false,
        holdTtlSeconds: 600,
        maxSeatsPerHold: 8,
        admissionPolicyConfigured: true,
        ageRatings: ['P', 'T13', 'T18'],
      })
    }
    if (path === '/auth/sessions/refresh' && req.method() === 'POST') {
      return fulfill({
        accessToken: 'staff_ux_mem_token',
        tokenType: 'Bearer',
        expiresAt: '2099-01-01T00:00:00Z',
        user: STAFF_USER,
      })
    }
    if (path === '/auth/session' && req.method() === 'GET') {
      return fulfill({ user: STAFF_USER, expiresAt: '2099-01-01T00:00:00Z' })
    }
    if (path === '/movies') {
      return fulfill({ items: [], nextCursor: null })
    }
    if (path === '/staff/showtimes') {
      // Return intentionally unsorted order (closed first, upcoming second, open last)
      // to verify the modal pins open-window showtimes at the top.
      return fulfill({
        items: [closedShowtime, upcomingShowtime, openRoom1Showtime, openRoom2Showtime],
        nextCursor: null,
      })
    }
    if (path === '/staff/ticket-lookups' && req.method() === 'POST') {
      return fulfill(ticketForRoom2)
    }
    if (path === '/staff/admission-validations' && req.method() === 'POST') {
      const requestedShowtimeId = String(body?.showtimeId ?? '')
      if (requestedShowtimeId === openRoom2Showtime.id) {
        return fulfill({
          result: 'VALID',
          reason: 'NONE',
          ticket: ticketForRoom2,
          serverTime: new Date(now).toISOString(),
          usedAt: null,
        })
      }
      return fulfill({
        result: 'INVALID',
        reason: 'WRONG_SHOWTIME',
        ticket: ticketForRoom2,
        serverTime: new Date(now).toISOString(),
        usedAt: null,
      })
    }
    return fulfill({ code: 'RESOURCE_NOT_FOUND', message: 'Not mocked', details: [], requestId: 'req_404' }, 404)
  })

  return { calls, closedShowtime, openRoom1Showtime, openRoom2Showtime, upcomingShowtime }
}

test('showtime picker searches without Vietnamese accents, filters open window, and groups open sessions first', async ({ page }) => {
  const checkConsole = watchConsole(page)
  await setupStaffShowtimeFixtures(page)

  await page.goto('/staff/check-in?season=off&popup=off')
  await expect(page.locator('#staff-showtime-open')).toBeVisible()
  await page.locator('#staff-showtime-open').click()

  const dialog = page.getByRole('dialog', { name: 'Chọn suất chiếu soát vé' })
  await expect(dialog).toBeVisible()

  // Priority grouping: Đang nhận khách appears before Chưa mở cửa and Đã đóng cửa / Đã huỷ.
  const groupHeadings = await dialog.locator('section > h3').allInnerTexts()
  expect(groupHeadings[0]).toMatch(/ĐANG NHẬN KHÁCH \(2\)/i)
  expect(groupHeadings[1]).toMatch(/CHƯA MỞ CỬA \(1\)/i)
  expect(groupHeadings[2]).toMatch(/ĐÃ ĐÓNG CỬA/i)

  // Accent-insensitive Vietnamese search matches "Đèn Hồng Ma Âm".
  await dialog.locator('#staff-showtime-search').fill('den hong')
  await expect(dialog.locator('button[data-movie-title]')).toHaveCount(1)
  await expect(dialog.locator('button[data-movie-title="Đèn Hồng Ma Âm"]')).toBeVisible()

  // Clear search and toggle "Chỉ suất đang nhận khách".
  await dialog.locator('#staff-showtime-search').fill('')
  await dialog.locator('#staff-showtime-open-only').click()
  await expect(dialog.locator('#staff-showtime-open-only')).toHaveAttribute('aria-pressed', 'true')
  await expect(dialog.locator('button[data-movie-title]')).toHaveCount(2)
  await expect(dialog.locator('button[data-movie-title="Mai"]')).toBeVisible()
  await expect(dialog.locator('button[data-movie-title="Lật Mặt 7: Một Điều Ước"]')).toBeVisible()

  checkConsole()
})

test('WRONG_SHOWTIME offers 1-click confirmed switch to ticket showtime without auto-admitting', async ({ page }) => {
  const checkConsole = watchConsole(page)
  const { calls, openRoom2Showtime } = await setupStaffShowtimeFixtures(page)

  await page.setViewportSize({ width: 1366, height: 800 })
  await page.goto('/staff/check-in?season=off&popup=off')
  await expect(page.locator('section[aria-label="Suất chiếu đang chọn"]')).toContainText('Lật Mặt 7: Một Điều Ước')

  await page.locator('#staff-manual-code').fill('tkt_mai_001')
  await page.locator('#staff-manual-code').press('Enter')

  const switchBtn = page.locator('#staff-alert-switch-ticket-showtime')
  await expect(switchBtn).toBeVisible()
  await switchBtn.click()

  // Switches header to Mai / Phòng 2 and re-runs preview -> VALID awaiting explicit confirm.
  await expect(page.locator('section[aria-label="Suất chiếu đang chọn"]')).toContainText('Mai')
  await expect(page.locator('#staff-confirm-admission')).toBeVisible()

  const previewCalls = calls.filter((c) => c.method === 'POST' && c.path === '/staff/admission-validations')
  expect(previewCalls).toHaveLength(2)
  expect(previewCalls[1].body?.showtimeId).toBe(openRoom2Showtime.id)
  expect(calls.filter((c) => c.method === 'POST' && c.path === '/staff/admissions')).toHaveLength(0)

  checkConsole()
})

test('UC19 lookup can switch straight to ticket showtime and closed header offers next showtime shortcut', async ({ page }) => {
  const checkConsole = watchConsole(page)
  const { calls, openRoom2Showtime } = await setupStaffShowtimeFixtures(page)

  await page.setViewportSize({ width: 1366, height: 800 })
  await page.goto('/staff/check-in?season=off&popup=off')

  // Select the closed Room 1 showtime -> header shows "Suất tiếp theo" pointing to Room 1's open showtime.
  await page.locator('#staff-showtime-open').click()
  await page.locator('button[data-movie-title="Doraemon: Bản Giao Hưởng"]').click()
  await expect(page.locator('#staff-showtime-next')).toBeVisible()
  await page.locator('#staff-showtime-next').click()
  await expect(page.locator('section[aria-label="Suất chiếu đang chọn"]')).toContainText('Lật Mặt 7: Một Điều Ước')
  await expect(page.locator('#staff-showtime-next')).toHaveCount(0)

  // UC19 lookup for a Room 2 ticket lets staff jump directly to that showtime and preview.
  await page.locator('#staff-mode-lookup').click()
  await page.locator('#staff-manual-code').fill('tkt_mai_001')
  await page.locator('#staff-manual-submit').click()
  await expect(page.locator('#staff-check-admission')).toContainText('Chuyển sang suất')
  await page.locator('#staff-check-admission').click()

  await expect(page.locator('section[aria-label="Suất chiếu đang chọn"]')).toContainText('Mai')
  await expect(page.locator('#staff-confirm-admission')).toBeVisible()
  const previewCalls = calls.filter((c) => c.method === 'POST' && c.path === '/staff/admission-validations')
  expect(previewCalls.at(-1)?.body?.showtimeId).toBe(openRoom2Showtime.id)
  expect(calls.filter((c) => c.method === 'POST' && c.path === '/staff/admissions')).toHaveLength(0)

  checkConsole()
})

test('e-ticket PDF download uses compact filename ve-medi-cine-{seat}-{shortId}.pdf', async ({ page }) => {
  const checkConsole = watchConsole(page)
  const ticketId = '11884cd3-d5ba-4df8-80be-101b3b35d7b1'

  await page.route('**/api/v1/**', async (route) => {
    const req = route.request()
    const path = new URL(req.url()).pathname.replace('/api/v1', '')
    const fulfill = (json: unknown, status = 200) => route.fulfill({ status, json })

    if (path === '/capabilities') {
      return fulfill({
        aiEnabled: false,
        pushEnabled: false,
        holdTtlSeconds: 600,
        maxSeatsPerHold: 8,
        admissionPolicyConfigured: true,
        ageRatings: ['P', 'T13', 'T18'],
      })
    }
    if (path === '/auth/sessions/refresh' && req.method() === 'POST') {
      return fulfill({
        accessToken: 'customer_pdf_token',
        tokenType: 'Bearer',
        expiresAt: '2099-01-01T00:00:00Z',
        user: CUSTOMER_USER,
      })
    }
    if (path === '/me/notifications') {
      return fulfill({ items: [], nextCursor: null, unreadCount: 0 })
    }
    if (path === `/tickets/${ticketId}`) {
      return fulfill({
        id: ticketId,
        bookingId: 'dfadc025-8ad9-4b7d-835a-b842ad23e9d1',
        movieId: 'mov_denhong',
        movieTitle: 'Đèn Hồng Ma Âm',
        roomId: 'room_6',
        roomName: 'Phòng 6',
        showtimeId: 'shw_01',
        startsAt: '2026-12-19T14:05:00Z',
        seatId: 'seat_h4',
        seatLabel: 'H4',
        status: 'UNUSED',
        qrText: `MC1:${ticketId}:1944ee4eae96656a40d9e549`,
        qrImageUrl: `/api/v1/tickets/${ticketId}/qr`,
        usedAt: null,
      })
    }
    if (path === '/movies/mov_denhong') {
      return fulfill({
        id: 'mov_denhong',
        version: 1,
        title: 'Đèn Hồng Ma Âm',
        genres: ['Kinh dị'],
        durationMinutes: 105,
        supportedFormats: ['2D'],
        posterUrl: null,
        backdropUrl: null,
        trailerUrl: null,
        ageRating: 'T18',
        status: 'NOW_SHOWING',
        averageRating: null,
        reviewCount: 0,
      })
    }
    if (path === `/tickets/${ticketId}/qr`) {
      const tinyPng = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
        'base64',
      )
      return route.fulfill({ status: 200, contentType: 'image/png', body: tinyPng })
    }
    if (path === `/tickets/${ticketId}/download`) {
      return route.fulfill({
        status: 200,
        contentType: 'application/pdf',
        headers: { 'Content-Disposition': 'attachment; filename="ve-medi-cine-H4-11884cd3.pdf"' },
        body: Buffer.from('%PDF-1.4\n%%EOF\n'),
      })
    }
    return fulfill({ code: 'RESOURCE_NOT_FOUND', message: 'Not mocked', details: [], requestId: 'req_404' }, 404)
  })

  await page.goto(`/tickets/${ticketId}?season=off&popup=off`)
  await expect(page.locator('#ticket-download-pdf')).toBeVisible()

  const downloadPromise = page.waitForEvent('download')
  await page.locator('#ticket-download-pdf').click()
  const download = await downloadPromise
  expect(download.suggestedFilename()).toBe('ve-medi-cine-H4-11884cd3.pdf')
  checkConsole()
})
