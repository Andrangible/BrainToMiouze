import { readFileSync } from 'node:fs'
import { openTestScore } from './helpers'
import { expect, type Page, test } from '@playwright/test'
import { toMusicXml } from '../src/engine/export/musicxml'
import { buildTestScore } from '../src/engine/fixtures/testScore'
import { measureEvents, voiceEvents } from '../src/engine/voices'

const score = buildTestScore()
const headIds = score.staves.flatMap((staff) =>
  staff.measures.flatMap((m) => measureEvents(m).flatMap((e) => (e.kind === 'note' ? e.heads.map((h) => h.id) : []))),
)
/** Grace notes are notes in the SVG too, with ids of Verovio's own. */
const graceCount = score.staves.flatMap((staff) =>
  staff.measures.flatMap((m) => measureEvents(m).flatMap((e) => (e.kind === 'note' ? (e.graces ?? []) : []))),
).length

async function startWithTestScore(page: Page): Promise<void> {
  await page.goto('/')
  await expect(page.getByTestId('empty-score')).toBeVisible()
  await openTestScore(page)
}

test('renders the test score with Verovio', async ({ page }) => {
  await startWithTestScore(page)
  await expect(page.getByTestId('score').locator('g.note')).toHaveCount(headIds.length + graceCount, {
    timeout: 30_000,
  })
  await expect(page.getByText('Violoncelles').first()).toBeVisible()
})

test('clicking a note selects it for the next command', async ({ page }) => {
  await startWithTestScore(page)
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

  // Clicking on empty paper clears the selection: the top right corner of the score (its bottom can sit
  // under the command bar, fixed at the bottom of the window, now that the score is taller than it).
  const paper = (await page.getByTestId('score').boundingBox())!
  await page.mouse.click(paper.x + paper.width - 5, paper.y + 5)
  await expect(selection).toHaveCount(0)
})

test('clicking a note of the second voice selects it, named with its voice', async ({ page }) => {
  await startWithTestScore(page)
  const right = score.staves.find((staff) => staff.name === 'Piano main droite')!
  const inner = voiceEvents(right.measures[2], 1)![1]
  const id = inner.kind === 'note' ? inner.heads[0].id : inner.id
  const notehead = page.locator(`[id="${id}"] .notehead`)
  await expect(notehead).toBeVisible({ timeout: 30_000 })
  const box = (await notehead.boundingBox())!
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  await expect(page.getByTestId('selection')).toContainText('Piano main droite, mesure 3, voix 2 : G4, noire')
})

test('exports the MusicXML file', async ({ page }) => {
  await startWithTestScore(page)
  const downloadPromise = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Exporter MusicXML' }).click()
  const download = await downloadPromise
  expect(download.suggestedFilename()).toBe('Partition-de-test-jalon-1.musicxml')
  const content = readFileSync(await download.path(), 'utf8')
  expect(content).toBe(toMusicXml(score))
})

test('clicking a measure of the piano selects that hand', async ({ page }) => {
  await startWithTestScore(page)
  // Staff groups of a measure, top to bottom: flute, piano right hand, piano left hand, violas, cellos.
  const leftHand = page.getByTestId('score').locator('g.measure').first().locator('> g.staff').nth(2)
  await leftHand.waitFor({ timeout: 30_000 })
  const box = (await leftHand.boundingBox())!
  await page.mouse.click(box.x + box.width - 12, box.y + box.height / 2)
  await expect(page.getByTestId('selection')).toContainText('Piano main gauche, mesure 1')
})
