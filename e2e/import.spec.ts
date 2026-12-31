import { readFileSync } from 'node:fs'
import { expect, type Page, test } from '@playwright/test'
import { strToU8, zipSync } from 'fflate'
import { CORPUS } from '../src/corpus/commands'

const title = (page: Page) => page.getByRole('button', { name: /^Renommer la partition/ })

test('a MusicXML file opens as a new project, and the agent can work on it', async ({ page }) => {
  await page.goto('/?provider=scripted')
  await page.getByTestId('open-file').setInputFiles('examples/test-score.musicxml')
  await expect(title(page)).toHaveText('Partition de test — jalon 1')
  const entry = page.getByTestId('history-item')
  await expect(entry).toHaveCount(1)
  await expect(entry).toContainText('Import de « test-score.musicxml »')
  await expect(entry).toContainText('importées depuis MusicXML, sans perte')
  await page.getByTestId('score').locator('g.measure').first().waitFor({ timeout: 30_000 })
  await expect(page.getByRole('button', { name: 'Annuler', exact: true })).toBeDisabled()

  // A command of the corpus applies to the imported score, and can be undone.
  const command = CORPUS.find((c) => c.id === '3')!.command
  await page.getByRole('textbox', { name: 'Commande' }).fill(command)
  await page.getByRole('button', { name: 'Envoyer' }).click()
  await expect(page.getByTestId('history-pending')).toHaveCount(0)
  await expect(entry).toHaveCount(2)
  await expect(entry.nth(1)).not.toContainText('✗')
  await expect(page.getByRole('button', { name: 'Annuler', exact: true })).toBeEnabled()
})

test('a compressed MusicXML file (.mxl) opens too', async ({ page }) => {
  const container =
    '<?xml version="1.0"?><container><rootfiles><rootfile full-path="score.musicxml"/></rootfiles></container>'
  const archive = zipSync({
    'META-INF/container.xml': strToU8(container),
    'score.musicxml': new Uint8Array(readFileSync('examples/test-score.musicxml')),
  })
  await page.goto('/')
  await page.getByTestId('open-file').setInputFiles({
    name: 'Partition.mxl',
    mimeType: 'application/vnd.recordare.musicxml',
    buffer: Buffer.from(archive),
  })
  await expect(page.getByTestId('history-item')).toContainText('Import de « Partition.mxl »')
  await page.getByTestId('score').locator('g.measure').first().waitFor({ timeout: 30_000 })
  await expect(page.getByTestId('score').locator('g.measure')).toHaveCount(4)
})

test('what the import leaves out is listed in the history', async ({ page }) => {
  await page.goto('/')
  await page.getByTestId('open-file').setInputFiles('src/engine/import/fixtures/musescore-style.musicxml')
  const entry = page.getByTestId('history-item')
  await expect(entry).toContainText('ce que BrainToMiouze ne sait pas encore noter est listé ci-dessous')
  await expect(entry).toContainText('Levée complétée par des silences')
  await expect(entry).toContainText('Point d’orgue')
  await expect(title(page)).toHaveText('Petite valse')

  // The previous score stays in « Mes partitions ».
  await page.getByRole('button', { name: 'Plus d’actions' }).click()
  await page.getByRole('menuitem', { name: 'Mes partitions…' }).click()
  await expect(page.getByTestId('project-item').first()).toContainText('Petite valse')
})

test('a broken MusicXML file is refused with a message', async ({ page }) => {
  await page.goto('/')
  await page.getByTestId('open-file').setInputFiles({
    name: 'abime.musicxml',
    mimeType: 'application/xml',
    buffer: Buffer.from('<score-partwise><part-list></score-partwise>'),
  })
  await expect(page.getByTestId('export-notice')).toContainText('illisible')
  await expect(page.getByTestId('empty-score')).toBeVisible()

  // The menus of the toolbar open over the message, not under it.
  for (const [open, role] of [
    [page.getByRole('button', { name: 'Plus d’actions' }), 'menuitem'],
    [page.getByTestId('model-button'), 'menuitemradio'],
  ] as const) {
    await open.click()
    const first = page.getByRole(role).first()
    const covered = (await page.getByTestId('export-notice').locator('..').boundingBox())!
    const box = (await first.boundingBox())!
    expect(box.y).toBeLessThan(covered.y + covered.height)
    const y = (Math.max(box.y, covered.y) + Math.min(box.y + box.height, covered.y + covered.height)) / 2
    const onTop = await first.evaluate(
      (element, point) => element.contains(document.elementFromPoint(point.x, point.y)),
      { x: box.x + box.width / 2, y },
    )
    expect(onTop).toBe(true)
    await open.click()
  }
})
