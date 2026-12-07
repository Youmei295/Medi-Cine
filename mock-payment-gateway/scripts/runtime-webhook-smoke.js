// Run after `wrangler deploy --dry-run --outdir .wrangler/diagnostic-dry-run`.
// Real workerd outbound fetch: the earlier runtime smoke used an offline callback queue.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { sign, canonical, verify } from "../src/protocol.js";

const secret = "runtime-webhook-test-only";
let redirect = false;
let forwarded = 0;
let callbacks = 0;
const errors = [];
const backend = createServer(async (req, res) => {
  if (req.url === "/must-not-follow") { forwarded++; res.writeHead(200); res.end("unexpected"); return; }
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  try {
    const payload = JSON.parse(Buffer.concat(chunks).toString());
    assert(await verify(secret, canonical(payload), payload.signature));
    assert.equal(payload.amount, 80000);
    callbacks++;
    if (redirect) { res.writeHead(302, { Location: "/must-not-follow" }); res.end("redirect refused"); }
    else { res.writeHead(200, { "Content-Type": "application/json" }); res.end('{"RspCode":"00"}'); }
  } catch (error) { errors.push(String(error)); res.writeHead(500); res.end("test failure"); }
});
await new Promise(resolve => backend.listen(0, "127.0.0.1", resolve));
let mf;
try {
  mf = new Miniflare(convertV4MiniflareOptions({ workers: [{
    name: "gateway-webhook-test",
    modules: true,
    scriptPath: fileURLToPath(new URL("../.wrangler/diagnostic-dry-run/worker.js", import.meta.url)),
    compatibilityDate: "2026-12-06",
    durableObjects: { PAYMENTS: { className: "GatewayPayment", useSQLite: true } },
    bindings: { MOCK_GATEWAY_WEBHOOK_SECRET: secret,
      BACKEND_WEBHOOK_URL: `http://127.0.0.1:${backend.address().port}/webhook` },
  }] }));
  await mf.ready;
  async function post(path, fields) {
    const body = { ...fields, signature: await sign(secret, canonical(fields)) };
    const response = await mf.dispatchFetch(`http://gateway.test${path}`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    assert.equal(response.status, 200); return response.json();
  }
  for (const testRedirect of [false, true]) {
    redirect = testRedirect;
    const payment = { accountId: "medi-cine", providerRef: `runtime-${crypto.randomUUID()}`, amount: "80000",
      command: "pay", createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 600000).toISOString() };
    const controls = { accountId: "medi-cine", providerRef: payment.providerRef, action: "scenario" };
    await post("/payments", payment);
    await post("/webhook/payment?scenario=success", controls);
    let event;
    for (let i = 0; i < 40; i++) {
      [event] = await post("/events", controls);
      if (event?.lastHttpStatus) break;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.equal(event.lastHttpStatus, testRedirect ? 302 : 200);
    assert.equal(event.delivered, !testRedirect);
    assert.equal(event.lastAck, testRedirect ? "unreachable" : "00");
    assert.equal(forwarded, 0, "Signed webhook must never follow redirects");
  }
  assert.deepEqual(errors, []); assert.equal(callbacks, 2);
  console.log("PASS real workerd webhook: supported redirect mode, backend receives verified HMAC/amount, HTTP 200 ACK completes delivery, HTTP 302 is not followed and remains queued.");
} finally {
  await mf?.dispose();
  backend.closeAllConnections();
  await new Promise(resolve => backend.close(resolve));
}
