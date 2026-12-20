import { expect, test, type Page } from '@playwright/test'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'
import type { Booking, Payment } from '../src/types/api'
import { bookingCode } from '../src/lib/format'
import type { CheckoutData } from '../src/gateway/useCheckout'

const bookingId = 'bkg_payment_ui_01'
const paymentId = 'pay_payment_ui_01'
const customer = { id: 'usr_customer_ui', displayName: 'Khách thử nghiệm', email: 'customer@example.invalid', role: 'CUSTOMER', active: true }

type Result = 'ready' | 'unavailable' | 'network' | 'expired' | 'gatewayDown' | 'lateStamp' | 'lateClock' | 'lateTransit' | 'inProgress'

async function buildCheckoutFixture() {
  const result = await build({
    configFile: fileURLToPath(new URL('../vite.gateway.config.ts', import.meta.url)),
    root: fileURLToPath(new URL('../gateway', import.meta.url)),
    logLevel: 'error',
    build: { write: false },
  })
  if (!result || !('output' in result)) throw new Error('Expected a single gateway frontend build')
  return new Map(result.output.map(file => [
    file.fileName,
    file.type === 'chunk' ? file.code
      : typeof file.source === 'string' ? file.source : Buffer.from(file.source).toString('utf8'),
  ]))
}

let checkoutBundle: ReturnType<typeof buildCheckoutFixture> | undefined

