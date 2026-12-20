import { expect, test } from '@playwright/test'

const xssMovieTitle = '<img src=x onerror="window.__xss=1"> Phim Test XSS'
const xssCustomerName = '<script>window.__xss=2</script> Nguyễn A'
const xssReviewText = '<svg onload="window.__xss=3">Đánh giá tuyệt vời!</svg>'
const movieId = 'mov_xss_test_01'

test('renders untrusted movie title, customer name, and review text as inert text without executing XSS', async ({ page }) => {
  await page.route('**/api/v1/**', async (route) => {
    const req = route.request()
    const path = new URL(req.url()).pathname
    const fulfill = (json: unknown, status = 200) => route.fulfill({ status, json })

    if (path === '/api/v1/auth/sessions/refresh') {
      return fulfill({ code: 'AUTH_REQUIRED', message: 'No session', details: [], requestId: 'req_xss_00' }, 401)
    }
    if (path === '/api/v1/capabilities') {
      return fulfill({
        aiEnabled: false,
        pushEnabled: false,
        holdTtlSeconds: 600,
        maxSeatsPerHold: 8,
        admissionPolicyConfigured: true,
        ageRatings: ['P', 'T13'],
      })
    }
    if (path === `/api/v1/movies/${movieId}`) {
      return fulfill({
        id: movieId,
        version: 1,
        title: xssMovieTitle,
        synopsis: xssReviewText,
        durationMinutes: 120,
        ageRating: 'T13',
        status: 'NOW_SHOWING',
        genres: ['Sci-Fi'],
        supportedFormats: ['2D'],
        titleReviewRequired: false,
        posterUrl: null,
        backdropUrl: null,
        trailerUrl: null,
        averageRating: 5,
        reviewCount: 1,
      })
    }
    if (path === '/api/v1/showtimes') {
      return fulfill({ items: [], nextCursor: null })
    }
    if (path === `/api/v1/movies/${movieId}/reviews`) {
      return fulfill({
        items: [
          {
            id: 'rev_xss_01',
            movieId,
            displayName: xssCustomerName,
            rating: 5,
            text: xssReviewText,
            createdAt: new Date().toISOString(),
          },
        ],
        nextCursor: null,
      })
    }
    return fulfill({ code: 'RESOURCE_NOT_FOUND', message: 'Not mocked', details: [], requestId: 'req_xss_404' }, 404)
  })

  await page.goto(`/movies/${movieId}`)
  await expect(page.getByRole('heading', { name: xssMovieTitle })).toBeVisible()
  await expect(page.getByText(xssCustomerName)).toBeVisible()
  await expect(page.getByText(xssReviewText).first()).toBeVisible()

  const xssValue = await page.evaluate(() => (window as unknown as { __xss?: number }).__xss)
  expect(xssValue).toBeUndefined()
})

test('stores no access or refresh tokens in Web Storage and restores session via HttpOnly refresh cookie header', async ({ page }) => {
  const customer = {
    id: 'usr_mem_01',
    displayName: 'Memory Auth Customer',
    email: 'mem@example.invalid',
    role: 'CUSTOMER',
    active: true,
  }
  const refreshHeaders: (string | undefined)[] = []
  let loggedIn = false

  await page.route('**/api/v1/**', async (route) => {
    const req = route.request()
    const path = new URL(req.url()).pathname
    const fulfill = (json: unknown, status = 200) => route.fulfill({ status, json })

    if (path === '/api/v1/capabilities') {
      return fulfill({
        aiEnabled: false,
        pushEnabled: false,
        holdTtlSeconds: 600,
        maxSeatsPerHold: 8,
        admissionPolicyConfigured: true,
        ageRatings: ['P', 'T13'],
      })
    }
    if (path === '/api/v1/movies') {
      return fulfill({ items: [], nextCursor: null })
    }
    if (path === '/api/v1/showtimes') {
      return fulfill({ items: [], nextCursor: null })
    }
    if (path === '/api/v1/auth/sessions' && req.method() === 'POST') {
      loggedIn = true
      return fulfill({
        accessToken: 'in_memory_only_token_01',
        tokenType: 'Bearer',
        expiresAt: new Date(Date.now() + 900_000).toISOString(),
        user: customer,
      })
    }
    if (path === '/api/v1/auth/sessions/refresh' && req.method() === 'POST') {
      refreshHeaders.push(await req.headerValue('x-requested-with') ?? undefined)
      if (!loggedIn) {
        return fulfill({ code: 'AUTH_REQUIRED', message: 'Missing cookie', details: [], requestId: 'req_ref_401' }, 401)
      }
      return fulfill({
        accessToken: 'in_memory_only_token_02',
        tokenType: 'Bearer',
        expiresAt: new Date(Date.now() + 900_000).toISOString(),
        user: customer,
      })
    }
    if (path === '/api/v1/me/profile') {
      return fulfill(customer)
    }
    return fulfill({ code: 'RESOURCE_NOT_FOUND', message: 'Not mocked', details: [], requestId: 'req_404' }, 404)
  })

  await page.goto('/login')
  await page.locator('input[type="email"]').fill('mem@example.invalid')
  await page.locator('input[type="password"]').fill('ValidPassword123!')
  await page.locator('#login-submit').click()
  await expect(page).not.toHaveURL(/\/login/)

  const inspectStorage = () =>
    page.evaluate(() => ({
      sessionEntries: Object.entries(window.sessionStorage),
      localEntries: Object.entries(window.localStorage),
    }))

  const assertNoTokens = (storage: { sessionEntries: [string, string][]; localEntries: [string, string][] }) => {
    for (const [key, value] of [...storage.sessionEntries, ...storage.localEntries]) {
      expect(key).not.toMatch(/token|refresh|access|credential/i)
      expect(value).not.toContain('in_memory_only_token')
    }
  }

  assertNoTokens(await inspectStorage())

  await page.reload()
  await page.waitForLoadState('networkidle')
  assertNoTokens(await inspectStorage())
  expect(refreshHeaders.every((h) => h === 'fetch')).toBe(true)
  expect(refreshHeaders.length).toBeGreaterThanOrEqual(2)
})
