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

test('a page opened before an update still loads the modules of its version', async ({ page }) => {
  await page.goto(PREVIEW_URL)
  await page.evaluate(() => navigator.serviceWorker.ready)
  await page.waitForFunction(() => !!navigator.serviceWorker.controller)

  // Two chunks of older versions in the cache: the version just before, and one older than the 5 kept.
  const scope = PREVIEW_URL
  const recent = `${scope}assets/upload-recent.js`
  const ancient = `${scope}assets/upload-ancient.js`
  await page.evaluate(
    async ({ recent, ancient }) => {
      const cache = await caches.open('btm-app')
      const module = () =>
        new Response('export const version = "old"', { headers: { 'Content-Type': 'text/javascript' } })
      await cache.put(recent, module())
      await cache.put(ancient, module())
      const versions = [[ancient], ['a'], ['b'], ['c'], [recent]]
      await (await caches.open('btm-versions')).put('./versions.json', new Response(JSON.stringify(versions)))
    },
    { recent, ancient },
  )

  // A new deployment: another service worker (here the same one at another address), activated while the
  // page stays open.
  await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.register('sw.js?next')
    const worker = registration.installing ?? registration.waiting
    if (worker)
      await new Promise<void>((resolve) =>
        worker.addEventListener('statechange', () => worker.state === 'activated' && resolve()),
      )
  })

  const state = await page.evaluate(
    async ({ recent, ancient }) => {
      const cache = await caches.open('btm-app')
      const versions = await (await (await caches.open('btm-versions')).match('./versions.json'))!.json()
      const loaded = (await import(/* @vite-ignore */ recent)).version
      return { recent: !!(await cache.match(recent)), ancient: !!(await cache.match(ancient)), versions, loaded }
    },
    { recent, ancient },
  )
  expect(state.recent).toBe(true)
  expect(state.loaded).toBe('old')
  expect(state.ancient).toBe(false)
  expect(state.versions).toHaveLength(5)
  expect(state.versions.at(-1)).toContain(`${scope}index.html`)
})
