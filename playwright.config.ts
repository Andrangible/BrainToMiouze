import { defineConfig, devices } from '@playwright/test'

const port = 4321
/** The production build, under the GitHub Pages path, for the PWA test (service worker, offline). */
export const PREVIEW_URL = 'http://localhost:4322/BrainToMiouze/'

export default defineConfig({
  testDir: 'e2e',
  fullyParallel: true,
  reporter: 'list',
  use: {
    baseURL: `http://localhost:${port}`,
    trace: 'off',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: [
    {
      command: `npm run dev -- --port ${port} --strictPort`,
      url: `http://localhost:${port}`,
      reuseExistingServer: !process.env.CI,
    },
    {
      command:
        'BASE_PATH=/BrainToMiouze/ npm run build && BASE_PATH=/BrainToMiouze/ npx vite preview --port 4322 --strictPort',
      url: PREVIEW_URL,
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
    },
  ],
})