async function fixture(page: Page, options: { existing?: boolean; result?: Result; clock?: boolean; expiresInMs?: number; bookingDelayMs?: number; foreign?: boolean; expired?: boolean; checkoutUrl?: string; gatewayUi?: boolean } = {}) {
  const now = new Date().toISOString()
  const expires = new Date(Date.now() + (options.expired ? -60000 : options.expiresInMs ?? 600000)).toISOString()
  const booking: Booking = {
    id: bookingId, holdId: 'hold_payment_ui', status: options.expired ? 'EXPIRED' : 'PENDING',
    paymentStatus: options.existing ? 'PENDING' : null, paymentId: options.existing ? paymentId : null,
    quoteSnapshot: { movieTitle: 'Phim thử nghiệm', roomName: 'Phòng 1', startsAt: new Date(Date.now() + 86400000).toISOString(),
      showtimeId: 'show_payment_ui', seatLabel: 'A1, A2', subtotal: 200000, discount: 10000, total: 190000 },
    serverTime: now, expiresAt: expires, remainingSeconds: 600, createdAt: now, failureReason: null,
    ticketIssuanceStatus: 'NOT_REQUESTED', resolutionStatus: 'NONE', showtimeStatus: 'ACTIVE',
  }
  const payment: Payment = {
    id: paymentId, bookingId, status: 'PENDING', providerOutcome: 'UNKNOWN', verificationStatus: 'UNVERIFIED',
    sessionStatus: 'READY', checkoutUrl: options.checkoutUrl ?? 'https://checkout.example.test/checkout?providerRef=same-reference',
    amount: 190000, currency: 'VND', serverTime: now, expiresAt: expires,
    reconciliationStatus: 'NONE', resolutionReason: null, refundStatus: 'NONE', refundedAmount: 0,
  }
  if (options.clock) await page.clock.install()
  const posts: { key: string | undefined; body: unknown }[] = []
  let bookingOffline = false
  let bookingStalled = false
  let nextResult = options.result ?? 'ready'
  let checkoutLoads = 0
  const bundle = options.gatewayUi ? await (checkoutBundle ??= buildCheckoutFixture()) : undefined
  await page.context().route('https://checkout.example.test/**', route => {
    checkoutLoads += 1
    if (bundle) {
      const path = new URL(route.request().url()).pathname
      if (path.startsWith('/checkout-assets/')) {
        const body = bundle.get(path.slice('/checkout-assets/'.length))
        return route.fulfill({ status: body ? 200 : 404, body,
          contentType: path.endsWith('.css') ? 'text/css' : 'text/javascript' })
      }
      if (path === '/checkout/status') return route.fulfill({ json: {
        statusCode: payment.status === 'SUCCESS' ? '00' : '01', submitted: payment.status === 'SUCCESS',
        acknowledged: payment.status === 'SUCCESS', serverTime: new Date().toISOString(), expiresAt: expires,
      } })
      const data: CheckoutData = {
        providerRef: 'same-reference', amount: payment.amount, expiresAt: expires, serverTime: now,
        session: { accountId: 'medi-cine', providerRef: 'same-reference', action: 'checkout-session', expiresAt: expires, signature: 'test-only' },
        mobile: false, returnOrigins: [], mobileUrl: 'https://checkout.example.test/checkout/mobile', qr: null,
      }
      const html = bundle.get('index.html')
      if (!html) throw new Error('Gateway frontend build did not emit index.html')
      return route.fulfill({ contentType: 'text/html', body: html.replace('__GATEWAY_DATA__', JSON.stringify(data)) })
    }
    return route.fulfill({ contentType: 'text/html', body: '<h1>Mock checkout</h1><p>Success</p>' })
  })
  await page.route('**/api/v1/**', async route => {
    const req = route.request()
    const path = new URL(req.url()).pathname
    const fulfill = (json: unknown, status = 200) => route.fulfill({ status, json })
    if (path === '/api/v1/auth/sessions/refresh') return fulfill({ accessToken: 'ui-test-session', tokenType: 'Bearer', user: customer, expiresAt: new Date(Date.now() + 900000).toISOString() })
    if (path === '/api/v1/auth/session') return fulfill({ user: customer, expiresAt: new Date(Date.now() + 3600000).toISOString() })
    if (path === '/api/v1/capabilities') return fulfill({ aiEnabled: false, pushEnabled: false, holdTtlSeconds: 600, maxSeatsPerHold: 8, admissionPolicyConfigured: true, ageRatings: [] })
    if (path === `/api/v1/bookings/${bookingId}`) {
      if (options.foreign) return fulfill({ code: 'RESOURCE_NOT_FOUND', message: 'Not found', requestId: 'req_ui_01', details: [] }, 404)
      if (bookingOffline) return fulfill({ code: 'SERVICE_UNAVAILABLE', message: 'offline', requestId: 'req_ui_02', details: [] }, 503)
      // Follow-up reads that never come back: the page must not rely on them to hide checkout.
      if (bookingStalled) return new Promise<void>(() => {})
      const stamped = { ...booking, serverTime: new Date().toISOString() }
      // A slow read: the server's clock sample is already old when the page receives it.
      if (options.bookingDelayMs) await new Promise(r => setTimeout(r, options.bookingDelayMs))
      return fulfill(stamped)
    }
    if (path === `/api/v1/payments/${paymentId}`) return fulfill({ ...payment, serverTime: new Date().toISOString() })
    if (path === `/api/v1/bookings/${bookingId}/payments` && req.method() === 'POST') {
      expect(req.headers().authorization).toBe('Bearer ui-test-session')
      posts.push({ key: req.headers()['idempotency-key'], body: req.postDataJSON() })
      if (nextResult === 'network') return route.abort('failed')
      if (nextResult === 'inProgress') {
        return route.fulfill({ status: 409, headers: { 'Retry-After': '1' }, json: { code: 'IDEMPOTENCY_IN_PROGRESS', message: 'The request is in progress', requestId: 'req_ui_04', details: [] } })
      }
      if (nextResult === 'lateTransit') {
        // Stamped 300 ms before the deadline, delivered 150 ms after it.
        const deadline = Date.parse(expires)
        await new Promise(r => setTimeout(r, Math.max(0, deadline + 150 - Date.now())))
        return fulfill({ ...payment, sessionStatus: 'READY', checkoutUrl: 'https://checkout.example.test/checkout?providerRef=same-reference', serverTime: new Date(deadline - 300).toISOString() }, 201)
      }
      if (nextResult === 'gatewayDown') return fulfill({ code: 'PAYMENT_SANDBOX_UNAVAILABLE', message: 'Payment provider is unavailable', requestId: 'req_ui_03', details: [] }, 503)
      if (nextResult === 'expired') {
        booking.status = 'EXPIRED'
        payment.status = 'EXPIRED'
      }
      booking.paymentId = paymentId
      booking.paymentStatus = 'PENDING'
      payment.sessionStatus = nextResult === 'unavailable' ? 'UNAVAILABLE' : 'READY'
      payment.checkoutUrl = nextResult === 'unavailable' ? null : 'https://checkout.example.test/checkout?providerRef=same-reference'
      if (nextResult === 'lateStamp' || nextResult === 'lateClock') {
        const answer = { ...payment, sessionStatus: 'READY' as const, checkoutUrl: 'https://checkout.example.test/checkout?providerRef=same-reference' }
        // From here on the server reports the deadline as passed.
        booking.status = 'EXPIRED'
        booking.failureReason = 'HOLD_EXPIRED'
        payment.status = 'EXPIRED'
        // lateStamp: created just before the deadline, stamped after it.
        if (nextResult === 'lateStamp') return fulfill({ ...answer, serverTime: new Date(Date.parse(expires) + 1000).toISOString() }, 201)
        // lateClock: the answer lands after the deadline but before the countdown's next tick.
        await page.clock.setSystemTime(Date.parse(expires) + 500)
        return fulfill(answer, 201)
      }
      return fulfill(payment, nextResult === 'unavailable' ? 202 : 201)
    }
    return fulfill({ code: 'UNEXPECTED_TEST_REQUEST', path }, 500)
  })
  await page.goto(`/bookings/${bookingId}`)
  await expect(page.getByRole('heading', { level: 1 })).toContainText(options.foreign ? 'Không tìm thấy đơn đặt vé' : bookingCode(bookingId))
  return { booking, payment, posts, checkoutLoads: () => checkoutLoads, offline: () => { bookingOffline = true }, ready: () => { nextResult = 'ready' }, stallBooking: () => { bookingStalled = true }, next: (r: Result) => { nextResult = r } }
}

