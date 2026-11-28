import { expect, test } from '@playwright/test'

type Played = { instrument: string; midi: number; time: number }[]
const played = (page: import('@playwright/test').Page) =>
  page.evaluate(() => (window as unknown as { __played?: Played }).__played ?? [])

test('plays the score, then from the selected measure', async ({ page }) => {
  await page.goto('/?player=fake')
  await page.getByRole('button', { name: 'Partition de test' }).click()
  await page.getByTestId('score').locator('g.note').first().waitFor({ timeout: 30_000 })

  await page.getByRole('button', { name: '▶ Écouter' }).click()
  await expect(page.getByRole('button', { name: '▶ Écouter' })).toBeVisible()
  const all = await played(page)
  expect(new Set(all.map((n) => n.instrument))).toEqual(new Set(['flute', 'piano', 'viola', 'cello']))
  expect(all[0].time).toBe(0)

  // Select measure 4 of the flute: listening starts there.
  const measure = page.getByTestId('score').locator('g.measure').nth(3)
  const staff = measure.locator('> g.staff').first()
  const box = (await staff.boundingBox())!
  await page.mouse.click(box.x + box.width - 6, box.y + box.height / 2)
  await expect(page.getByTestId('selection')).toContainText('Flûte, mesure 4')
  await page.getByRole('button', { name: '▶ Écouter' }).click()
  await expect.poll(async () => (await played(page)).length).toBeLessThan(all.length)
  expect((await played(page))[0].time).toBe(0)
})
