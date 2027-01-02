import { readFile } from 'node:fs/promises'
import { expect, type Page, test } from '@playwright/test'
import { PREVIEW_URL } from '../playwright.config'

// The handwriting test page (ink-test.html), with Chromium's simulated pen and fingers.

interface Point {
  x: number
  y: number
}

/** Draws with a pen; `during` runs in the middle of the stroke. */
async function penStroke(page: Page, points: Point[], during?: () => Promise<void>, button = 'left'): Promise<void> {
  const cdp = await page.context().newCDPSession(page)
  const send = (type: string, point: Point, buttons: number, extra = {}) =>
    cdp.send('Input.dispatchMouseEvent', { type, ...point, pointerType: 'pen', buttons, ...extra } as never)
  const held = button === 'left' ? 1 : 2
  await send('mouseMoved', points[0], 0)
  await send('mousePressed', points[0], held, { button, clickCount: 1, force: 0.5 })
  for (const [index, point] of points.slice(1).entries()) {
    if (index === 1) await during?.()
    await send('mouseMoved', point, held, { force: 0.5 })
  }
  await send('mouseReleased', points.at(-1)!, 0, { button, clickCount: 1 })
  await cdp.detach()
}

/** One finger or several: a single session, as Chromium follows the contacts of each session apart. */
async function fingers(page: Page) {
  const cdp = await page.context().newCDPSession(page)
  return (type: 'touchStart' | 'touchMove' | 'touchEnd', points: Point[]) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map((point, id) => ({ ...point, id })) })
}

async function startSession(page: Page): Promise<{ x: number; y: number; width: number }> {
  await page.goto('/ink-test.html')
  await expect(page.locator('#session-1-info')).toHaveText('0 / 30 pages')
  await page.getByRole('button', { name: 'Séance 1' }).click()
  await expect(page.locator('#page-title')).toHaveText('Séance 1, page 1 sur 30')
  await expect(page.locator('.model')).toHaveCount(8)
  await expect(page.locator('.model svg.definition-scale')).toHaveCount(8)
  return (await page.locator('#ink').boundingBox())!
}

async function exported(page: Page) {
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Exporter les tracés' }).click(),
  ])
  return JSON.parse(await readFile(await download.path(), 'utf8'))
}

test('pages are written with the pen, kept in the browser and exported in staff units', async ({ page }) => {
  const box = await startSession(page)
  // Cells are 10 spaces of 16 px wide; the top line is 5 spaces down.
  const top = box.y + 5 * 16
  await penStroke(page, [
    { x: box.x + 32, y: top },
    { x: box.x + 40, y: top + 32 },
    { x: box.x + 48, y: top + 64 },
  ])
  await penStroke(page, [{ x: box.x + 200, y: top + 16 }]) // A dot: no movement at all.
  await penStroke(page, [
    { x: box.x + 210, y: top },
    { x: box.x + 220, y: top },
  ])
  await page.getByRole('button', { name: 'Annuler le trait' }).click()

  await page.getByRole('button', { name: 'Valider' }).click()
  await expect(page.locator('#page-info')).toContainText('6 cases sont vides')
  await page.getByRole('button', { name: 'Valider' }).click()
  await expect(page.locator('#page-title')).toHaveText('Séance 1, page 2 sur 30')

  // Left and opened again: the session goes on where it stopped.
  await page.reload()
  await expect(page.locator('#session-1-info')).toHaveText('1 / 30 pages')
  await page.getByRole('button', { name: 'Séance 1' }).click()
  await expect(page.locator('#page-title')).toHaveText('Séance 1, page 2 sur 30')

  const data = await exported(page)
  expect(data).toMatchObject({ format: 'btm-ink', version: 1, pages: [{ session: 1, index: 0, space: 16, undone: 1 }] })
  const [written] = data.pages
  expect(written.cells).toHaveLength(8)
  expect(written.strokes).toHaveLength(2)
  expect(written.strokes[0].pointer).toBe('pen')
  const [x, y, , pressure] = written.strokes[0].points[0]
  expect(x).toBeCloseTo(2, 1)
  expect(y).toBeCloseTo(0, 1)
  expect(pressure).toBeCloseTo(0.5)
  expect(written.strokes[0].points.at(-1)[1]).toBeCloseTo(4, 1)
})

test('a finger scrolls the strip, a palm does not disturb the pen', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 900 })
  const box = await startSession(page)
  const touch = await fingers(page)
  const shift = () => page.locator('#models').evaluate((models) => new DOMMatrix(getComputedStyle(models).transform).e)
  const at = (x: number, y = 100) => ({ x: box.x + x, y: box.y + y })
  await page.locator('#ink').scrollIntoViewIfNeeded()

  await touch('touchStart', [at(500)])
  await touch('touchMove', [at(300)])
  await touch('touchEnd', [])
  expect(await shift()).toBeCloseTo(-200)

  // Two contacts of the hand in the middle of a stroke, moving.
  await penStroke(page, [at(100), at(120), at(140), at(160)], async () => {
    await touch('touchStart', [at(400, 180), at(440, 190)])
    await touch('touchMove', [at(300, 180), at(340, 190)])
    await touch('touchEnd', [])
  })
  expect(await shift()).toBeCloseTo(-200)
  await page.getByRole('button', { name: 'Valider' }).click()
  await page.getByRole('button', { name: 'Valider' }).click()
  await expect(page.locator('#page-title')).toHaveText('Séance 1, page 2 sur 30')
  const [written] = (await exported(page)).pages
  expect(written).toMatchObject({ ignoredTouches: 2, cancelled: 0 })
  expect(written.strokes).toHaveLength(1)
  // Scrolled by 200 px: the stroke starts at (200 + 100) / 16 spaces.
  expect(written.strokes[0].points[0][0]).toBeCloseTo(18.75, 1)
})

test('the device test tells what the pen sends', async ({ page }) => {
  await page.goto('/ink-test.html')
  await page.getByRole('button', { name: 'Bouton avant' }).click()
  await expect(page.locator('#pad')).toContainText('bouton du stylet enfoncé')
  const pad = (await page.locator('#pad').boundingBox())!
  const line = [0, 20, 40, 60].map((x) => ({ x: pad.x + 50 + x, y: pad.y + 40 }))
  await penStroke(page, line, undefined, 'right')
  const result = page.locator('#probe-button-before')
  await expect(result).toContainText('1 contact (button 2)')
  await expect(result).toContainText('buttons 2 pendant le trait')
  const before = await result.textContent()
  // Saved shortly after the last event.
  await page.waitForTimeout(500)
  await page.reload()
  await expect(result).toHaveText(before!)
})

test('the page is built, and stays out of the offline files of the app', async ({ page }) => {
  await page.goto(`${PREVIEW_URL}ink-test.html`)
  await page.getByRole('button', { name: 'Séance 2' }).click()
  await expect(page.locator('.model svg.definition-scale').first()).toBeVisible()
  const precache: string[] = await (await page.request.get(`${PREVIEW_URL}precache.json`)).json()
  expect(precache.filter((file) => /ink-test/.test(file))).toEqual([])
  expect(precache.some((file) => /verovio/.test(file))).toBe(true)
})
