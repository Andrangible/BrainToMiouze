import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import { strFromU8, unzipSync } from 'fflate'
import { fakeMidi, MOTIF, type MidiWindow } from './fakeMidi'

// Chromium's fake microphone (a tone) records along the MIDI take.
test.use({
  launchOptions: { args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] },
  permissions: ['microphone'],
})

test('debug: the microphone records along a MIDI take, its sound kept and exported', async ({ page }) => {
  await fakeMidi(page)
  await page.goto('/?player=fake')
  await page.getByTestId('agent-button').click()
  await page.getByTestId('recording-source').selectOption('midi')
  await page.getByRole('checkbox', { name: /micro pendant une prise MIDI/ }).check()
  await page.getByRole('button', { name: 'Enregistrer', exact: true }).click()

  await page.getByRole('button', { name: 'Enregistrer de la musique' }).click()
  const recording = page.getByTestId('recording')
  await expect(recording).toContainText('À vous : jouez au clavier')
  // A second later, as a person would: the microphone takes a moment to open.
  const later = MOTIF.map(([delay, bytes]): [number, number[]] => [delay + 1000, bytes])
  await page.evaluate((motif) => (window as unknown as MidiWindow).__midiPlay(motif), later)
  await expect(recording).toHaveCount(0, { timeout: 8000 })
  const entry = page.getByTestId('history-item').last()
  await expect(entry.getByTestId('capture')).toContainText('🎹 c1')
  await expect(entry.getByRole('link', { name: 'Son (WAV)' })).toBeVisible()
  await expect(entry.getByRole('button', { name: 'Fichier MIDI' })).toBeVisible()

  await page.getByTestId('agent-button').click()
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Exporter les données de débogage (.zip)' }).click()
  const files = unzipSync(readFileSync((await (await download).path())!))
  expect(Object.keys(files).filter((name) => name.startsWith('prises/') && name.endsWith('.wav'))).toHaveLength(1)
  const take = strFromU8(files['journal.jsonl'])
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as { kind: string; data: Record<string, unknown> })
    .find((event) => event.kind === 'recording' && event.data.source === 'midi')!
  const mic = take.data.mic as { seconds: number; offset: number }
  // The microphone opened before the first note: the capture starts about a second into the sound.
  expect(mic.seconds).toBeGreaterThan(2)
  expect(mic.offset).toBeGreaterThan(0.3)
  expect(mic.offset).toBeLessThan(mic.seconds)
})
