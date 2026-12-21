import { createECDH } from 'node:crypto'
import { expect, test, type Page } from '@playwright/test'
import {
  PushClientError,
  extractSubscriptionKeys,
  isValidDeviceId,
  parseVapidPublicKey,
  toBase64UrlNoPad,
} from '../src/lib/webPush'
import { apiError, watchConsole } from './support/api'

const TEST_CUSTOMER = {
  id: 'usr_push_customer',
  displayName: 'Khách thông báo',
  email: 'push@example.invalid',
  role: 'CUSTOMER' as const,
  active: true,
}

const SAMPLE_NOTIFICATION = {
  id: 'ntf_push_01',
  type: 'E_TICKET',
  title: 'Vé điện tử đã sẵn sàng',
  summary: 'Vé ghế C4 cho suất 19:30 đã sẵn sàng.',
  details: 'Bạn có thể mở vé điện tử và trình mã QR khi vào rạp.',
  createdAt: '2026-12-21T10:00:00Z',
  readAt: null,
  relatedType: 'TICKET',
  relatedId: 'tkt_push_01',
  currentBookingStatus: 'SUCCESS',
  currentTicketStatus: 'UNUSED',
  currentShowtimeStatus: 'ACTIVE',
}

interface PushCall {
  method: string
  path: string
  body: Record<string, unknown> | undefined
  idempotencyKey: string | undefined
}

interface PushStubOptions {
  initialPermission?: NotificationPermission
  requestPermissionResult?: NotificationPermission
  preExistingSubscription?: { endpoint: string; p256dh: string; auth: string } | null
  createdSubscription?: { endpoint: string; p256dh: string; auth: string }
}

interface PushStubState {
  permission: NotificationPermission
  requestPermissionCalls: number
  registerCalls: string[]
  subscribeCalls: { userVisibleOnly: boolean; keyByteLength: number; keyPrefix: number }[]
  unsubscribeCalls: number
  activeEndpoint: string | null
}

