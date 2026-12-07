import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import worker, { GatewayPayment } from "../src/worker.js";
import { canonical, sign, verify, webhook, scenarioEvents, ordered, refundFields,
  queryFields, responseFields } from "../src/protocol.js";

const secret = "test-only-gateway-secret";
class Storage {
  data = new Map();
  async get(k) { return structuredClone(this.data.get(k)); }
  async put(k, v) {
    if (typeof k === "object") for (const [key, value] of Object.entries(k)) this.data.set(key, structuredClone(value));
    else this.data.set(k, structuredClone(v));
  }
  async setAlarm(time) { this.alarm = time; }
}
function fixture() {
  const storage = new Storage();
  const env = { MOCK_GATEWAY_WEBHOOK_SECRET: secret, BACKEND_WEBHOOK_URL: "https://backend.test/webhook" };
  let queue = Promise.resolve();
  const ctx = { storage, blockConcurrencyWhile: fn => {
    const result = queue.then(fn); queue = result.catch(() => {}); return result;
  } };
  const object = new GatewayPayment(ctx, env);
  env.PAYMENTS = { idFromName: x => x, get: () => object };
  const payment = { accountId: "medi-cine", providerRef: "booking-test-1", amount: "190000",
    createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 600000).toISOString(),
    command: "pay", orderInfo: "Medi-Cine booking" };
  async function send(path, fields, names = null) {
    fields = { ...fields };
    fields.signature = await sign(secret, names ? ordered(fields, names) : canonical(fields));
    return worker.fetch(new Request(`https://gateway.test${path}`, {
      method: "POST", body: JSON.stringify(fields), headers: { "content-type": "application/json" },
    }), env);
  }
  const controls = { accountId: payment.accountId, providerRef: payment.providerRef, action: "scenario" };
  return { storage, env, object, ctx, payment, send, controls };
}
test("HMAC-SHA256 canonical wire vector agrees with independent Node crypto", async () => {
  const body = { accountId: "medi-cine", providerRef: "abc", amount: 190000, responseCode: "00", statusCode: "00", transactionId: "42" };
  assert.equal(canonical(body), "accountId=medi-cine&amount=190000&providerRef=abc&responseCode=00&statusCode=00&transactionId=42");
  const signature = await sign(secret, canonical(body));
  assert.equal(signature, createHmac("sha256", secret).update(canonical(body)).digest("hex"));
  assert(await verify(secret, canonical(body), signature));
  assert(!await verify(secret, canonical({ ...body, amount: 190001 }), signature));
  assert(!await verify("wrong", canonical(body), signature));
  assert(!await verify(secret, canonical(body), "00"));
});
test("initiation is idempotent and rejects changed amount, unsigned calls, unknown references", async () => {
  const f = fixture();
  assert.equal((await f.send("/payments", f.payment)).status, 200);
  const first = await f.storage.get("payment");
  assert.equal((await f.send("/payments", f.payment)).status, 200);
  assert.deepEqual(await f.storage.get("payment"), first);
  assert.equal((await f.send("/payments", { ...f.payment, amount: "1" })).status, 409);
  assert.equal((await worker.fetch(new Request("https://gateway.test/payments", { method: "POST", body: JSON.stringify(f.payment) }), f.env)).status, 401);
  assert.equal((await f.send("/events", { ...f.controls, providerRef: "unknown" })).status, 404);
});
test("checkout shows QR immediately without card controls or the shared secret", async () => {
  const f = fixture(); await f.send("/payments", f.payment);
  const fields = { ...f.payment, signature: await sign(secret, canonical(f.payment)) };
  const r = await worker.fetch(new Request(`https://gateway.test/checkout?${new URLSearchParams(fields)}`), f.env);
  assert.equal(r.status, 200);
  const html = await r.text();
  assert(html.includes('<div id="qr-panel">'));
  assert(html.includes('id="mobile-link"'));
  for (const name of ["method-card", "card-form", "card-number", "card-name", "card-expiry", "fill-demo"])
    assert(!html.includes(name));
  assert(!html.includes(secret));
});
test("duplicate callbacks reuse the exact payload and ACK 02 completes delivery", async t => {
  const f = fixture(); await f.send("/payments", f.payment);
  const calls = [];
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    calls.push(JSON.parse(init.body)); return Response.json({ RspCode: calls.length === 1 ? "00" : "02" });
  });
  await f.send("/webhook/payment?scenario=duplicate", f.controls);
  await f.object.alarm();
  assert.equal(calls.length, 2); assert.deepEqual(calls[0], calls[1]);
  assert.equal(calls[0].amount, 190000);
  assert(await verify(secret, canonical(calls[0]), calls[0].signature));
  assert((await f.storage.get("events")).every(e => e.delivered));
});
test("late callback survives object restart and waits past booking expiry", async t => {
  const f = fixture(); await f.send("/payments", f.payment);
  let count = 0;
  t.mock.method(globalThis, "fetch", async () => { count++; return Response.json({ RspCode: "00" }); });
  await f.send("/webhook/payment?scenario=late&delaySeconds=605", f.controls);
  const events = await f.storage.get("events");
  assert(events[0].due > Date.parse(f.payment.expiresAt));
  const restarted = new GatewayPayment(f.ctx, f.env);
  await restarted.alarm(); assert.equal(count, 0);
  events[0].due = Date.now() - 1; await f.storage.put("events", events);
  await restarted.alarm(); assert.equal(count, 1);
});
test("timeout sends no callback; pending status query is signed", async t => {
  const f = fixture(); await f.send("/payments", f.payment);
  t.mock.method(globalThis, "fetch", () => { throw new Error("must not call backend"); });
  const r = await f.send("/webhook/payment?scenario=timeout", f.controls);
  assert.equal((await r.json()).queued, 0); await f.object.alarm();
  const fields = { requestId: "query-1", version: "2.1.0", command: "query-status", ...f.controls,
    transactionDate: "date", createdAt: "now", ipAddress: "127.0.0.1", orderInfo: "query" };
  fields.signature = await sign(secret, ordered(fields, queryFields));
  const result = await worker.fetch(new Request(`https://gateway.test/payments/${f.payment.providerRef}?${new URLSearchParams(fields)}`), f.env);
  const status = await result.json(); assert.equal(status.statusCode, "01");
  assert(await verify(secret, ordered(status, [...responseFields, "promotionCode", "promotionAmount"]), status.signature));
});
test("conflict delivers success then failure but status polling retains collected result", async t => {
  const f = fixture(); await f.send("/payments", f.payment); const calls = [];
  t.mock.method(globalThis, "fetch", async (_url, init) => { calls.push(JSON.parse(init.body)); return Response.json({ RspCode: "00" }); });
  await f.send("/webhook/payment?scenario=conflict", f.controls); await f.object.alarm();
  const events = await f.storage.get("events"); events[1].due = Date.now() - 1; await f.storage.put("events", events);
  await f.object.alarm();
  assert.deepEqual(calls.map(x => x.statusCode), ["00", "02"]);
  assert.equal((await f.storage.get("payment")).statusCode, "00");
});
test("offline callbacks persist for authenticated manual replay; ACK 99 retries", async t => {
  const f = fixture(); await f.send("/payments", f.payment);
  t.mock.method(globalThis, "fetch", async () => { throw new Error("offline"); });
  await f.send("/webhook/payment?scenario=success", f.controls); await f.object.alarm();
  let events = await (await f.send("/events", f.controls)).json();
  assert.equal(events[0].delivered, false); const payload = events[0].payload;
  await f.send("/replay", f.controls);
  t.mock.restoreAll(); t.mock.method(globalThis, "fetch", async () => Response.json({ RspCode: "99" }));
  events[0].due = 0; await f.storage.put("events", events); await f.object.alarm();
  assert.equal((await f.storage.get("events"))[0].delivered, false);
  t.mock.restoreAll(); t.mock.method(globalThis, "fetch", async () => Response.json({ RspCode: "00" }));
  events = await f.storage.get("events"); events[0].due = 0; await f.storage.put("events", events);
  await f.object.alarm(); events = await f.storage.get("events");
  assert(events[0].delivered); assert.deepEqual(events[0].payload, payload);
});
test("refund submits once, reuses its reference on retry, and enforces amount/identity", async t => {
  const f = fixture(); await f.send("/payments", f.payment);
  t.mock.method(globalThis, "fetch", async () => Response.json({ RspCode: "00" }));
  await f.send("/webhook/payment?scenario=success", f.controls); await f.object.alarm();
  const payment = await f.storage.get("payment");
  const request = { requestId: "refund-id-1", version: "2.1.0", command: "refund",
    accountId: payment.accountId, transactionType: "02", providerRef: payment.providerRef,
    amount: payment.amount, transactionId: payment.transactionId, transactionDate: "date",
    createdBy: "admin", createdAt: "now", ipAddress: "127.0.0.1", orderInfo: "Medi-Cine refund refund-id-1" };
  const first = await (await f.send("/refunds", request, refundFields)).json();
  const second = await (await f.send("/refunds", request, refundFields)).json();
  assert.equal(first.transactionId, second.transactionId); assert.notEqual(first.transactionId, payment.transactionId);
  assert.equal(first.amount, 190000); assert.equal(first.statusCode, "00");
  assert(await verify(secret, ordered(first, responseFields), first.signature));
  assert.equal((await f.send("/refunds", { ...request, amount: "190001" }, refundFields)).status, 409);
  assert.equal((await f.send("/refunds", { ...request, requestId: "other" }, refundFields)).status, 409);
});
test("invalid delays and unknown scenarios are rejected", () => {
  assert.throws(() => scenarioEvents("delay", -1)); assert.throws(() => scenarioEvents("late", 86401));
  assert.throws(() => scenarioEvents("other"));
});

