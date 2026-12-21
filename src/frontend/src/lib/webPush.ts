// Browser Web Push orchestration for UC20.
//
// Security & contract notes (docs/api/STATE_AND_EVENTS.md, ADR-01):
// - Never store auth tokens or encryption keys (p256dh/auth) in Web Storage.
//   Only non-sensitive device metadata (deviceId and per-user subscriptionId/endpoint)
//   is persisted in localStorage so unsubscribe can call DELETE /me/push-subscriptions/{id}.
// - When browser notification permission is `denied`, never call POST /me/push-subscriptions.
import type { Id, PushSubscriptionInput, Timestamp } from '../types/api'

export const PUSH_SERVICE_WORKER_URL = '/sw.js'

const DEVICE_ID_STORAGE_KEY = 'medi-cine.push.device-id'
const SUBSCRIPTION_STORAGE_PREFIX = 'medi-cine.push.subscription.'

const DEVICE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{2,63}$/
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/

export interface StoredPushRecord {
  subscriptionId: Id
  deviceId: Id
  endpoint: string
  createdAt: Timestamp
}

export type PushDeviceStatus = 'unsupported' | 'denied' | 'subscribed' | 'idle'

export interface PushDeviceSnapshot {
  status: PushDeviceStatus
  storedRecord: StoredPushRecord | null
  hasBrowserSubscription: boolean
}

export type PushClientErrorReason =
  | 'UNSUPPORTED'
  | 'PERMISSION_DENIED'
  | 'PERMISSION_DISMISSED'
  | 'VAPID_UNAVAILABLE'
  | 'SUBSCRIPTION_INVALID'
  | 'SERVICE_WORKER_FAILED'

export class PushClientError extends Error {
  readonly reason: PushClientErrorReason

  constructor(reason: PushClientErrorReason, message: string) {
    super(message)
    this.name = 'PushClientError'
    this.reason = reason
  }
}

export function isValidDeviceId(value: string): boolean {
  return DEVICE_ID_PATTERN.test(value)
}

/** Normalizes standard base64 or base64url strings into unpadded base64url required by backend validation. */
export function toBase64UrlNoPad(value: string): string {
  return value.trim().replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}

/** Encodes raw key bytes into unpadded base64url. */
export function arrayBufferToBase64Url(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer)
  let binary = ''
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i])
  }
  return toBase64UrlNoPad(btoa(binary))
}

/** Decodes an uncompressed P-256 VAPID public key (65 bytes, prefix 0x04) for PushManager.subscribe. */
export function parseVapidPublicKey(rawKey: string): Uint8Array<ArrayBuffer> {
  const normalized = toBase64UrlNoPad(rawKey)
  if (!normalized || !BASE64URL_PATTERN.test(normalized)) {
    throw new PushClientError('VAPID_UNAVAILABLE', 'Missing or malformed VAPID public key')
  }
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4)
  const standardBase64 = padded.replace(/-/g, '+').replace(/_/g, '/')
  let decoded: string
  try {
    decoded = atob(standardBase64)
  } catch {
    throw new PushClientError('VAPID_UNAVAILABLE', 'VAPID public key could not be base64 decoded')
  }
  const buffer = new ArrayBuffer(decoded.length)
  const bytes = new Uint8Array(buffer)
  for (let i = 0; i < decoded.length; i += 1) {
    bytes[i] = decoded.charCodeAt(i)
  }
  if (bytes.length !== 65 || bytes[0] !== 0x04) {
    throw new PushClientError('VAPID_UNAVAILABLE', 'VAPID public key must be a 65-byte uncompressed P-256 key')
  }
  return bytes
}