async function installPushBrowserStub(page: Page, options: PushStubOptions = {}) {
  const created = options.createdSubscription ?? {
    endpoint: 'https://fcm.googleapis.com/fcm/send/stub-endpoint-01',
    p256dh: createECDH('prime256v1').generateKeys().toString('base64'),
    // Synthetic bytes exercise both base64 substitutions (+ and /) and padding removal.
    auth: Buffer.alloc(16, 0xfb).toString('base64'),
  }

  await page.addInitScript(
    ({ initialPermission, requestPermissionResult, preExisting, createdSub }) => {
      type StubSub = {
        endpoint: string
        toJSON: () => { endpoint: string; keys: { p256dh: string; auth: string } }
        getKey: () => null
        unsubscribe: () => Promise<boolean>
      }

      const storageKey = '__medi_cine_push_stub__'
      const persisted = sessionStorage.getItem(storageKey)
      const state: {
        permission: NotificationPermission
        requestPermissionCalls: number
        registerCalls: string[]
        subscribeCalls: { userVisibleOnly: boolean; keyByteLength: number; keyPrefix: number }[]
        unsubscribeCalls: number
        currentSub: { endpoint: string; p256dh: string; auth: string } | null
      } = persisted
        ? JSON.parse(persisted)
        : {
            permission: initialPermission,
            requestPermissionCalls: 0,
            registerCalls: [],
            subscribeCalls: [],
            unsubscribeCalls: 0,
            currentSub: preExisting,
          }

      const persist = () => {
        sessionStorage.setItem(storageKey, JSON.stringify(state))
      }

      const makeSubscription = (data: { endpoint: string; p256dh: string; auth: string }): StubSub => ({
        endpoint: data.endpoint,
        toJSON: () => ({ endpoint: data.endpoint, keys: { p256dh: data.p256dh, auth: data.auth } }),
        getKey: () => null,
        unsubscribe: async () => {
          state.unsubscribeCalls += 1
          state.currentSub = null
          persist()
          return true
        },
      })

      const registration = {
        active: { scriptURL: `${window.location.origin}/sw.js` },
        pushManager: {
          getSubscription: async () => (state.currentSub ? makeSubscription(state.currentSub) : null),
          subscribe: async (opts: { userVisibleOnly?: boolean; applicationServerKey?: ArrayBufferView | ArrayBuffer }) => {
            const raw = opts?.applicationServerKey
            const bytes = raw instanceof ArrayBuffer
              ? new Uint8Array(raw)
              : raw && 'buffer' in raw
                ? new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength)
                : new Uint8Array()
            state.subscribeCalls.push({
              userVisibleOnly: Boolean(opts?.userVisibleOnly),
              keyByteLength: bytes.length,
              keyPrefix: bytes[0] ?? 0,
            })
            state.currentSub = createdSub
            persist()
            return makeSubscription(createdSub)
          },
        },
      }

      Object.defineProperty(window, 'PushManager', { value: function PushManager() {}, configurable: true })

      const StubNotification = {
        get permission(): NotificationPermission {
          return state.permission
        },
        requestPermission: async (): Promise<NotificationPermission> => {
          state.requestPermissionCalls += 1
          state.permission = requestPermissionResult
          persist()
          return state.permission
        },
      }
      Object.defineProperty(window, 'Notification', { value: StubNotification, configurable: true })

      const stubServiceWorker = {
        register: async (url: string) => {
          state.registerCalls.push(url)
          persist()
          return registration
        },
        getRegistration: async () => (state.registerCalls.length > 0 || state.currentSub ? registration : undefined),
        getRegistrations: async () => (state.registerCalls.length > 0 || state.currentSub ? [registration] : []),
        ready: Promise.resolve(registration),
      }
      Object.defineProperty(navigator, 'serviceWorker', { value: stubServiceWorker, configurable: true })

      ;(window as unknown as Record<string, unknown>).__getPushStubState = () => ({
        permission: state.permission,
        requestPermissionCalls: state.requestPermissionCalls,
        registerCalls: state.registerCalls,
        subscribeCalls: state.subscribeCalls,
        unsubscribeCalls: state.unsubscribeCalls,
        activeEndpoint: state.currentSub?.endpoint ?? null,
      })
    },
    {
      initialPermission: options.initialPermission ?? ('default' as NotificationPermission),
      requestPermissionResult: options.requestPermissionResult ?? ('granted' as NotificationPermission),
      preExisting: options.preExistingSubscription ?? null,
      createdSub: created,
    },
  )
}

async function readPushStubState(page: Page): Promise<PushStubState> {
  return page.evaluate(() => (window as unknown as { __getPushStubState: () => PushStubState }).__getPushStubState())
}

async function setupCustomerNotificationsApi(
  page: Page,
  config: {
    getPushEnabled: () => boolean
    onPushRequest?: (call: PushCall) => { status?: number; json?: unknown } | undefined
  },
) {
  const pushCalls: PushCall[] = []

  await page.route('**/api/v1/**', async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    const path = url.pathname.replace('/api/v1', '')
    const fulfill = (json: unknown, status = 200) =>
      status === 204 ? route.fulfill({ status }) : route.fulfill({ status, json })

    if (path === '/capabilities') {
      return fulfill({
        aiEnabled: false,
        pushEnabled: config.getPushEnabled(),
        holdTtlSeconds: 600,
        maxSeatsPerHold: 8,
        admissionPolicyConfigured: true,
        ageRatings: ['P', 'K', 'T13', 'T16', 'T18'],
      })
    }
    if (path === '/auth/sessions/refresh' && req.method() === 'POST') {
      return fulfill({
        accessToken: 'in_memory_push_test_token',
        tokenType: 'Bearer',
        expiresAt: '2099-01-01T00:00:00Z',
        user: TEST_CUSTOMER,
      })
    }
    if (path === '/auth/session' && req.method() === 'GET') {
      return fulfill({ user: TEST_CUSTOMER, expiresAt: '2099-01-01T00:00:00Z' })
    }
    if (path === '/me/notifications') {
      return fulfill({ items: [SAMPLE_NOTIFICATION], nextCursor: null, unreadCount: 1 })
    }
    if (path.startsWith('/me/push-subscriptions')) {
      const call: PushCall = {
        method: req.method(),
        path,
        body: req.postDataJSON() ?? undefined,
        idempotencyKey: req.headers()['idempotency-key'],
      }
      pushCalls.push(call)
      const custom = config.onPushRequest?.(call)
      if (custom) return fulfill(custom.json, custom.status ?? 200)
      if (req.method() === 'POST') {
        return fulfill(
          {
            id: 'sub_ui_01',
            deviceId: String(call.body?.deviceId ?? 'dev_fallback'),
            active: true,
            createdAt: '2026-12-21T10:05:00Z',
          },
          201,
        )
      }
      if (req.method() === 'DELETE') {
        return fulfill(undefined, 204)
      }
    }

    return fulfill({ code: 'RESOURCE_NOT_FOUND', message: 'Not mocked', details: [], requestId: 'req_404' }, 404)
  })

  return { pushCalls }
}