function sessionFields(f) {
  return { accountId: f.payment.accountId, providerRef: f.payment.providerRef,
    action: "checkout-session", expiresAt: f.payment.expiresAt };
}
async function sessionGet(f, path, fields = sessionFields(f)) {
  const signed = { ...fields, signature: await sign(secret, canonical(fields)) };
  return worker.fetch(new Request(`https://gateway.test${path}?${new URLSearchParams(signed)}`), f.env);
}

test("mobile session renders stored amount, and scanning/status reads never schedule a payment", async () => {
  const f = fixture(); await f.send("/payments", f.payment);
  const mobile = await sessionGet(f, "/checkout/mobile");
  assert.equal(mobile.status, 200);
  const html = await mobile.text();
  assert(html.includes("Thanh toán mô phỏng"));
  assert(html.includes("190.000"));
  assert(!html.includes(secret));
  const state = await (await sessionGet(f, "/checkout/status")).json();
  assert.equal(state.statusCode, "01"); assert.equal(state.submitted, false);
  assert.equal(await f.storage.get("events"), undefined);
});

test("browser confirmation is idempotent across devices/restarts and separates queued, collected and ACK", async t => {
  const f = fixture(); await f.send("/payments", f.payment);
  const session = sessionFields(f);
  await Promise.all([f.send("/checkout/confirm", session), f.send("/checkout/confirm?scenario=fail", session)]);
  assert.equal((await f.storage.get("events")).length, 1);
  let state = await (await sessionGet(f, "/checkout/status")).json();
  assert.equal(state.submitted, true); assert.equal(state.statusCode, "01"); assert.equal(state.acknowledged, false);
  const restarted = new GatewayPayment(f.ctx, f.env);
  f.env.PAYMENTS.get = () => restarted;
  t.mock.method(globalThis, "fetch", async () => { throw new Error("offline"); });
  await restarted.alarm();
  state = await (await sessionGet(f, "/checkout/status")).json();
  assert.equal(state.statusCode, "00"); assert.equal(state.acknowledged, false);
  await f.send("/checkout/confirm", session);
  assert.equal((await f.storage.get("events")).length, 1);
  t.mock.restoreAll(); t.mock.method(globalThis, "fetch", async () => Response.json({ RspCode: "00" }));
  const events = await f.storage.get("events"); events[0].due = 0; await f.storage.put("events", events);
  await restarted.alarm();
  assert.equal((await (await sessionGet(f, "/checkout/status")).json()).acknowledged, true);
});

