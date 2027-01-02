import { expect, type Page, test } from '@playwright/test'
import { CORPUS } from '../src/corpus/commands'
import { fakeMidi, type MidiWindow, MOTIF } from './fakeMidi'
import { openTestScore } from './helpers'

const field = (page: Page) => page.getByRole('textbox', { name: 'Commande' })
const items = (page: Page) => page.getByTestId('history-item')

async function send(page: Page, command: string): Promise<void> {
  const count = await items(page).count()
  await field(page).fill(command)
  await field(page).press('Enter')
  await expect(items(page)).toHaveCount(count + 1)
}

test('↑ and ↓ in the command field go through the previous commands, and back to the draft', async ({ page }) => {
  await page.goto('/?provider=scripted')
  await send(page, CORPUS[0].command)
  await send(page, 'une autre commande')
  await field(page).fill('en cours')
  await field(page).press('ArrowUp')
  await expect(field(page)).toHaveValue('une autre commande')
  // The cursor is at the end, ready to add to it.
  expect(await field(page).evaluate((input: HTMLInputElement) => input.selectionStart)).toBe(18)
  await field(page).press('ArrowUp')
  await expect(field(page)).toHaveValue(CORPUS[0].command)
  await field(page).press('ArrowUp')
  await expect(field(page)).toHaveValue(CORPUS[0].command)
  await field(page).press('ArrowDown')
  await field(page).press('ArrowDown')
  await expect(field(page)).toHaveValue('en cours')

  // « Reprendre » in the history does it without a keyboard.
  await items(page).first().getByRole('button', { name: 'Reprendre' }).click()
  await expect(field(page)).toHaveValue(CORPUS[0].command)
  await page.getByRole('button', { name: 'Envoyer' }).click()
  await expect(items(page)).toHaveCount(3)
})

test('↑ in the field leaves the selected notes alone', async ({ page }) => {
  await page.goto('/?provider=scripted')
  await openTestScore(page)
  await send(page, 'une commande')
  const head = page.getByTestId('score').locator('g.note .notehead').first()
  await head.evaluate((element) => element.scrollIntoView({ block: 'center' }))
  const box = (await head.boundingBox())!
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  await expect(page.getByTestId('selection')).toBeVisible()
  await field(page).press('ArrowUp')
  await expect(field(page)).toHaveValue('une commande')
  await expect(items(page)).toHaveCount(1)
})

test('the model changes from the toolbar or with Alt+M, and stays chosen', async ({ page }) => {
  await page.goto('/?provider=scripted')
  const button = page.getByTestId('model-button')
  await expect(button).toHaveAccessibleName('Modèle : Haiku 5.5')
  await button.click()
  await expect(page.getByRole('menuitemradio')).toHaveCount(3)
  await expect(page.getByRole('menuitemradio', { name: /Haiku 5.5/ })).toBeChecked()
  await page.screenshot({ path: test.info().outputPath('models.png') })
  await page.getByRole('menuitemradio', { name: /Sonnet 5.6/ }).click()
  await expect(button).toHaveAccessibleName('Modèle : Sonnet 5.6')
  await expect(page.getByTestId('export-notice')).toContainText('Sonnet 5.6')
  await field(page).focus()
  await page.keyboard.press('Alt+m')
  await expect(button).toHaveAccessibleName('Modèle : Opus 5.6')
  await expect(field(page)).toHaveValue('')
  await page.reload()
  await expect(button).toHaveAccessibleName('Modèle : Opus 5.6')
  await page.keyboard.press('Alt+m')
  await expect(button).toHaveAccessibleName('Modèle : Haiku 5.5')
})

