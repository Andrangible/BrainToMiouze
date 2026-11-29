import { readFileSync } from 'node:fs'
import { devices, expect, type Page, test } from '@playwright/test'
import { PREVIEW_URL } from '../playwright.config'
import { buildTestScore } from '../src/engine/fixtures/testScore'
import { serializeProject } from '../src/project/format'
import { newSession } from '../src/session/session'
import { OPEN_MIME_TYPES } from '../src/ui/files'

/** What Android does when a file is shared to the installed app: a multipart POST to the share target. */
async function share(page: Page, name: string, mimeType: string, buffer: Buffer): Promise<void> {
  await page.goto(PREVIEW_URL)
  await page.evaluate(() => navigator.serviceWorker.ready)
  await page.waitForFunction(() => !!navigator.serviceWorker.controller)
  const manifest = await page.evaluate(async () => {
    const link = document.querySelector<HTMLLinkElement>('link[rel=manifest]')!
    return (await fetch(link.href)).json()
  })
  const target = manifest.share_target
  expect(target).toMatchObject({ method: 'POST', enctype: 'multipart/form-data' })
  await page.evaluate(
    ({ action, field }) => {
      const form = document.createElement('form')
      form.method = 'post'
      form.enctype = 'multipart/form-data'
      form.action = action
      const input = document.createElement('input')
      input.type = 'file'
      input.name = field
      input.id = 'shared-input'
      form.append(input)
      document.body.append(form)
    },
    { action: new URL(target.action, PREVIEW_URL).href, field: target.params.files[0].name },
  )
  await page.locator('#shared-input').setInputFiles({ name, mimeType, buffer })
  await page.evaluate(() => (document.querySelector('#shared-input') as HTMLInputElement).form!.submit())
}

test('a MusicXML file shared from another app opens as a new project', async ({ page }) => {
  await share(page, 'test-score.musicxml', 'application/xml', readFileSync('examples/test-score.musicxml'))
  await expect(page.getByTestId('history-item')).toContainText('Import de « test-score.musicxml »')
  await expect(page.getByTestId('score').locator('g.measure').first()).toBeVisible({ timeout: 30_000 })
  // The address no longer asks for the shared file: a reload does not open it again.
  expect(new URL(page.url()).search).toBe('')
  await page.reload()
  await expect(page.getByTestId('history-item')).toHaveCount(1)
})

test('a project shared as binary (as cloud drives describe .btm files) opens with its history', async ({ page }) => {
  const text = serializeProject(newSession(buildTestScore()), 'shared-project')
  await share(page, 'Partition.btm', 'application/octet-stream', Buffer.from(text))
  await expect(page.getByRole('button', { name: /^Renommer la partition/ })).toHaveText('Partition de test — jalon 1')
})

const { defaultBrowserType: _chromium, ...pixel } = devices['Pixel 7']

test.describe('on a phone', () => {
  test.use(pixel)

  test('the file picker asks for document types, not for the camera', async ({ page }) => {
    await page.goto('/')
    await expect(page.getByTestId('open-file')).toHaveAttribute('accept', OPEN_MIME_TYPES.join(','))
  })
})
