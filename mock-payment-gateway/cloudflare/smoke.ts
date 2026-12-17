import assert from 'node:assert/strict'
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { setTimeout } from 'node:timers/promises'

const origin = process.argv[2]
const local = origin === 'http://127.0.0.1:8791'
const secret = process.env.MOCK_GATEWAY_WEBHOOK_SECRET
assert(origin && secret, 'Set MOCK_GATEWAY_WEBHOOK_SECRET and pass the Worker origin')

type Scalar = string | number
const canonical = (fields: Record<string, Scalar>) => new URLSearchParams(
  Object.keys(fields).filter(key => key !== 'signature').sort().map(key => [key, String(fields[key])]),
).toString().replaceAll('*', '%2A').replaceAll('%7E', '~')
const sign = (text: string) => createHmac('sha256', secret).update(text).digest('hex')
const signed = (fields: Record<string, Scalar>) => ({ ...fields, signature: sign(canonical(fields)) })
const post = (path: string, body: object) => fetch(origin + path, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
  signal: AbortSignal.timeout(10000),
})

const calls: Record<string, Scalar>[] = []
const receiver = createServer(async (req, res) => {
  try {
    let body = ''
    for await (const chunk of req) body += chunk
    const payload = JSON.parse(body)
    assert(timingSafeEqual(Buffer.from(payload.signature, 'hex'), Buffer.from(sign(canonical(payload)), 'hex')))
    assert.equal(payload.amount, 190000)
    calls.push(payload)
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ RspCode: calls.length === 1 ? '00' : '02' }))
  } catch {
    res.writeHead(400, { 'Content-Type': 'application/json' }).end('{"RspCode":"97"}')
  }
})

if (local) {
  receiver.listen(8792, '127.0.0.1')
  await once(receiver, 'listening')
}

try {
  const health = await fetch(origin + '/health')
  assert.equal(health.status, 200)
  assert.equal((await health.json()).runtime, 'cloudflare-workers-rust')
  const payment = {
    accountId: 'medi-cine', providerRef: 'worker-smoke-' + randomUUID(), amount: '190000',
    createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 120000).toISOString(),
  }
  const signedPayment = signed(payment)
  for (let i = 0; i < 2; i += 1) {
    const response = await post('/payments', signedPayment)
    assert.equal(response.status, 200, await response.text())
  }
  const checkout = await fetch(origin + '/checkout?' + new URLSearchParams(signedPayment))
  const html = await checkout.text()
  assert.equal(checkout.status, 200, html.slice(0, 180))
  const bootstrap = html.match(/<script id="checkout-data" type="application\/json">(.*?)<\/script>/)?.[1]
  assert(bootstrap && !html.includes('__GATEWAY_DATA__') && !html.includes(secret))
  const data = JSON.parse(bootstrap)
  assert.equal(new URL(data.mobileUrl).origin, origin)
  assert.equal(data.amount, 190000)
  assert(data.qr.path.length > 100)
  const script = html.match(/src="(\/checkout-assets\/assets\/[^"]+\.js)"/)?.[1]
  assert(script)
  const asset = await fetch(origin + script)
  assert.equal(asset.status, 200)
  assert.match(asset.headers.get('content-type') ?? '', /javascript/)
  assert.equal((await fetch(data.mobileUrl)).status, 200)
  const session = data.session
  assert.equal((await post('/events', session)).status, 403)
  const queryFields = ['requestId', 'version', 'command', 'accountId', 'providerRef', 'transactionDate',
    'createdAt', 'ipAddress', 'orderInfo']
  const query: Record<string, string> = {
    requestId: randomUUID(), command: 'query-status', accountId: payment.accountId, providerRef: payment.providerRef,
  }
  query.signature = sign(queryFields.map(key => query[key] ?? '').join('|'))
  const result = await fetch(origin + '/payments/' + payment.providerRef + '?' + new URLSearchParams(query))
  assert.equal(result.status, 200)
  const pending = await result.json()
  const responseFields = ['responseId', 'command', 'responseCode', 'message', 'accountId', 'providerRef',
    'amount', 'bankCode', 'paidAt', 'transactionId', 'transactionType', 'statusCode', 'orderInfo',
    'promotionCode', 'promotionAmount']
  assert.equal(pending.statusCode, '01')
  assert.equal(pending.signature, sign(responseFields.map(key => pending[key] ?? '').join('|')))
  const confirm = '/checkout/confirm?scenario=' + (local ? 'duplicate' : 'timeout')
  const results = await Promise.all([post(confirm, session), post(confirm, session)])
  const statuses = await Promise.all(results.map(result => result.json()))
  assert.deepEqual(statuses.map(result => result.reused ?? false).sort(), [false, true])
  const fields = signed({ accountId: payment.accountId, providerRef: payment.providerRef, action: 'scenario' })
  if (local) {
    let events: { delivered: boolean; lastAck?: string }[] = []
    for (let i = 0; i < 35; i += 1) {
      events = await (await post('/events', fields)).json()
      if (events.length === 2 && events.every(event => event.delivered)) break
      await setTimeout(200)
    }
    assert.equal(calls.length, 2)
    assert.deepEqual(calls[0], calls[1])
    assert.deepEqual(events.map(event => event.lastAck), ['00', '02'])
    const refundFields = ['requestId', 'version', 'command', 'accountId', 'transactionType', 'providerRef', 'amount',
      'transactionId', 'transactionDate', 'createdBy', 'createdAt', 'ipAddress', 'orderInfo']
    const refund: Record<string, Scalar> = {
      requestId: randomUUID(), command: 'refund', accountId: payment.accountId, transactionType: '02',
      providerRef: payment.providerRef, amount: payment.amount, transactionId: calls[0].transactionId,
    }
    refund.signature = sign(refundFields.map(key => refund[key] ?? '').join('|'))
    const first = await post('/refunds', refund)
    const retry = await post('/refunds', refund)
    assert.equal(first.status, 200)
    assert.equal(retry.status, 200)
    assert.equal((await first.json()).transactionId, (await retry.json()).transactionId)
  } else {
    assert.deepEqual(await (await post('/events', fields)).json(), [])
  }
  console.log(local ? 'PASS workerd: QR, scoped session, duplicate ACK, refund retry'
    : 'PASS public Rust Worker: health, QR checkout, session scope, timeout and concurrent confirmation')
} finally {
  receiver.closeAllConnections()
  if (local) receiver.close()
}
