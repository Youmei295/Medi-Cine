import { expect, type Page, type Request } from '@playwright/test'
import type { Role, User } from '../../src/types/api'

/** One stubbed API call, as the page sent it. */
export interface Call {
  method: string
  path: string
  body: unknown
  idempotencyKey: string | undefined
}

type Reply = { status?: number; json?: unknown } | undefined
type Handler = (call: Call, request: Request) => Reply | Promise<Reply>

const users: Record<Role, User> = {
  CUSTOMER: { id: 'usr_ui_customer', displayName: 'Khách thử nghiệm', email: 'customer@example.invalid', role: 'CUSTOMER', active: true },
  STAFF: { id: 'usr_ui_staff', displayName: 'Nhân viên thử nghiệm', email: 'staff@example.invalid', role: 'STAFF', active: true },
  ADMIN: { id: 'usr_ui_admin', displayName: 'Quản trị thử nghiệm', email: 'admin@example.invalid', role: 'ADMIN', active: true },
}

export const apiError = (status: number, code: string, message: string, context?: Record<string, unknown>) => ({
  status,
  json: { code, message, requestId: `req_ui_${code.toLowerCase()}`, details: [], ...(context && { context }) },
})

/**
 * Serves `/api/v1/**` from `handler`, with the calls every page makes (capabilities, session,
 * notification bell) answered for the given role. A call nobody answers fails the test, so a new
 * request the page starts sending is noticed instead of silently returning 404.
 */
export async function mockApi(page: Page, role: Role | null, handler: Handler) {
  const calls: Call[] = []
  const unexpected: string[] = []
  if (role) await page.addInitScript(() => sessionStorage.setItem('medi-cine.access-token', 'ui-test-session'))
  // The seat stream only speeds up updates; without it the page refreshes over REST.
  await page.routeWebSocket(/\/api\/v1\/realtime\//, (socket) => socket.close())
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    const call: Call = {
      method: request.method(),
      path: url.pathname.replace('/api/v1', '') + url.search,
      body: request.postDataJSON() ?? undefined,
      idempotencyKey: request.headers()['idempotency-key'],
    }
    calls.push(call)
    const path = url.pathname.replace('/api/v1', '')
    let reply = await handler(call, request)
    if (!reply && path === '/capabilities') {
      reply = { json: { aiEnabled: false, pushEnabled: false, holdTtlSeconds: 600, maxSeatsPerHold: 8,
        admissionPolicyConfigured: true, ageRatings: ['P', 'K', 'T13', 'T16', 'T18'] } }
    }
    if (!reply && path === '/auth/session' && request.method() === 'GET') {
      reply = role
        // Far ahead: a test may set the page clock to any day, and an expired session signs the page out.
        ? { json: { user: users[role], expiresAt: '2099-01-01T00:00:00Z' } }
        : apiError(401, 'UNAUTHENTICATED', 'Missing session')
    }
    if (!reply && path === '/me/notifications') reply = { json: { items: [], nextCursor: null, unreadCount: 0 } }
    if (!reply) {
      unexpected.push(`${call.method} ${call.path}`)
      reply = apiError(404, 'RESOURCE_NOT_FOUND', 'Not stubbed in this test')
    }
    await route.fulfill({ status: reply.status ?? 200, json: reply.json })
  })
  return {
    calls,
    /** Calls the page made to one endpoint, oldest first. */
    to: (method: string, path: string | RegExp) =>
      calls.filter((call) => call.method === method && (typeof path === 'string' ? call.path === path : path.test(call.path))),
    expectNoUnexpectedCalls: () => expect(unexpected, 'API calls without a stub').toEqual([]),
  }
}

/** Fails the test on uncaught errors or console errors other than the HTTP errors a scenario provokes. */
export function watchConsole(page: Page, allowedStatuses: number[] = []) {
  const problems: string[] = []
  page.on('pageerror', (error) => problems.push(`pageerror: ${error.message}`))
  page.on('console', (message) => {
    if (message.type() !== 'error') return
    const status = /status of (\d{3})/.exec(message.text())?.[1]
    if (status && allowedStatuses.includes(Number(status))) return
    problems.push(message.text())
  })
  return () => expect(problems, 'browser console errors').toEqual([])
}
