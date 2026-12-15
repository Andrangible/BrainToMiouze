import { devices, expect, test, type Page } from '@playwright/test'
import { openTestScore } from './helpers'

// The test score, 4 measures: flute, piano (right and left hands), violas, cellos. Flute measure 4: six
// eighths and a quarter; cellos measure 3: five sixteenths and rests; violas measure 4: two halves.
const FLUTE = 0
const RIGHT_HAND = 1
const LEFT_HAND = 2
const VIOLAS = 3
const CELLOS = 4

type Point = { x: number; y: number }

async function showTestScore(page: Page): Promise<void> {
  await page.goto('/')
  await openTestScore(page)
  await page.getByTestId('score').locator('g.note').first().waitFor({ timeout: 30_000 })
}

/** Staff group of a measure (1-based) for a staff, top to bottom. */
const staffGroup = (page: Page, measure: number, staff: number) =>
  page
    .getByTestId('score')
    .locator('g.measure')
    .nth(measure - 1)
    .locator('> g.staff')
    .nth(staff)

/** Centres of the note heads of a staff in a measure, left to right. */
async function headCentres(page: Page, measure: number, staff: number): Promise<Point[]> {
  // In the middle of the screen: the command bar covers the bottom of it.
  await staffGroup(page, measure, staff).evaluate((element) => element.scrollIntoView({ block: 'center' }))
  const heads = await staffGroup(page, measure, staff).locator('g.note .notehead').all()
  const centres: Point[] = []
  for (const head of heads) {
    // Grace notes (Verovio's own ids) cannot be selected: only the model's notes, n1, n2…
    if (!/^n\d+$/.test(await head.evaluate((element) => element.closest('g.note')?.id ?? ''))) continue
    const box = (await head.boundingBox())!
    centres.push({ x: box.x + box.width / 2, y: box.y + box.height / 2 })
  }
  return centres.sort((a, b) => a.x - b.x)
}

/** A line through the points, with points in between every few pixels (as a real stroke). */
function through(points: Point[], step = 4): Point[] {
  const line: Point[] = [points[0]]
  for (let i = 1; i < points.length; i++) {
    const [a, b] = [points[i - 1], points[i]]
    const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / step))
    for (let k = 1; k <= n; k++) line.push({ x: a.x + ((b.x - a.x) * k) / n, y: a.y + ((b.y - a.y) * k) / n })
  }
  return line
}

/** A stroke running through every note head of the measure, from a little before to a little after. */
async function acrossMeasure(page: Page, measure: number, staff: number): Promise<Point[]> {
  const centres = await headCentres(page, measure, staff)
  const first = centres[0]
  const last = centres[centres.length - 1]
  return through([{ x: first.x - 6, y: first.y }, ...centres, { x: last.x + 6, y: last.y }])
}

/** A closed loop around the points: above them from left to right, then below them back. */
function lassoAround(points: Point[], margin: number): Point[] {
  const above = points.map((p) => ({ x: p.x, y: p.y - margin }))
  const below = points.map((p) => ({ x: p.x, y: p.y + margin })).reverse()
  const left = { x: points[0].x - margin, y: points[0].y }
  const right = { x: points[points.length - 1].x + margin, y: points[points.length - 1].y }
  return through([left, ...above, right, ...below, left])
}

/** Draws with a pen (Chromium's pen input): it hovers first, then touches and moves. */
async function penStroke(page: Page, points: Point[]): Promise<void> {
  const cdp = await page.context().newCDPSession(page)
  const send = (type: 'mouseMoved' | 'mousePressed' | 'mouseReleased', point: Point, buttons: number, extra = {}) =>
    cdp.send('Input.dispatchMouseEvent', { type, x: point.x, y: point.y, pointerType: 'pen', buttons, ...extra })
  await send('mouseMoved', { x: points[0].x - 20, y: points[0].y }, 0)
  await send('mouseMoved', points[0], 0)
  await send('mousePressed', points[0], 1, { button: 'left', clickCount: 1 })
  for (const point of points.slice(1)) await send('mouseMoved', point, 1)
  await send('mouseReleased', points[points.length - 1], 0, { button: 'left', clickCount: 1 })
  await cdp.detach()
}

