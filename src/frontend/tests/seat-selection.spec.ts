import { expect, test, type Page } from '@playwright/test'
import type { Hold, MovieDetails, Quote, SeatMap, SeatView, Showtime } from '../src/types/api'
import { apiError, mockApi, watchConsole } from './support/api'

// UC02 Select Seats: seat states, keyboard selection, hold, conflict and release, against a stubbed API.
const showtimeId = 'sht_ui_seats'
const seatsPath = `/showtimes/${showtimeId}/seats`
const hour = 3_600_000

const movie: MovieDetails = {
  id: 'mov_ui_seats', version: 1, averageRating: null, reviewCount: 0, title: 'Phim thử chọn ghế', genres: ['Hành động'],
  durationMinutes: 110, supportedFormats: ['2D'], posterUrl: null, backdropUrl: null, trailerUrl: null, ageRating: 'T13',
  status: 'NOW_SHOWING', synopsis: null, releaseDate: null,
}

function showtime(): Showtime {
  const starts = Date.now() + 24 * hour
  return {
    id: showtimeId, version: 1, movieId: movie.id, movieTitle: movie.title, roomId: 'room_ui_1', roomName: 'Phòng 1',
    startsAt: new Date(starts).toISOString(), endsAt: new Date(starts + 2 * hour).toISOString(), cleaningMinutes: 15,
    occupiedUntil: new Date(starts + 2.25 * hour).toISOString(), format: '2D', layoutVersion: 1, pricingCategory: 'WEEKDAY',
    status: 'ACTIVE', cancellationStatus: 'NONE',
  }
}

const seat = (row: number, number: number, type: SeatView['type'], state: SeatView['state'], operationalStatus: SeatView['operationalStatus'] = 'ACTIVE'): SeatView => {
  const label = `${'ABC'[row - 1]}${number}`
  return { seatId: `seat_${label}`, row, number, label, type, operationalStatus, state: operationalStatus === 'ACTIVE' ? state : null,
    price: operationalStatus === 'ACTIVE' ? (type === 'VIP' ? 95000 : 75000) : null }
}

function seatMap(overrides: Record<string, SeatView['state']> = {}): SeatMap {
  const seats = [
    seat(1, 1, 'REGULAR', 'AVAILABLE'), seat(1, 2, 'REGULAR', 'AVAILABLE'), seat(1, 3, 'REGULAR', 'AVAILABLE'), seat(1, 4, 'REGULAR', 'AVAILABLE'),
    seat(2, 1, 'VIP', 'SOLD'), seat(2, 2, 'VIP', 'AVAILABLE'), seat(2, 3, 'VIP', 'HELD'), seat(2, 4, 'VIP', null, 'OUT_OF_SERVICE'),
  ].map((item) => (item.label in overrides ? { ...item, state: overrides[item.label] } : item))
  return { showtimeId, layoutVersion: 1, rows: 2, columns: 4, screenPosition: 'FRONT_ROW_1', streamEpoch: 'epoch_ui', version: 1,
    serverTime: new Date().toISOString(), currency: 'VND', seats }
}

function hold(seatIds: string[]): Hold {
  const now = Date.now()
  return { id: 'hold_ui_seats', showtimeId, seatIds, status: 'ACTIVE', serverTime: new Date(now).toISOString(),
    expiresAt: new Date(now + 600_000).toISOString(), remainingSeconds: 600, bookingId: null }
}

/** Stubs the reads every seat page makes; `extra` answers the writes a scenario cares about. */
async function openSeats(page: Page, role: 'CUSTOMER' | null, extra: Parameters<typeof mockApi>[2] = () => undefined, map = () => seatMap()) {
  const api = await mockApi(page, role, async (call, request) => {
    const answer = await extra(call, request)
    if (answer) return answer
    if (call.method !== 'GET') return undefined
    if (call.path === `/showtimes/${showtimeId}`) return { json: showtime() }
    if (call.path === `/movies/${movie.id}`) return { json: movie }
    if (call.path === `/showtimes/${showtimeId}/seats`) return { json: map() }
    return undefined
  })
  await page.goto(seatsPath)
  await expect(page.getByRole('heading', { level: 1 })).toContainText(movie.title)
  return api
}

