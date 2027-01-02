import { devices, expect, type Locator, type Page, test } from '@playwright/test'
import { buildTestScore } from '../src/engine/fixtures/testScore'
import { openTestScore } from './helpers'

// Copy, cut and paste of the radial menu and the keyboard, without the model.
const menu = (page: Page) => page.getByTestId('radial-menu')
const item = (page: Page, key: string) => menu(page).locator(`[data-key="${key}"]`)
const last = (page: Page) => page.getByTestId('history-item').last()
const chip = (page: Page) => page.getByTestId('selection')
const notice = (page: Page) => page.getByTestId('export-notice')
const settled = (page: Page) => page.waitForFunction(() => document.getAnimations().length === 0)

const fixture = buildTestScore()
const flute = fixture.staves[0]
const cello = fixture.staves.find((staff) => staff.instrument === 'cello')!

/** A note or rest of the fixture: its element in the score (the notehead of a note). */
function element(page: Page, staff: typeof flute, measure: number, index: number): Locator {
  const event = staff.measures[measure - 1].events[index]
  return event.kind === 'note'
    ? page.locator(`[id="${event.heads[0].id}"] .notehead`).first()
    : page.locator(`[id="${event.id}"]`)
}

async function showTestScore(page: Page): Promise<void> {
  await page.goto('/')
  await openTestScore(page)
  await page.getByTestId('score').locator('g.note').first().waitFor({ timeout: 30_000 })
}

async function centre(locator: Locator): Promise<{ x: number; y: number }> {
  await locator.evaluate((node) => node.scrollIntoView({ block: 'center' }))
  const box = (await locator.boundingBox())!
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}

async function tap(page: Page, locator: Locator): Promise<void> {
  const { x, y } = await centre(locator)
  await page.touchscreen.tap(x, y)
}

async function click(page: Page, locator: Locator, button: 'left' | 'right' = 'left'): Promise<void> {
  const { x, y } = await centre(locator)
  await page.mouse.click(x, y, { button })
}

const { defaultBrowserType: _chromium, ...pixel } = devices['Pixel 7']
const { defaultBrowserType: _small, ...small } = devices['Galaxy S8']

/** Every button of the open ring is on the screen, between the bars, and none covers another. */
async function expectRingUsable(page: Page): Promise<void> {
  await settled(page)
  const top = (await page.locator('.top').boundingBox())!
  const bottom = (await page.locator('.bottom').boundingBox())!
  const buttons = await menu(page).locator('button:not(.behind)').all()
  const boxes = await Promise.all(buttons.map(async (button) => (await button.boundingBox())!))
  const { width } = page.viewportSize()!
  for (const [i, box] of boxes.entries()) {
    expect(box.x).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width).toBeLessThanOrEqual(width)
    expect(box.y).toBeGreaterThanOrEqual(top.y + top.height)
    expect(box.y + box.height).toBeLessThanOrEqual(bottom.y)
    for (const other of boxes.slice(i + 1)) {
      const dx = box.x + box.width / 2 - (other.x + other.width / 2)
      const dy = box.y + box.height / 2 - (other.y + other.height / 2)
      expect(Math.hypot(dx, dy)).toBeGreaterThanOrEqual((box.width + other.width) / 2)
    }
  }
}

for (const [name, device] of [
  ['a phone', pixel],
  ['a small phone', small],
] as const) {
  test.describe(`on ${name}`, () => {
    test.use(device)

    test('copies a note and pastes it on another staff, by touch alone', async ({ page }) => {
      await showTestScore(page)
      const source = element(page, flute, 1, 0)
      await tap(page, source)
      await tap(page, source)
      await expect(item(page, 'clipboard')).toBeVisible()
      await expectRingUsable(page)
      await item(page, 'clipboard').tap()
      // Nothing to paste yet.
      await expect(item(page, 'copy')).toBeVisible()
      await expect(item(page, 'paste')).toHaveCount(0)
      await item(page, 'copy').tap()

      // The menu closes, the copy is told, and nothing enters the history.
      await expect(menu(page)).toHaveCount(0)
      await expect(notice(page)).toContainText('Copié : 1 note (Flûte, mesure 1). Choisissez où coller.')
      await expect(page.getByTestId('history-item')).toHaveCount(0)

      // One tap chooses the place, a second one opens its menu.
      const target = element(page, cello, 2, 0)
      await tap(page, target)
      await expect(chip(page)).toContainText(`${cello.name}, mesure 2`)
      await tap(page, target)
      await item(page, 'clipboard').tap()
      await expect(item(page, 'paste')).toHaveAttribute('aria-label', /^Coller 1 note/)
      await expectRingUsable(page)
      await item(page, 'paste').tap()
      await expect(menu(page)).toHaveCount(0)
      // « Choisissez où coller » goes once it is done.
      await expect(notice(page)).toHaveCount(0)
      await expect(last(page)).toContainText('Coller')
      await expect(last(page)).toContainText(`Collé : 1 note → ${cello.name}`)
      await expect(last(page)).toContainText('menu')
      await expect(page.getByTestId('score').locator('.changed')).not.toHaveCount(0)
      await page.getByRole('button', { name: 'Annuler', exact: true }).tap()
      await expect(page.getByTestId('score').locator('.changed')).toHaveCount(0)
    })
  })
}

