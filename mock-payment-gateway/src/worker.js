import { canonical, verify, sign, ordered, queryFields, refundFields, signedResponse,
  webhook, scenarioEvents } from "./protocol.js";
import { renderCheckout } from "./checkout.js";

const json = (body, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });
const numericId = () => String(1 + crypto.getRandomValues(new Uint32Array(1))[0]);

export default {
  async fetch(request, env) {
    if (!env.MOCK_GATEWAY_WEBHOOK_SECRET) return json({ error: "Gateway secret is not configured" }, 503);
    try {
      const url = new URL(request.url);
      let fields;
      if (request.method === "GET") {
        fields = Object.fromEntries(url.searchParams);
        if (url.searchParams.size !== Object.keys(fields).length) return json({ error: "Duplicate field" }, 400);
        if (url.pathname.startsWith("/payments/")) {
          if (decodeURIComponent(url.pathname.slice(10)) !== fields.providerRef || fields.command !== "query-status"
            || !await verify(env.MOCK_GATEWAY_WEBHOOK_SECRET, ordered(fields, queryFields), fields.signature))
            return json({ error: "Invalid status query signature" }, 401);
        } else if (["/checkout", "/checkout/mobile", "/checkout/status"].includes(url.pathname)) {
          if (!await verify(env.MOCK_GATEWAY_WEBHOOK_SECRET, canonical(fields), fields.signature))
            return json({ error: "Invalid checkout signature" }, 401);
          if (url.pathname !== "/checkout" && fields.action !== "checkout-session")
            return json({ error: "Invalid checkout session" }, 401);
        } else return json({ error: "Not found" }, 404);
      } else if (request.method === "POST") {
        if (Number(request.headers.get("content-length")) > 8192) return json({ error: "Payload too large" }, 413);
        const raw = await request.text();
        if (raw.length > 8192) return json({ error: "Payload too large" }, 413);
        fields = JSON.parse(raw);
        const names = url.pathname === "/refunds" ? refundFields : null;
        if (!await verify(env.MOCK_GATEWAY_WEBHOOK_SECRET,
          names ? ordered(fields, names) : canonical(fields), fields.signature)) return json({ error: "Invalid signature" }, 401);
        if (url.pathname === "/checkout/confirm" && fields.action !== "checkout-session")
          return json({ error: "Invalid checkout session" }, 401);
        if (!["/payments", "/refunds", "/webhook/payment", "/replay", "/events", "/checkout/confirm"].includes(url.pathname))
          return json({ error: "Not found" }, 404);
      } else return json({ error: "Method not allowed" }, 405);
      if (fields.action === "checkout-session" && !["/checkout/mobile", "/checkout/status", "/checkout/confirm"].includes(url.pathname))
        return json({ error: "Checkout session cannot access this action" }, 403);
      if (typeof fields.providerRef !== "string" || !/^[A-Za-z0-9_-]{1,255}$/.test(fields.providerRef))
        return json({ error: "Invalid reference" }, 400);
      const stub = env.PAYMENTS.get(env.PAYMENTS.idFromName(fields.providerRef));
      return await stub.fetch(new Request(`https://internal${url.pathname}`, {
        method: "POST", body: JSON.stringify({ fields, origin: url.origin, scenario: url.searchParams.get("scenario"),
          delaySeconds: url.searchParams.get("delaySeconds") }),
      }));
    } catch (error) { return json({ error: String(error.message) }, 400); }
  },
};