// Notices render twice (seat panel and the compact bar under 1024 px); only one is shown.
// Errors are alerts, other notices status messages.
const notice = (page: Page, text: string) => page.locator('[role=status], [role=alert]').filter({ hasText: text, visible: true })
const seatButton = (page: Page, label: string) => page.getByRole('grid').getByRole('button', { name: new RegExp(`^Ghế ${label},`) })

test('a seven-column map fits a phone and row letters never cover the couple seat when zoomed', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const map = seatMap()
  map.columns = 7
  map.seats.push(seat(1, 6, 'SWEETBOX', 'AVAILABLE'))
  await openSeats(page, null, undefined, () => map)
  const grid = page.getByRole('grid')
  const frame = grid.locator('xpath=../..')
  await expect(seatButton(page, 'A6')).toBeInViewport({ ratio: 1 })
  expect(await frame.evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0)
  const gap = () => grid.getByRole('row').first().evaluate(row => {
    const seat = row.querySelector('[data-seat="A6"]')!
    return row.lastElementChild!.getBoundingClientRect().left - seat.getBoundingClientRect().right
  })
  expect(await gap()).toBeGreaterThan(0)
  await page.getByRole('button', { name: 'Phóng to sơ đồ ghế' }).click()
  await page.getByRole('button', { name: 'Phóng to sơ đồ ghế' }).click()
  const overflow = await frame.evaluate(el => el.scrollWidth - el.clientWidth)
  expect(overflow).toBeGreaterThan(0)
  for (const offset of [0, overflow / 2, overflow]) {
    await frame.evaluate((el, x) => { el.scrollLeft = x }, offset)
    expect(await gap()).toBeGreaterThan(0)
  }
  await expect(seatButton(page, 'A6')).toBeInViewport({ ratio: 1 })
})

/** The team's room: A-G in real columns 1-3, 5-12, 14-16 around two aisles; five couple seats in H. */
function bigRoom(): SeatMap {
  const seats: SeatView[] = []
  const add = (row: number, number: number, index: number, type: SeatView['type']) => {
    const label = `${'ABCDEFGH'[row - 1]}${index + 1}`
    seats.push({ seatId: `seat_${label}`, row, number, label, type, operationalStatus: 'ACTIVE', state: 'AVAILABLE', price: 75000 })
  }
  for (let row = 1; row <= 7; row += 1) [1, 2, 3, 5, 6, 7, 8, 9, 10, 11, 12, 14, 15, 16].forEach((column, i) => add(row, column, i, row > 3 && i > 2 && i < 11 ? 'VIP' : 'REGULAR'))
  ;[2, 5, 8, 11, 14].forEach((column, i) => add(8, column, i, 'SWEETBOX'))
  return { ...seatMap(), rows: 8, columns: 16, seats }
}

test('a 103-seat room with aisles: no seat covers another, it fits a desktop, arrows cross the aisle', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await openSeats(page, null, undefined, bigRoom)
  const grid = page.getByRole('grid')
  await expect(grid.locator('[data-seat]')).toHaveCount(103)
  expect(await grid.evaluate((el) => {
    const boxes = [...el.querySelectorAll('[data-seat]')].map((seat) => seat.getBoundingClientRect())
    return boxes.some((a, i) => boxes.slice(i + 1).some((b) => a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5))
  }), 'overlapping seats').toBe(false)
  expect(await grid.locator('xpath=../..').evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
  await expect(seatButton(page, 'H5')).toBeInViewport({ ratio: 1 })

  await seatButton(page, 'G3').focus()
  await page.keyboard.press('ArrowRight')
  await expect(seatButton(page, 'G4')).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(seatButton(page, 'H2')).toBeFocused() // G4 stands above the left half of couple seat H2
})