test('pure Web Push key & validation helpers enforce backend contract rules', () => {
  const publicKey = createECDH('prime256v1').generateKeys()
  const bytes = parseVapidPublicKey(publicKey.toString('base64url'))
  expect(Buffer.from(bytes)).toEqual(publicKey)
  expect(bytes.length).toBe(65)
  expect(bytes[0]).toBe(0x04)

  expect(() => parseVapidPublicKey('')).toThrow(PushClientError)
  expect(() => parseVapidPublicKey('short_invalid_key')).toThrow(PushClientError)

  expect(toBase64UrlNoPad('ab+cd/ef==')).toBe('ab-cd_ef')
  expect(isValidDeviceId('dev_abc123')).toBe(true)
  expect(isValidDeviceId('-bad-leading-hyphen')).toBe(false)

  const extracted = extractSubscriptionKeys({
    endpoint: 'https://fcm.googleapis.com/fcm/send/abc',
    toJSON: () => ({
      endpoint: 'https://fcm.googleapis.com/fcm/send/abc',
      keys: {
        p256dh: 'A'.repeat(60) + '+/==',
        auth: 'B'.repeat(20) + '==',
      },
    }),
    getKey: () => null,
  })
  expect(extracted).not.toBeNull()
  expect(extracted?.p256dh).toMatch(/^[A-Za-z0-9_-]+$/)
  expect(extracted?.auth).toMatch(/^[A-Za-z0-9_-]+$/)

  const invalidHttp = extractSubscriptionKeys({
    endpoint: 'http://fcm.googleapis.com/fcm/send/abc',
    toJSON: () => ({ keys: { p256dh: 'A'.repeat(65), auth: 'B'.repeat(22) } }),
    getKey: () => null,
  })
  expect(invalidHttp).toBeNull()
})

test('hides push banner when pushEnabled is false and customer has no local subscription', async ({ page }) => {
  const checkConsole = watchConsole(page)
  await installPushBrowserStub(page)
  const { pushCalls } = await setupCustomerNotificationsApi(page, { getPushEnabled: () => false })

  await page.goto('/notifications?season=off&popup=off')
  await expect(page.getByRole('heading', { name: 'Thông báo' })).toBeVisible()
  await expect(page.getByText('Vé điện tử đã sẵn sàng')).toBeVisible()
  await expect(page.locator('#push-banner')).toHaveCount(0)
  expect(pushCalls).toHaveLength(0)
  checkConsole()
})