test.describe('with a mouse and a keyboard', () => {
  test('copies, cuts and pastes with Ctrl+C, Ctrl+X and Ctrl+V', async ({ page }) => {
    await showTestScore(page)
    const source = element(page, cello, 1, 0)
    await click(page, source)
    await page.keyboard.press('Control+c')
    await expect(notice(page)).toContainText(`(${cello.name}, mesure 1)`)
    await expect(page.getByTestId('history-item')).toHaveCount(0)

    // Without a place, it asks for one.
    await page.keyboard.press('Escape')
    await chip(page).getByRole('button').click()
    await expect(chip(page)).toHaveCount(0)
    await page.locator('body').click({ position: { x: 2, y: 200 } })
    await page.keyboard.press('Control+v')
    await expect(notice(page)).toContainText('Choisissez où coller')

    await click(page, element(page, flute, 3, 0))
    await page.keyboard.press('Control+v')
    await expect(last(page)).toContainText('→ Flûte, mesure 3')
    // The pasted notes are selected: cut, they leave rests, and can go elsewhere.
    await page.keyboard.press('Control+x')
    await expect(last(page)).toContainText('Couper')
    await expect(last(page)).toContainText('silences à la place')
    await page.keyboard.press('Control+z')
    await page.keyboard.press('Control+z')
    await expect(page.getByTestId('score').locator('.changed')).toHaveCount(0)

    // In the command bar, the shortcuts are those of the text.
    const entries = await page.getByTestId('history-item').count()
    const field = page.getByRole('textbox', { name: /commande/i }).first()
    await field.fill('ajoute un alto')
    await field.press('Control+a')
    await field.press('Control+x')
    await field.press('Control+v')
    await expect(field).toHaveValue('ajoute un alto')
    await expect(page.getByTestId('history-item')).toHaveCount(entries)
  })

  test('inserts a copied measure from the menu, and remembers the mode', async ({ page }) => {
    await showTestScore(page)
    const measures = () => page.getByTestId('score').locator('g.measure').count()
    const before = await measures()
    // A blank of the flute's first measure, away from its notes: the measure.
    const box = (await page.locator('g.measure').first().locator('g.staff').first().boundingBox())!
    const blank = { x: box.x + box.width * 0.8, y: box.y + box.height / 2 }
    await page.mouse.click(blank.x, blank.y)
    await expect(chip(page)).toContainText('Flûte, mesure 1')
    await page.mouse.click(blank.x, blank.y, { button: 'right' })
    await item(page, 'clipboard').click()
    await item(page, 'copy').click()
    await expect(notice(page)).toContainText('Copié : 1 mesure (Flûte)')

    await page.mouse.click(blank.x, blank.y, { button: 'right' })
    await item(page, 'clipboard').click()
    await expect(item(page, 'paste')).toHaveAttribute('aria-label', /^Coller 1 mesure \(Flûte\)/)
    await item(page, 'mode').click()
    await expect(item(page, 'mode')).toHaveAttribute('aria-label', /insérer/)
    await item(page, 'paste').click()
    await expect(last(page)).toContainText('Coller (en insérant)')
    await expect(last(page)).toContainText('la suite est décalée')
    await expect.poll(measures).toBeGreaterThanOrEqual(before)
    // Ctrl+V follows the mode of the menu.
    await page.keyboard.press('Control+v')
    await expect(last(page)).toContainText('Coller (en insérant)')
  })
})
