import { expect, type Locator, test } from '@playwright/test'
import { openTestScore } from './helpers'

const GREEN = 'rgb(30, 155, 79)'
const BLACK = 'rgb(0, 0, 0)'
/** --accent, the color of the last command's notes. */
const BLUE = 'rgb(47, 111, 222)'

const fill = (locator: Locator) => locator.evaluate((element) => getComputedStyle(element).fill)

test('the colors button: last command in blue, then voices in colors, then no colors, kept in the browser', async ({
  page,
}) => {
  await page.goto('/')
  await openTestScore(page)
  const score = page.getByTestId('score')
  // The test score's right hand has a second voice in measures 3 and 4.
  const voice2 = score.locator('g.note.voice-2').first()
  await voice2.waitFor({ timeout: 30_000 })
  const voice1 = score.locator('g.note:not(.voice-2)').first()
  const button = page.getByTestId('score-colors')
  await expect(button).toHaveAttribute('data-mode', 'changes')
  await expect(button).toHaveAccessibleName('Couleurs : dernière commande')
  expect(await fill(voice2)).toBe(BLACK)

  // A change made by the menu (a semitone up) is blue.
  const head = voice2.locator('.notehead')
  await head.evaluate((element) => element.scrollIntoView({ block: 'center' }))
  const box = (await head.boundingBox())!
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  await expect(voice2).toHaveClass(/selected/)
  await page.keyboard.press('ArrowUp')
  const changed = score.locator('g.note.changed.voice-2').first()
  await changed.waitFor()
  // Another note selected, so that the changed one shows its own color.
  const other = voice1.locator('.notehead')
  await other.evaluate((element) => element.scrollIntoView({ block: 'center' }))
  const otherBox = (await other.boundingBox())!
  await page.mouse.click(otherBox.x + otherBox.width / 2, otherBox.y + otherBox.height / 2)
  await expect(changed).not.toHaveClass(/selected/)
  await expect.poll(() => fill(changed)).toBe(BLUE)

  // Voices: the changed note shows its voice's color, voice 1 stays black.
  await button.click()
  await expect(button).toHaveAttribute('data-mode', 'voices')
  await expect(button).toHaveAttribute('title', 'Couleurs : voix')
  await expect.poll(() => fill(changed)).toBe(GREEN)
  expect(await fill(score.locator('g.note:not(.voice-2):not(.selected)').first())).toBe(BLACK)

  // No colors.
  await button.click()
  await expect(button).toHaveAttribute('data-mode', 'plain')
  await expect(button).toHaveAttribute('title', 'Couleurs : aucune')
  await expect.poll(() => fill(changed)).toBe(BLACK)

  await page.reload()
  await expect(page.getByTestId('score-colors')).toHaveAttribute('data-mode', 'plain')
  await page.getByTestId('score-colors').click()
  await expect(page.getByTestId('score-colors')).toHaveAttribute('data-mode', 'changes')
  await expect.poll(() => fill(score.locator('g.note.changed').first())).toBe(BLUE)
})
