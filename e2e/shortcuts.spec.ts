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
    await expect(items(page)).toContainText('Transcris la prise c1')
    await expect(page.getByTestId('suggestions')).toHaveCount(0)
    // Recalled with a finger: in the field, without opening the keyboard.
    await page.getByRole('button', { name: 'Reprendre' }).tap()
    await expect(field(page)).toHaveValue('Transcris la prise c1')
    await expect(field(page)).not.toBeFocused()

    await page.getByTestId('model-button').tap()
    const menu = (await page.getByRole('menu').boundingBox())!
    expect(menu.x).toBeGreaterThanOrEqual(0)
    expect(menu.x + menu.width).toBeLessThanOrEqual(360)
    await page.screenshot({ path: test.info().outputPath('phone-models.png') })
  })
})