/** Extracts and validates backend-compatible PushInput fields from a browser PushSubscription. */
export function extractSubscriptionKeys(
  subscription: Pick<PushSubscription, 'endpoint' | 'toJSON' | 'getKey'>,
): { endpoint: string; p256dh: string; auth: string } | null {
  const endpoint = typeof subscription.endpoint === 'string' ? subscription.endpoint.trim() : ''
  if (!endpoint.startsWith('https://') || endpoint.length > 2048) return null

  const jsonKeys = typeof subscription.toJSON === 'function' ? subscription.toJSON().keys : undefined
  let p256dh = typeof jsonKeys?.p256dh === 'string' ? toBase64UrlNoPad(jsonKeys.p256dh) : ''
  let auth = typeof jsonKeys?.auth === 'string' ? toBase64UrlNoPad(jsonKeys.auth) : ''

  if ((!p256dh || !auth) && typeof subscription.getKey === 'function') {
    const rawP256dh = subscription.getKey('p256dh')
    const rawAuth = subscription.getKey('auth')
    if (!p256dh && rawP256dh) p256dh = arrayBufferToBase64Url(rawP256dh)
    if (!auth && rawAuth) auth = arrayBufferToBase64Url(rawAuth)
  }

  if (p256dh.length < 40 || p256dh.length > 256 || !BASE64URL_PATTERN.test(p256dh)) return null
  if (auth.length < 16 || auth.length > 128 || !BASE64URL_PATTERN.test(auth)) return null

  return { endpoint, p256dh, auth }
}

/** Returns the browser-safe public VAPID key configured for this frontend build, or empty string. */
export function getConfiguredVapidPublicKey(): string {
  const raw = import.meta.env?.VITE_PUSH_VAPID_PUBLIC_KEY as string | undefined
  return typeof raw === 'string' ? raw.trim() : ''
}

export function isWebPushSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    Boolean(window.isSecureContext) &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window
  )
}

export function getOrCreateDeviceId(): Id {
  try {
    const existing = window.localStorage.getItem(DEVICE_ID_STORAGE_KEY)
    if (existing && isValidDeviceId(existing)) return existing
  } catch {
    // Storage can be blocked in strict privacy modes.
  }

  const randomPart =
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID().replace(/-/g, '')
      : `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`
  const created = `dev_${randomPart}`.slice(0, 64)

  try {
    window.localStorage.setItem(DEVICE_ID_STORAGE_KEY, created)
  } catch {
    // Non-fatal: the returned ID still works for this session.
  }
  return created
}

function recordStorageKey(userId: Id): string {
  return `${SUBSCRIPTION_STORAGE_PREFIX}${userId}`
}

export function readStoredPushRecord(userId: Id): StoredPushRecord | null {
  try {
    const raw = window.localStorage.getItem(recordStorageKey(userId))
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<StoredPushRecord>
    if (
      typeof parsed.subscriptionId === 'string' &&
      parsed.subscriptionId.length > 0 &&
      typeof parsed.deviceId === 'string' &&
      isValidDeviceId(parsed.deviceId) &&
      typeof parsed.endpoint === 'string' &&
      parsed.endpoint.startsWith('https://') &&
      typeof parsed.createdAt === 'string'
    ) {
      return {
        subscriptionId: parsed.subscriptionId,
        deviceId: parsed.deviceId,
        endpoint: parsed.endpoint,
        createdAt: parsed.createdAt,
      }
    }
  } catch {
    // Ignore malformed or inaccessible storage entries.
  }
  return null
}

export function writeStoredPushRecord(userId: Id, record: StoredPushRecord): void {
  try {
    window.localStorage.setItem(recordStorageKey(userId), JSON.stringify(record))
  } catch {
    // Non-fatal if storage quota/privacy blocks persistence.
  }
}

export function clearStoredPushRecord(userId: Id): void {
  try {
    window.localStorage.removeItem(recordStorageKey(userId))
  } catch {
    // Ignore storage errors on cleanup.
  }
}

