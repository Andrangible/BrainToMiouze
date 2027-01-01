import { readFileSync } from 'node:fs'
import { expect, type Page, test } from '@playwright/test'
import { CORPUS } from '../src/corpus/commands'

async function send(page: Page, command: string): Promise<void> {
  await page.getByRole('textbox', { name: 'Commande' }).fill(command)
  await page.getByRole('button', { name: 'Envoyer' }).click()
}

const items = (page: Page) => page.getByTestId('history-item')
const notes = (page: Page) => page.getByTestId('score').locator('g.note')

test('runs corpus commands 1 to 3 with the scripted provider', async ({ page }) => {
  await page.goto('/?provider=scripted')
  await expect(page.getByTestId('agent-button')).toHaveAttribute('aria-label', /scripté/)

  await send(page, CORPUS[0].command)
  await expect(items(page)).toHaveCount(1)
  await expect(items(page).first()).toContainText(CORPUS[0].reference!.summary)
  // The scripted provider answers with tool calls, then with the summary: two requests.
  await expect(items(page).first().getByTestId('timing')).toHaveText(/^2 requêtes · [\d,]+ s$/)
  await expect(page.getByTestId('score').getByText('Violoncelles')).toBeVisible({ timeout: 30_000 })

  await send(page, CORPUS[1].command)
  await expect(items(page)).toHaveCount(2)
  await expect(notes(page)).toHaveCount(24, { timeout: 30_000 })
  // The notes written by the last command are highlighted.
  await expect(page.getByTestId('score').locator('g.note.changed')).toHaveCount(24)

  await send(page, CORPUS[2].command)
  await expect(items(page)).toHaveCount(3)
  await expect(notes(page)).toHaveCount(26, { timeout: 30_000 })
  await expect(page.getByTestId('score').locator('g.note.changed')).toHaveCount(2)

  const downloadPromise = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Exporter MusicXML' }).click()
  const content = readFileSync(await (await downloadPromise).path(), 'utf8')
  expect(content).toContain('<fifths>-3</fifths>')
  expect(content).toContain('<trill-mark/>')
  expect(content.match(/<actual-notes>3<\/actual-notes>/g)).toHaveLength(24)

  // The session is saved in the browser and restored on reload.
  await page.reload()
  await expect(items(page)).toHaveCount(3)
  await expect(notes(page)).toHaveCount(26, { timeout: 30_000 })
})

test('runs the whole corpus in the app: selection, undo and a question', async ({ page }) => {
  test.setTimeout(120_000)
  await page.goto('/?provider=scripted')
  for (const [index, entry] of CORPUS.entries()) {
    if (entry.selection) {
      // "(sélection : mesure 1 flûte)": click in the empty part of measure 1 of the flute.
      const firstMeasure = page.getByTestId('score').locator('g.measure').first()
      await firstMeasure.waitFor()
      const staff = firstMeasure.locator('> g.staff').first()
      const box = (await staff.boundingBox())!
      await page.mouse.click(box.x + box.width - 12, box.y + box.height / 2)
      await expect(page.getByTestId('selection')).toContainText('Flûte, mesure 1')
    }
    await send(page, entry.command)
    if (entry.id === '16') {
      const question = page.getByTestId('ask-user')
      await expect(question).toContainText('Que voulez-vous ajouter ?')
      await question.getByRole('button', { name: 'Un accord final' }).click()
    }
    await expect(items(page)).toHaveCount(index + 1)
    await expect(items(page).nth(index)).not.toContainText('✗')
  }
  await expect(items(page).nth(9)).toContainText('Annulé : « Transpose tout une tierce mineure plus haut »')
  await expect(items(page).nth(8).locator('.badge')).toHaveText('annulée')
  await expect(items(page).nth(16)).toContainText('Question : Que voulez-vous ajouter ? → Un accord final')
  await expect(page.getByTestId('score').getByText('Hautbois')).toBeVisible()
  await expect(page.getByTestId('score').getByText('Piano')).toBeVisible()
  // The selection was used by command 12 only.
  await expect(items(page).nth(11)).toContainText('Sélection : staff')
  await expect(items(page).nth(12)).not.toContainText('Sélection')

  // Undo the last two changes with the toolbar, then redo them.
  // The score is drawn a little after the history: wait for the double barline of the last command,
  // between measures 2 and 3 (twice the lines of the barline before it).
  const measures = page.getByTestId('score').locator('g.measure')
  const lines = (measure: number) =>
    measures
      .nth(measure - 1)
      .locator('> g.barLine path')
      .count()
  await expect.poll(async () => (await lines(2)) > (await lines(1))).toBe(true)
  const before = await notes(page).count()
  for (const back of [1, 2]) {
    await page.getByRole('button', { name: 'Annuler', exact: true }).click()
    await expect(
      items(page)
        .nth(CORPUS.length - back)
        .locator('.badge'),
    ).toHaveText('annulée')
  }
  // The last command sets a double barline; the one before erases the lower voice of the right hand:
  // undoing it brings its notes back.
  await expect.poll(() => notes(page).count()).toBeGreaterThan(before)
  await page.getByRole('button', { name: 'Rétablir' }).click()
  await page.getByRole('button', { name: 'Rétablir' }).click()
  await expect.poll(() => notes(page).count()).toBe(before)
})
