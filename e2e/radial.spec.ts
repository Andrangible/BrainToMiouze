import { devices, expect, type Locator, test, type Page } from '@playwright/test'
import { buildTestScore } from '../src/engine/fixtures/testScore'
import { voiceEvents } from '../src/engine/voices'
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

/** Waits for the buttons to finish appearing (they grow out of the centre of the ring). */
const settled = (page: Page) => page.waitForFunction(() => document.getAnimations().length === 0)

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

/** A finger held on an element for a while (Playwright's touch screen only taps). */
async function longPress(page: Page, locator: Locator, ms = 800): Promise<void> {
  const box = (await locator.boundingBox())!
  const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] })
  await page.waitForTimeout(ms)
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await cdp.detach()
}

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

  test('a sub-menu opens around its button; nudge and insert or overwrite', async ({ page }) => {
    await showTestScore(page)
    await tap(page, firstHead(page))
    await tap(page, firstHead(page))
    await expect(menu(page).locator('button').first()).toBeVisible()
    const middle = async (locator: Locator) => {
      const box = (await locator.boundingBox())!
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
    }

    // The sub-menu opens around the button that opened it (moved in to stay on the narrow screen).
    await settled(page)
    const nudgeButton = await middle(item(page, 'nudge'))
    await item(page, 'nudge').tap()
    await expect(menu(page)).toHaveAttribute('data-level', 'nudge')
    await settled(page)
    const back = await middle(item(page, 'back'))
    expect(Math.hypot(back.x - nudgeButton.x, back.y - nudgeButton.y)).toBeLessThan(100)

    // The root ring stays behind, faded.
    await expect(item(page, 'pitch')).toHaveClass(/behind/)
    await expect(item(page, 'nudge-later')).not.toHaveClass(/behind/)

    // The value starts from the selected note (a whole note); a tap goes to the next one.
    await expect(item(page, 'nudge-value')).toHaveAttribute('aria-label', /ronde/)
    await item(page, 'nudge-value').tap()
    await item(page, 'nudge-value').tap()
    await expect(item(page, 'nudge-value')).toHaveAttribute('aria-label', /noire/)
    // A quarter later, writing over what follows (default); the note stays selected.
    await expect(item(page, 'mode')).toHaveAttribute('aria-label', /écraser/)
    await item(page, 'nudge-later').tap()
    await expect(items(page).last()).toContainText('Décalé d’une noire plus tard (Flûte')
    await expect(chip(page)).toContainText('G5')

    // An eighth earlier, in insert mode: a new step; twice: still one step, a quarter in all.
    await item(page, 'nudge-value').tap()
    await expect(item(page, 'nudge-value')).toHaveAttribute('aria-label', /croche/)
    await item(page, 'mode').tap()
    await expect(item(page, 'mode')).toHaveAttribute('aria-label', /insérer/)
    await item(page, 'nudge-earlier').tap()
    await expect(items(page).last()).toContainText('Décaler d’une croche plus tôt (en insérant)')
    const count = await items(page).count()
    await item(page, 'nudge-earlier').tap()
    await expect(items(page).last()).toContainText('Décaler d’une noire plus tôt (en insérant)')
    await expect(items(page).last()).toContainText('Décalé d’une noire plus tôt (Flûte')
    expect(await items(page).count()).toBe(count)

    // A button of the faded ring only closes the sub-menu, without its action.
    const entries = await items(page).count()
    await item(page, 'delete').tap()
    await expect(menu(page)).toHaveAttribute('data-level', 'root')
    await expect(item(page, 'pitch')).not.toHaveClass(/behind/)
    expect(await items(page).count()).toBe(entries)
    // The center leads back too.
    await item(page, 'pitch').tap()
    await item(page, 'back').tap()
    await expect(menu(page)).toHaveAttribute('data-level', 'root')
    // Each sub-menu has its own mode.
    await item(page, 'duration').tap()
    await expect(item(page, 'mode')).toHaveAttribute('aria-label', /écraser/)
    await item(page, 'back').tap()
    await item(page, 'note').tap()
    await expect(item(page, 'mode')).toHaveAttribute('aria-label', /insérer/)
    await item(page, 'mode').tap()
    await item(page, 'eighth').tap()
    await expect(items(page).last()).toContainText('Insérer une croche après (en écrasant)')

    await page.reload()
    await page.getByTestId('score').locator('g.note').first().waitFor({ timeout: 30_000 })
    await tap(page, firstHead(page))
    await tap(page, firstHead(page))
    await item(page, 'nudge').tap()
    // The mode is kept; the value starts again from the selection (its first note, as the chip names it).
    const value = /G5, ([a-z]+)/.exec((await chip(page).textContent()) ?? '')![1]
    await expect(item(page, 'nudge-value')).toHaveAttribute('aria-label', new RegExp(`^Décaler d’une ${value} `))
    await expect(item(page, 'mode')).toHaveAttribute('aria-label', /insérer/)
  })

  test('the arrows move the selection with the menu open, in a sub-menu too', async ({ page }) => {
    await showTestScore(page)
    const score = buildTestScore()
    const left = score.staves.find((staff) => staff.name === 'Piano main gauche')!
    const [first, second] = left.measures[0].events.filter((event) => event.kind === 'note')
    const head = page.getByTestId('score').locator(`[id="${first.heads[0].id}"] .notehead`).first()
    await tap(page, head)
    await tap(page, head)
    await expect(menu(page).locator('button').first()).toBeVisible()
    await settled(page)
    await expect(item(page, 'move-previous')).toBeDisabled()

    // From a note of a chord: up through the chord, then the whole chord.
    for (const note of first.heads.slice(1)) {
      await item(page, 'move-up').tap()
      await expect(page.getByTestId('score').locator('g.note.selected')).toHaveCount(1)
      await expect(page.getByTestId('score').locator(`[id="${note.id}"]`)).toHaveClass(/selected/)
    }
    await item(page, 'move-up').tap()
    await expect(page.getByTestId('score').locator('g.note.selected')).toHaveCount(first.heads.length)

    // In a sub-menu: the next chord, whole, then a command on it, the menu still open.
    await item(page, 'duration').tap()
    await item(page, 'move-next').tap()
    await expect(page.getByTestId('score').locator('g.note.selected')).toHaveCount(second.heads.length)
    await expect(page.getByTestId('score').locator(`[id="${second.heads[0].id}"]`)).toHaveClass(/selected/)
    await expect(menu(page)).toHaveAttribute('data-level', 'duration')
    // The ring joins the selection once the taps stop.
    await page.waitForTimeout(900)
    const count = await items(page).count()
    await item(page, 'duration-quarter').tap()
    await expect(items(page)).toHaveCount(count + 1)
    await expect(items(page).last()).toContainText('Durée : noire (Piano main gauche')

    // Through the whole staff: the selection stays on the screen, and so do the arrows.
    await item(page, 'back').tap()
    while (await item(page, 'move-next').isEnabled()) await item(page, 'move-next').tap()
    await expect(menu(page)).toHaveAttribute('data-level', 'root')
    await expect(page.getByTestId('score').locator('g.selected').first()).toBeInViewport()
    await expect(item(page, 'move-previous')).toBeInViewport({ ratio: 1 })
    await expect(item(page, 'move-previous')).toBeEnabled()
    expect(await items(page).count()).toBe(count + 1)
  })

  test('a tap elsewhere on the score closes it and clears the selection; a failure is explained', async ({ page }) => {
    await showTestScore(page)
    // A whole-measure rest: nothing to move.
    const rest = page.getByTestId('score').locator('g.mRest, g.rest').first()
    await tap(page, rest)
    await tap(page, rest)
    await expect(menu(page).locator('button').first()).toBeVisible()
    await item(page, 'pitch').tap()
    // Top of the score in the page (Playwright may scroll to reach a button).
    const scoreTop = () =>
      page.getByTestId('score').evaluate((element) => element.getBoundingClientRect().top + window.scrollY)
    const top = await scoreTop()
    await item(page, 'up-semitone').tap()
    await expect(items(page).last()).toContainText('aucune note')
    // The message floats under the toolbar: the score (and a menu open on it) does not move.
    await expect(page.getByTestId('export-notice')).toBeVisible()
    expect(await scoreTop()).toBe(top)
    // Scrolled up to the toolbar, the menu shows over the message.
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
    const overMessage = () =>
      page.evaluate(() => {
        const line = document.querySelector('[data-testid="export-notice"]')!.parentElement!.getBoundingClientRect()
        return [...document.querySelectorAll('[data-testid="radial-menu"] button:not(.behind)')].flatMap((button) => {
          const box = button.getBoundingClientRect()
          const y = (Math.max(box.top, line.top) + Math.min(box.bottom, line.bottom)) / 2
          if (box.top >= line.bottom || box.bottom <= line.top) return []
          return [button.contains(document.elementFromPoint(box.left + box.width / 2, y))]
        })
      })
    await expect.poll(async () => (await overMessage()).length).toBeGreaterThan(0)
    expect(await overMessage()).not.toContain(false)
    await page.evaluate(() => window.scrollTo(0, 0))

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

  test('a finger that scrolls the score leaves the menu open; a tap closes it', async ({ page }) => {
    await showTestScore(page)
    await tap(page, firstHead(page))
    await tap(page, firstHead(page))
    await expect(menu(page).locator('button').first()).toBeVisible()
    // A finger put down on the score, then dragged up: the page scrolls, the menu stays open while the
    // finger is down and after it is lifted.
    const score = (await page.getByTestId('score').boundingBox())!
    const x = score.x + score.width / 2
    const y = Math.min(score.y + score.height - 20, 600)
    const before = await page.evaluate(() => scrollY)
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
    await expect(menu(page)).toHaveCount(1)
    for (let step = 1; step <= 10; step++) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y - step * 30 }] })
    }
    await expect(menu(page)).toHaveCount(1)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await cdp.detach()
    // The swipe goes on (fling) for a while: a tap during it would only stop it.
    let last = before
    await expect
      .poll(async () => {
        const now = await page.evaluate(() => scrollY)
        const still = now === last
        last = now
        return still && now > before
      })
      .toBe(true)
    await expect(menu(page)).toHaveCount(1)
    await expect(chip(page)).toContainText('G5, ronde')
    // It still works; a tap elsewhere on the score then closes it, when the finger is lifted.
    await item(page, 'pitch').tap()
    await item(page, 'up-semitone').tap()
    await expect(chip(page)).toContainText('Ab5, ronde')
    const rest = page.getByTestId('score').locator('g.mRest, g.rest').first()
    await tap(page, rest)
    await expect(menu(page)).toHaveCount(0)
    await expect(chip(page)).toHaveCount(0)
  })

  test('a long press on a button shows its name, without its action', async ({ page }) => {
    await showTestScore(page)
    await tap(page, firstHead(page))
    await tap(page, firstHead(page))
    await expect(menu(page).locator('button').first()).toBeVisible()
    await settled(page)
    const tip = page.getByTestId('radial-tip')

    // Held on Pitch: its name, and the sub-menu does not open when the finger is lifted.
    await longPress(page, item(page, 'pitch'))
    await expect(tip).toBeVisible()
    await expect(tip).toHaveText((await item(page, 'pitch').getAttribute('title'))!)
    await expect(menu(page)).toHaveAttribute('data-level', 'root')
    // The name stays on the screen, and goes a moment after the finger is lifted.
    const box = (await tip.boundingBox())!
    expect(box.x).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width)
    await expect(tip).toHaveCount(0, { timeout: 4000 })

    // Held on Erase: nothing is erased.
    await longPress(page, item(page, 'delete'))
    await expect(tip).toBeVisible()
    await expect(items(page)).toHaveCount(0)
    await expect(chip(page)).toContainText('G5, ronde')

    // A tap still runs the button.
    await item(page, 'pitch').tap()
    await expect(menu(page)).toHaveAttribute('data-level', 'pitch')
    await expect(tip).toHaveCount(0)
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

    // J, as in MuseScore, or the ♯/♭ button of the pitch sub-menu: the other name of the note (G has
    // none with one accidental: round its double accidentals, back to G).
    await page.keyboard.press('j')
    await expect(items(page).last()).toContainText('Enharmonie → la♭♭5 (Flûte, mesures 1–2)')
    await click(page, firstHead(page))
    await item(page, 'pitch').click()
    await item(page, 'enharmonic').click()
    await expect(items(page).last()).toContainText('Enharmonie → fa♯♯5')
    await item(page, 'enharmonic').click()
    await expect(items(page).last()).toContainText('Enharmonie → sol5')
    await expect(chip(page)).toContainText('G5, ronde')
    await page.keyboard.press('Escape')
    // The score is drawn again without the double sharp: the note is back at its place.
    await expect(page.getByTestId('score').locator('g.note').first().locator('g.accid use')).toHaveCount(0)

    await click(page, firstHead(page), 'right')
    await expect(menu(page).locator('button').first()).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(menu(page)).toHaveCount(0)
    await click(page, firstHead(page))
    await expect(menu(page).locator('button').first()).toBeVisible()
    // A sub-menu is centred on its button, which leads back; near the toolbar (the buttons above
    // the selection here), it moves down to stay on screen,
    // and to the right near the left edge (the rests: room for the arrows around the ring), a few pixels down for the side buttons.
    const moved: Record<string, number> = { nudge: 6, rest: 64 }
    for (const key of ['pitch', 'duration', 'nudge', 'rest', 'note']) {
      await settled(page)
      const parent = (await item(page, key).boundingBox())!
      await item(page, key).click()
      await expect(menu(page)).toHaveAttribute('data-level', key)
      await settled(page)
      const back = (await item(page, 'back').boundingBox())!
      const dx = back.x + back.width / 2 - (parent.x + parent.width / 2)
      const dy = back.y + back.height / 2 - (parent.y + parent.height / 2)
      expect(Math.abs(dx) + Math.abs(dy)).toBeLessThan(moved[key] ?? 80)
      await item(page, 'back').click()
      await expect(menu(page)).toHaveAttribute('data-level', 'root')
    }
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

test.describe('voices from the radial menu', () => {
  test('moves a note of the second voice to another voice, by the menu and by Ctrl+Alt+digit', async ({ page }) => {
    await showTestScore(page)
    // The test score: an inner voice in the right hand of the piano, measures 3–4 (G4 on beat 2 of measure 3).
    const right = buildTestScore().staves.find((staff) => staff.name === 'Piano main droite')!
    const inner = voiceEvents(right.measures[2], 1)![1]
    const g4 = page.locator(`[id="${inner.kind === 'note' ? inner.heads[0].id : inner.id}"] .notehead`)
    await click(page, g4)
    await expect(chip(page)).toContainText('Piano main droite, mesure 3, voix 2 : G4, noire')
    await click(page, g4)
    await item(page, 'voice').click()
    await expect(menu(page)).toHaveAttribute('data-level', 'voice')
    await expect(item(page, 'voice-2')).toHaveClass(/current/)
    await item(page, 'voice-3').click()
    await expect(items(page).last()).toContainText('Passer en voix 3')
    await expect(items(page).last()).toContainText('1 note en voix 3 (Piano main droite, mesure 3)')
    await expect(chip(page)).toContainText('voix 3 : G4, noire')
    await expect(item(page, 'voice-3')).toHaveClass(/current/)
    // Voice 1 has a quarter note there too (D5): the G4 joins it as a chord.
    await item(page, 'voice-1').click()
    await expect(items(page).last()).toContainText('1 note en voix 1, en accords avec les notes déjà là')
    await expect(chip(page)).toContainText('mesure 3 : G4, noire')
    await page.keyboard.press('Escape')
    await page.keyboard.press('Control+Alt+2')
    await expect(items(page).last()).toContainText('1 note en voix 2 (Piano main droite, mesure 3)')
    await expect(chip(page)).toContainText('voix 2 : G4, noire')
  })

  test('shows a hidden rest again from the voice sub-menu, and hides it with V', async ({ page }) => {
    await showTestScore(page)
    // The test score: the inner voice of the right hand starts with a hidden quarter rest (measure 3), drawn pale.
    const right = buildTestScore().staves.find((staff) => staff.name === 'Piano main droite')!
    const hidden = page.locator(`[id="${voiceEvents(right.measures[2], 1)![0].id}"]`)
    await expect(hidden).toHaveClass(/hidden-rest/)
    await click(page, hidden)
    await expect(chip(page)).toContainText('voix 2 : silence caché')
    await click(page, hidden)
    await item(page, 'voice').click()
    await expect(item(page, 'hide')).toHaveClass(/current/)
    await item(page, 'hide').click()
    await expect(items(page).last()).toContainText('Montrer les silences')
    await expect(items(page).last()).toContainText('1 silence montré (Piano main droite, mesure 3)')
    await expect(hidden).not.toHaveClass(/hidden-rest/)
    await page.keyboard.press('Escape')
    await page.keyboard.press('v')
    await expect(items(page).last()).toContainText('1 silence caché')
    await expect(hidden).toHaveClass(/hidden-rest/)
  })
})

test.describe('tuplets and ties from the radial menu', () => {
  test('ties and unties; divides a note into a tuplet of any ratio, and removes it', async ({ page }) => {
    await showTestScore(page)
    // The flute's G5 is tied over measures 1 and 2: the tie button shows it, and unties.
    await click(page, firstHead(page))
    await click(page, firstHead(page))
    await item(page, 'duration').click()
    await expect(item(page, 'tie')).toHaveClass(/current/)
    await item(page, 'tie').click()
    await expect(items(page).last()).toContainText('Délier')
    await expect(items(page).last()).toContainText('Délié (Flûte, mesures 1–2)')
    await expect(item(page, 'tie')).not.toHaveClass(/current/)
    await item(page, 'tie').click()
    await expect(items(page).last()).toContainText('Lié (Flûte, mesures 1–2)')

    // Two tied whole notes cannot become a triplet of whole notes: it would cross the barline.
    await item(page, 'back').click()
    await item(page, 'tuplet').click()
    await expect(menu(page)).toHaveAttribute('data-level', 'tuplet')
    await item(page, 'tuplet-3-2').click()
    await expect(items(page).last()).toContainText('passerait une barre de mesure')
    await page.keyboard.press('Escape')

    // A quarter note (E flat of the piano's right hand): a triplet of eighths, the note then two rests.
    const id = await page
      .getByTestId('score')
      .locator('g.note')
      .nth(3)
      .evaluate((element) => element.id)
    const eb = page.getByTestId('score').locator(`g.note[id="${id}"] .notehead`)
    await click(page, eb)
    await expect(chip(page)).toContainText('Piano main droite, mesure 1 : Eb4, noire')
    await click(page, eb)
    await item(page, 'tuplet').click()
    await item(page, 'tuplet-3-2').click()
    await expect(items(page).last()).toContainText(
      'Triolet 3:2 : la note suivie de silences (Piano main droite, mesure 1)',
    )
    await expect(item(page, 'tuplet-3-2')).toHaveClass(/current/)
    await item(page, 'untuplet').click()
    await expect(items(page).last()).toContainText('N-olet retiré (Piano main droite, mesure 1)')
    await expect(item(page, 'untuplet')).toHaveCount(0)
    await page.getByRole('button', { name: 'Annuler', exact: true }).click()
    await page.getByRole('button', { name: 'Annuler', exact: true }).click()
    await expect(items(page).last()).toContainText('Annulé : « Triolet 3:2 »')

    // Another ratio: 9 in the time of 8, offered in the ring afterwards (and after a reload).
    // (The note stayed selected: a click opens the menu.)
    await expect(chip(page)).toContainText('Eb4, noire')
    await click(page, eb)
    await item(page, 'tuplet').click()
    await item(page, 'tuplet-other').click()
    const form = page.getByTestId('tuplet-form')
    await expect(page.getByLabel('Nombre de notes du n-olet')).toBeFocused()
    await page.getByLabel('Nombre de notes du n-olet').fill('4')
    await page.getByLabel('Dans le temps de combien de notes').fill('4')
    await expect(form.getByRole('button', { name: 'OK' })).toBeDisabled()
    await expect(form).toContainText('Deux nombres entiers différents')
    await page.getByLabel('Nombre de notes du n-olet').fill('9')
    await page.getByLabel('Dans le temps de combien de notes').fill('8')
    await expect(form).toContainText('9 notes dans le temps de 8')
    await page.keyboard.press('Enter')
    await expect(items(page).last()).toContainText(
      'N-olet 9:8 : la note suivie de silences (Piano main droite, mesure 1)',
    )
    await expect(form).toHaveCount(0)
    await expect(item(page, 'tuplet-9-8')).toHaveClass(/current/)
    await page.reload()
    await page.getByTestId('score').locator('g.note').first().waitFor({ timeout: 30_000 })
    await click(page, firstHead(page))
    await click(page, firstHead(page))
    await item(page, 'tuplet').click()
    await expect(item(page, 'tuplet-9-8')).toHaveCount(1)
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

test('an open menu scrolls with the score but stays visible in its zone', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 600 })
  await showTestScore(page)
  await click(page, firstHead(page))
  await click(page, firstHead(page))
  await item(page, 'pitch').click()
  await settled(page)
  const ring = () => menu(page).locator('button:not(.behind)')
  const boxes = async () => Promise.all((await ring().all()).map(async (button) => (await button.boundingBox())!))
  const before = await boxes()
  // Scrolled far down: the note leaves the screen, the ring waits at the top of the score's zone.
  await page.evaluate(() => scrollBy(0, 2000))
  await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(100)
  const toolbar = (await page.locator('.top').boundingBox())!
  const bottom = (await page.locator('.bottom').boundingBox())!
  const history = (await page.locator('aside.history').boundingBox())!
  for (const box of await boxes()) {
    expect(box.y).toBeGreaterThanOrEqual(toolbar.y + toolbar.height)
    expect(box.y + box.height).toBeLessThanOrEqual(bottom.y)
    expect(box.x + box.width).toBeLessThanOrEqual(history.x)
  }
  // It still works there; scrolled back, it is around the note again.
  await item(page, 'up-semitone').click()
  await expect(chip(page)).toContainText('Ab5, ronde')
  await page.evaluate(() => scrollTo(0, 0))
  await expect.poll(async () => (await boxes())[0].y).toBeCloseTo(before[0].y, 0)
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

  test('keeps the chord form above it, dragged down', async ({ page }) => {
    await showTestScore(page)
    await tap(page, firstHead(page))
    await tap(page, firstHead(page))
    await item(page, 'chords').tap()
    await item(page, 'chords-form').tap()
    const form = page.getByTestId('chords-form')
    await expect(form).toHaveAttribute('data-side', /below|above|center/)
    await settled(page)
    const grip = (await form.getByTestId('chords-form-handle').boundingBox())!
    await page.mouse.move(grip.x + 20, grip.y + grip.height / 2)
    await page.mouse.down()
    await page.mouse.move(grip.x + 20, grip.y + 3000, { steps: 5 })
    await page.mouse.up()
    const moved = (await form.boundingBox())!
    const history = (await page.getByRole('complementary', { name: 'Historique des commandes' }).boundingBox())!
    expect(moved.y + moved.height).toBeLessThanOrEqual(history.y)
    expect(moved.y).toBeGreaterThanOrEqual((await page.locator('header.toolbar').boundingBox())!.height)
  })
})

test.describe('chord symbols from the radial menu', () => {
  /** The chord symbols drawn above a staff of a measure (Verovio's harm elements), left to right. */
  const harms = (page: Page) => page.getByTestId('score').locator('g.harm')

  test('writes chords beat by beat in the form, proposes them from the notes, and erases them', async ({ page }) => {
    await showTestScore(page)
    // Measure 1 of the flute, clicked in its empty part, then clicked again for the menu.
    const staff = page.getByTestId('score').locator('g.measure').first().locator('> g.staff').first()
    await staff.evaluate((element) => element.scrollIntoView({ block: 'center' }))
    const box = (await staff.boundingBox())!
    const point = { x: box.x + box.width - 12, y: box.y + box.height / 2 }
    await page.mouse.click(point.x, point.y)
    await expect(chip(page)).toContainText('Flûte, mesure 1')
    await page.mouse.click(point.x, point.y)
    await item(page, 'chords').click()
    await expect(menu(page)).toHaveAttribute('data-level', 'chords')
    await expect(item(page, 'chords-clear')).toHaveCount(0)

    await item(page, 'chords-form').click()
    const form = page.getByTestId('chords-form')
    await expect(form).toContainText('Accords au-dessus de Flûte')
    // Beside the selected measure, not over it.
    await expect(form).toHaveAttribute('data-side', /below|above/)
    await expect(form.getByLabel('Mesure 1, temps 1')).toBeFocused()
    const formBox = (await form.boundingBox())!
    const selected = (await page.getByTestId('score').locator('g.selected-range').first().boundingBox())!
    expect(formBox.y >= selected.y + selected.height || formBox.y + formBox.height <= selected.y).toBe(true)
    // It floats on the screen: the score scrolls under it.
    await settled(page)
    const still = (await form.boundingBox())!
    const scrolled = await page.evaluate(() => scrollY)
    await page.evaluate(() => scrollBy(0, scrollY > 100 ? -100 : 100))
    await expect.poll(() => page.evaluate(() => scrollY)).not.toBe(scrolled)
    expect((await form.boundingBox())!.y).toBeCloseTo(still.y, 0)
    // Moved by its title, it stays in the zone of the score: under the toolbar, above the command bar,
    // beside the history.
    const handle = form.getByTestId('chords-form-handle')
    const grip = (await handle.boundingBox())!
    await page.mouse.move(grip.x + 20, grip.y + grip.height / 2)
    await page.mouse.down()
    await page.mouse.move(grip.x + 2000, grip.y + 2000, { steps: 5 })
    await page.mouse.up()
    const moved = (await form.boundingBox())!
    const bottomBar = (await page.locator('.bottom').boundingBox())!
    const history = (await page.locator('aside.history').boundingBox())!
    expect(moved.y + moved.height).toBeLessThanOrEqual(bottomBar.y)
    expect(moved.x + moved.width).toBeLessThanOrEqual(history.x)
    expect(moved.y).toBeGreaterThan(still.y)
    await page.mouse.move(moved.x + 20, moved.y + 10)
    await page.mouse.down()
    await page.mouse.move(moved.x - 2000, moved.y - 2000, { steps: 5 })
    await page.mouse.up()
    const topBar = (await page.locator('.top').boundingBox())!
    const back = (await form.boundingBox())!
    expect(back.y).toBeGreaterThanOrEqual(topBar.y + topBar.height)
    expect(back.x).toBeGreaterThanOrEqual(0)
    await expect(menu(page)).toHaveAttribute('data-level', 'chords')
    // The chords the notes of the first beat make are offered; a tap writes one in the field.
    const suggestions = form.getByTestId('chord-suggestions')
    await expect(suggestions).toContainText('m. 1, temps 1')
    await suggestions.getByRole('button', { name: 'Cm', exact: true }).click()
    await expect(form.getByLabel('Mesure 1, temps 1')).toHaveValue('Cm')
    await expect(suggestions.getByRole('button', { name: 'Cm', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await form.getByLabel('Mesure 1, temps 1').fill('A7')
    await form.getByLabel('Mesure 1, temps 3').fill('Hm')
    await expect(form.getByRole('button', { name: 'OK' })).toBeDisabled()
    await expect(form).toContainText('commence par une note')
    // iReal Pro's way of writing: shown as printed.
    await form.getByLabel('Mesure 1, temps 3').fill('C-^7')
    await form.getByRole('button', { name: 'OK' }).click()
    await expect(items(page).last()).toContainText('Écrire les accords')
    await expect(items(page).last()).toContainText('A7 (m. 1), C-Δ7 (m. 1, temps 3)')
    // Above the flute, the first staff: the first symbols of the score.
    await expect
      .poll(async () => (await harms(page).allTextContents()).slice(0, 2).map((text) => text.replace(/\s+/g, '')))
      .toEqual(['A7', 'C-Δ7'])

    // Opened again, the form shows the chords written; « Trouver » keeps them too, its proposals under them.
    await item(page, 'chords-form').click()
    await expect(form.getByLabel('Mesure 1, temps 1')).toHaveValue('A7')
    await expect(form.getByLabel('Mesure 1, temps 3')).toHaveValue('C-Δ7')
    await form.getByRole('button', { name: 'Annuler' }).click()
    await item(page, 'chords-detect').click()
    await expect(form.getByLabel('Mesure 1, temps 1')).toHaveValue('A7')
    await expect(form).toContainText('Les accords déjà écrits restent')
    await form.getByRole('button', { name: 'Annuler' }).click()
    await item(page, 'chords-clear').click()
    await expect(items(page).last()).toContainText('Accords effacés (Flûte, mesure 1)')

    // Found from the notes of the whole score: the form opens with the recommended chord, C minor (the
    // strings' arpeggios, the piano's chords), the others offered under it; nothing is written before OK.
    const entries = await items(page).count()
    // The test score has chord symbols further on (once the score is drawn again without those of m. 1).
    await expect.poll(async () => (await harms(page).first().textContent())?.replace(/\s+/g, '')).not.toBe('A7')
    const others = await harms(page).count()
    await item(page, 'chords-detect').click()
    await expect(form).toContainText('Accords proposés, ★ recommandé')
    await expect(form.getByLabel('Mesure 1, temps 1')).toHaveValue('Cm')
    await expect(form.getByLabel('Mesure 1, temps 3')).toHaveValue('')
    await expect(suggestions.locator('.recommended')).toHaveText(/Cm$/)
    await expect(harms(page)).toHaveCount(others)
    // Checked, the notes are rewritten as the chords spell them at once, as a preview: under B7 the E♭ of
    // every staff become D♯ (the changed notes highlighted); nothing goes in the history.
    await form.getByLabel('Mesure 1, temps 1').fill('B7')
    await form.getByLabel(/Réécrire les notes selon les accords/).check()
    await expect.poll(async () => (await harms(page).first().textContent())?.replace(/\s+/g, '')).toBe('B7')
    const changed = page.getByTestId('score').locator('g.note.changed')
    await expect(changed).not.toHaveCount(0)
    await expect(changed.first().locator('g.accid')).toHaveCount(1)
    await expect(items(page)).toHaveCount(entries)
    // The preview follows the fields; unchecked or cancelled, the score is back as it was.
    await form.getByLabel('Mesure 1, temps 1').fill('Cm')
    await expect.poll(async () => (await harms(page).first().textContent())?.replace(/\s+/g, '')).toBe('Cm')
    await expect(changed).toHaveCount(0)
    await form.getByLabel(/Réécrire les notes selon les accords/).uncheck()
    await expect(harms(page)).toHaveCount(others)
    await form.getByLabel(/Réécrire les notes selon les accords/).check()
    await form.getByLabel('Mesure 1, temps 1').fill('B7')
    await expect(changed).not.toHaveCount(0)
    await form.getByRole('button', { name: 'Annuler' }).click()
    await expect(harms(page)).toHaveCount(others)
    await expect(changed).toHaveCount(0)
    await expect(items(page)).toHaveCount(entries)
    // The choice is kept: the next form shows its preview at once; OK writes it, in one undo step.
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('btm.radial') ?? '{}').chordRespell)).toBe(true)
    await item(page, 'chords-detect').click()
    await expect.poll(async () => (await harms(page).first().textContent())?.replace(/\s+/g, '')).toBe('Cm')
    await form.getByRole('button', { name: 'OK' }).click()
    await expect(items(page).last()).toContainText('Écrire les accords et réécrire les notes')
    await expect(items(page).last()).toContainText('Accords : Cm (m. 1)')
    await expect.poll(async () => (await harms(page).first().textContent())?.replace(/\s+/g, '')).toBe('Cm')
    // Escape closes the menu: a preview open then is dropped.
    await item(page, 'chords-form').click()
    await form.getByLabel('Mesure 1, temps 1').fill('B7')
    await expect.poll(async () => (await harms(page).first().textContent())?.replace(/\s+/g, '')).toBe('B7')
    await page.keyboard.press('Escape')
    await expect(menu(page)).toHaveCount(0)
    await expect.poll(async () => (await harms(page).first().textContent())?.replace(/\s+/g, '')).toBe('Cm')
    await expect(items(page)).toHaveCount(entries + 1)
    // The selection stays: a click on it opens the menu again.
    await page.mouse.click(point.x, point.y)
    await expect(menu(page)).toHaveAttribute('data-level', 'root')
    await item(page, 'chords').click()

    await item(page, 'chords-clear').click()
    await expect(items(page).last()).toContainText('Accords effacés (Flûte, mesure 1)')
    await page.keyboard.press('Control+z')
    await expect.poll(async () => (await harms(page).first().textContent())?.replace(/\s+/g, '')).toBe('Cm')
  })
})
