import { devices, expect, type Page, test } from '@playwright/test'
import { CORPUS } from '../src/corpus/commands'

async function send(page: Page, command: string): Promise<void> {
  await page.getByRole('textbox', { name: 'Commande' }).fill(command)
  await page.getByRole('button', { name: 'Envoyer' }).click()
  await expect(page.getByTestId('history-pending')).toHaveCount(0)
}

test('the history folds into a strip, the score takes the width, and it stays folded', async ({ page }) => {
  await page.goto('/?provider=scripted')
  await send(page, CORPUS[0].command)
  const score = page.getByTestId('score')
  await score.locator('g.measure').first().waitFor({ timeout: 30_000 })
  const before = (await score.boundingBox())!.width

  await page.getByRole('button', { name: 'Masquer l’historique' }).click()
  await expect(page.getByTestId('history-item')).toHaveCount(0)
  const strip = page.getByRole('button', { name: 'Afficher l’historique' })
  await expect(strip).toContainText('Historique · 1')
  await expect.poll(async () => (await score.boundingBox())!.width).toBeGreaterThan(before + 250)

  await page.reload()
  await expect(page.getByRole('button', { name: 'Afficher l’historique' })).toBeVisible()
  await page.getByRole('button', { name: 'Afficher l’historique' }).click()
  await expect(page.getByTestId('history-item')).toHaveCount(1)
})

test('a question from the agent unfolds the history, where it is answered', async ({ page }) => {
  await page.goto('/?provider=scripted')
  await page.getByRole('button', { name: 'Masquer l’historique' }).click()
  const vague = CORPUS.find((entry) => entry.reference?.toolCalls.some((call) => call.name === 'ask_user'))
  test.skip(!vague, 'no corpus entry with a question')
  await send(page, CORPUS[0].command)
  await page.getByRole('textbox', { name: 'Commande' }).fill(vague!.command)
  await page.getByRole('button', { name: 'Envoyer' }).click()
  await expect(page.getByTestId('ask-user')).toBeVisible()
  await page.getByTestId('ask-user').getByRole('button', { name: 'Ignorer' }).click()
  await expect(page.getByTestId('history-pending')).toHaveCount(0)
  // Answered: folded again, as the person left it.
  await expect(page.getByRole('button', { name: 'Afficher l’historique' })).toBeVisible()
})

const { defaultBrowserType: _chromium, ...pixel } = devices['Pixel 7']

test.describe('on a phone', () => {
  test.use(pixel)

  test('the history folds down to its title', async ({ page }) => {
    await page.goto('/?provider=scripted')
    await send(page, CORPUS[0].command)
    await expect(page.getByTestId('history-item')).toHaveCount(1)
    await page.getByRole('button', { name: 'Masquer l’historique' }).click()
    await expect(page.getByTestId('history-item')).toHaveCount(0)
    await expect(page.getByRole('complementary', { name: 'Historique des commandes' })).toContainText('Historique · 1')
    await page.getByRole('button', { name: 'Afficher l’historique' }).click()
    await expect(page.getByTestId('history-item')).toHaveCount(1)
  })
})
