import { type CDPSession, devices, expect, type Locator, type Page, test } from '@playwright/test'
import { CORPUS } from '../src/corpus/commands'
import { buildTestScore } from '../src/engine/fixtures/testScore'

// The device's browser type is the project's (Chromium); keep only its screen and touch settings.
const { defaultBrowserType: _, ...pixel } = devices['Pixel 7']
test.use(pixel)

const score = buildTestScore()
const firstFluteHead = (score.staves[0].measures[0].events[0] as { heads: { id: string }[] }).heads[0].id

async function center(locator: Locator): Promise<{ x: number; y: number }> {
  const box = (await locator.boundingBox())!
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}

/** Real touch input (touch-action, long press, scrolling), which Playwright's touchscreen lacks for drags. */
async function touchDrag(page: Page, from: { x: number; y: number }, to: { x: number; y: number }, holdMs: number) {
  const cdp: CDPSession = await page.context().newCDPSession(page)
  const point = (p: { x: number; y: number }) => [{ x: Math.round(p.x), y: Math.round(p.y) }]
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: point(from) })
  await page.waitForTimeout(holdMs)
  const steps = 12
  for (let i = 1; i <= steps; i++) {
    const p = { x: from.x + ((to.x - from.x) * i) / steps, y: from.y + ((to.y - from.y) * i) / steps }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: point(p) })
    await page.waitForTimeout(16)
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
}

/** The staff group of a staff (0-based) in a measure (1-based) of the rendered score. */
const staffIn = (page: Page, measure: number, staff: number) =>
  page
    .getByTestId('score')
    .locator('g.measure')
    .nth(measure - 1)
    .locator('> g.staff')
    .nth(staff)

async function openTestScore(page: Page): Promise<void> {
  await page.goto('/')
  await page.getByRole('button', { name: 'Menu' }).click()
  await page.getByRole('button', { name: 'Partition de test' }).click()
  await expect(page.getByTestId('score').locator('g.note').first()).toBeVisible({ timeout: 30_000 })
}

test('keeps the command bar at the bottom and the secondary actions in a menu', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByRole('button', { name: 'Partition de test' })).toBeHidden()
  await page.getByRole('button', { name: 'Menu' }).click()
  await expect(page.getByRole('button', { name: 'Partition de test' })).toBeVisible()
  await page.getByRole('button', { name: 'Partition de test' }).click()
  await expect(page.getByRole('button', { name: 'Partition de test' })).toBeHidden()

  const input = page.getByRole('textbox', { name: 'Commande' })
  const viewport = page.viewportSize()!
  const box = (await input.boundingBox())!
  expect(box.y + box.height).toBeGreaterThan(viewport.height - 80)
  // Still at the bottom after scrolling the score.
  await page.mouse.wheel(0, 2000)
  await expect.poll(async () => (await input.boundingBox())!.y).toBeGreaterThan(viewport.height - 140)
})

test('tapping a note selects it', async ({ page }) => {
  await openTestScore(page)
  await page.touchscreen.tap(
    ...(Object.values(await center(page.locator(`[id="${firstFluteHead}"] .notehead`))) as [number, number]),
  )
  await expect(page.getByTestId('selection')).toContainText('Flûte, mesure 1 : G5, ronde')
})

test('a long press then a drag selects measures across systems', async ({ page }) => {
  await openTestScore(page)
  // On a phone each measure is on its own system: measures 1 and 2 are one above the other.
  const first = staffIn(page, 1, 2)
  const second = staffIn(page, 2, 2)
  const start = await center(first)
  const end = await center(second)
  expect(end.y - start.y).toBeGreaterThan(200)
  const scrollBefore = await page.evaluate(() => scrollY)
  await touchDrag(page, start, end, 700)
  await expect(page.getByTestId('selection')).toContainText('Violoncelles, mesures 1–2')
  expect(await page.evaluate(() => scrollY)).toBe(scrollBefore)
})

test('a quick vertical swipe scrolls instead of selecting', async ({ page }) => {
  await openTestScore(page)
  const start = await center(staffIn(page, 2, 1))
  await touchDrag(page, start, { x: start.x, y: start.y - 300 }, 0)
  await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(50)
  await expect(page.getByTestId('selection')).toHaveCount(0)
})

test('the history is a drawer showing the last summary', async ({ page }) => {
  await page.goto('/?provider=scripted')
  for (const entry of CORPUS.slice(0, 2)) {
    await page.getByRole('textbox', { name: 'Commande' }).fill(entry.command)
    await page.getByRole('button', { name: 'Envoyer' }).click()
    await expect(page.getByTestId('history-toggle')).toContainText(`(${CORPUS.indexOf(entry) + 1})`)
  }
  const items = page.getByTestId('history-item')
  await expect(items).toHaveCount(1)
  await expect(items.first()).toContainText(CORPUS[1].reference!.summary)
  await page.getByTestId('history-toggle').click()
  await expect(items).toHaveCount(2)
  await expect(items.first()).toContainText(CORPUS[0].reference!.summary)
})

test('exporting shares the MusicXML file on a phone', async ({ page }) => {
  // Headless Chromium has no share sheet: record what the app would share.
  await page.addInitScript(() => {
    const shared: { name: string; type: string; size: number }[] = []
    Object.assign(window, { shared })
    Object.assign(navigator, {
      canShare: (data: ShareData) => !!data.files?.length,
      share: async (data: ShareData) => {
        for (const file of data.files ?? []) shared.push({ name: file.name, type: file.type, size: file.size })
      },
    })
  })
  await openTestScore(page)
  await page.getByRole('button', { name: 'Exporter MusicXML' }).click()
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { shared: { name: string }[] }).shared))
    .toEqual([expect.objectContaining({ name: 'Partition-de-test-jalon-1.musicxml' })])
})
