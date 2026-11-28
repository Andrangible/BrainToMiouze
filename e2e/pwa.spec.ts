import { expect, test } from '@playwright/test'

test('is installable and works offline once loaded', async ({ page, context }) => {
  await page.goto('/')
  // Installable: a manifest with icons, and a service worker.
  const href = await page.locator('link[rel="manifest"]').getAttribute('href')
  const manifest = await (await page.request.get(href!)).json()
  expect(manifest).toMatchObject({ name: 'BrainToMiouze', display: 'standalone', lang: 'fr' })
  expect(manifest.icons.map((icon: { sizes: string }) => icon.sizes)).toEqual(['192x192', '512x512', '512x512'])
  // The service worker is active once everything is precached, and then controls the page.
  await page.evaluate(() => navigator.serviceWorker.ready)
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true)

  await context.setOffline(true)
  await page.reload()
  await page.getByRole('button', { name: 'Partition de test' }).click()
  // Verovio comes from the cache...
  await expect(page.getByTestId('score').locator('g.note').first()).toBeVisible({ timeout: 30_000 })
  // ...and so do the synthesizer and the sound bank.
  const play = page.getByTestId('play')
  await play.click()
  await expect(play).toContainText('Arrêter', { timeout: 30_000 })
  await expect(page.locator('.notice')).not.toContainText('Écoute impossible')
  await play.click()
})
