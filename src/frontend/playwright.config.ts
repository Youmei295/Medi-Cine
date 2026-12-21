import { createECDH } from 'node:crypto'
import { defineConfig } from '@playwright/test'

const port = process.env.PLAYWRIGHT_PORT ?? '5179'
const baseURL = `http://127.0.0.1:${port}`
// The browser stub only needs a public key for this test run.
const testVapidPublicKey =
  process.env.VITE_PUSH_VAPID_PUBLIC_KEY ?? createECDH('prime256v1').generateKeys().toString('base64url')

export default defineConfig({
  testDir: './tests',
  testMatch: '*.spec.ts',
  timeout: 30000,
  workers: 2,
  reporter: 'list',
  use: { baseURL, headless: true, channel: process.env.PLAYWRIGHT_CHANNEL, trace: 'retain-on-failure' },
  webServer: {
    command: `npm run dev -- --host 127.0.0.1 --port ${port} --strictPort`,
    url: baseURL,
    reuseExistingServer: !process.env.CI,
    env: { VITE_API_BASE_URL: '/api/v1', VITE_PUSH_VAPID_PUBLIC_KEY: testVapidPublicKey },
  },
})
