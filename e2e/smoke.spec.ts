import { readFileSync } from 'node:fs'
import { expect, type Page, test } from '@playwright/test'
import { toMusicXml } from '../src/engine/export/musicxml'
import { buildTestScore } from '../src/engine/fixtures/testScore'

const score = buildTestScore()
const headIds = score.staves.flatMap((staff) =>
  staff.measures.flatMap((m) => m.events.flatMap((e) => (e.kind === 'note' ? e.heads.map((h) => h.id) : []))),
)

async function openTestScore(page: Page): Promise<void> {
  await page.goto('/')
  await expect(page.getByTestId('empty-score')).toBeVisible()
  await page.getByRole('button', { name: 'Partition de test' }).click()
}

test('renders the test score with Verovio', async ({ page }) => {
  await openTestScore(page)
  await expect(page.getByTestId('score').locator('g.note')).toHaveCount(headIds.length, { timeout: 30_000 })
  await expect(page.getByText('Violoncelles').first()).toBeVisible()
})

test('clicking a note selects it for the next command', async ({ page }) => {
  await openTestScore(page)
  const firstFluteNote = headIds[0]
  const notehead = page.locator(`[id="${firstFluteNote}"] .notehead`)
  await expect(notehead).toBeVisible({ timeout: 30_000 })
  // Click where a user would: on the glyph (the SVG root sits above it for hit-testing purposes).
  const box = (await notehead.boundingBox())!
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  const selection = page.getByTestId('selection')
  await expect(selection).toContainText(firstFluteNote)
  await expect(selection).toContainText('Flûte, mesure 1 : G5, ronde')
  await expect(page.locator(`[id="${firstFluteNote}"]`)).toHaveClass(/selected/)

  // Clicking on empty paper clears the selection.
  const paper = (await page.getByTestId('score').boundingBox())!
  await page.mouse.click(paper.x + paper.width - 5, paper.y + paper.height - 5)
  await expect(selection).toHaveCount(0)
})

test('exports the MusicXML file', async ({ page }) => {
  await openTestScore(page)
  const downloadPromise = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Exporter MusicXML' }).click()
  const download = await downloadPromise
  expect(download.suggestedFilename()).toBe('Partition-de-test-jalon-1.musicxml')
  const content = readFileSync(await download.path(), 'utf8')
  expect(content).toBe(toMusicXml(score))
})

test('dragging over measures selects them', async ({ page }) => {
  await openTestScore(page)
  const cellos = (measure: number) =>
    page
      .getByTestId('score')
      .locator('g.measure')
      .nth(measure - 1)
      .locator('> g.staff')
      .nth(2)
  await expect(cellos(3)).toBeVisible({ timeout: 30_000 })
  const start = (await cellos(1).boundingBox())!
  const end = (await cellos(3).boundingBox())!
  await page.mouse.move(start.x + 10, start.y + start.height / 2)
  await page.mouse.down()
  await page.mouse.move(end.x + end.width / 2, end.y + end.height / 2, { steps: 10 })
  await page.mouse.up()
  await expect(page.getByTestId('selection')).toContainText('Violoncelles, mesures 1–3')
  await expect(page.locator('g.selected-range')).toHaveCount(3)
})
