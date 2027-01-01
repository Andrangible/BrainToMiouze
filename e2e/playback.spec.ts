import { expect, test } from '@playwright/test'
import { openTestScore } from './helpers'

type Played = { instrument: string; midi: number; time: number; duration: number }[]
const played = (page: import('@playwright/test').Page) =>
  page.evaluate(() => (window as unknown as { __played?: Played }).__played ?? [])

test('plays the score, then from the selected measure', async ({ page }) => {
  await page.goto('/?player=fake')
  await openTestScore(page)
  await page.getByTestId('score').locator('g.note').first().waitFor({ timeout: 30_000 })

  await page.getByRole('button', { name: 'Écouter' }).click()
  await expect(page.getByRole('button', { name: 'Écouter' })).toBeVisible()
  const all = await played(page)
  expect(new Set(all.map((n) => n.instrument))).toEqual(new Set(['flute', 'piano', 'viola', 'cello']))
  expect(all[0].time).toBe(0)

  // Select measure 4 of the flute: listening starts there.
  const measure = page.getByTestId('score').locator('g.measure').nth(3)
  const staff = measure.locator('> g.staff').first()
  const box = (await staff.boundingBox())!
  await page.mouse.click(box.x + box.width - 6, box.y + box.height / 2)
  await expect(page.getByTestId('selection')).toContainText('Flûte, mesure 4')
  await page.getByRole('button', { name: 'Écouter' }).click()
  await expect.poll(async () => (await played(page)).length).toBeLessThan(all.length)
  expect((await played(page))[0].time).toBe(0)
})

/** Sets the tempo in the panel of the ♩ button (the count-in stays as it is). */
async function setTempo(page: import('@playwright/test').Page, tempo: number) {
  await page.getByRole('button', { name: 'Décompte', exact: true }).click({ button: 'right' })
  const field = page.getByTestId('tempo-panel').getByRole('spinbutton', { name: 'Tempo' })
  await field.fill(String(tempo))
  await field.press('Enter')
  await page.keyboard.press('Escape')
}

const end = (notes: Played) => Math.max(...notes.map((n) => n.time + n.duration))

test('plays at the tempo of the ♩ button, without the count-in', async ({ page }) => {
  await page.goto('/?player=fake')
  await openTestScore(page)
  await page.getByTestId('score').locator('g.note').first().waitFor({ timeout: 30_000 })
  await page.getByRole('button', { name: 'Écouter' }).click()
  await expect.poll(async () => (await played(page)).length).toBeGreaterThan(0)
  const at90 = await played(page)
  await expect(page.getByRole('button', { name: 'Écouter' })).toBeVisible()

  await setTempo(page, 180)
  const countIn = page.getByRole('button', { name: 'Décompte', exact: true })
  await expect(countIn).toHaveAttribute('aria-pressed', 'false')
  await page.getByRole('button', { name: 'Écouter' }).click()
  await expect.poll(async () => end(await played(page))).toBeCloseTo(end(at90) / 2, 3)
  expect((await played(page)).length).toBe(at90.length)
})

test('a tempo changed while listening: goes on from the same place', async ({ page }) => {
  await page.goto('/?player=fake-timed')
  await openTestScore(page)
  await page.getByTestId('score').locator('g.note').first().waitFor({ timeout: 30_000 })
  await setTempo(page, 60)
  await page.getByRole('button', { name: 'Écouter' }).click()
  await expect.poll(async () => (await played(page)).length).toBeGreaterThan(0)
  const before = await played(page)
  await page.waitForTimeout(1500)
  await setTempo(page, 120)
  await expect.poll(async () => (await played(page)).length).toBeLessThan(before.length)
  const after = await played(page)
  // Twice as fast, without what was already played (at least 1.5 s at 60).
  expect(end(after)).toBeLessThan((end(before) - 1.5) / 2 + 0.01)
  expect(end(after)).toBeGreaterThan(end(before) / 4)
  const stop = page.getByRole('button', { name: 'Arrêter l’écoute' })
  await expect(stop).toBeVisible()
  await stop.click()

  // Stopped: another tempo does not start it again.
  await setTempo(page, 90)
  await page.waitForTimeout(500)
  await expect(page.getByRole('button', { name: 'Écouter' })).toBeVisible()
  expect(await played(page)).toEqual(after)
})