test("session token rejects tampering, other references, wrong purpose and administrative actions", async () => {
  const f = fixture(); await f.send("/payments", f.payment);
  const fields = sessionFields(f);
  const signature = await sign(secret, canonical(fields));
  const response = await worker.fetch(new Request(`https://gateway.test/checkout/mobile?${new URLSearchParams({ ...fields, providerRef: "other", signature })}`), f.env);
  assert.equal(response.status, 401);
  assert.equal((await sessionGet(f, "/checkout/mobile", { ...fields, expiresAt: "2099-01-01" })).status, 401);
  assert.equal((await f.send("/checkout/confirm", f.controls)).status, 401);
  for (const path of ["/events", "/replay", "/webhook/payment?scenario=success", "/refunds", "/payments"])
    assert.equal((await f.send(path, fields, path === "/refunds" ? refundFields : null)).status, 403);
  assert.equal(await f.storage.get("events"), undefined);
});

test("expired checkout cannot be confirmed; timeout and delayed submissions cannot be repeated", async () => {
  const f = fixture(); await f.send("/payments", f.payment);
  const payment = await f.storage.get("payment");
  payment.expiresAt = new Date(Date.now() - 1000).toISOString();
  await f.storage.put("payment", payment);
  assert.equal((await f.send("/checkout/confirm", { ...sessionFields(f), expiresAt: payment.expiresAt })).status, 410);
  assert.equal(await f.storage.get("events"), undefined);
  for (const scenario of ["timeout", "delay"]) {
    const next = fixture(); await next.send("/payments", next.payment);
    assert.equal((await next.send(`/checkout/confirm?scenario=${scenario}&delaySeconds=60`, sessionFields(next))).status, 200);
    await next.send("/checkout/confirm", sessionFields(next));
    assert.equal((await next.storage.get("events")).length, scenario === "timeout" ? 0 : 1);
    assert.equal((await (await sessionGet(next, "/checkout/status")).json()).submitted, true);
  }
});

