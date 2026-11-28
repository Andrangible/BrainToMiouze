import { devices, expect, type Page, test } from '@playwright/test'
import { openTestScore } from './helpers'

/** Size of the first note head on screen, in CSS pixels. */
async function headHeight(page: Page): Promise<number> {
  return (await page.getByTestId('score').locator('g.note .notehead').first().boundingBox())!.height
}

async function scale(page: Page): Promise<number> {
  return Number(await page.getByTestId('score').getAttribute('data-scale'))
}

test('the buttons zoom the score only, and the zoom is kept in the browser', async ({ page }) => {
  await page.goto('/')
  await openTestScore(page)
  await page.getByTestId('score').locator('g.note').first().waitFor({ timeout: 30_000 })
  const before = await headHeight(page)
  await expect(page.getByTestId('zoom-level')).toHaveText('100 %')

  await page.getByRole('button', { name: 'Zoomer la partition', exact: true }).click()
  await page.getByRole('button', { name: 'Zoomer la partition', exact: true }).click()
  await expect(page.getByTestId('zoom-level')).toHaveText('125 %')
  await expect.poll(() => headHeight(page)).toBeGreaterThan(before * 1.2)
  expect(await page.evaluate(() => visualViewport!.scale)).toBe(1)

  await page.reload()
  await openTestScore(page)
  await expect(page.getByTestId('zoom-level')).toHaveText('125 %')
  await page.getByRole('button', { name: /Taille par défaut/ }).click()
  await expect(page.getByTestId('zoom-level')).toHaveText('100 %')
  await expect.poll(() => headHeight(page)).toBeCloseTo(before, 0)

  // Zoomed out to the limit: more measures per line, then the button is disabled.
  const zoomOut = page.getByRole('button', { name: 'Dézoomer la partition' })
  while (await zoomOut.isEnabled()) await zoomOut.click()
  await expect.poll(() => scale(page)).toBe(15)
  await expect(page.getByTestId('score').locator('g.system')).toHaveCount(1)
})

test('Ctrl+wheel (a trackpad pinch) zooms the score, not the page', async ({ page }) => {
  await page.goto('/')
  await openTestScore(page)
  const score = page.getByTestId('score')
  await score.locator('g.note').first().waitFor({ timeout: 30_000 })
  const box = (await score.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + 100)
  await page.keyboard.down('Control')
  for (let i = 0; i < 4; i++) await page.mouse.wheel(0, -50)
  await page.keyboard.up('Control')
  await expect.poll(() => scale(page)).toBeGreaterThan(40)
  expect(await page.evaluate(() => visualViewport!.scale)).toBe(1)
})

test('a selected note stays visible after a zoom', async ({ page }) => {
  await page.goto('/')
  await openTestScore(page)
  const score = page.getByTestId('score')
  // The last note of the score: zooming in pushes it far down.
  const last = score.locator('g.note').last()
  await last.waitFor({ timeout: 30_000 })
  await last.scrollIntoViewIfNeeded()
  await last.locator('.notehead').click()
  await expect(page.getByTestId('selection')).toBeVisible()
  const zoomIn = page.getByRole('button', { name: 'Zoomer la partition', exact: true })
  for (let i = 0; i < 5; i++) await zoomIn.click()
  await expect.poll(() => scale(page)).toBeGreaterThanOrEqual(70)
  await expect(last).toBeInViewport()
})

const { defaultBrowserType: _chromium, ...pixel } = devices['Pixel 7']

test.describe('on an Android phone', () => {
  test.use(pixel)

  /** A two-finger pinch on the score, through Chromium's touch input (with its touch-action rules). */
  async function pinch(page: Page, from: number, to: number): Promise<void> {
    const box = (await page.getByTestId('score').boundingBox())!
    const x = box.x + box.width / 2
    const y = box.y + Math.min(box.height, 400) / 2
    const points = (d: number) => [
      { x, y: y - d, id: 1 },
      { x: x + 4, y: y + d, id: 2 },
    ]
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: points(from) })
    for (let i = 1; i <= 10; i++) {
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: points(from + ((to - from) * i) / 10),
      })
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await cdp.detach()
  }

  test('a pinch zooms the score, not the page: out to a whole page, then back in', async ({ page }) => {
    await page.goto('/')
    await openTestScore(page)
    const score = page.getByTestId('score')
    await expect(score).toHaveCSS('touch-action', 'pan-y')
    await score.locator('g.note').first().waitFor({ timeout: 30_000 })
    await expect(score.locator('g.system')).toHaveCount(4)

    await pinch(page, 150, 30)
    await expect.poll(() => scale(page)).toBe(15)
    // The four measures of the test score on one line, like a printed page.
    await expect(score.locator('g.system')).toHaveCount(1)
    expect(await page.evaluate(() => visualViewport!.scale)).toBe(1)
    await expect(page.getByTestId('selection')).toHaveCount(0)

    await pinch(page, 30, 120)
    await expect.poll(() => scale(page)).toBeGreaterThan(40)
    expect(await page.evaluate(() => visualViewport!.scale)).toBe(1)
  })

  test('zoomed in past one measure per line, the score scrolls sideways', async ({ page }) => {
    await page.goto('/')
    await openTestScore(page)
    const score = page.getByTestId('score')
    await score.locator('g.note').first().waitFor({ timeout: 30_000 })
    const zoomIn = page.getByRole('button', { name: 'Zoomer la partition', exact: true })
    while (await zoomIn.isEnabled()) await zoomIn.click()
    await expect(page.getByTestId('zoom-level')).toHaveText('200 %')
    await expect(score).toHaveCSS('touch-action', 'pan-x pan-y')
    await expect.poll(() => score.evaluate((element) => element.scrollWidth > element.clientWidth * 1.5)).toBe(true)
  })
})