test('a type card dims the other seats only, and a chosen seat can be dropped from the summary', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await openSeats(page, null, undefined, bigRoom)
  const vip = page.locator('[data-seat-type=VIP]')
  await vip.click()
  await expect(vip).toHaveAttribute('aria-pressed', 'true')
  await expect(seatButton(page, 'A1')).toHaveCSS('opacity', '0.25')
  await expect(seatButton(page, 'E5')).toHaveCSS('opacity', '1')
  await seatButton(page, 'A1').click() // dimmed, still for sale
  await expect(seatButton(page, 'A1')).toHaveCSS('opacity', '1')
  await vip.click()
  await expect(seatButton(page, 'A2')).toHaveCSS('opacity', '1')
  await page.getByRole('button', { name: 'Bỏ ghế A1' }).click()
  await expect(seatButton(page, 'A1')).toHaveAttribute('aria-pressed', 'false')
  await expect(page.locator('#seats-hold')).toBeDisabled()
})

test('seat states are spoken in words, and sold or out-of-service seats cannot be picked', async ({ page }) => {
  const clean = watchConsole(page)
  const api = await openSeats(page, null)
  await expect(seatButton(page, 'A1')).toHaveAttribute('aria-label', /^Ghế A1, ghế thường, 75\.000\s₫, còn trống$/) // formatVnd puts a no-break space before ₫
  await expect(seatButton(page, 'B1')).toHaveAttribute('aria-label', /ghế VIP, 95\.000\s₫, đã bán$/)
  await expect(seatButton(page, 'B3')).toHaveAttribute('aria-label', /đang được người khác giữ$/)
  await expect(seatButton(page, 'B4')).toHaveAttribute('aria-label', 'Ghế B4, tạm ngưng phục vụ')
  for (const label of ['B1', 'B3', 'B4']) {
    await expect(seatButton(page, label)).toHaveAttribute('aria-disabled', 'true')
    await seatButton(page, label).click({ force: true })
    await expect(seatButton(page, label)).not.toHaveAttribute('aria-pressed', 'true')
  }
  api.expectNoUnexpectedCalls()
  clean()
})

test('a guest picks a seat with the keyboard and is sent to sign in before any hold is made', async ({ page }) => {
  const clean = watchConsole(page)
  const api = await openSeats(page, null)
  const roving = page.getByRole('grid').locator('[tabindex="0"]')
  await roving.focus()
  await page.keyboard.press('ArrowRight')
  await expect(seatButton(page, 'A2')).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(seatButton(page, 'A2')).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByText('Tạm tính')).toBeVisible()
  await page.locator('#seats-hold').click()
  await expect(page).toHaveURL(`/login?redirect=${encodeURIComponent(seatsPath)}`)
  expect(api.to('POST', '/seat-holds')).toHaveLength(0)
  api.expectNoUnexpectedCalls()
  clean()
})

