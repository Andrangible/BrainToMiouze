import { expect, test } from '@playwright/test'
import { openTestScore } from './helpers'
import { PREVIEW_URL } from '../playwright.config'

test('the built app is installable and works offline once opened', async ({ page, context }) => {
  await page.goto(PREVIEW_URL)
  const manifest = await page.evaluate(async () => {
    const link = document.querySelector<HTMLLinkElement>('link[rel=manifest]')!
    return (await fetch(link.href)).json()
  })
  expect(manifest).toMatchObject({ name: 'BrainToMiouze', display: 'standalone', start_url: '.' })
  await page.evaluate(() => navigator.serviceWorker.ready)
  await page.waitForFunction(() => !!navigator.serviceWorker.controller)

  await context.setOffline(true)
  await page.reload()
  await openTestScore(page)
  // Verovio (WebAssembly) comes from the cache too.
  await expect(page.getByTestId('score').locator('g.note').first()).toBeVisible({ timeout: 30_000 })
  // So does the transcription model of the audio captures (Basic Pitch), with TensorFlow.js.
  const offline = await page.evaluate(async () => {
    const cache = await caches.open('btm-app')
    const urls = (await cache.keys()).map((request) => request.url)
    const model = urls.filter((url) => /model-.*\.json$|group1-shard1of1-.*\.bin$|transcribe-.*\.js$/.test(url))
    const sizes = await Promise.all(model.map(async (url) => (await (await fetch(url)).arrayBuffer()).byteLength))
    return { model, sizes }
  })
  expect(offline.model).toHaveLength(3)
  for (const size of offline.sizes) expect(size).toBeGreaterThan(1000)
})
