import { expect, type Page, test } from '@playwright/test'
import { CORPUS } from '../src/corpus/commands'
import { fakeSpeech, type VoiceWindow } from './helpers'

const items = (page: Page) => page.getByTestId('history-item')
const mic = (page: Page) => page.getByRole('button', { name: 'Dicter une commande' })
const input = (page: Page) => page.getByRole('textbox', { name: 'Commande' })

async function say(page: Page, phrase: string): Promise<void> {
  await page.evaluate((text) => (window as unknown as VoiceWindow).__phrases.push(text), phrase)
  await mic(page).click()
}

const spoken = (page: Page) => page.evaluate(() => (window as unknown as VoiceWindow).__spoken)

test('a dictated command appears in the bar, then is sent at the end of the phrase', async ({ page }) => {
  await fakeSpeech(page)
  await page.goto('/?provider=scripted')
  await say(page, CORPUS[0].command)
  await expect(input(page)).toHaveValue(CORPUS[0].command)
  await expect(page.getByTestId('sending-soon')).toBeVisible()
  await expect(items(page)).toHaveCount(1)
  await expect(items(page).first()).toContainText(CORPUS[0].reference!.summary)
  await expect(input(page)).toHaveValue('')

  // « Annule » said alone is handled without the model, even with the punctuation of dictation.
  await say(page, 'Annule.')
  await expect(items(page)).toHaveCount(2)
  await expect(items(page).nth(1)).toContainText('Annulé')
})

/** The text of the last user message the scripted model received. */
const lastMessage = (page: Page) =>
  page.evaluate(() => {
    const providers = (
      window as unknown as { __scriptedProviders: { requests: { messages: { text?: string }[] }[] }[] }
    ).__scriptedProviders
    return providers.at(-1)!.requests[0].messages.at(-1)!.text ?? ''
  })

test('a dictated command reaches the model with the other readings heard, unless it was edited', async ({ page }) => {
  await fakeSpeech(page)
  await page.goto('/?provider=scripted')
  const command = CORPUS[0].command
  await say(page, `${command}|partition pour flûte et violoncelle do mineur 4 4`)
  await expect(items(page)).toHaveCount(1)
  const message = await lastMessage(page)
  expect(message).toContain('This command was dictated')
  expect(message).toContain('Other readings it heard:\n- partition pour flûte et violoncelle do mineur 4 4')

  // Typed: nothing about dictation.
  await input(page).fill('Ajoute un hautbois')
  await input(page).press('Enter')
  await expect(items(page)).toHaveCount(2)
  expect(await lastMessage(page)).not.toContain('dictated')

  // Dictated, then corrected by hand: the other readings no longer match what is sent.
  await say(page, 'ajoute une flûte|ajoute une flute')
  await expect(input(page)).toHaveValue('ajoute une flûte')
  await input(page).fill('ajoute des altos')
  await input(page).press('Enter')
  await expect(items(page)).toHaveCount(3)
  expect(await lastMessage(page)).not.toContain('dictated')
})

test('touching the dictated text keeps it for correction', async ({ page }) => {
  await fakeSpeech(page)
  await page.goto('/?provider=scripted')
  await say(page, 'Partition pour flûte et violoncelle')
  await expect(input(page)).toHaveValue('Partition pour flûte et violoncelle')
  await input(page).click()
  await expect(page.getByTestId('sending-soon')).toHaveCount(0)
  await page.waitForTimeout(2000)
  await expect(items(page)).toHaveCount(0)
  await input(page).fill(CORPUS[0].command)
  await input(page).press('Enter')
  await expect(items(page)).toHaveCount(1)
})

test('manual mode: dictated phrases add up in the bar until « Envoyer », and the mode is kept', async ({ page }) => {
  await fakeSpeech(page)
  await page.goto('/?provider=scripted')
  const mode = page.getByTestId('send-mode')
  await expect(mode).toHaveText('Auto')
  await mode.click()
  await expect(mode).toHaveText('Manuel')
  await expect(mode).toHaveAttribute('aria-pressed', 'true')
  await page.reload()
  await expect(mode).toHaveText('Manuel')

  const command = CORPUS[0].command
  const cut = command.indexOf(' ', command.length / 2)
  // The dictation goes on through the silence that follows the phrase, until « Stop ».
  const stop = page.getByRole('button', { name: 'Arrêter la dictée' })
  await say(page, command.slice(0, cut))
  await expect(input(page)).toHaveValue(command.slice(0, cut))
  await page.waitForTimeout(2000)
  await expect(stop).toBeVisible()
  await stop.click()
  await expect(mic(page)).toBeVisible()
  await expect(page.getByTestId('sending-soon')).toHaveCount(0)
  await expect(items(page)).toHaveCount(0)
  await say(page, command.slice(cut + 1))
  await expect(input(page)).toHaveValue(command)
  await stop.click()
  await page.waitForTimeout(2000)
  await expect(items(page)).toHaveCount(0)
  await page.getByRole('button', { name: 'Envoyer' }).click()
  await expect(items(page)).toHaveCount(1)
  await expect(items(page).first()).toContainText(CORPUS[0].reference!.summary)

  // Back to automatic: sent at the end of the phrase.
  await mode.click()
  await say(page, 'Annule.')
  await expect(items(page)).toHaveCount(2)
})

test('replies are read aloud, and a question is answered by voice', async ({ page }) => {
  await fakeSpeech(page, { speakReplies: true })
  await page.goto('/?provider=scripted')
  const vague = CORPUS.find((entry) => entry.id === '16')!
  await say(page, vague.command)
  const question = page.getByTestId('ask-user')
  await expect(question).toContainText('Que voulez-vous ajouter ?')
  await expect.poll(() => spoken(page)).toContainEqual(expect.stringContaining('Choix 3 : Un accord final.'))

  await say(page, 'la troisième')
  await expect(question).toHaveCount(0)
  await expect(items(page)).toHaveCount(1)
  await expect(items(page).first()).toContainText('Question : Que voulez-vous ajouter ? → Un accord final')
  // Then the summary of the command is read, after the question.
  await expect.poll(() => spoken(page)).toHaveLength(2)
  expect((await spoken(page))[1]).toContain('un contrechant au hautbois ou un accord final')
})

test("a spoken answer that names no choice is sent in the person's own words", async ({ page }) => {
  await fakeSpeech(page)
  await page.goto('/?provider=scripted')
  await say(page, CORPUS.find((entry) => entry.id === '16')!.command)
  await expect(page.getByTestId('ask-user')).toBeVisible()
  await say(page, 'quelque chose de doux')
  await expect(page.getByTestId('ask-user')).toHaveCount(0)
  await expect(items(page).first()).toContainText('Question : Que voulez-vous ajouter ? → quelque chose de doux')
})

test('without speech recognition there is no microphone button', async ({ page }) => {
  await fakeSpeech(page, { recognition: false })
  await page.goto('/?provider=scripted')
  await expect(input(page)).toBeVisible()
  await expect(mic(page)).toHaveCount(0)
})

test('the settings list the phrases that hand the microphone to the music', async ({ page }) => {
  await fakeSpeech(page)
  await page.goto('/')
  await page.getByTestId('agent-button').click()
  const relay = page.getByRole('checkbox', { name: /Relais dictée ↔ musique/ })
  await expect(relay).toBeChecked()
  const help = page.getByTestId('relay-help')
  await expect(help).toContainText('« ceci »')
  await expect(help).toContainText('« ce motif », « ces notes »')
  await expect(help).toContainText('« je vais jouer / chanter / taper / fredonner »')
  await relay.uncheck()
  await expect(help).toHaveCount(0)
})
