import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { defineConfig, devices } from '@playwright/test'

const port = 4321
/** The production build, under the GitHub Pages path, for the PWA test (service worker, offline). */
export const PREVIEW_URL = 'http://localhost:4322/BrainToMiouze/'

/**
 * The fake microphone of the audio tests: Chromium plays this file from its start each time the page
 * opens the microphone. Written by e2e/fake-microphone.ts before the browsers start.
 */
export const FAKE_MICROPHONE = join(tmpdir(), 'braintomiouze-e2e', 'fake-microphone.wav')

export default defineConfig({
  testDir: 'e2e',
  fullyParallel: true,
  reporter: 'list',
  globalSetup: './e2e/fake-microphone.ts',
  use: {
    baseURL: `http://localhost:${port}`,
    trace: 'off',
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] }, testIgnore: /audio\.spec\.ts/ },
    {
      // After the other tests: recording and transcribing in real time suffers from a busy machine.
      name: 'audio',
      testMatch: /audio\.spec\.ts/,
      dependencies: ['chromium'],
      use: {
        ...devices['Desktop Chrome'],
        launchOptions: {
          args: [
            '--use-fake-ui-for-media-stream',
            '--use-fake-device-for-media-stream',
            `--use-file-for-fake-audio-capture=${FAKE_MICROPHONE}%noloop`,
          ],
        },
      },
    },
  ],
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