test('an active hold can proceed with the quote when public showtime details disappear', async ({ page }) => {
  await fixture(page)
  const serverTime = new Date().toISOString()
  const expiresAt = new Date(Date.now() + 600000).toISOString()
  await page.route('**/seat-holds/hold_active', route => route.fulfill({ json: {
    id: 'hold_active', showtimeId: 'show_hidden', seatIds: ['seat_a1'], status: 'ACTIVE',
    serverTime, expiresAt, remainingSeconds: 600, bookingId: null,
  } }))
  await page.route('**/showtimes/show_hidden', route => route.fulfill({ status: 404, json: { code: 'SHOWTIME_NOT_FOUND' } }))
  await page.route('**/seat-holds/hold_active/quotes', route => route.fulfill({ status: 201, json: {
    id: 'quote_active', holdId: 'hold_active', showtimeId: 'show_hidden', movieTitle: 'Hidden movie',
    roomName: 'Room 1', startsAt: expiresAt, subtotal: 80000, total: 80000, discount: 0,
    items: [{ seatId: 'seat_a1', seatLabel: 'A1', seatType: 'REGULAR', unitPrice: 80000, discount: 0, payable: 80000 }],
    serverTime, expiresAt, remainingSeconds: 600, promotionCode: null,
  } }))
  await page.goto('/checkout?holdId=hold_active')
  await expect(page.getByRole('heading', { name: /Hidden movie/ })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Tiếp tục thanh toán' }).first()).toBeEnabled()
})

test('opens checkout once with authentication and idempotency, then trusts backend success only', async ({ page, context }) => {
  const f = await fixture(page)
  await expect(page.getByRole('button', { name: 'Thanh toán giả lập', exact: true })).toBeEnabled()
  await page.screenshot({ path: 'test-results/payment-pending-desktop.png', fullPage: true })
  const popup = context.waitForEvent('page')
  await page.getByRole('button', { name: 'Thanh toán giả lập', exact: true }).click()
  const checkout = await popup
  await expect(checkout).toHaveURL(/checkout\.example\.test\/checkout/)
  await expect(checkout.getByText('Success')).toBeVisible()
  expect(f.posts).toHaveLength(1)
  expect(f.posts[0].key).toMatch(/^payment_/)
  expect(f.posts[0].body).toEqual({})
  await page.bringToFront()
  await expect(page.getByRole('link', { name: 'Xem vé điện tử' })).toHaveCount(0)
  await expect(page.getByText('Chờ thanh toán', { exact: true })).toBeVisible()
  f.booking.status = 'SUCCESS'
  f.booking.ticketIssuanceStatus = 'PENDING'
  f.payment.status = 'SUCCESS'
  await checkout.bringToFront()
  await page.bringToFront()
  await expect(page.getByText('Đã thanh toán', { exact: true })).toBeVisible({ timeout: 8000 })
  await expect(page.getByRole('link', { name: 'Xem vé điện tử' })).toHaveAttribute('href', `/bookings/${bookingId}/tickets`)
  await page.screenshot({ path: 'test-results/payment-success-desktop.png', fullPage: true })
})

test('reuses an existing ready checkout without another initiation', async ({ page }) => {
  const f = await fixture(page, { existing: true })
  await expect(page.getByRole('link', { name: /Mở trang thanh toán giả lập/ })).toHaveAttribute('target', '_blank')
  expect(f.posts).toHaveLength(0)
})

for (const existing of [false, true]) {
  test(`gateway return focuses original booking and closes only on click (${existing ? 'existing' : 'new'} checkout)`, async ({ page, context }) => {
    const f = await fixture(page, { existing, gatewayUi: true })
    const popup = context.waitForEvent('page')
    if (existing) await page.getByRole('link', { name: /Mở trang thanh toán giả lập/ }).click()
    else await page.getByRole('button', { name: 'Thanh toán giả lập', exact: true }).click()
    const checkout = await popup
    await expect(checkout).toHaveURL(/checkout\.example\.test\/checkout.*#mediCineReturn=/)
    expect(await checkout.evaluate(() => window.opener)).toBeNull()
    f.payment.status = 'SUCCESS'
    f.booking.status = 'SUCCESS'
    f.booking.ticketIssuanceStatus = 'PENDING'
    await expect(checkout.getByRole('heading', { name: 'Đã gửi kết quả đến Medi-Cine', exact: true })).toBeVisible({ timeout: 8000 })
    expect(checkout.isClosed()).toBe(false)
    await checkout.screenshot({ path: 'test-results/payment-return-result.png', fullPage: true })
    await checkout.getByRole('button', { name: 'Quay lại Medi-Cine để xem vé', exact: true }).click()
    await expect.poll(() => checkout.isClosed()).toBe(true)
    await expect(page).toHaveURL(new RegExp(`/bookings/${bookingId}$`))
    await expect(page.getByText('Đã thanh toán', { exact: true })).toBeVisible({ timeout: 8000 })
    await expect(page.getByRole('link', { name: 'Xem vé điện tử' })).toBeVisible()
  })
}

test('202 uncertainty retries session creation with a new key on the same booking', async ({ page, context }) => {
  const f = await fixture(page, { result: 'unavailable' })
  const popup = context.waitForEvent('page')
  await page.getByRole('button', { name: 'Thanh toán giả lập', exact: true }).click()
  const tab = await popup
  await expect.poll(() => tab.isClosed()).toBe(true)
  await expect(page.getByText(/Cổng thanh toán chưa sẵn sàng/)).toBeVisible()
  f.ready()
  await page.getByRole('button', { name: 'Thanh toán giả lập', exact: true }).click()
  await expect(page.getByRole('link', { name: /Mở trang thanh toán giả lập/ })).toBeVisible()
  expect(f.posts).toHaveLength(2)
  expect(f.posts[0].key).not.toBe(f.posts[1].key)
})

test('network uncertainty retries the exact request key and never claims payment failed', async ({ page }) => {
  const f = await fixture(page, { result: 'network' })
  await page.getByRole('button', { name: 'Thanh toán giả lập', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('Chưa xác định được kết quả mở thanh toán')
  await expect(page.getByText('Thanh toán thất bại', { exact: true })).toHaveCount(0)
  f.ready()
  await page.getByRole('button', { name: 'Thanh toán giả lập', exact: true }).click()
  await expect(page.getByRole('link', { name: /Mở trang thanh toán giả lập/ })).toBeVisible()
  expect(f.posts).toHaveLength(2)
  expect(f.posts[0].key).toBe(f.posts[1].key)
})

test('a gateway outage is reported only when the server says so, and the next click is a new request', async ({ page, context }) => {
  const f = await fixture(page, { result: 'gatewayDown' })
  const popup = context.waitForEvent('page')
  await page.getByRole('button', { name: 'Thanh toán giả lập', exact: true }).click()
  const tab = await popup
  await expect.poll(() => tab.isClosed()).toBe(true)
  await expect(page.getByRole('alert')).toContainText('Cổng thanh toán đang tạm ngưng')
  f.ready()
  await page.getByRole('button', { name: 'Thanh toán giả lập', exact: true }).click()
  await expect(page.getByRole('link', { name: /Mở trang thanh toán giả lập/ })).toBeVisible()
  expect(f.posts).toHaveLength(2)
  expect(f.posts[0].key).not.toBe(f.posts[1].key)
})

for (const result of ['lateStamp', 'lateClock'] as const) {
  test(`a READY answer that arrives after the deadline never opens checkout (${result})`, async ({ page, context }) => {
    const f = await fixture(page, { result, clock: result === 'lateClock' })
    const popup = context.waitForEvent('page')
    await page.getByRole('button', { name: 'Thanh toán giả lập', exact: true }).click()
    const tab = await popup
    await expect.poll(() => tab.isClosed()).toBe(true)
    await expect(page.getByRole('heading', { level: 1 })).toContainText('đã hết hạn thanh toán', { timeout: 8000 })
    await expect(page.getByRole('link', { name: /Mở trang thanh toán giả lập/ })).toHaveCount(0)
    expect(f.checkoutLoads()).toBe(0)
  })
}

test('a slow booking read and a READY delivered just after the deadline never open checkout', async ({ page, context }) => {
  const f = await fixture(page, { result: 'lateTransit', expiresInMs: 6000, bookingDelayMs: 1500 })
  f.stallBooking()
  const popup = context.waitForEvent('page')
  const answered = page.waitForResponse(r => r.url().endsWith(`/bookings/${bookingId}/payments`) && r.request().method() === 'POST')
  await page.getByRole('button', { name: 'Thanh toán giả lập', exact: true }).click()
  await answered
  // Sample right after the late READY lands, while the booking read is still pending.
  const seen = await page.evaluate(async () => {
    let links = 0
    for (let i = 0; i < 30; i++) {
      links += document.querySelectorAll('a[href*="checkout.example.test"]').length
      await new Promise(r => setTimeout(r, 50))
    }
    return links
  })
  expect(seen).toBe(0)
  const tab = await popup
  await expect.poll(() => tab.isClosed(), { timeout: 10000 }).toBe(true)
  expect(f.checkoutLoads()).toBe(0)
  await expect(page.getByRole('link', { name: /Mở trang thanh toán giả lập/ })).toHaveCount(0)
})

test('lost answer, then "still in progress", keeps one request key until the attempt settles', async ({ page }) => {
  const f = await fixture(page, { result: 'network' })
  const pay = page.getByRole('button', { name: 'Thanh toán giả lập', exact: true })
  await pay.click()
  await expect(page.getByRole('alert')).toContainText('Chưa xác định được kết quả mở thanh toán')
  f.next('inProgress')
  await pay.click()
  await expect(page.getByRole('alert')).toContainText('vẫn đang được xử lý')
  f.ready()
  await pay.click()
  await expect(page.getByRole('link', { name: /Mở trang thanh toán giả lập/ })).toBeVisible()
  expect(f.posts).toHaveLength(3)
  expect(new Set(f.posts.map(p => p.key)).size).toBe(1)
})

test('a blocked popup leaves a manual checkout link', async ({ page }) => {
  await page.addInitScript(() => { window.open = () => null })
  await fixture(page)
  await page.getByRole('button', { name: 'Thanh toán giả lập', exact: true }).click()
  await expect(page.getByRole('link', { name: /Mở trang thanh toán giả lập/ })).toBeVisible()
  await expect(page.getByText(/Trang thanh toán đã sẵn sàng/)).toBeVisible()
})

test('polls backend without interaction and preserves pending state during a read outage', async ({ page }) => {
  const f = await fixture(page)
  f.offline()
  await expect(page.getByRole('alert')).toContainText('Chưa cập nhật được trạng thái mới nhất', { timeout: 8000 })
  await expect(page.getByText('Chờ thanh toán', { exact: true })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Xem vé điện tử' })).toHaveCount(0)
})

test('background polling updates a decline and removes checkout', async ({ page }) => {
  const f = await fixture(page, { existing: true })
  await expect(page.getByRole('link', { name: /Mở trang thanh toán giả lập/ })).toBeVisible()
  f.booking.status = 'FAILED'
  f.payment.status = 'FAILED'
  await expect(page.getByRole('heading', { name: /thanh toán không thành công/ })).toBeVisible({ timeout: 8000 })
  await expect(page.getByRole('link', { name: /Mở trang thanh toán giả lập/ })).toHaveCount(0)
  await expect(page.getByRole('link', { name: 'Xem vé điện tử' })).toHaveCount(0)
})

test('expired late collection shows reconciliation, never a paid booking or checkout', async ({ page }) => {
  const f = await fixture(page)
  f.booking.status = 'EXPIRED'
  f.booking.paymentProviderOutcome = 'SUCCESS'
  await page.getByRole('button', { name: 'Cập nhật trạng thái', exact: true }).click()
  await expect(page.getByText(/Khoản thanh toán được ghi nhận sau thời hạn/)).toBeVisible()
  await expect(page.getByRole('link', { name: 'Xem vé điện tử' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Thanh toán giả lập', exact: true })).toHaveCount(0)
})

test('foreign booking cannot initiate payment', async ({ page }) => {
  const f = await fixture(page, { foreign: true })
  await expect(page.getByRole('heading', { name: 'Không tìm thấy đơn đặt vé' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Thanh toán giả lập', exact: true })).toHaveCount(0)
  expect(f.posts).toHaveLength(0)
})

test('mobile layout keeps payment controls within the viewport', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await fixture(page)
  await expect(page.getByRole('button', { name: 'Thanh toán giả lập', exact: true })).toBeEnabled()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  await page.screenshot({ path: 'test-results/payment-pending-mobile.png', fullPage: true })
})

test('an unsafe checkout URL is never rendered as a link', async ({ page }) => {
  await fixture(page, { existing: true, checkoutUrl: 'javascript:alert(1)' })
  await expect(page.getByRole('button', { name: 'Thanh toán giả lập', exact: true })).toBeEnabled()
  await expect(page.getByRole('link', { name: /Mở trang thanh toán giả lập/ })).toHaveCount(0)
})

test('expiry during initiation closes the placeholder and offers new seats instead of payment', async ({ page, context }) => {
  const f = await fixture(page, { result: 'expired' })
  const popup = context.waitForEvent('page')
  await page.getByRole('button', { name: 'Thanh toán giả lập', exact: true }).click()
  const tab = await popup
  await expect.poll(() => tab.isClosed()).toBe(true)
  await expect(page.getByRole('heading', { name: /đã hết hạn thanh toán/ })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Chọn lại ghế' })).toBeVisible()
  expect(f.posts).toHaveLength(1)
})