test('enables Web Push, persists across reload, and allows disabling even when pushEnabled flips false', async ({ page }) => {
  const checkConsole = watchConsole(page)
  let pushEnabled = true
  await installPushBrowserStub(page, { initialPermission: 'default', requestPermissionResult: 'granted' })
  const { pushCalls } = await setupCustomerNotificationsApi(page, { getPushEnabled: () => pushEnabled })

  await page.goto('/notifications?season=off&popup=off')
  await expect(page.locator('#push-banner')).toBeVisible()
  await expect(page.locator('#push-enable')).toBeVisible()

  await page.locator('#push-enable').click()
  await expect(page.locator('#push-status-badge')).toHaveText(/Đang bật/)
  await expect(page.locator('#push-disable')).toBeVisible()

  expect(pushCalls).toHaveLength(1)
  expect(pushCalls[0].method).toBe('POST')
  expect(pushCalls[0].path).toBe('/me/push-subscriptions')
  expect(pushCalls[0].idempotencyKey).toMatch(/^[A-Za-z0-9_-]{16,128}$/)
  expect(String(pushCalls[0].body?.deviceId)).toMatch(/^[A-Za-z0-9][A-Za-z0-9_-]{2,63}$/)
  expect(String(pushCalls[0].body?.endpoint)).toBe('https://fcm.googleapis.com/fcm/send/stub-endpoint-01')
  expect(String(pushCalls[0].body?.p256dh)).toMatch(/^[A-Za-z0-9_-]{40,256}$/)
  expect(pushCalls[0].body?.auth).toBe(Buffer.alloc(16, 0xfb).toString('base64url'))

  const stubAfterEnable = await readPushStubState(page)
  expect(stubAfterEnable.requestPermissionCalls).toBe(1)
  expect(stubAfterEnable.registerCalls).toEqual(['/sw.js'])
  expect(stubAfterEnable.subscribeCalls).toEqual([{ userVisibleOnly: true, keyByteLength: 65, keyPrefix: 0x04 }])

  // Verify no sensitive tokens or push encryption keys are persisted in Web Storage.
  const localEntries = await page.evaluate(() => Object.entries(window.localStorage))
  for (const [key, value] of localEntries) {
    expect(key).not.toMatch(/token|refresh|access|credential/i)
    expect(value).not.toContain('in_memory_push_test_token')
    expect(value).not.toContain('p256dh')
    expect(value).not.toContain('qR7sT8uV9')
  }

  // Even if server disables pushEnabled later, customer can still deactivate their subscription.
  pushEnabled = false
  await page.reload()
  await expect(page.locator('#push-banner')).toBeVisible()
  await expect(page.locator('#push-disable')).toBeVisible()

  await page.locator('#push-disable').click()
  await expect(page.locator('#push-banner')).toHaveCount(0)
  await expect(page.getByText('Vé điện tử đã sẵn sàng')).toBeVisible()

  expect(pushCalls).toHaveLength(2)
  expect(pushCalls[1].method).toBe('DELETE')
  expect(pushCalls[1].path).toBe('/me/push-subscriptions/sub_ui_01')
  expect(pushCalls[1].idempotencyKey).toMatch(/^[A-Za-z0-9_-]{16,128}$/)

  const stubAfterDisable = await readPushStubState(page)
  expect(stubAfterDisable.unsubscribeCalls).toBe(1)
  expect(stubAfterDisable.activeEndpoint).toBeNull()
  checkConsole()
})

test('permission denial shows guidance and never calls POST /me/push-subscriptions', async ({ page }) => {
  const checkConsole = watchConsole(page)
  await installPushBrowserStub(page, { initialPermission: 'default', requestPermissionResult: 'denied' })
  const { pushCalls } = await setupCustomerNotificationsApi(page, { getPushEnabled: () => true })

  await page.goto('/notifications?season=off&popup=off')
  await page.locator('#push-enable').click()

  await expect(page.getByText('Trình duyệt đang chặn thông báo từ MEDI-CINE')).toBeVisible()
  await expect(page.locator('#push-enable')).toHaveCount(0)
  expect(pushCalls).toHaveLength(0)
  checkConsole()
})

