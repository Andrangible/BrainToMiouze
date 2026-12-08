import { devices, expect, type Locator, test, type Page } from '@playwright/test'
import { openTestScore } from './helpers'

// The test score is in C minor; its flute starts with a G5 whole note (measure 1).
const menu = (page: Page) => page.getByTestId('radial-menu')
const item = (page: Page, key: string) => menu(page).locator(`[data-key="${key}"]`)
const items = (page: Page) => page.getByTestId('history-item')
const chip = (page: Page) => page.getByTestId('selection')

async function showTestScore(page: Page): Promise<void> {
  await page.goto('/')
  await openTestScore(page)
  await page.getByTestId('score').locator('g.note').first().waitFor({ timeout: 30_000 })
}

const firstHead = (page: Page) => page.getByTestId('score').locator('g.note .notehead').first()

/** The centre of an element of the score, scrolled to the middle of the screen (the command bar covers the bottom). */
async function centre(locator: Locator): Promise<{ x: number; y: number }> {
  await locator.evaluate((element) => element.scrollIntoView({ block: 'center' }))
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

test.describe('radial menu on a touch screen', () => {
  test.use(pixel)

  test('a tap opens it on the note; pitch, insert and erase without the model, each undoable', async ({ page }) => {
    await showTestScore(page)
    await tap(page, firstHead(page))
    await expect(chip(page)).toContainText('Flûte, mesure 1 : G5, ronde')
    await expect(menu(page).locator('button').first()).toBeVisible()
    await expect(menu(page)).toHaveAttribute('data-level', 'root')

    // Pitch: the sub-menu stays open, the note stays selected.
    await item(page, 'pitch').tap()
    await expect(menu(page)).toHaveAttribute('data-level', 'pitch')
    await item(page, 'up-semitone').tap()
    await expect(chip(page)).toContainText('Ab5, ronde')
    await item(page, 'down-octave').tap()
    await expect(chip(page)).toContainText('Ab4, ronde')
    await expect(items(page).last()).toContainText('Descendre d’une octave')
    await expect(items(page).last()).toContainText('Descendu d’une octave → la♭4 (Flûte, mesures 1–2)')
    await expect(items(page).last()).toContainText('menu')

    // Undo is the usual one: back to A♭5.
    await page.getByRole('button', { name: 'Annuler', exact: true }).tap()
    await expect(page.getByTestId('score').locator('.changed')).toHaveCount(0)

    // Insert a quarter after: after the whole tied note (measure 3), selected, with the pitch of the selected one.
    await tap(page, firstHead(page))
    await item(page, 'note').tap()
    await expect(item(page, 'where')).toContainText('Après')
    await item(page, 'quarter').tap()
    await expect(items(page).last()).toContainText('Noire la♭5 insérée après (Flûte, mesure 3)')
    await expect(chip(page)).toContainText('Ab5, noire')
    await expect(item(page, 'quarter')).toHaveClass(/current/)

    // Before / after is remembered.
    await item(page, 'where').tap()
    await expect(item(page, 'where')).toContainText('Avant')
    await item(page, 'back').tap()

    // Erase: the menu closes, the note becomes a rest.
    await item(page, 'delete').tap()
    await expect(menu(page)).toHaveCount(0)
    await expect(items(page).last()).toContainText('Effacé (Flûte, mesure 3) : silences à la place')

    await page.reload()
    await page.getByTestId('score').locator('g.note').first().waitFor({ timeout: 30_000 })
    await tap(page, firstHead(page))
    await item(page, 'rest').tap()
    await expect(item(page, 'where')).toContainText('Avant')
  })

  test('a tap outside closes it; a failure is explained', async ({ page }) => {
    await showTestScore(page)
    // A whole-measure rest: nothing to move.
    const rest = page.getByTestId('score').locator('g.mRest, g.rest').first()
    await tap(page, rest)
    await expect(menu(page).locator('button').first()).toBeVisible()
    await item(page, 'pitch').tap()
    await item(page, 'up-semitone').tap()
    await expect(items(page).last()).toContainText('aucune note')
    await page.getByRole('textbox').first().tap()
    await expect(menu(page)).toHaveCount(0)
  })
})

test.describe('radial menu with a mouse and a keyboard', () => {
  test('a click selects without the menu, a right click opens it; arrows and Delete work alone', async ({ page }) => {
    await showTestScore(page)
    await click(page, firstHead(page))
    await expect(chip(page)).toContainText('G5, ronde')
    await expect(menu(page)).toHaveCount(0)

    await page.keyboard.press('ArrowUp')
    await expect(chip(page)).toContainText('Ab5, ronde')
    await page.keyboard.press('Control+ArrowDown')
    await expect(chip(page)).toContainText('Ab4, ronde')
    await page.keyboard.press('Control+z')
    await expect(chip(page)).toContainText('Ab5, ronde')

    await click(page, firstHead(page), 'right')
    await expect(menu(page).locator('button').first()).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(menu(page)).toHaveCount(0)

    // Arrows in the command bar stay with the text.
    await page.getByRole('textbox').first().click()
    await page.keyboard.press('ArrowUp')
    await expect(chip(page)).toContainText('Ab5, ronde')

    await click(page, firstHead(page))
    await page.keyboard.press('Delete')
    await expect(items(page).last()).toContainText('Effacer la sélection')
  })
})
