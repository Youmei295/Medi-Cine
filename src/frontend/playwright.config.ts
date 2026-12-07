import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './tests',
  testMatch: 'payment.spec.ts',
  timeout: 30000,
  workers: 2,
  reporter: 'list',
  use: { baseURL: 'http://127.0.0.1:5179', headless: true, channel: process.env.PLAYWRIGHT_CHANNEL, trace: 'retain-on-failure' },
  webServer: {
    command: 'npm run dev -- --host 127.0.0.1 --port 5179 --strictPort',
    url: 'http://127.0.0.1:5179',
    reuseExistingServer: !process.env.CI,
    env: { VITE_USE_MOCK_AUTH: 'false', VITE_API_BASE_URL: '/api/v1' },
  },
})