async function findExistingPushRegistration(): Promise<ServiceWorkerRegistration | null> {
  if (!isWebPushSupported()) return null
  try {
    const existing = await navigator.serviceWorker.getRegistration('/')
    if (existing) return existing
    if (typeof navigator.serviceWorker.getRegistrations === 'function') {
      const all = await navigator.serviceWorker.getRegistrations()
      return all.find((reg) => {
        const script = reg.active?.scriptURL ?? reg.waiting?.scriptURL ?? reg.installing?.scriptURL ?? ''
        return script.endsWith(PUSH_SERVICE_WORKER_URL)
      }) ?? null
    }
  } catch {
    // Treat inaccessible registrations as not yet registered.
  }
  return null
}

export async function getActiveBrowserPushSubscription(): Promise<PushSubscription | null> {
  const registration = await findExistingPushRegistration()
  if (!registration?.pushManager) return null
  try {
    return await registration.pushManager.getSubscription()
  } catch {
    return null
  }
}

export async function inspectPushDeviceState(userId: Id): Promise<PushDeviceSnapshot> {
  const storedRecord = readStoredPushRecord(userId)
  if (!isWebPushSupported()) {
    return { status: 'unsupported', storedRecord, hasBrowserSubscription: false }
  }

  const permission = Notification.permission
  const browserSub = await getActiveBrowserPushSubscription()
  const hasBrowserSubscription = browserSub !== null

  if (permission === 'denied') {
    return { status: 'denied', storedRecord, hasBrowserSubscription }
  }

  if (permission === 'granted' && browserSub && storedRecord && storedRecord.endpoint === browserSub.endpoint) {
    return { status: 'subscribed', storedRecord, hasBrowserSubscription: true }
  }

  return { status: 'idle', storedRecord, hasBrowserSubscription }
}

/**
 * Requests browser permission, registers `/sw.js`, obtains a `PushSubscription`,
 * and builds the validated `PushSubscriptionInput` for `POST /api/v1/me/push-subscriptions`.
 */
export async function prepareBrowserPushSubscription(
  vapidPublicKey = getConfiguredVapidPublicKey(),
): Promise<{
  subscription: PushSubscription
  input: PushSubscriptionInput
  createdFreshBrowserSub: boolean
}> {
  if (!isWebPushSupported()) {
    throw new PushClientError('UNSUPPORTED', 'Web Push is not supported in this browser context')
  }

  if (Notification.permission === 'denied') {
    throw new PushClientError('PERMISSION_DENIED', 'Notification permission is denied')
  }

  const applicationServerKey = parseVapidPublicKey(vapidPublicKey)

  const permission =
    Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission()

  if (permission === 'denied') {
    throw new PushClientError('PERMISSION_DENIED', 'User denied notification permission')
  }
  if (permission !== 'granted') {
    throw new PushClientError('PERMISSION_DISMISSED', 'User dismissed notification permission prompt')
  }

  let registration: ServiceWorkerRegistration
  try {
    await navigator.serviceWorker.register(PUSH_SERVICE_WORKER_URL, { scope: '/' })
    registration = await navigator.serviceWorker.ready
  } catch {
    throw new PushClientError('SERVICE_WORKER_FAILED', 'Service Worker registration failed')
  }

  let subscription = await registration.pushManager.getSubscription()
  let createdFreshBrowserSub = false
  if (!subscription) {
    try {
      subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey,
      })
      createdFreshBrowserSub = true
    } catch {
      throw new PushClientError('SUBSCRIPTION_INVALID', 'Browser push subscription failed')
    }
  }

  const keys = extractSubscriptionKeys(subscription)
  if (!keys) {
    if (createdFreshBrowserSub) {
      await subscription.unsubscribe().catch(() => undefined)
    }
    throw new PushClientError('SUBSCRIPTION_INVALID', 'Browser push subscription keys are incomplete')
  }

  return {
    subscription,
    input: {
      deviceId: getOrCreateDeviceId(),
      endpoint: keys.endpoint,
      p256dh: keys.p256dh,
      auth: keys.auth,
    },
    createdFreshBrowserSub,
  }
}

export async function unsubscribeBrowserPush(): Promise<void> {
  const existing = await getActiveBrowserPushSubscription()
  if (existing) {
    await existing.unsubscribe().catch(() => undefined)
  }
}
