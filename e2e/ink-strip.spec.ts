import { expect, type Page, test } from '@playwright/test'
import { fingers, openTestScore, penStroke } from './helpers'

// The handwriting strip of the app, with Chromium's simulated pen and fingers.

const strip = (page: Page) => page.getByTestId('ink-strip')
const button = (page: Page, name: string) => strip(page).getByRole('button', { name, exact: true })

async function openStrip(page: Page) {
  await page.goto('/')
  await openTestScore(page)
  await expect(page.getByTestId('score').locator('g.note').first()).toBeVisible({ timeout: 30_000 })
  await page.getByRole('button', { name: 'Écrire au stylet' }).click()
  await expect(strip(page).locator('.view g.measure').first()).toBeAttached()
  await expect(page.getByTestId('ink-place')).toContainText('mesure')
  return (await strip(page).locator('canvas').boundingBox())!
}

/** Blue pixels of the canvas. */
const inked = (page: Page) =>
  strip(page)
    .locator('canvas')
    .evaluate((canvas: HTMLCanvasElement) => {
      const { data } = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height)
      let count = 0
      for (let i = 3; i < data.length; i += 4) if (data[i] > 128) count++
      return count
    })
const shift = (page: Page) =>
  page.getByTestId('ink-print').evaluate((print) => new DOMMatrix(getComputedStyle(print).transform).e)

test('the pen writes on the staff, undone stroke by stroke; the score does not change', async ({ page }) => {
  const box = await openStrip(page)
  const history = page.locator('.history')
  const before = await history.textContent()
  const line = (x: number) => [0, 20, 40].map((d) => ({ x: box.x + x, y: box.y + 90 + d }))
  await expect.poll(() => inked(page)).toBe(0)
  await penStroke(page, line(100))
  await expect.poll(() => inked(page)).toBeGreaterThan(50)
  const one = await inked(page)
  await penStroke(page, line(140))
  await expect.poll(() => inked(page)).toBeGreaterThan(one * 1.5)

  await button(page, 'Annuler le trait').click()
  await expect.poll(() => inked(page)).toBe(one)
  await penStroke(page, line(180))
  // Just written: Ctrl+Z is about the ink, and never reaches the score.
  for (let i = 0; i < 4; i++) await page.keyboard.press('Control+z')
  await expect.poll(() => inked(page)).toBe(0)
  await page.keyboard.press('Control+Shift+z')
  await expect.poll(() => inked(page)).toBe(one)
  expect(await history.textContent()).toBe(before)

  // Closed and opened again: the ink is still there.
  await button(page, 'Fermer la bande').click()
  await expect(strip(page)).toHaveCount(0)
  await page.getByRole('button', { name: 'Écrire au stylet' }).click()
  await expect.poll(() => inked(page)).toBe(one)

  await button(page, 'Gomme').click()
  await penStroke(page, [
    { x: box.x + 80, y: box.y + 110 },
    { x: box.x + 120, y: box.y + 110 },
  ])
  await expect.poll(() => inked(page)).toBe(0)
  await button(page, 'Annuler le trait').click()
  await expect.poll(() => inked(page)).toBe(one)
  await button(page, 'Tout effacer').click()
  await expect.poll(() => inked(page)).toBe(0)
})

test('a finger scrolls, the palm does not; the ink moves with its measure', async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 900 })
  const box = await openStrip(page)
  const touch = await fingers(page)
  const at = (x: number, y = 100) => ({ x: box.x + x, y: box.y + y })
  const start = await shift(page)
  await touch('touchStart', [at(500)])
  await touch('touchMove', [at(300)])
  await touch('touchEnd', [])
  await expect.poll(() => shift(page)).toBeCloseTo(start - 200, 0)

  await penStroke(page, [at(300), at(310), at(320), at(330)], async () => {
    await touch('touchStart', [at(500, 180), at(540, 190)])
    await touch('touchMove', [at(400, 180), at(440, 190)])
    await touch('touchEnd', [])
  })
  expect(await shift(page)).toBeCloseTo(start - 200, 0)
  await expect.poll(() => inked(page)).toBeGreaterThan(20)
  await button(page, 'Mesure précédente').click()
  await expect.poll(() => shift(page)).toBeCloseTo(start, 0)
  await expect(button(page, 'Mesure précédente')).toBeDisabled()
})

test('the strip follows the selection: its staff and its measure', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 1400 })
  await openStrip(page)
  const place = page.getByTestId('ink-place')
  await expect(place).toContainText('Flûte, mesures 1')
  const score = page.getByTestId('score')
  const measure = score.locator('g.measure').nth(3)
  const staff = (await measure.locator('g.staff').nth(1).locator('> path').first().boundingBox())!
  await page.mouse.click(staff.x + staff.width - 4, staff.y + 3)
  await expect(page.getByTestId('selection')).toContainText('mesure 4')
  await expect(place).not.toContainText('Flûte')
  await expect(place).toContainText('4')
})

test('an empty score has no strip', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByTestId('empty-score')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Écrire au stylet' })).toHaveCount(0)
})
