import { expect, test } from '@playwright/test'
import { PREVIEW_URL } from '../playwright.config'

// The Whisper test page (whisper-test.html), on the build. No model is downloaded here: the models host
// is unreachable, so loading fails, and the page says so.
test('the Whisper test page describes the device and explains a failed load', async ({ page }) => {
  await page.goto(`${PREVIEW_URL}whisper-test.html?models=http://127.0.0.1:9/`)
  await expect(page.locator('#device')).toContainText('WebAssembly')
  await expect(page.locator('#model option')).toHaveCount(3)
  await expect(page.getByRole('button', { name: '🎤 Dicter' })).toBeDisabled()
  await page.getByRole('button', { name: 'Charger' }).click()
  await expect(page.locator('#status')).toContainText('Échec du chargement')
  await expect(page.getByRole('button', { name: 'Charger' })).toBeEnabled()
})

test('the service worker isolates the test page and keeps it out of the app cache', async ({ page }) => {
  await page.goto(PREVIEW_URL)
  await page.evaluate(() => navigator.serviceWorker.ready)
  await page.waitForFunction(() => !!navigator.serviceWorker.controller)

  // The app page is isolated too (Whisper en renfort), once the service worker serves it.
  await page.reload()
  expect(await page.evaluate(() => crossOriginIsolated)).toBe(true)

  // Once controlled by the service worker, the test page can use several WebAssembly threads.
  await page.goto(`${PREVIEW_URL}whisper-test.html`)
  expect(await page.evaluate(() => crossOriginIsolated)).toBe(true)
  await expect(page.locator('#device')).toContainText('plusieurs cœurs')

  const cached = await page.evaluate(async () => {
    const cache = await caches.open('btm-app')
    const urls = (await cache.keys()).map((request) => request.url)
    const home = await (await cache.match('./', { ignoreVary: true }))?.text()
    return { urls, home: home ?? '' }
  })
  expect(cached.urls.filter((url) => /whisper|ort-wasm/.test(url))).toEqual([])
  // The offline page is still the app, not the last page visited.
  expect(cached.home).toContain('id="app"')
  const precache: string[] = await (await page.request.get(`${PREVIEW_URL}precache.json`)).json()
  expect(precache.filter((file) => /whisper|ort-wasm/.test(file))).toEqual([])
})