test('a customer holds two seats: the request names them, the timer starts and checkout opens', async ({ page }) => {
  const clean = watchConsole(page)
  let held: Hold | null = null
  const api = await openSeats(page, 'CUSTOMER', (call) => {
    if (call.method === 'POST' && call.path === '/seat-holds') {
      held = hold((call.body as { seatIds: string[] }).seatIds)
      return { status: 201, json: held }
    }
    if (call.method === 'GET' && held && call.path === `/seat-holds/${held.id}`) return { json: held }
    if (call.method === 'POST' && held && call.path === `/seat-holds/${held.id}/quotes`) {
      const { movieId, movieTitle, roomId, roomName, startsAt } = showtime()
      const quote: Quote = {
        id: 'quote_ui_seats', holdId: held.id, showtimeId, movieId, movieTitle, roomId, roomName, startsAt,
        items: [
          { seatId: 'seat_A1', seatLabel: 'A1', seatType: 'REGULAR', unitPrice: 75000, discount: 0, payable: 75000 },
          { seatId: 'seat_B2', seatLabel: 'B2', seatType: 'VIP', unitPrice: 95000, discount: 0, payable: 95000 },
        ],
        subtotal: 170000, discount: 0, total: 170000, currency: 'VND', promotionCode: null,
        pricingVersion: 1, promotionVersion: null, serverTime: held.serverTime, expiresAt: held.expiresAt, remainingSeconds: 600,
      }
      return { status: 201, json: quote }
    }
    return undefined
  }, () => seatMap(held ? Object.fromEntries(held.seatIds.map((id) => [id.replace('seat_', ''), 'HELD'])) : {}))
  await seatButton(page, 'A1').click()
  await seatButton(page, 'B2').click()
  await page.locator('#seats-hold').click()
  await expect(page.locator('#seats-continue')).toBeVisible()
  expect(api.to('POST', '/seat-holds')).toHaveLength(1)
  const [request] = api.to('POST', '/seat-holds')
  expect(request.body).toEqual({ showtimeId, seatIds: ['seat_A1', 'seat_B2'] })
  expect(request.idempotencyKey, 'hold requests carry an Idempotency-Key').toBeTruthy()
  await expect(page.getByRole('timer').first()).toHaveText(/^(10:00|09:5\d)$/)
  await expect(seatButton(page, 'A1')).toHaveAttribute('aria-label', /đang chọn$/)
  await page.locator('#seats-continue').click()
  await expect(page).toHaveURL(`/checkout?holdId=hold_ui_seats&showtimeId=${showtimeId}`)
  await expect(page.locator('#checkout-confirm')).toBeVisible()
  api.expectNoUnexpectedCalls()
  clean()
})

test('a seat taken by someone else is named, the map refreshes and the selection is cleared', async ({ page }) => {
  const clean = watchConsole(page, [409])
  let taken = false
  const api = await openSeats(page, 'CUSTOMER', (call) => {
    if (call.method !== 'POST' || call.path !== '/seat-holds') return undefined
    taken = true
    return apiError(409, 'SEAT_CONFLICT', 'Seat already held', { conflictingSeatIds: ['seat_A3'] })
  }, () => seatMap(taken ? { A3: 'HELD' } : {}))
  await seatButton(page, 'A3').click()
  await page.locator('#seats-hold').click()
  await expect(notice(page, 'Ghế A3 vừa có người đặt trước. Sơ đồ đã cập nhật, mời chọn lại.')).toBeVisible()
  await expect(seatButton(page, 'A3')).toHaveAttribute('aria-label', /đang được người khác giữ$/)
  await expect(seatButton(page, 'A3')).toHaveAttribute('aria-disabled', 'true')
  expect(api.to('GET', `/showtimes/${showtimeId}/seats`).length, 'the map is read again after the conflict').toBeGreaterThan(1)
  api.expectNoUnexpectedCalls()
  clean()
})

test('releasing a hold deletes it on the server and returns the seats', async ({ page }) => {
  const clean = watchConsole(page)
  let held: Hold | null = null
  const api = await openSeats(page, 'CUSTOMER', (call) => {
    if (call.method === 'POST' && call.path === '/seat-holds') {
      held = hold((call.body as { seatIds: string[] }).seatIds)
      return { status: 201, json: held }
    }
    if (call.method === 'DELETE' && held && call.path === `/seat-holds/${held.id}`) {
      held = null
      return { status: 204 }
    }
    return undefined
  }, () => seatMap(held ? { A4: 'HELD' } : {}))
  await seatButton(page, 'A4').click()
  await page.locator('#seats-hold').click()
  await page.locator('#seats-release').click()
  await expect(notice(page, 'Đã trả ghế A4, chưa tạo đơn đặt vé. Bạn có thể chọn lại.')).toBeVisible()
  const [release] = api.to('DELETE', '/seat-holds/hold_ui_seats')
  expect(release.idempotencyKey).toBeTruthy()
  await expect(seatButton(page, 'A4')).toHaveAttribute('aria-label', /còn trống$/)
  await expect(page.locator('#seats-hold')).toBeVisible()
  api.expectNoUnexpectedCalls()
  clean()
})
