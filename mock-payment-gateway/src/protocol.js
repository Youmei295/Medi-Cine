// Webhooks and checkout use sorted form-encoded scalar values, excluding signature.
// JSON amount is an integer VND; convert it to decimal only for canonical signing.
export function canonical(fields) {
  const encode = value => new URLSearchParams([["v", String(value)]]).toString().slice(2)
    .replaceAll("*", "%2A").replaceAll("%7E", "~");
  return Object.keys(fields).filter(k => k !== "signature").sort()
    .map(k => `${encode(k)}=${encode(fields[k])}`).join("&");
}
export async function sign(secret, data) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const result = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(data));
  return [...new Uint8Array(result)].map(b => b.toString(16).padStart(2, "0")).join("");
}
export async function verify(secret, data, signature) {
  if (typeof signature !== "string" || !/^[a-f\d]{64}$/i.test(signature)) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  return crypto.subtle.verify("HMAC", key,
    Uint8Array.from(signature.match(/../g), hex => parseInt(hex, 16)), new TextEncoder().encode(data));
}
export const queryFields = ["requestId", "version", "command", "accountId", "providerRef",
  "transactionDate", "createdAt", "ipAddress", "orderInfo"];
export const refundFields = ["requestId", "version", "command", "accountId", "transactionType",
  "providerRef", "amount", "transactionId", "transactionDate", "createdBy", "createdAt", "ipAddress", "orderInfo"];
export const responseFields = ["responseId", "command", "responseCode", "message", "accountId",
  "providerRef", "amount", "bankCode", "paidAt", "transactionId", "transactionType", "statusCode", "orderInfo"];
export const ordered = (fields, names) => names.map(k => fields[k] ?? "").join("|");
export async function signedResponse(secret, payment, command, refund = null) {
  const body = { responseId: crypto.randomUUID(), command, responseCode: "00", message: "Mock result",
    accountId: payment.accountId, providerRef: payment.providerRef, amount: Number(payment.amount),
    bankCode: "MOCK", paidAt: payment.paidAt ?? "", transactionId: payment.transactionId,
    transactionType: "01", statusCode: payment.statusCode, orderInfo: payment.orderInfo ?? "" };
  if (refund) Object.assign(body, refund, { transactionType: "02" });
  const fields = command === "query-status" ? [...responseFields, "promotionCode", "promotionAmount"] : responseFields;
  body.signature = await sign(secret, ordered(body, fields));
  return body;
}
export async function webhook(secret, payment, statusCode, options = {}) {
  const body = { accountId: payment.accountId, providerRef: payment.providerRef,
    amount: Number(payment.amount), transactionId: payment.transactionId,
    responseCode: statusCode === "00" ? "00" : "24", statusCode,
    paidAt: payment.paidAt ?? "",
    eventId: options.eventId ?? crypto.randomUUID(),
    sentAt: options.sentAt ?? new Date().toISOString() };
  if (options.keyId) body.keyId = options.keyId;
  body.signature = await sign(secret, canonical(body));
  return body;
}
export function scenarioEvents(scenario, delaySeconds = 0) {
  if (!Number.isInteger(delaySeconds) || delaySeconds < 0 || delaySeconds > 86400) throw new Error("Invalid delay");
  switch (scenario) {
    case "success": return [{ delay: 0, status: "00" }];
    case "fail": return [{ delay: 0, status: "02" }];
    case "duplicate": return [{ delay: 0, status: "00" }, { delay: 0, status: "00" }];
    case "late": case "delay": return [{ delay: delaySeconds, status: "00" }];
    case "timeout": return [];
    case "conflict": return [{ delay: 0, status: "00" }, { delay: 1, status: "02", evidenceOnly: true }];
    default: throw new Error("Unknown scenario");
  }
}
