import { expect, type Locator, test } from '@playwright/test'
import { openTestScore } from './helpers'

const GREEN = 'rgb(30, 155, 79)'
const BLACK = 'rgb(0, 0, 0)'

const fill = (locator: Locator) => locator.evaluate((element) => getComputedStyle(element).fill)

test('« Voix en couleurs » draws voice 2 in green, keeps voice 1 black, and is kept in the browser', async ({
  page,
}) => {
  await page.goto('/')
  await openTestScore(page)
  const score = page.getByTestId('score')
  // The test score's right hand has a second voice in measures 3 and 4.
  const voice2 = score.locator('g.note.voice-2').first()
  await voice2.waitFor({ timeout: 30_000 })
  const voice1 = score.locator('g.note:not(.voice-2)').first()
  const toggle = page.getByRole('button', { name: 'Voix en couleurs' })
  await expect(toggle).toHaveAttribute('aria-pressed', 'false')
  expect(await fill(voice2)).toBe(BLACK)

  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-pressed', 'true')
  await expect.poll(() => fill(voice2)).toBe(GREEN)
  expect(await fill(voice1)).toBe(BLACK)

  // The selection still shows in its own color over the voice's.
  const head = voice2.locator('.notehead')
  await head.evaluate((element) => element.scrollIntoView({ block: 'center' }))
  const box = (await head.boundingBox())!
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  await expect(voice2).toHaveClass(/selected/)
  await expect.poll(() => fill(voice2)).not.toBe(GREEN)

  await page.reload()
  await openTestScore(page)
  await expect(page.getByRole('button', { name: 'Voix en couleurs' })).toHaveAttribute('aria-pressed', 'true')
  await score.locator('g.note.voice-2').first().waitFor({ timeout: 30_000 })
  await expect.poll(() => fill(score.locator('g.note.voice-2').first())).toBe(GREEN)
})
