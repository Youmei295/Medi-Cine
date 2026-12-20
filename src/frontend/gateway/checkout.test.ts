import assert from 'node:assert/strict'
import { createHmac, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { test } from 'node:test'
import { chromium } from '@playwright/test'
import jsQR from 'jsqr'

function signature(fields: Record<string, string>, secret: string) {
  const canonical = new URLSearchParams(Object.keys(fields).sort().map(key => [key, fields[key]]))
    .toString().replaceAll('*', '%2A').replaceAll('%7E', '~')
  return createHmac('sha256', secret).update(canonical).digest('hex')
}

test('Cloudflare checkout serves a scannable QR and returns to the booking tab', { timeout: 40000 }, async t => {
  const base = process.env.MOCK_GATEWAY_BASE_URL
  const secret = process.env.MOCK_GATEWAY_WEBHOOK_SECRET
  assert(base && secret, 'Set the deployed Worker URL and shared secret in the root .env')
  const url = new URL(base)
  assert.equal(url.protocol, 'https:')
  const origin = url.origin
  const backend = createServer((_request, response) => {
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(
      '<button id="open">Thanh toán giả lập</button><p id="return-status"></p>',
    )
  })
  backend.listen(0, '127.0.0.1')
  await once(backend, 'listening')
  t.after(() => { backend.closeAllConnections(); backend.close() })
  const address = backend.address()
  assert(address && typeof address !== 'string')
  const booking = `http://127.0.0.1:${address.port}/bookings/test-booking`
  const health = await fetch(`${origin}/health`, { signal: AbortSignal.timeout(10000) })
  assert.equal(health.status, 200)
  assert.equal((await health.json()).runtime, 'cloudflare-workers-rust')
  const payment = {
    accountId: 'medi-cine',
    providerRef: randomUUID(),
    amount: '190000',
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 120000).toISOString(),
  }
  const fields = { ...payment, signature: signature(payment, secret) }
  assert.equal((await fetch(`${origin}/payments`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(fields),
  })).status, 200)
  const checkout = `${origin}/checkout?${new URLSearchParams(fields)}#${new URLSearchParams({ mediCineReturn: booking })}`

  const browser = await chromium.launch({ headless: true, channel: process.env.PLAYWRIGHT_CHANNEL || 'chrome' })
  t.after(() => browser.close())
  const context = await browser.newContext()
  const errors: string[] = []
  context.on('page', page => page.on('pageerror', error => errors.push(error.message)))
  const bookingTab = await context.newPage()
  await bookingTab.goto(booking)
  await bookingTab.evaluate(({ checkout, booking, origin }) => {
    document.getElementById('open')!.onclick = () => {
      const tab = window.open(checkout)!
      const nonce = 'playwright-test-nonce'
      const heartbeat = window.setInterval(() => {
        tab.postMessage({ type: 'MEDI_CINE_CHECKOUT_CONTEXT', nonce, returnUrl: booking }, origin)
      }, 250)
      window.addEventListener('message', event => {
        if (event.source !== tab || event.origin !== origin || event.data?.nonce !== nonce
          || event.data.type !== 'MEDI_CINE_CHECKOUT_RETURN') return
        window.clearInterval(heartbeat)
        document.getElementById('return-status')!.textContent = 'Booking refreshed'
        tab.postMessage({ type: 'MEDI_CINE_CHECKOUT_RETURN_ACK', nonce }, origin)
      })
    }
  }, { checkout, booking, origin })
  const popup = bookingTab.waitForEvent('popup')
  await bookingTab.locator('#open').click()
  const desktop = await popup
  await desktop.locator('#qr-panel').waitFor()
  assert.equal(await desktop.locator('#card-form, #method-card').count(), 0)
  const raster = await desktop.locator('.qr-frame svg').evaluate(async svg => {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 512
    const image = new Image()
    const source = new XMLSerializer().serializeToString(svg)
    image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(source)
    await image.decode()
    const context = canvas.getContext('2d')!
    context.fillStyle = '#fff'
    context.fillRect(0, 0, 512, 512)
    context.drawImage(image, 0, 0, 512, 512)
    return Array.from(context.getImageData(0, 0, 512, 512).data)
  })
  const qr = jsQR(Uint8ClampedArray.from(raster), 512, 512)
  assert(qr, 'QR must be readable')
  assert.equal(qr.data, await desktop.locator('#mobile-link').getAttribute('href'))
  const phone = await context.newPage()
  await phone.setViewportSize({ width: 390, height: 844 })
  await phone.goto(qr.data)
  await phone.getByText('Kịch bản mô phỏng').click()
  assert.deepEqual(await phone.locator('#scenario option').evaluateAll(options => options.map(option => option.getAttribute('value'))),
    ['success', 'fail', 'timeout', 'delay', 'late', 'duplicate', 'conflict'])
  await phone.locator('#scenario').selectOption('delay')
  await phone.locator('#delay').fill('0')
  await phone.locator('#phone-pay').click()
  await phone.locator('#delay-error').waitFor()
  // Use timeout for an isolated fixture on the hosted Worker without a callback.
  await phone.locator('#scenario').selectOption('timeout')
  await phone.locator('#phone-pay').click()
  for (const page of [desktop, phone]) {
    await page.getByRole('heading', { name: 'Đang xử lý giao dịch' }).waitFor({ timeout: 12000 })
  }
  const control = { accountId: payment.accountId, providerRef: payment.providerRef, action: 'scenario' }
  const events = await fetch(`${origin}/events`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...control, signature: signature(control, secret) }),
  })
  assert.equal(events.status, 200)
  assert.deepEqual(await events.json(), [])
  const closed = desktop.waitForEvent('close')
  await desktop.getByRole('button', { name: 'Quay lại Medi-Cine để xem vé' }).click()
  await closed
  assert.equal(await bookingTab.locator('#return-status').textContent(), 'Booking refreshed')
  assert.deepEqual(errors, [])
})
