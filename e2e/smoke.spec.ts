import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import { toMusicXml } from '../src/engine/export/musicxml'
import { buildTestScore } from '../src/engine/fixtures/testScore'

const score = buildTestScore()
const headIds = score.staves.flatMap((staff) =>
  staff.measures.flatMap((m) => m.events.flatMap((e) => (e.kind === 'note' ? e.heads.map((h) => h.id) : []))),
)

test('renders the test score with Verovio', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByTestId('score').locator('g.note')).toHaveCount(headIds.length, { timeout: 30_000 })
  await expect(page.getByText('Violoncelles').first()).toBeVisible()
})

test('clicking a note shows its model id', async ({ page }) => {
  await page.goto('/')
  const firstFluteNote = headIds[0]
  const notehead = page.locator(`[id="${firstFluteNote}"] .notehead`)
  await expect(notehead).toBeVisible({ timeout: 30_000 })
  // Click where a user would: on the glyph (the SVG root sits above it for hit-testing purposes).
  const box = (await notehead.boundingBox())!
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  const status = page.getByTestId('selection')
  await expect(status).toContainText(firstFluteNote)
  await expect(status).toContainText('Flûte, mesure 1 : G5, ronde')
  await expect(page.locator(`[id="${firstFluteNote}"]`)).toHaveClass(/selected/)

  // Clicking on empty paper clears the selection.
  const paper = (await page.getByTestId('score').boundingBox())!
  await page.mouse.click(paper.x + paper.width - 5, paper.y + paper.height - 5)
  await expect(status).toContainText('Cliquez sur une note')
})

test('exports the MusicXML file', async ({ page }) => {
  await page.goto('/')
  const downloadPromise = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Exporter MusicXML' }).click()
  const download = await downloadPromise
  expect(download.suggestedFilename()).toBe('test-score.musicxml')
  const content = readFileSync(await download.path(), 'utf8')
  expect(content).toBe(toMusicXml(score))
})
