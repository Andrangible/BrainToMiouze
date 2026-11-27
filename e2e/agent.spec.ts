import { readFileSync } from 'node:fs'
import { expect, type Page, test } from '@playwright/test'
import { CORPUS } from '../src/corpus/commands'

async function send(page: Page, command: string): Promise<void> {
  await page.getByRole('textbox', { name: 'Commande' }).fill(command)
  await page.getByRole('button', { name: 'Envoyer' }).click()
}

test('runs corpus commands 1 to 3 with the scripted provider', async ({ page }) => {
  await page.goto('/?provider=scripted')
  await expect(page.getByTestId('agent-button')).toContainText('scripté')
  const notes = page.getByTestId('score').locator('g.note')
  const items = page.getByTestId('history-item')

  await send(page, CORPUS[0].command)
  await expect(items).toHaveCount(1)
  await expect(items.first()).toContainText(CORPUS[0].reference!.summary)
  await expect(page.getByTestId('score').getByText('Violoncelles')).toBeVisible({ timeout: 30_000 })

  await send(page, CORPUS[1].command)
  await expect(items).toHaveCount(2)
  await expect(notes).toHaveCount(24, { timeout: 30_000 })

  await send(page, CORPUS[2].command)
  await expect(items).toHaveCount(3)
  await expect(notes).toHaveCount(26, { timeout: 30_000 })
  await expect(items.nth(2).locator('summary')).toContainText('1 appel(s) d’outils')

  const downloadPromise = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Exporter MusicXML' }).click()
  const content = readFileSync(await (await downloadPromise).path(), 'utf8')
  expect(content).toContain('<fifths>-3</fifths>')
  expect(content).toContain('<trill-mark/>')
  expect(content.match(/<actual-notes>3<\/actual-notes>/g)).toHaveLength(24)
})

test('asks for an API key before sending to a real provider', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByTestId('agent-button')).toContainText('Configurer l’agent')
  await expect(page.getByRole('status')).toContainText('Ajoutez une clé API Gemini')
  await page.getByRole('textbox', { name: 'Commande' }).fill('Partition pour flûte')
  await page.getByRole('button', { name: 'Envoyer' }).click()
  const dialog = page.getByRole('dialog', { name: 'Réglages de l’agent' })
  await expect(dialog).toBeVisible()
  await dialog.getByLabel('Clé API').fill('test-key')
  await expect(dialog.getByLabel('Modèle')).toHaveAttribute('placeholder', 'gemini-3.5-flash')
  await dialog.getByLabel('Modèle').fill('gemini-test')
  await dialog.getByRole('button', { name: 'Enregistrer' }).click()
  await expect(dialog).toBeHidden()
  await expect(page.getByTestId('agent-button')).toContainText('Gemini (Google AI Studio) · gemini-test')
  // Settings persist in this browser.
  await page.reload()
  await expect(page.getByTestId('agent-button')).toContainText('gemini-test')
})
