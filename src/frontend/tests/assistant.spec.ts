import { expect, test, type Page } from '@playwright/test'
import { apiError, mockApi } from './support/api'

type Reply = { status?: number; json?: unknown }

async function open(page: Page, answer: () => Promise<Reply> | Reply) {
  await mockApi(page, null, (call) => {
    if (call.path === '/capabilities') {
      return { json: { aiEnabled: true, pushEnabled: false, holdTtlSeconds: 600, maxSeatsPerHold: 8, admissionPolicyConfigured: true, ageRatings: ['P'] } }
    }
    if (call.path === '/assistant/queries') return answer()
    if (call.path.startsWith('/movies?')) return { json: { items: [], nextCursor: null } }
    if (call.path.startsWith('/movies/')) return apiError(404, 'RESOURCE_NOT_FOUND', 'No such film')
    return undefined
  })
  await page.goto('/movies?season=off')
}
const ask = async (page: Page, text: string) => {
  await page.locator('#assistant-question').fill(text)
  await page.locator('#assistant-send').click()
}

test('Lumi opens the assistant and shows how the search is going', async ({ page }) => {
  let reply: Reply = {}
  let release = () => {}
  await open(page, () => new Promise((resolve) => { release = () => resolve(reply) }))
  const toggle = page.getByRole('button', { name: 'Mở trợ lý gợi ý phim' })
  await expect(toggle.locator('[data-lumi="wave"]')).toBeVisible()
  await toggle.click()
  const lumi = page.getByRole('dialog', { name: 'Trợ lý gợi ý phim' }).locator('[data-lumi]')
  await expect(lumi).toHaveAttribute('data-lumi', 'idle')

  const turn = async (text: string, next: Reply, mood: string) => {
    reply = next
    await ask(page, text)
    await expect(lumi).toHaveAttribute('data-lumi', 'think')
    release()
    await expect(lumi).toHaveAttribute('data-lumi', mood)
  }
  await turn('Phim hài', { json: { message: 'Có một phim hợp với bạn.', recommendations: [{ movieId: 'm', showtimeId: null, reason: 'Vui.' }] } }, 'happy')
  await turn('Phim câm', { json: { message: 'Chưa thấy phim nào.', recommendations: [] } }, 'calm')
  await turn('Phim gì', apiError(503, 'AI_UNAVAILABLE', 'Down'), 'oops')
  await page.keyboard.press('Escape')
  await expect(toggle).toBeFocused()
})

test('Lumi greets once and never covers the last button on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await open(page, () => ({}))
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight))
  const lumi = (await page.locator('#assistant-toggle').boundingBox())!
  for (const link of await page.locator('footer section a, footer nav a, footer summary').all()) {
    const box = await link.boundingBox()
    if (!box || box.y + box.height < 0) continue
    const apart = box.x + box.width <= lumi.x || box.y + box.height <= lumi.y || box.y >= lumi.y + lumi.height
    expect(apart, await link.innerText()).toBe(true)
  }
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.reload()
  await expect(page.locator('.lumi-hello')).toHaveCount(0)
})
