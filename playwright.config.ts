import { defineConfig, devices } from '@playwright/test'

const port = 4321
/** Production build served by `vite preview`: the only place where the service worker runs. */
const previewPort = 4322

export default defineConfig({
  testDir: 'e2e',
  fullyParallel: true,
  reporter: 'list',
  use: {
    baseURL: `http://localhost:${port}`,
    trace: 'off',
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] }, testIgnore: 'pwa.spec.ts' },
    {
      name: 'pwa',
      use: { ...devices['Desktop Chrome'], baseURL: `http://localhost:${previewPort}` },
      testMatch: 'pwa.spec.ts',
    },
  ],
  webServer: [
    {
      command: `npm run dev -- --port ${port} --strictPort`,
      url: `http://localhost:${port}`,
      reuseExistingServer: !process.env.CI,
    },
    {
      command: `npm run build && npm run preview -- --port ${previewPort} --strictPort`,
      url: `http://localhost:${previewPort}`,
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
    },
  ],
})