/** Draws with one finger. */
async function fingerStroke(page: Page, points: Point[]): Promise<void> {
  const cdp = await page.context().newCDPSession(page)
  const touch = (point: Point) => [{ x: point.x, y: point.y, id: 1 }]
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: touch(points[0]) })
  for (const point of points.slice(1)) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: touch(point) })
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await cdp.detach()
}

async function mouseStroke(page: Page, points: Point[]): Promise<void> {
  await page.mouse.move(points[0].x, points[0].y)
  await page.mouse.down()
  for (const point of points.slice(1)) await page.mouse.move(point.x, point.y)
  await page.mouse.up()
}

const chip = (page: Page) => page.getByTestId('selection')

test('dragging down across staves selects their measures; Shift+click extends without selecting text', async ({
  page,
}) => {
  await showTestScore(page)
  // The flute's whole notes leave the right part of measures 1 and 2 empty.
  const flute = (await staffGroup(page, 1, FLUTE).boundingBox())!
  const right = (await staffGroup(page, 2, RIGHT_HAND).boundingBox())!
  await page.mouse.move(flute.x + flute.width - 12, flute.y + flute.height / 2)
  await page.mouse.down()
  await page.mouse.move(right.x + right.width - 12, right.y + right.height / 2, { steps: 8 })
  await page.mouse.up()
  await expect(chip(page)).toContainText('Sélection : Flûte et Piano main droite, mesures 1–2')
  await expect(staffGroup(page, 2, RIGHT_HAND)).toHaveClass(/selected-range/)
  await expect(staffGroup(page, 2, VIOLAS)).not.toHaveClass(/selected-range/)

  // A click inside the range opens its menu: to select less, clear the selection first.
  const flute2 = (await staffGroup(page, 2, FLUTE).boundingBox())!
  await page.mouse.click(flute2.x + flute2.width - 12, flute2.y + flute2.height / 2)
  await expect(page.getByTestId('radial-menu').locator('button').first()).toBeVisible()
  await page.keyboard.press('Escape')
  await chip(page).getByRole('button').click()

  // Click on the flute's measure 2, then Shift+click on the left hand's measure 3 (both whole notes).
  await page.mouse.click(flute2.x + flute2.width - 12, flute2.y + flute2.height / 2)
  await expect(chip(page)).toContainText('Sélection : Flûte, mesure 2')
  const left = (await staffGroup(page, 3, LEFT_HAND).boundingBox())!
  await page.keyboard.down('Shift')
  await page.mouse.click(left.x + left.width - 12, left.y + left.height / 2)
  await page.keyboard.up('Shift')
  await expect(chip(page)).toContainText('Sélection : Flûte, Piano main droite et Piano main gauche, mesures 2–3')
  expect(await page.evaluate(() => getSelection()?.toString() ?? '')).toBe('')
  await expect(page.getByTestId('score')).toHaveCSS('user-select', 'none')
})

test('Alt+drag with the mouse marks notes; whole measures become a range; Shift adds', async ({ page }) => {
  await showTestScore(page)
  // The first three eighths of the flute's measure 4.
  const centres = await headCentres(page, 4, FLUTE)
  await page.keyboard.down('Alt')
  await mouseStroke(page, through([{ x: centres[0].x - 6, y: centres[0].y }, ...centres.slice(0, 3)]))
  await page.keyboard.up('Alt')
  await expect(chip(page)).toContainText('Sélection : Flûte, mesure 4 : 3 notes')
  await expect(page.getByTestId('stroke')).toHaveCount(0)

  // The whole measure: a range, as if the measure had been clicked.
  await page.keyboard.down('Alt')
  await mouseStroke(page, await acrossMeasure(page, 4, FLUTE))
  await page.keyboard.up('Alt')
  await expect(chip(page)).toContainText('Sélection : Flûte, mesure 4')
  await expect(chip(page)).not.toContainText('notes')

  // With Shift, the piano's right hand in measure 4 is added: a range over both staves.
  await page.keyboard.down('Alt')
  await page.keyboard.down('Shift')
  await mouseStroke(page, await acrossMeasure(page, 4, RIGHT_HAND))
  await page.keyboard.up('Shift')
  await page.keyboard.up('Alt')
  await expect(chip(page)).toContainText('Sélection : Flûte et Piano main droite, mesure 4')
})

