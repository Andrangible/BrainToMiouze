import { expect, type Page, test } from '@playwright/test'

async function openTestScore(page: Page): Promise<void> {
  await page.goto('/')
  await page.getByRole('button', { name: 'Partition de test' }).click()
  await expect(page.getByTestId('score').locator('g.note').first()).toBeVisible({ timeout: 30_000 })
}

test('plays the score with the SoundFont player and follows it on the score', async ({ page }) => {
  await openTestScore(page)
  const soundBank = page.waitForResponse((response) => response.url().endsWith('/sounds/orchestra.sf3'))
  const play = page.getByTestId('play')
  await play.click()
  expect((await soundBank).ok()).toBe(true)
  await expect(play).toContainText('Arrêter', { timeout: 30_000 })
  // The sounding notes are highlighted: the flute trill and the first triplet notes.
  await expect(page.getByTestId('score').locator('g.note.playing').first()).toBeVisible()
  await play.click()
  await expect(play).toContainText('Écouter')
  await expect(page.getByTestId('score').locator('g.playing')).toHaveCount(0)
})

test('starts from the selected measure at the chosen tempo, and stops at the end', async ({ page }) => {
  await openTestScore(page)
  await page.getByRole('spinbutton', { name: 'Tempo' }).fill('240')
  await page.getByRole('spinbutton', { name: 'Tempo' }).press('Enter')
  // Select measure 4 of the cellos: the last one, 1 s long at 240.
  const staff = page.getByTestId('score').locator('g.measure').nth(3).locator('> g.staff').nth(2)
  const box = (await staff.boundingBox())!
  await page.mouse.click(box.x + box.width - 6, box.y + box.height / 2)
  const play = page.getByTestId('play')
  await expect(play).toContainText('Écouter (mesure 4)')
  await play.click()
  await expect(play).toContainText('Arrêter', { timeout: 30_000 })
  await expect(play).toContainText('Écouter', { timeout: 10_000 })

  // The tempo is remembered in this browser.
  await page.reload()
  await expect(page.getByRole('spinbutton', { name: 'Tempo' })).toHaveValue('240')
})
