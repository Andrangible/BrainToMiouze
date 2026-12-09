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

  test('a second tap opens it on the note; pitch, insert, duration and erase without the model', async ({ page }) => {
    await showTestScore(page)
    // The first tap only selects; a tap on the selection opens the menu.
    await tap(page, firstHead(page))
    await expect(chip(page)).toContainText('Flûte, mesure 1 : G5, ronde')
    await expect(menu(page)).toHaveCount(0)
    await tap(page, firstHead(page))
    await expect(menu(page).locator('button').first()).toBeVisible()
    await expect(menu(page)).toHaveAttribute('data-level', 'root')

    // Pitch: the sub-menu stays open, the note stays selected.
    await item(page, 'pitch').tap()
    await expect(menu(page)).toHaveAttribute('data-level', 'pitch')
    await item(page, 'up-semitone').tap()
    await expect(chip(page)).toContainText('Ab5, ronde')
    await item(page, 'down-octave').tap()
    await expect(chip(page)).toContainText('Ab4, ronde')
    // A run of pitch moves on the same note: one entry, undone at once.
    await expect(items(page).last()).toContainText('Hauteur : −1 octave +1 demi-ton')
    await expect(items(page).last()).toContainText('Déplacé : −1 octave +1 demi-ton → la♭4 (Flûte, mesures 1–2)')
    await expect(items(page).last()).toContainText('menu')
    await page.getByRole('button', { name: 'Annuler', exact: true }).tap()
    await expect(chip(page)).toContainText('G5, ronde')
    await expect(page.getByTestId('score').locator('.changed')).toHaveCount(0)

    // Insert a quarter after: after the whole tied note (measure 3), selected, with the pitch of the selected one.
    await tap(page, firstHead(page))
    await item(page, 'note').tap()
    await expect(item(page, 'where')).toHaveAttribute('aria-label', /après/)
    await item(page, 'quarter').tap()
    await expect(items(page).last()).toContainText('Noire sol5 insérée après (Flûte, mesure 3)')
    await expect(chip(page)).toContainText('G5, noire')
    await expect(item(page, 'quarter')).toHaveClass(/current/)

    // Before / after is remembered.
    await item(page, 'where').tap()
    await expect(item(page, 'where')).toHaveAttribute('aria-label', /avant/)
    await item(page, 'back').tap()

    // Duration: the current value is marked; longer overwrites what follows; the dot is added.
    await item(page, 'duration').tap()
    await expect(menu(page)).toHaveAttribute('data-level', 'duration')
    await expect(item(page, 'duration-quarter')).toHaveClass(/current/)
    await item(page, 'duration-half').tap()
    await expect(items(page).last()).toContainText('Durée : blanche (Flûte, mesure 3)')
    await expect(chip(page)).toContainText('G5, blanche')
    await expect(item(page, 'duration-half')).toHaveClass(/current/)
    await item(page, 'dot').tap()
    await expect(items(page).last()).toContainText('Point ajouté (Flûte, mesure 3)')
    await expect(item(page, 'dot')).toHaveClass(/current/)
    await expect(item(page, 'dot')).toHaveAttribute('aria-label', 'Retirer le point')
    await item(page, 'back').tap()

    // Erase: the menu closes, the note becomes a rest.
    await item(page, 'delete').tap()
    await expect(menu(page)).toHaveCount(0)
    await expect(items(page).last()).toContainText('Effacé (Flûte, mesure 3) : silences à la place')

    await page.reload()
    await page.getByTestId('score').locator('g.note').first().waitFor({ timeout: 30_000 })
    await tap(page, firstHead(page))
    await tap(page, firstHead(page))
    await item(page, 'rest').tap()
    await expect(item(page, 'where')).toHaveAttribute('aria-label', /avant/)
  })

  test('a tap elsewhere on the score closes it and clears the selection; a failure is explained', async ({ page }) => {
    await showTestScore(page)
    // A whole-measure rest: nothing to move.
    const rest = page.getByTestId('score').locator('g.mRest, g.rest').first()
    await tap(page, rest)
    await tap(page, rest)
    await expect(menu(page).locator('button').first()).toBeVisible()
    await item(page, 'pitch').tap()
    await item(page, 'up-semitone').tap()
    await expect(items(page).last()).toContainText('aucune note')

    // The bars work as usual: the menu closes, the selection stays.
    await page.getByRole('textbox').first().tap()
    await expect(menu(page)).toHaveCount(0)
    await expect(chip(page)).toHaveCount(1)

    // Elsewhere on the score: the menu closes, nothing is selected.
    await tap(page, rest)
    await expect(menu(page).locator('button').first()).toBeVisible()
    await tap(page, firstHead(page))
    await expect(menu(page)).toHaveCount(0)
    await expect(chip(page)).toHaveCount(0)
    // The next tap selects again.
    await tap(page, firstHead(page))
    await expect(chip(page)).toContainText('G5, ronde')
    await expect(menu(page)).toHaveCount(0)
  })
})

test.describe('radial menu with a mouse and a keyboard', () => {
  test('a click selects, a second click or a right click opens it; arrows and Delete work alone', async ({ page }) => {
    await showTestScore(page)
    await click(page, firstHead(page))
    await expect(chip(page)).toContainText('G5, ronde')
    await expect(menu(page)).toHaveCount(0)

    await page.keyboard.press('ArrowUp')
    await expect(chip(page)).toContainText('Ab5, ronde')
    await page.keyboard.press('Control+ArrowDown')
    await expect(chip(page)).toContainText('Ab4, ronde')
    // The two moves were one step.
    await page.keyboard.press('Control+z')
    await expect(chip(page)).toContainText('G5, ronde')

    await click(page, firstHead(page), 'right')
    await expect(menu(page).locator('button').first()).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(menu(page)).toHaveCount(0)
    await click(page, firstHead(page))
    await expect(menu(page).locator('button').first()).toBeVisible()
    await page.keyboard.press('Escape')

    // Arrows in the command bar stay with the text.
    await page.getByRole('textbox').first().click()
    await page.keyboard.press('ArrowUp')
    await expect(chip(page)).toContainText('G5, ronde')

    await click(page, firstHead(page))
    await page.keyboard.press('Delete')
    await expect(items(page).last()).toContainText('Effacer la sélection')
  })
})

test('the toolbar and the history stay on screen while the score scrolls', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 600 })
  await showTestScore(page)
  await page.mouse.wheel(0, 2000)
  await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(100)
  const toolbar = (await page.locator('header.toolbar').boundingBox())!
  expect(toolbar.y).toBe(0)
  const history = (await page.getByRole('complementary', { name: 'Historique des commandes' }).boundingBox())!
  expect(history.y).toBeGreaterThanOrEqual(toolbar.height)
  expect(history.y).toBeLessThan(toolbar.height + 40)
})

test.describe('history on a phone', () => {
  test.use(pixel)

  test('stays above the command bar while the score scrolls', async ({ page }) => {
    await showTestScore(page)
    const history = page.getByRole('complementary', { name: 'Historique des commandes' })
    const bar = (await page.locator('form.command-bar').boundingBox())!
    const box = (await history.boundingBox())!
    expect(box.y + box.height).toBeLessThanOrEqual(bar.y)
    expect(box.y + box.height).toBeGreaterThan(bar.y - 20)
    expect((await page.locator('header.toolbar').boundingBox())!.y).toBe(0)
  })
})