test('a pen draws a lasso around notes, without a mode to switch on', async ({ page }) => {
  await showTestScore(page)
  const score = page.getByTestId('score')
  await expect(score).toHaveCSS('touch-action', 'pan-y')
  const centres = await headCentres(page, 3, CELLOS)
  expect(centres).toHaveLength(5)
  await penStroke(page, lassoAround(centres, 12))
  await expect(chip(page)).toContainText('Sélection : Violoncelles, mesure 3 : 5 notes')
  // The pen over the score: it draws instead of scrolling.
  await expect(score).toHaveCSS('touch-action', 'none')
  // A pen tap on the selection opens its menu; once cleared, a pen tap selects one note.
  await penStroke(page, [centres[0]])
  await expect(page.getByTestId('radial-menu').locator('button').first()).toBeVisible()
  await page.keyboard.press('Escape')
  await chip(page).getByRole('button').click()
  await penStroke(page, [centres[0]])
  await expect(chip(page)).toContainText(/Sélection : n\d+ \(Violoncelles, mesure 3 : C3, double croche\)/)
})

const { defaultBrowserType: _chromium, ...pixel } = devices['Pixel 7']

test.describe('on an Android phone', () => {
  test.use(pixel)

  test('in marker mode, a finger marks notes instead of scrolling; a stroke right after adds', async ({ page }) => {
    await showTestScore(page)
    const score = page.getByTestId('score')
    const marker = page.getByRole('button', { name: 'Marqueur' })
    await marker.tap()
    await expect(marker).toHaveAttribute('aria-pressed', 'true')
    await expect(score).toHaveCSS('touch-action', 'none')
    const cellos = await acrossMeasure(page, 4, CELLOS)
    const violas = await acrossMeasure(page, 4, VIOLAS)
    const scrolled = await page.evaluate(() => window.scrollY)
    await fingerStroke(page, violas)
    await expect(chip(page)).toContainText('Sélection : Altos, mesure 4')
    // A second stroke at once, on the cellos: added.
    await fingerStroke(page, cellos)
    await expect(chip(page)).toContainText('Sélection : Altos et Violoncelles, mesure 4')
    expect(await page.evaluate(() => window.scrollY)).toBe(scrolled)

    // Out of marker mode, a finger scrolls again.
    await marker.tap()
    await expect(score).toHaveCSS('touch-action', 'pan-y')
  })
})

test('the settings window: the page behind does not scroll, every checkbox has the same size', async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 500 })
  await showTestScore(page)
  await page.getByTestId('agent-button').click()
  const dialog = page.getByRole('dialog', { name: 'Réglages' })
  await expect(dialog).toBeVisible()
  // The page behind, scrolled down a little.
  await page.evaluate(() => document.documentElement.scrollTo({ top: 200, behavior: 'instant' }))
  const box = (await dialog.boundingBox())!
  // Scrolling the window's content, past its end, then on the backdrop.
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  for (let i = 0; i < 6; i++) await page.mouse.wheel(0, 800)
  await page.mouse.move(5, 250)
  await page.mouse.wheel(0, 800)
  await page.waitForTimeout(200)
  expect(await page.evaluate(() => scrollY)).toBe(200)
  expect(await dialog.getByTestId('settings-body').evaluate((element) => element.scrollTop)).toBeGreaterThan(0)

  const sizes = await dialog
    .locator('input[type="checkbox"]')
    .evaluateAll((boxes) => boxes.map((b) => `${b.getBoundingClientRect().width}×${b.getBoundingClientRect().height}`))
  expect(sizes.length).toBeGreaterThan(3)
  expect(new Set(sizes)).toEqual(new Set(['18×18']))

  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await page.mouse.wheel(0, 100)
  await expect.poll(() => page.evaluate(() => scrollY)).toBe(300)
})