test('handles 409 PUSH_ENDPOINT_OWNED_BY_OTHER without unsubscribing the other account, and rolls back on 422 LIMIT_EXCEEDED', async ({ page }) => {
  const checkConsole = watchConsole(page, [409, 422])
  await installPushBrowserStub(page, {
    initialPermission: 'granted',
    preExistingSubscription: {
      endpoint: 'https://fcm.googleapis.com/fcm/send/owned-by-other',
      p256dh: 'A'.repeat(65),
      auth: 'B'.repeat(22),
    },
  })

  await setupCustomerNotificationsApi(page, {
    getPushEnabled: () => true,
    onPushRequest: () => apiError(409, 'PUSH_ENDPOINT_OWNED_BY_OTHER', 'Owned by another account'),
  })

  await page.goto('/notifications?season=off&popup=off')
  await page.locator('#push-enable').click()
  await expect(page.getByText('Thiết bị đã nhận thông báo cho tài khoản khác')).toBeVisible()
  await expect(page.locator('#push-status-badge')).toHaveCount(0)

  // Existing browser subscription belonged to another account; frontend must not destroy it.
  const stateAfter409 = await readPushStubState(page)
  expect(stateAfter409.unsubscribeCalls).toBe(0)
  expect(stateAfter409.activeEndpoint).toBe('https://fcm.googleapis.com/fcm/send/owned-by-other')

  // Now verify 422 LIMIT_EXCEEDED rolls back a freshly created browser subscription.
  await page.evaluate(() => sessionStorage.removeItem('__medi_cine_push_stub__'))
  await page.unrouteAll({ behavior: 'ignoreErrors' })
  await installPushBrowserStub(page, { initialPermission: 'granted', preExistingSubscription: null })
  await setupCustomerNotificationsApi(page, {
    getPushEnabled: () => true,
    onPushRequest: () => apiError(422, 'LIMIT_EXCEEDED', 'Max 10 subscriptions'),
  })

  await page.goto('/notifications?season=off&popup=off')
  await page.locator('#push-enable').click()
  await expect(page.getByText('Đã đạt giới hạn 10 thiết bị')).toBeVisible()

  const stateAfter422 = await readPushStubState(page)
  expect(stateAfter422.unsubscribeCalls).toBe(1)
  expect(stateAfter422.activeEndpoint).toBeNull()
  checkConsole()
})

test('preserves Idempotency-Key across retry after a transient 503 failure', async ({ page }) => {
  const checkConsole = watchConsole(page, [503])
  await installPushBrowserStub(page, { initialPermission: 'granted' })
  let attempt = 0
  const { pushCalls } = await setupCustomerNotificationsApi(page, {
    getPushEnabled: () => true,
    onPushRequest: (call) => {
      if (call.method !== 'POST') return undefined
      attempt += 1
      if (attempt === 1) return apiError(503, 'SERVICE_UNAVAILABLE', 'Temporary database outage')
      return {
        status: 201,
        json: { id: 'sub_retry_01', deviceId: String(call.body?.deviceId), active: true, createdAt: '2026-12-21T10:10:00Z' },
      }
    },
  })

  await page.goto('/notifications?season=off&popup=off')
  await page.locator('#push-enable').click()
  await expect(page.getByText('Dịch vụ tạm gián đoạn')).toBeVisible()

  await page.locator('#push-enable').click()
  await expect(page.locator('#push-status-badge')).toHaveText(/Đang bật/)

  expect(pushCalls).toHaveLength(2)
  expect(pushCalls[0].idempotencyKey).toBeTruthy()
  expect(pushCalls[1].idempotencyKey).toBe(pushCalls[0].idempotencyKey)
  checkConsole()
})

test('serves /manifest.webmanifest and /sw.js following UC20 safety rules', async ({ request }) => {
  const manifestRes = await request.get('/manifest.webmanifest')
  expect(manifestRes.status()).toBe(200)
  const manifest = (await manifestRes.json()) as Record<string, unknown>
  expect(manifest.short_name).toBe('MEDI-CINE')
  expect(manifest.start_url).toBe('/')
  expect(manifest.display).toBe('standalone')

  const swRes = await request.get('/sw.js')
  expect(swRes.status()).toBe(200)
  const swText = await swRes.text()
  expect(swText).toContain("addEventListener('push'")
  expect(swText).toContain("addEventListener('notificationclick'")
  expect(swText).toContain('showNotification')
  // Must never mark notifications read in SW or intercept /api/v1/* via fetch caching.
  expect(swText).not.toContain('/read')
  expect(swText).not.toContain("addEventListener('fetch'")
})
