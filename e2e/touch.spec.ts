import { devices, expect, test } from '@playwright/test'
import { openTestScore } from './helpers'
import { CORPUS } from '../src/corpus/commands'

test('dragging across measures of a staff selects them', async ({ page }) => {
  await page.goto('/')
  await openTestScore(page)
  const measures = page.getByTestId('score').locator('g.measure')
  await measures.first().waitFor({ timeout: 30_000 })
  // The flute's whole notes leave the right part of measures 1 and 2 empty.
  const first = (await measures.nth(0).locator('> g.staff').first().boundingBox())!
  const second = (await measures.nth(1).locator('> g.staff').first().boundingBox())!
  await page.mouse.move(first.x + first.width - 12, first.y + first.height / 2)
  await page.mouse.down()
  await page.mouse.move(second.x + second.width - 12, second.y + second.height / 2, { steps: 8 })
  await page.mouse.up()
  await expect(page.getByTestId('selection')).toContainText('Flûte, mesures 1–2')
})

// The iPhone's size, touch and user agent, in Chromium (the project's only browser).
const { defaultBrowserType: _webkit, ...iPhone } = devices['iPhone 13']

test.describe('on a phone', () => {
  test.use(iPhone)

  test('the history shows the last command and unfolds; the export is shared', async ({ page }) => {
    await page.addInitScript(() => {
      const w = window as unknown as { __shared: string[] }
      w.__shared = []
      Object.assign(navigator, {
        canShare: () => true,
        share: async ({ files }: { files: File[] }) => void w.__shared.push(files[0].name),
      })
    })
    await page.goto('/?provider=scripted')
    for (const entry of CORPUS.slice(0, 2)) {
      await page.getByRole('textbox', { name: 'Commande' }).fill(entry.command)
      await page.getByRole('button', { name: 'Envoyer' }).click()
      await expect(page.getByTestId('history-pending')).toHaveCount(0)
    }
    const items = page.getByTestId('history-item')
    await expect(items).toHaveCount(1)
    await expect(items.first()).toContainText(CORPUS[1].command)
    await page.getByRole('button', { name: /Historique · 2 commandes/ }).click()
    await expect(items).toHaveCount(2)

    await page.getByRole('button', { name: 'Exporter MusicXML' }).click()
    await expect
      .poll(() => page.evaluate(() => (window as unknown as { __shared: string[] }).__shared))
      .toEqual(['Sans-titre.musicxml'])
  })
})

const { defaultBrowserType: _chromium, ...pixel } = devices['Pixel 7']

test.describe('on an Android phone', () => {
  test.use(pixel)

  test('a finger selects a note even a little off; a pinch is left to the score (zoom.spec.ts)', async ({ page }) => {
    await page.goto('/')
    await openTestScore(page)
    const score = page.getByTestId('score')
    await expect(score).toHaveCSS('touch-action', 'pan-y')
    const head = score.locator('g.note .notehead').first()
    await head.waitFor({ timeout: 30_000 })
    const box = (await head.boundingBox())!
    // 18 pixels to the right of the note head: within reach of a finger, not of a mouse.
    await page.touchscreen.tap(box.x + box.width + 18, box.y + box.height / 2)
    await expect(page.getByTestId('selection')).toContainText('Flûte, mesure 1 : G5, ronde')
  })

  test('the keyboard opening under the command bar keeps the selection in view', async ({ page }) => {
    await page.goto('/')
    await openTestScore(page)
    const score = page.getByTestId('score')
    const head = score.locator('g.note .notehead').last()
    await head.waitFor({ timeout: 30_000 })
    await head.scrollIntoViewIfNeeded()
    let box = (await head.boundingBox())!
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2)
    await expect(page.getByTestId('selection')).toBeVisible()
    // The selection just above the command bar, as when one taps a note low on the screen.
    const size = page.viewportSize()!
    const barTop = async () => (await page.locator('.bottom').boundingBox())!.y
    const selected = score.locator('g.selected').first()
    box = (await selected.boundingBox())!
    await page.evaluate((dy) => window.scrollBy(0, dy), box.y + box.height - ((await barTop()) - 4))
    // The keyboard: the field gets the focus, then the page gets 300 px shorter (interactive-widget=resizes-content).
    await page.getByRole('textbox', { name: 'Commande' }).tap()
    await page.setViewportSize({ width: size.width, height: size.height - 300 })
    const top = (await page.locator('.top').boundingBox())!
    await expect
      .poll(async () => {
        const now = (await selected.boundingBox())!
        return now.y >= top.y + top.height && now.y + now.height <= (await barTop())
      })
      .toBe(true)
    await expect(page.getByRole('textbox', { name: 'Commande' })).toBeFocused()
  })

  test('the toolbar fits on one row: every action visible without scrolling', async ({ page }) => {
    await page.goto('/')
    const width = page.viewportSize()!.width
    for (const name of ['Annuler', 'Rétablir', 'Écouter', 'Exporter MusicXML', 'Plus d’actions']) {
      const box = (await page.getByRole('button', { name, exact: true }).boundingBox())!
      expect(box.x + box.width, name).toBeLessThanOrEqual(width)
    }
    const agent = (await page.getByTestId('agent-button').boundingBox())!
    expect(agent.x).toBeGreaterThanOrEqual(0)
  })

  test('without file sharing, the export is downloaded and the phone says where it is', async ({ page }) => {
    await page.addInitScript(() => Object.assign(navigator, { canShare: () => false }))
    await page.goto('/')
    await openTestScore(page)
    const download = page.waitForEvent('download')
    await page.getByRole('button', { name: 'Exporter MusicXML' }).click()
    expect((await download).suggestedFilename()).toMatch(/\.musicxml$/)
    await expect(page.getByTestId('export-notice')).toContainText('Téléchargements')
  })
})
