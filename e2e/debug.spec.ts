import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import { strFromU8, unzipSync } from 'fflate'
import { CORPUS } from '../src/corpus/commands'
import { fakeSpeech, type VoiceWindow } from './helpers'

// The dictation sound is recorded from Chromium's fake microphone (a tone), next to the fake recognition.
test.use({
  launchOptions: { args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] },
  permissions: ['microphone'],
})

test('the debug export holds the dictation, the exchanges with the model and the project, without API keys', async ({
  page,
}) => {
  await fakeSpeech(page)
  await page.addInitScript(() => {
    if (localStorage.getItem('braintomiouze.settings')) return
    localStorage.setItem(
      'braintomiouze.settings',
      JSON.stringify({
        active: 'claude',
        byKind: { claude: { kind: 'claude', apiKey: 'sk-ant-e2e-secret', model: 'claude-haiku-5-5' } },
        debug: { keepDictationAudio: true },
      }),
    )
  })
  await page.goto('/?provider=scripted')
  const command = CORPUS[0].command
  await page.evaluate(
    (text) => (window as unknown as VoiceWindow).__phrases.push(text),
    `${command}|partition pour flûte et violoncelle`,
  )
  await page.getByRole('button', { name: 'Dicter une commande' }).click()
  await expect(page.getByTestId('history-item')).toHaveCount(1)
  await expect(page.getByTestId('history-item').first()).toContainText(CORPUS[0].reference!.summary)

  await page.getByRole('button', { name: /Agent/ }).first().click()
  await expect(page.getByRole('checkbox', { name: /son des commandes dictées/ })).toBeChecked()
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Exporter les données de débogage (.zip)' }).click()
  const file = await download
  expect(file.suggestedFilename()).toMatch(/^braintomiouze-debug-\d{12}\.zip$/)
  await expect(page.getByTestId('debug-notice')).toContainText('1 dictée(s)')

  const files = unzipSync(readFileSync((await file.path())!))
  for (const [name, content] of Object.entries(files)) expect(strFromU8(content), name).not.toContain('sk-ant-e2e')
  const events = strFromU8(files['journal.jsonl'])
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as { kind: string; data: Record<string, unknown> })
  const kinds = events.map((event) => event.kind)
  expect(kinds).toContain('app')
  expect(events.find((event) => event.kind === 'command')!.data).toMatchObject({
    command,
    dictated: { alternatives: ['partition pour flûte et violoncelle'] },
  })
  expect(kinds.filter((kind) => kind === 'exchange')).toHaveLength(2)
  expect(events.find((event) => event.kind === 'speech' && event.data.phase === 'final')!.data).toMatchObject({
    text: command,
  })
  const dictations = JSON.parse(strFromU8(files['dictees/liste.json']))
  expect(dictations).toHaveLength(1)
  expect(dictations[0]).toMatchObject({ text: command, alternatives: ['partition pour flûte et violoncelle'] })
  expect(files[`dictees/${dictations[0].file}`].length).toBeGreaterThan(100)
  expect(strFromU8(files['projet.btm'])).toContain('braintomiouze-project')
  expect(strFromU8(files['historique.txt'])).toContain(command)
  expect(JSON.parse(strFromU8(files['info.json'])).settings.byKind.claude.apiKey).toBe('(présente)')

  // « Effacer le journal » empties it.
  await page.getByRole('button', { name: 'Effacer le journal' }).click()
  await expect(page.getByTestId('debug-notice')).toContainText('effacés')
})
