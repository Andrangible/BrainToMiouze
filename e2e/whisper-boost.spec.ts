import { expect, test } from '@playwright/test'
import { CORPUS } from '../src/corpus/commands'
import { fakeSpeech, type VoiceWindow } from './helpers'

// Whisper en renfort with a fake Whisper (?whisper=fake reads every phrase as window.__whisperText): the
// sound is recorded from Chromium's fake microphone next to the fake recognition.
test.use({
  launchOptions: { args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] },
  permissions: ['microphone'],
})

type BoostWindow = VoiceWindow & {
  __whisperText?: string
  __scriptedProviders: { requests: { messages: { text?: string }[] }[] }[]
}

test('a dictated command leaves at once, and the model checks its draft against Whisper’s reading', async ({
  page,
}) => {
  await fakeSpeech(page)
  await page.addInitScript(() => {
    // Not what the browser heard (3/4, not 4/4): the model is asked to check its draft. A plural or a
    // comma alone would not count (readingKey).
    ;(window as unknown as BoostWindow).__whisperText = 'Partition pour flûte et violoncelles, do mineur, 3/4.'
    if (!localStorage.getItem('braintomiouze.settings'))
      localStorage.setItem(
        'braintomiouze.settings',
        JSON.stringify({ active: 'gemini', byKind: {}, voice: { speakReplies: false, whisperBoost: true } }),
      )
  })
  await page.goto('/?provider=scripted&whisper=fake')

  // The setting shows the model as ready.
  await page.getByRole('button', { name: /Agent/ }).first().click()
  await expect(page.getByRole('checkbox', { name: /Whisper en renfort/ })).toBeChecked()
  await expect(page.getByTestId('whisper-state')).toHaveText('Modèle prêt.')
  await page.getByRole('dialog').getByRole('button', { name: 'Annuler', exact: true }).click()

  const command = 'Partition pour flûte et violoncelle, do mineur, 4/4'
  await page.evaluate((text) => (window as unknown as BoostWindow).__phrases.push(text), command)
  await page.getByRole('button', { name: 'Dicter une commande' }).click()
  await expect(page.getByTestId('history-item')).toHaveCount(1)
  // The command left at once with the browser's reading; Whisper's came after the draft.
  const messages = await page.evaluate(() =>
    (window as unknown as BoostWindow).__scriptedProviders
      .at(-1)!
      .requests.map((request) => request.messages.at(-1)!.text ?? ''),
  )
  expect(messages[0]).toContain(`Command: ${command}`)
  expect(messages[0]).not.toContain('Whisper')
  expect(messages.at(-1)).toContain(
    'A second recognizer (Whisper, given a music vocabulary) has now read the dictated command: "Partition pour flûte et violoncelles, do mineur, 3/4."',
  )
})

test('without the setting, the dictation goes as the browser heard it', async ({ page }) => {
  await fakeSpeech(page)
  await page.addInitScript(() => ((window as unknown as BoostWindow).__whisperText = 'ne doit pas servir'))
  await page.goto('/?provider=scripted&whisper=fake')
  const command = CORPUS[0].command
  await page.evaluate((text) => (window as unknown as BoostWindow).__phrases.push(text), command)
  await page.getByRole('button', { name: 'Dicter une commande' }).click()
  await expect(page.getByTestId('history-item')).toHaveCount(1)
  const message = await page.evaluate(
    () => (window as unknown as BoostWindow).__scriptedProviders.at(-1)!.requests[0].messages.at(-1)!.text ?? '',
  )
  expect(message).toContain('This command was dictated')
  expect(message).not.toContain('second recognizer')
})