// One strongly consistent object per provider reference. Alarms retain delayed/offline callbacks.
export class GatewayPayment {
  constructor(ctx, env) { this.ctx = ctx; this.env = env; }
  async fetch(request) {
    const { fields, origin, scenario, delaySeconds } = await request.json();
    const path = new URL(request.url).pathname;
    const secret = this.env.MOCK_GATEWAY_WEBHOOK_SECRET;
    return this.ctx.blockConcurrencyWhile(async () => {
      let payment = await this.ctx.storage.get("payment");
      if (path === "/payments") {
        const amount = Number(fields.amount);
        if (!Number.isSafeInteger(amount) || amount <= 0 || amount > 9e12 || fields.accountId !== "medi-cine"
          || !Number.isFinite(Date.parse(fields.expiresAt)) || Date.parse(fields.expiresAt) <= Date.now())
          return json({ error: "Invalid payment" }, 400);
        if (payment && ["accountId", "amount", "createdAt", "expiresAt"].some(k => String(payment[k]) !== String(fields[k])))
          return json({ error: "Reference already registered with different payment" }, 409);
        if (!payment) {
          payment = { ...fields, transactionId: numericId(), statusCode: "01" };
          delete payment.signature;
          await this.ctx.storage.put("payment", payment);
        }
        return json({ providerRef: payment.providerRef });
      }
      if (!payment || payment.accountId !== fields.accountId || payment.providerRef !== fields.providerRef)
        return json({ error: "Unknown payment" }, 404);
      if (path.startsWith("/checkout/") && fields.expiresAt !== payment.expiresAt)
        return json({ error: "Invalid checkout session" }, 401);
      if (path === "/checkout/status") {
        const events = await this.ctx.storage.get("events") ?? [];
        const authoritative = events.find(e => e.payload && !e.evidenceOnly);
        return json({ statusCode: payment.statusCode, expiresAt: payment.expiresAt,
          serverTime: new Date().toISOString(), submitted: Boolean(await this.ctx.storage.get("checkoutSubmission")),
          acknowledged: Boolean(authoritative?.delivered) });
      }
      if (path === "/checkout/confirm") {
        // One browser submission across tabs/devices, durable before returning. Tools retain
        // the separate /webhook/payment route for deliberate duplicate/late evidence.
        if (await this.ctx.storage.get("checkoutSubmission") || payment.statusCode !== "01"
          || (await this.ctx.storage.get("events") ?? []).length)
          return json({ accepted: true, reused: true });
        if (Date.parse(payment.expiresAt) <= Date.now()) return json({ error: "CHECKOUT_EXPIRED" }, 410);
        // The late preset is anchored to the stored expiry, not a browser clock/input.
        const checkoutScenario = scenario ?? "success";
        const checkoutDelay = checkoutScenario === "late"
          ? Math.ceil((Date.parse(payment.expiresAt) - Date.now()) / 1000) + 5
          : delaySeconds ?? 0;
        return this.schedule({ ...fields, scenario: checkoutScenario, delaySeconds: checkoutDelay }, true);
      }
      if (path.startsWith("/payments/")) {
        const refund = await this.ctx.storage.get("refund");
        return json(await signedResponse(secret, payment, "query-status", refund));
      }
      if (path === "/refunds") {
        if (fields.command !== "refund" || fields.transactionType !== "02" || payment.statusCode !== "00"
          || fields.transactionId !== payment.transactionId || Number(fields.amount) !== Number(payment.amount))
          return json({ error: "Refund does not match collected payment" }, 409);
        let refund = await this.ctx.storage.get("refund");
        if (refund && refund.requestId !== fields.requestId) return json({ error: "Already refunded" }, 409);
        if (!refund) {
          refund = { requestId: fields.requestId, transactionId: numericId(), orderInfo: fields.orderInfo,
            amount: Number(fields.amount), statusCode: "00", paidAt: new Date().toISOString() };
          if (refund.transactionId === payment.transactionId) refund.transactionId += "1";
          // Durable before response: replaying an uncertain submission returns the same refund.
          await this.ctx.storage.put("refund", refund);
        }
        return json(await signedResponse(secret, payment, "refund", refund));
      }
      if (path === "/checkout" || path === "/checkout/mobile") {
        const session = { accountId: payment.accountId, providerRef: payment.providerRef,
          action: "checkout-session", expiresAt: payment.expiresAt };
        session.signature = await sign(secret, canonical(session));
        const publicUrl = new URL(this.env.CHECKOUT_PUBLIC_ORIGIN || origin);
        if (!["http:", "https:"].includes(publicUrl.protocol) || publicUrl.username || publicUrl.password
          || publicUrl.pathname !== "/" || publicUrl.search || publicUrl.hash)
          return json({ error: "Invalid CHECKOUT_PUBLIC_ORIGIN" }, 503);
        const returnOrigins = (this.env.CHECKOUT_RETURN_ORIGINS ?? "").split(",").map(value => value.trim()).filter(Boolean);
        const html = renderCheckout(payment, session, publicUrl.origin, path === "/checkout/mobile", returnOrigins);
        return new Response(html, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store",
          "referrer-policy": "no-referrer", "x-content-type-options": "nosniff" } });
      }
      if (path === "/events") return json(await this.ctx.storage.get("events") ?? []);
      if (path === "/replay") {
        const events = await this.ctx.storage.get("events") ?? [];
        for (const event of events) if (!event.delivered && event.payload) event.due = Date.now();
        await this.ctx.storage.put("events", events);
        await this.ctx.storage.setAlarm(Date.now() + 1); return json({ queued: true });
      }
      if (path === "/webhook/payment") {
        if (fields.action !== "scenario") return json({ error: "Invalid action" }, 400);
        return this.schedule({ ...fields, scenario: scenario ?? fields.scenario,
          delaySeconds: delaySeconds ?? fields.delaySeconds });
      }
      return json({ error: "Unknown action" }, 400);
    });
  }
  async schedule(fields, checkout = false) {
    const plan = scenarioEvents(fields.scenario, Number(fields.delaySeconds ?? 0));
    const events = await this.ctx.storage.get("events") ?? [];
    const batch = crypto.randomUUID();
    for (const event of plan) events.push({ ...event, batch, duplicate: fields.scenario === "duplicate",
      due: Date.now() + event.delay * 1000, delivered: false });
    // Persist submission and event batch together, so a lost response/restart cannot enqueue twice.
    await this.ctx.storage.put({ events, ...(checkout ? { checkoutSubmission: { at: new Date().toISOString() } } : {}) });
    if (plan.length) await this.ctx.storage.setAlarm(Math.min(...events.filter(e => !e.delivered).map(e => e.due)));
    return json({ queued: plan.length, scenario: fields.scenario });
  }
  async alarm() {
    return this.ctx.blockConcurrencyWhile(() => this.deliver());
  }
  async deliver() {
    const payment = await this.ctx.storage.get("payment");
    const events = await this.ctx.storage.get("events") ?? [];
    for (const event of events) {
      if (event.delivered || event.due > Date.now()) continue;
      if (!event.payload) {
        const result = { ...payment, paidAt: new Date().toISOString() };
        event.payload = event.duplicate && events.find(e => e.batch === event.batch && e.payload)?.payload
          || await webhook(
            this.env.MOCK_GATEWAY_WEBHOOK_SECRET,
            result,
            event.status,
            this.env.MOCK_GATEWAY_WEBHOOK_KEY_ID ? { keyId: this.env.MOCK_GATEWAY_WEBHOOK_KEY_ID } : {},
          );
        if (!event.evidenceOnly) Object.assign(payment, { statusCode: event.status, paidAt: result.paidAt });
        await this.ctx.storage.put({ payment, events });
      }
      if (this.env.BACKEND_WEBHOOK_URL) {
        event.lastAttemptAt = new Date().toISOString();
        event.attempts = (event.attempts ?? 0) + 1;
        delete event.lastHttpStatus;
        delete event.lastError;
        delete event.lastResponsePreview;
        try {
          // `manual` is supported by the pinned compatibility date/runtime. Return
          // redirects as failed HTTP responses without forwarding signed evidence.
          const response = await fetch(this.env.BACKEND_WEBHOOK_URL, { method: "POST", redirect: "manual",
            headers: { "content-type": "application/json" }, body: JSON.stringify(event.payload), signal: AbortSignal.timeout(10000) });
          event.lastHttpStatus = response.status;
          const text = await response.text();
          let ack;
          try { ack = JSON.parse(text); }
          catch {
            // Gateway-protected /events can inspect a bounded error response, never
            // the outgoing signed payload or the shared secret. Do not expose it in checkout.
            event.lastError = "NON_JSON_RESPONSE";
            event.lastResponsePreview = text.replace(/\s+/g, " ").slice(0, 240);
          }
          event.lastAck = typeof ack?.RspCode === "string" ? ack.RspCode : "unreachable";
          event.delivered = response.ok && ["00", "02"].includes(event.lastAck);
          if (!response.ok) event.lastError ??= "HTTP_ERROR";
          else if (!event.delivered) event.lastError ??= ack?.RspCode ? "BACKEND_REJECTED" : "INVALID_ACK";
        } catch (error) {
          event.lastAck = "unreachable";
          event.lastError = ["TimeoutError", "AbortError"].includes(error?.name) ? "TIMEOUT" : "FETCH_ERROR";
          // Runtime fetch errors explain DNS/redirect/network failures. The destination
          // is operator configured; never include signed request data in diagnostics.
          event.lastResponsePreview = String(error?.message ?? "Fetch failed").slice(0, 240);
        }
      }
      if (!event.delivered) event.due = Date.now() + 30000;
      await this.ctx.storage.put("events", events);
    }
    const pending = events.filter(e => !e.delivered);
    if (pending.length) await this.ctx.storage.setAlarm(Math.max(Date.now() + 1, Math.min(...pending.map(e => e.due))));
  }
}