test('a take is written without the model nor its key, after asking for the staff, and undone at once', async ({
  page,
}) => {
  await fakeMidi(page)
  await page.addInitScript(() =>
    localStorage.setItem(
      'braintomiouze.settings',
      JSON.stringify({ active: 'claude', byKind: {}, recording: { source: 'midi' } }),
    ),
  )
  await page.goto('/')
  await openTestScore(page)
  const noteheads = page.getByTestId('score').locator('g.note')
  await expect(noteheads.first()).toBeVisible()
  const before = await noteheads.count()
  await page.getByRole('button', { name: 'Enregistrer de la musique' }).click()
  await expect(page.getByTestId('recording')).toContainText('À vous : jouez au clavier')
  await page.evaluate((motif) => (window as unknown as MidiWindow).__midiPlay(motif), MOTIF)
  await expect(items(page)).toHaveCount(1, { timeout: 12000 })

  const transcribe = page.getByRole('button', { name: 'Transcrire', exact: true })
  const question = page.getByTestId('ask-user')
  await transcribe.click()
  await question.getByRole('button', { name: 'Ignorer' }).click()
  await expect(items(page).last()).toContainText('Aucune portée choisie')
  expect(await noteheads.count()).toBe(before)

  await transcribe.click()
  await expect(question).toContainText('Sur quelle portée')
  await page.screenshot({ path: test.info().outputPath('question.png') })
  await question.getByRole('button', { name: 'Flûte' }).click()
  await expect(items(page).last()).toContainText('c1 transcrite : Flûte')
  await expect.poll(() => noteheads.count()).toBeGreaterThan(before)
  await page.screenshot({ path: test.info().outputPath('transcribed.png') })
  await items(page).last().getByRole('button', { name: 'Annuler cette commande' }).click()
  await expect.poll(() => noteheads.count()).toBe(before)
  await expect(transcribe).toBeVisible()
})

test.describe('phone', () => {
  test.use({ viewport: { width: 360, height: 740 }, hasTouch: true, isMobile: true })

  test('a take is written with one tap; the toolbar stays on one row', async ({ page }) => {
    await fakeMidi(page)
    await page.addInitScript(() =>
      localStorage.setItem(
        'braintomiouze.settings',
        JSON.stringify({ active: 'claude', byKind: {}, recording: { source: 'midi' } }),
      ),
    )
    await page.goto('/?provider=scripted')
    await expect(page.getByTestId('suggestions')).toHaveCount(0)
    const record = page.getByRole('button', { name: 'Enregistrer de la musique' })
    await record.click()
    await expect(page.getByTestId('recording')).toContainText('À vous : jouez au clavier')
    await page.evaluate((motif) => (window as unknown as MidiWindow).__midiPlay(motif), MOTIF)
    await expect(items(page)).toHaveCount(1, { timeout: 12000 })
    await page.screenshot({ path: test.info().outputPath('phone.png') })

    const boxes = await page.locator('.toolbar .actions > *').evaluateAll((all) =>
      all.map((one) => {
        const { top, left, right } = one.getBoundingClientRect()
        return { top, left, right }
      }),
    )
    expect(new Set(boxes.map((box) => Math.round(box.top))).size).toBe(1)
    for (const [i, box] of boxes.entries()) if (i > 0) expect(box.left).toBeGreaterThanOrEqual(boxes[i - 1].right)
    expect(boxes.at(-1)!.right).toBeLessThanOrEqual(360)

    await page.getByRole('button', { name: 'Transcrire', exact: true }).tap()
    // The phone shows the last entry only.
    await expect(items(page)).toContainText('c1 transcrite : Piano, mesure')
    await page.screenshot({ path: test.info().outputPath('phone-transcribed.png') })
    // Written by the rules: the model was not called.
    expect(
      await page.evaluate(() => (window as unknown as { __scriptedProviders?: unknown[] }).__scriptedProviders),
    ).toBeUndefined()
    await expect(page.getByTestId('suggestions').getByRole('button')).toHaveText([
      'Corriger le rythme',
      'Trouver les accords',
    ])
    await page.getByRole('button', { name: 'Trouver les accords', exact: true }).tap()
    await expect(items(page)).toContainText('Trouve les accords')
    // Recalled with a finger: in the field, without opening the keyboard.
    await page.getByRole('button', { name: 'Reprendre' }).tap()
    await expect(field(page)).toHaveValue('Trouve les accords')
    await expect(field(page)).not.toBeFocused()

    await page.getByTestId('model-button').tap()
    const menu = (await page.getByRole('menu').boundingBox())!
    expect(menu.x).toBeGreaterThanOrEqual(0)
    expect(menu.x + menu.width).toBeLessThanOrEqual(360)
    await page.screenshot({ path: test.info().outputPath('phone-models.png') })
  })
})
