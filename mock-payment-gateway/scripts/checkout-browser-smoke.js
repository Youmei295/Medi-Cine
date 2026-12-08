// Uses the existing frontend Playwright + jsQR dev environment. No external services.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
const { default: worker, GatewayPayment } = await import(
  process.env.MOCK_GATEWAY_BROWSER_BUNDLE === "1"
    ? "../.wrangler/diagnostic-dry-run/worker.js" : "../src/worker.js");
import { sign, canonical } from "../src/protocol.js";

const require = createRequire(new URL("../../src/frontend/package.json", import.meta.url));
const { chromium } = require("@playwright/test");
const assets = fileURLToPath(new URL("../../docs/test/assets/", import.meta.url));
await mkdir(assets, { recursive: true });
const secret = "checkout-browser-test-only";
const objects = new Map();
const timers = new Set();
const env = { MOCK_GATEWAY_WEBHOOK_SECRET: secret, PAYMENTS: {
  idFromName: name => name,
  get(name) {
    if (!objects.has(name)) {
      const records = new Map();
      let queue = Promise.resolve();
      const storage = {
        async get(key) { return structuredClone(records.get(key)); },
        async put(key, value) {
          for (const [k, v] of typeof key === "object" ? Object.entries(key) : [[key, value]]) records.set(k, structuredClone(v));
        },
        async setAlarm(at) {
          const timer = setTimeout(() => { timers.delete(timer); void object.alarm(); }, Math.max(1, at - Date.now()));
          timers.add(timer);
        },
      };
      const ctx = { storage, blockConcurrencyWhile(fn) {
        const result = queue.then(fn); queue = result.catch(() => {}); return result;
      } };
      const object = new GatewayPayment(ctx, env);
      objects.set(name, { object, storage });
    }
    return objects.get(name).object;
  },
} };
const server = createServer(async (req, res) => {
  try {
    if (req.url === "/__backend-ack") { res.writeHead(200, { "content-type": "application/json" }); res.end('{"RspCode":"00"}'); return; }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const response = await worker.fetch(new Request(base + req.url, { method: req.method,
      headers: req.headers, ...(req.method === "GET" ? {} : { body: Buffer.concat(chunks) }) }), env);
    res.writeHead(response.status, Object.fromEntries(response.headers)); res.end(await response.text());
  } catch (error) { res.writeHead(500); res.end(String(error)); }
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${server.address().port}`;
env.BACKEND_WEBHOOK_URL = base + "/__backend-ack";
let browser;
const errors = [];
const confirmations = [];
async function checkout(page, suffix, expiry = 600000) {
  const fields = { accountId: "medi-cine", providerRef: `checkout-${suffix}`, amount: "65000", command: "pay",
    createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + expiry).toISOString() };
  const signature = await sign(secret, canonical(fields));
  assert.equal((await fetch(base + "/payments", { method: "POST", body: JSON.stringify({ ...fields, signature }) })).status, 200);
  await page.goto(`${base}/checkout?${new URLSearchParams({ ...fields, signature })}`);
  await page.evaluate(() => document.fonts.ready);
  return fields;
}
async function noOverflow(page) {
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "No horizontal overflow");
}
async function visible(page, selector) { await page.locator(selector).waitFor({ state: "visible", timeout: 12000 }); }
async function result(page, text, timeout = 12000) { await page.getByRole("heading", { name: text, exact: true }).waitFor({ timeout }); }
try {
  browser = await chromium.launch({ headless: true, channel: process.env.PLAYWRIGHT_CHANNEL ?? "chrome" });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1100 } });
  context.on("page", page => {
    page.on("pageerror", error => errors.push(error.message));
    page.on("request", req => { if (req.url().includes("/checkout/confirm?")) confirmations.push(req.postDataJSON()); });
  });
  const desktop = await context.newPage();
  const fields = await checkout(desktop, "qr");
  await noOverflow(desktop);
  await desktop.screenshot({ path: assets + "/gateway-checkout-desktop.png", fullPage: true });
  assert.equal(await desktop.locator("#card-form, #method-card, #card-number").count(), 0);
  await visible(desktop, "#qr-panel");
  await desktop.screenshot({ path: assets + "/gateway-checkout-qr.png", fullPage: true });
  await desktop.addScriptTag({ path: require.resolve("jsqr") });
  const decoded = await desktop.evaluate(async () => {
    const svg = document.querySelector(".qr-frame svg");
    const image = new Image();
    const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(svg)], { type: "image/svg+xml" }));
    await new Promise((resolve, reject) => { image.onload = resolve; image.onerror = reject; image.src = url; });
    const canvas = document.createElement("canvas"); canvas.width = canvas.height = 800;
    const ctx = canvas.getContext("2d"); ctx.drawImage(image, 0, 0, 800, 800);
    URL.revokeObjectURL(url);
    return window.jsQR(ctx.getImageData(0, 0, 800, 800).data, 800, 800)?.data;
  });
  assert.equal(decoded, await desktop.locator("#mobile-link").getAttribute("href"), "Actual QR decodes to signed mobile session");
  const phone = await context.newPage();
  await phone.setViewportSize({ width: 390, height: 844 });
  await phone.goto(decoded);
  await noOverflow(phone);
  assert.equal((await objects.get(fields.providerRef).storage.get("events")), undefined, "Scanning does not pay");
  await phone.screenshot({ path: assets + "/gateway-checkout-phone.png", fullPage: true });
  await phone.locator("#phone-pay").click();
  await result(phone, "Đã gửi kết quả đến Medi-Cine");
  await result(desktop, "Đã gửi kết quả đến Medi-Cine");
  await phone.reload();
  await result(phone, "Đã gửi kết quả đến Medi-Cine");
  assert.equal((await objects.get(fields.providerRef).storage.get("events")).length, 1);
  await desktop.screenshot({ path: assets + "/gateway-checkout-result.png", fullPage: true });
  // A QR opened on the phone may not be script-closeable. It must explain what to
  // do, rather than navigating the phone to the computer's localhost frontend.
  await phone.evaluate(() => { window.close = () => {}; });
  await phone.getByRole("button", { name: "Hoàn tất và đóng trang", exact: true }).click();
  await visible(phone, "#return-notice");
  assert((await phone.locator("#return-notice").textContent()).includes("máy tính"));

  const fallback = await context.newPage();
  const target = base + "/bookings/booking-return";
  await fallback.route(target, route => route.fulfill({ contentType: "text/html; charset=utf-8", body: "<h1>Đơn đặt vé gốc</h1>" }));
  const fallbackUrl = new URL(desktop.url());
  fallbackUrl.hash = new URLSearchParams({ mediCineReturn: target }).toString();
  await fallback.goto(fallbackUrl.href);
  await result(fallback, "Đã gửi kết quả đến Medi-Cine");
  await fallback.getByRole("button", { name: "Quay lại Medi-Cine để xem vé", exact: true }).click();
  await fallback.waitForURL(target);
  await result(fallback, "Đơn đặt vé gốc");

  const untrusted = await context.newPage();
  const unsafeUrl = new URL(desktop.url());
  unsafeUrl.hash = new URLSearchParams({ mediCineReturn: "https://untrusted.example/bookings/stolen" }).toString();
  await untrusted.goto(unsafeUrl.href);
  await result(untrusted, "Đã gửi kết quả đến Medi-Cine");
  await untrusted.evaluate(() => { window.close = () => {}; });
  await untrusted.getByRole("button", { name: "Quay lại tab Medi-Cine", exact: true }).click();
  await visible(untrusted, "#return-notice");
  assert(new URL(untrusted.url()).origin === base, "Untrusted return origin must not be followed");

  const compact = await context.newPage();
  await compact.setViewportSize({ width: 375, height: 812 });
  await checkout(compact, "compact");
  await visible(compact, "#qr-panel");
  await noOverflow(compact);
  assert.equal(await compact.locator("input, form").count(), 0);
  await compact.screenshot({ path: assets + "/gateway-checkout-qr-mobile.png", fullPage: true });
  await compact.locator("#mobile-link").click();
  await compact.locator("#phone-pay").click();
  await result(compact, "Đã gửi kết quả đến Medi-Cine");
  for (const body of confirmations) assert.deepEqual(Object.keys(body).sort(), ["accountId", "action", "expiresAt", "providerRef", "signature"]);

  // Exercise every preset through the actual phone confirmation UI.
  for (const scenario of ["fail", "timeout", "delay", "duplicate", "conflict", "late"]) {
    await checkout(compact, scenario, scenario === "late" ? 4500 : 600000);
    assert.equal(await compact.locator("#scenario").count(), 0, "Desktop only shows QR");
    await compact.locator("#mobile-link").click();
    assert.equal(await compact.locator("#scenario").inputValue(), "success");
    await compact.locator(".simulation summary").click();
    await compact.locator("#scenario").selectOption(scenario);
    await noOverflow(compact);
    if (scenario === "delay") {
      await compact.locator("#delay").fill("0");
      const before = confirmations.length;
      await compact.locator("#phone-pay").click();
      await visible(compact, "#delay-error");
      assert.equal(confirmations.length, before, "Invalid delay never submits");
      await compact.locator("#delay").fill("1");
      await compact.screenshot({ path: assets + "/gateway-checkout-scenarios.png", fullPage: true });
    }
    if (scenario === "late") assert.equal(await compact.locator("#delay-field").isVisible(), false);
    await compact.locator("#phone-pay").click();
    await result(compact, scenario === "fail" ? "Thanh toán không thành công"
      : ["timeout", "late"].includes(scenario) ? "Đang xử lý giao dịch" : "Đã gửi kết quả đến Medi-Cine");
    if (scenario === "late") {
      const event = (await objects.get("checkout-late").storage.get("events"))[0];
      const payment = await objects.get("checkout-late").storage.get("payment");
      assert(event.due >= Date.parse(payment.expiresAt) + 5000);
      await result(compact, "Đã gửi kết quả đến Medi-Cine", 20000);
    }
    if (["duplicate", "conflict"].includes(scenario)) {
      await new Promise(resolve => setTimeout(resolve, 1200));
      const events = await objects.get(`checkout-${scenario}`).storage.get("events");
      assert.equal(events.length, 2);
      assert(events.every(event => event.delivered));
      if (scenario === "duplicate") assert.deepEqual(events[0].payload, events[1].payload);
      else assert.deepEqual(events.map(event => event.payload.statusCode), ["00", "02"]);
      await compact.reload();
      await result(compact, "Đã gửi kết quả đến Medi-Cine");
      assert.equal((await objects.get(`checkout-${scenario}`).storage.get("events")).length, 2);
    }
  }
  assert.equal((await objects.get("checkout-timeout").storage.get("payment")).statusCode, "01");
  await checkout(compact, "expired", 1500);
  await result(compact, "Phiên thanh toán đã hết hạn");
  assert.equal((await objects.get("checkout-expired").storage.get("events")), undefined);
  assert.deepEqual(errors, []);
  console.log("PASS checkout browser: desktop/mobile, QR-only/ACK, deduplication, no card form, same-device QR continuation, all 7 scenario presets, delay validation, server-timed late success, expiry, trusted return fallback, untrusted return rejection and blocked phone close; screenshots saved.");
} finally {
  await browser?.close();
  for (const timer of timers) clearTimeout(timer);
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}
