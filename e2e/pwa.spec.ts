import { expect, test } from '@playwright/test'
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
  await page.getByRole('button', { name: 'Partition de test' }).click()
  // Verovio (WebAssembly) comes from the cache too.
  await expect(page.getByTestId('score').locator('g.note').first()).toBeVisible({ timeout: 30_000 })
})
