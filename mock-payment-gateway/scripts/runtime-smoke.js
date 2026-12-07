// Run explicitly against `wrangler dev`: node scripts/runtime-smoke.js
import assert from "node:assert/strict";
import { canonical, sign, verify, ordered, queryFields, refundFields, responseFields } from "../src/protocol.js";
const base = process.env.MOCK_GATEWAY_BASE_URL ?? "http://127.0.0.1:8787/";
const secret = process.env.MOCK_GATEWAY_WEBHOOK_SECRET;
assert(secret, "MOCK_GATEWAY_WEBHOOK_SECRET is required");
const reference = `smoke-${crypto.randomUUID()}`;
const payment = { accountId: "medi-cine", providerRef: reference, amount: "190000", command: "pay",
  createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 600000).toISOString() };
async function post(path, body, names) {
  const signature = await sign(secret, names ? ordered(body, names) : canonical(body));
  const r = await fetch(new URL(path, base), { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...body, signature }), signal: AbortSignal.timeout(10000) });
  const result = await r.json(); assert.equal(r.status, 200, JSON.stringify(result)); return result;
}
async function status() {
  const body = { accountId: "medi-cine", providerRef: reference, command: "query-status", version: "2.1.0",
    requestId: crypto.randomUUID(), transactionDate: payment.createdAt, createdAt: new Date().toISOString(),
    ipAddress: "127.0.0.1", orderInfo: "smoke query" };
  body.signature = await sign(secret, ordered(body, queryFields));
  const r = await fetch(new URL(`payments/${reference}?${new URLSearchParams(body)}`, base), { signal: AbortSignal.timeout(10000) });
  assert.equal(r.status, 200); const result = await r.json();
  assert(await verify(secret, ordered(result, [...responseFields, "promotionCode", "promotionAmount"]), result.signature));
  return result;
}
await post("payments", payment); await post("payments", payment);
assert.equal((await status()).statusCode, "01");
const url = new URL(`checkout?${new URLSearchParams({ ...payment, signature: await sign(secret, canonical(payment)) })}`, base);
const checkout = await fetch(url); assert.equal(checkout.status, 200); assert((await checkout.text()).includes("Medi-Cine Pay"));
const controls = { accountId: "medi-cine", providerRef: reference, action: "scenario" };
await post("webhook/payment?scenario=duplicate", controls);
let events;
for (let attempt = 0; attempt < 30; attempt++) {
  events = await post("events", controls);
  if (events.length === 2 && events.every(e => e.payload)) break;
  await new Promise(resolve => setTimeout(resolve, 200));
}
assert.equal(events.length, 2); assert(events.every(e => e.payload));
assert.deepEqual(events[0].payload, events[1].payload);
assert(await verify(secret, canonical(events[0].payload), events[0].payload.signature));
assert.equal(events[0].payload.amount, 190000);
const collected = await status(); assert.equal(collected.statusCode, "00");
const refund = { requestId: crypto.randomUUID().replaceAll("-", ""), version: "2.1.0", command: "refund",
  accountId: "medi-cine", transactionType: "02", providerRef: reference, amount: "190000",
  transactionId: collected.transactionId, transactionDate: payment.createdAt, createdBy: "smoke-admin",
  createdAt: new Date().toISOString(), ipAddress: "127.0.0.1", orderInfo: "smoke approved refund" };
const first = await post("refunds", refund, refundFields);
const second = await post("refunds", refund, refundFields);
assert.equal(first.transactionId, second.transactionId);
assert.notEqual(first.transactionId, collected.transactionId);
assert(await verify(secret, ordered(first, responseFields), first.signature));
const refunded = await status(); assert.equal(refunded.transactionType, "02");
assert.equal(refunded.transactionId, first.transactionId);
const phonePayment = { ...payment, providerRef: `phone-${crypto.randomUUID()}` };
await post("payments", phonePayment);
const session = { accountId: "medi-cine", providerRef: phonePayment.providerRef,
  action: "checkout-session", expiresAt: phonePayment.expiresAt };
session.signature = await sign(secret, canonical(session));
const phone = await fetch(new URL(`checkout/mobile?${new URLSearchParams(session)}`, base));
assert.equal(phone.status, 200); assert((await phone.text()).includes("phone-pay"));
async function browserStatus() {
  const response = await fetch(new URL(`checkout/status?${new URLSearchParams(session)}`, base));
  assert.equal(response.status, 200); return response.json();
}
assert.equal((await browserStatus()).submitted, false);
const { signature: ignoredSignature, ...browserFields } = session;
await Promise.all([post("checkout/confirm", browserFields), post("checkout/confirm", browserFields)]);
let phoneStatus;
for (let attempt = 0; attempt < 30; attempt++) {
  phoneStatus = await browserStatus();
  if (phoneStatus.statusCode === "00") break;
  await new Promise(resolve => setTimeout(resolve, 200));
}
assert.equal(phoneStatus.statusCode, "00"); assert.equal(phoneStatus.submitted, true);
const phoneEvents = await post("events", { accountId: "medi-cine", providerRef: phonePayment.providerRef, action: "scenario" });
assert.equal(phoneEvents.length, 1);
if (process.env.MOCK_GATEWAY_BROWSER_CHECK === "1") {
  const { createRequire } = await import("node:module");
  const require = createRequire(new URL("../../src/frontend/package.json", import.meta.url));
  const { chromium } = require("@playwright/test");
  const browser = await chromium.launch({ headless: true, channel: process.env.PLAYWRIGHT_CHANNEL ?? "chrome" });
  try {
    const errors = [];
    const context = await browser.newContext();
    context.on("page", page => page.on("pageerror", error => errors.push(error.message)));
    const uiPayment = { ...payment, providerRef: `ui-${crypto.randomUUID()}` };
    await post("payments", uiPayment);
    const desktop = await context.newPage();
    await desktop.goto(new URL(`checkout?${new URLSearchParams({ ...uiPayment, signature: await sign(secret, canonical(uiPayment)) })}`, base).href);
    assert.equal(await desktop.locator("#card-form, #method-card").count(), 0);
    await desktop.locator("#qr-panel").waitFor({ state: "visible" });
    const phonePage = await context.newPage();
    await phonePage.setViewportSize({ width: 390, height: 844 });
    await phonePage.goto(await desktop.locator("#mobile-link").getAttribute("href"));
    await phonePage.locator("#phone-pay").click();
    for (const page of [phonePage, desktop])
      await page.getByRole("heading", { name: /Gateway đã ghi nhận thanh toán|Đã gửi kết quả đến Medi-Cine/ }).waitFor({ timeout: 12000 });
    assert.deepEqual(errors, []);
    console.log("PASS browser against bundled Wrangler runtime: QR-only checkout, QR navigation, phone confirm, desktop polling; no script errors");
  } finally { await browser.close(); }
}
console.log("PASS local Durable Object runtime: initiate/retry, checkout, pending query, duplicate/offline queue, HMAC, refund/retry/query, phone session, concurrent confirm deduplication and browser polling");