test("local QR can use a configured LAN origin while backend checkout remains loopback", async () => {
  const f = fixture(); await f.send("/payments", f.payment);
  f.env.CHECKOUT_PUBLIC_ORIGIN = "http://192.168.1.10:8787";
  const fields = { ...f.payment, signature: await sign(secret, canonical(f.payment)) };
  const response = await worker.fetch(new Request(`http://localhost:8787/checkout?${new URLSearchParams(fields)}`), f.env);
  assert.equal(response.status, 200);
  assert((await response.text()).includes('href="http://192.168.1.10:8787/checkout/mobile?'));
  for (const bad of ["javascript:alert(1)", "https://user:pass@gateway.test", "https://gateway.test/path", "https://gateway.test/?token=secret"]) {
    f.env.CHECKOUT_PUBLIC_ORIGIN = bad;
    assert.equal((await sessionGet(f, "/checkout/mobile")).status, 503);
  }
});

test("webhook diagnostics distinguish non-JSON HTTP errors, rejected ACKs and timeouts, then clear on recovery", async t => {
  const f = fixture(); await f.send("/payments", f.payment);
  await f.send("/webhook/payment?scenario=success", f.controls);
  const cases = [
    [() => new Response("error code: 1010", { status: 403 }), "NON_JSON_RESPONSE", 403],
    [() => Response.json({ RspCode: "97" }), "BACKEND_REJECTED", 200],
    [() => Response.json({ unexpected: true }), "INVALID_ACK", 200],
    [() => { throw new DOMException("Timed out", "TimeoutError"); }, "TIMEOUT", undefined],
    [() => { throw new TypeError("Network connection lost"); }, "FETCH_ERROR", undefined],
  ];
  for (const [reply, reason, http] of cases) {
    t.mock.method(globalThis, "fetch", async () => reply());
    const events = await f.storage.get("events"); events[0].due = 0; await f.storage.put("events", events);
    await f.object.alarm();
    const event = (await f.storage.get("events"))[0];
    assert.equal(event.delivered, false); assert.equal(event.lastError, reason); assert.equal(event.lastHttpStatus, http);
    assert(event.lastAttemptAt); assert(event.attempts >= 1);
    t.mock.restoreAll();
  }
  t.mock.method(globalThis, "fetch", async () => Response.json({ RspCode: "00" }));
  const events = await f.storage.get("events"); events[0].due = 0; await f.storage.put("events", events);
  await f.object.alarm();
  const recovered = (await f.storage.get("events"))[0];
  assert.equal(recovered.delivered, true); assert.equal(recovered.lastAck, "00");
  assert.equal(recovered.lastHttpStatus, 200); assert.equal(recovered.attempts, 6);
  assert.equal(recovered.lastError, undefined); assert.equal(recovered.lastResponsePreview, undefined);
});


test("phone preset late is anchored to stored expiry, and invalid scenarios create no submission", async () => {
  const f = fixture(); await f.send("/payments", f.payment);
  const session = sessionFields(f);
  const mobile = await sessionGet(f, "/checkout/mobile");
  const html = await mobile.text();
  for (const scenario of ["success", "fail", "timeout", "delay", "late", "duplicate", "conflict"])
    assert(html.includes(`value="${scenario}"`));
  assert(!html.includes("card-form"));
  for (const query of ["scenario=unknown", "scenario=delay&delaySeconds=-1", "scenario=delay&delaySeconds=1.5", "scenario=delay&delaySeconds=86401"]) {
    assert.equal((await f.send(`/checkout/confirm?${query}`, session)).status, 400);
    assert.equal(await f.storage.get("checkoutSubmission"), undefined);
    assert.equal(await f.storage.get("events"), undefined);
  }
  assert.equal((await f.send("/checkout/confirm?scenario=late&delaySeconds=0", session)).status, 200);
  const events = await f.storage.get("events");
  const expiry = Date.parse(f.payment.expiresAt);
  assert.equal(events.length, 1);
  assert(events[0].due >= expiry + 5000);
  assert(events[0].due < expiry + 6100);
  await f.send("/checkout/confirm?scenario=success", session);
  assert.deepEqual(await f.storage.get("events"), events);
});
