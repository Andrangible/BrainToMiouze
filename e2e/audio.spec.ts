import { readFileSync } from 'node:fs'
import { devices, expect, type Page, test } from '@playwright/test'
import { FAKE_MICROPHONE } from '../playwright.config'
import { PLAYED_MARK } from '../src/audio/anticipate'
import { AUDIO_CORPUS } from '../src/corpus/audio'
import { fakeSpeech, openTestScore, type VoiceWindow } from './helpers'

// The microphone is Chromium's fake device, playing a synthesized piano motif (playwright.config.ts):
// every recording hears it, whatever the command says. The scripted provider answers the audio corpus.
// Dictation is simulated (fakeSpeech): a relayed command is dictated around the music.

async function send(page: Page, command: string): Promise<void> {
  await page.getByRole('textbox', { name: 'Commande' }).fill(command)
  await page.getByRole('button', { name: 'Envoyer' }).click()
}

const items = (page: Page) => page.getByTestId('history-item')

test('records music before, during and in the middle of commands, then undoes (audio corpus)', async ({ page }) => {
  test.setTimeout(300_000)
  await fakeSpeech(page)
  await page.goto('/?provider=scripted&player=fake')
  await openTestScore(page)
  const record = page.getByRole('button', { name: 'Enregistrer de la musique' })
  let captures = 0
  for (const entry of AUDIO_CORPUS) {
    if (entry.audio?.when === 'before') {
      await record.click()
      await expect(page.getByTestId('recording')).toBeVisible()
      captures += 1
      // The recording ends by itself after the motif, then the notes heard are listed (six, unless the
      // machine is so busy that the audio thread drops samples).
      await expect(items(page).last()).toContainText(new RegExp(`c${captures} : \\d+ notes`), { timeout: 60_000 })
      await expect(page.getByTestId('recording')).toHaveCount(0)
    }
    if (entry.command.includes(PLAYED_MARK)) {
      // Relay: "transcris ceci", the music, then the rest of the command, all dictated.
      const [before, after] = entry.command.split(` ${PLAYED_MARK} `)
      await page.evaluate((phrases) => (window as unknown as VoiceWindow).__phrases.push(...phrases), [before, after])
      await page.getByRole('button', { name: 'Dicter une commande' }).click()
      await expect(page.getByTestId('recording')).toBeVisible()
      captures += 1
      await expect(items(page).last()).toContainText(entry.command, { timeout: 60_000 })
    } else {
      await send(page, entry.command)
      if (entry.audio?.when === 'during') {
        // "Insère ce motif…": the app listens right away.
        await expect(page.getByTestId('recording')).toBeVisible()
        captures += 1
      }
    }
    await expect(page.getByTestId('history-pending')).toHaveCount(0, { timeout: 60_000 })
    await expect(items(page).last()).toContainText(entry.reference!.summary)
    await expect(items(page).last()).not.toContainText('✗')
  }
  expect(captures).toBe(AUDIO_CORPUS.length)
  // The last command (« ajoute ça… », no selection) recorded c8 as soon as it was sent, as one step of the history.
  const last = items(page).last()
  await expect(last.getByTestId('capture')).toContainText('c8')
  // The detected notes can be played, the sound downloaded.
  await last.getByRole('button', { name: 'Écouter les notes' }).click()
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __played?: unknown[] }).__played?.length ?? 0))
    .toBeGreaterThanOrEqual(6)
  const download = page.waitForEvent('download')
  await last.getByRole('link', { name: 'Son (WAV)' }).click()
  expect((await download).suggestedFilename()).toBe('enregistrement-c8.wav')
  // Undo removes the notes and the capture together.
  await page.getByRole('button', { name: 'Annuler', exact: true }).click()
  await expect(items(page).nth(-2).getByRole('button', { name: 'Écouter les notes' })).toHaveCount(0)
})

test('a recording can be cancelled, and nothing is kept', async ({ page }) => {
  await page.goto('/?provider=scripted')
  await openTestScore(page)
  await page.getByRole('button', { name: 'Enregistrer de la musique' }).click()
  await expect(page.getByTestId('recording')).toHaveAttribute('data-phase', 'recording')
  await page.getByRole('button', { name: 'Abandonner' }).click()
  await expect(page.getByTestId('record-notice')).toContainText('Enregistrement annulé')
  await expect(items(page)).toHaveCount(0)
})

test('manual mode: recordings wait for « Terminer » or « Envoyer », the command for « Envoyer »', async ({ page }) => {
  test.setTimeout(120_000)
  await fakeSpeech(page)
  await page.goto('/?provider=scripted&player=fake')
  await openTestScore(page)
  await page.getByTestId('send-mode').click()
  await expect(page.getByTestId('send-mode')).toHaveText('Manuel')
  const recording = page.getByTestId('recording')

  // Music first (⏺): the take goes on after the motif, and « Envoyer » ends it before sending the command.
  const first = AUDIO_CORPUS.find((entry) => entry.id === 'A1')!
  await page.getByRole('button', { name: 'Enregistrer de la musique' }).click()
  await expect(recording).toContainText('puis « Terminer »')
  await page.waitForTimeout(7000)
  await expect(recording).toHaveAttribute('data-phase', 'recording')
  await send(page, first.command)
  await expect(page.getByTestId('history-pending')).toHaveCount(0, { timeout: 60_000 })
  await expect(items(page).first()).toContainText(/c1 : \d+ notes/)
  await expect(items(page).last()).toContainText(first.reference!.summary)
  await expect(items(page).last()).not.toContainText('✗')

  // Relay: the music goes on until « Terminer », then the rest of the dictation stays in the bar.
  const before = 'transcris ceci'
  const after = 'à la main gauche du piano mesure 7'
  await page.evaluate((phrases) => (window as unknown as VoiceWindow).__phrases.push(...phrases), [before, after])
  await page.getByRole('button', { name: 'Dicter une commande' }).click()
  await expect(recording).toHaveAttribute('data-phase', 'recording')
  await page.waitForTimeout(7000)
  await expect(recording).toHaveAttribute('data-phase', 'recording')
  await page.getByRole('button', { name: 'Terminer' }).click()
  const command = `${before} ${PLAYED_MARK} ${after}`
  await expect(page.getByRole('textbox', { name: 'Commande' })).toHaveValue(command, { timeout: 30_000 })
  await page.waitForTimeout(2000)
  const count = await items(page).count()
  await expect(page.getByTestId('history-pending')).toHaveCount(0)
  await page.getByRole('button', { name: 'Envoyer' }).click()
  await expect(items(page)).toHaveCount(count + 1, { timeout: 60_000 })
  await expect(items(page).last()).toContainText(command)

  // Handed over too early: a pause after "transcris ceci", but the phrase went on (Chrome's last words
  // say so when the dictation stops). The music is dropped and the dictation goes on.
  await page.evaluate(
    (phrases) => (window as unknown as VoiceWindow).__phrases.push(...phrases),
    ['transcris ceci>transcris ceci à partir de', 'la mesure 9'],
  )
  await page.getByRole('button', { name: 'Dicter une commande' }).click()
  const bar = page.getByRole('textbox', { name: 'Commande' })
  await expect(bar).toHaveValue('transcris ceci à partir de la mesure 9', { timeout: 15_000 })
  await expect(recording).toHaveCount(0)
  await expect(page.getByText('Enregistrement annulé.')).toHaveCount(0)
})

const { defaultBrowserType: _chromium, ...pixel } = devices['Pixel 7']

test.describe('on an Android phone', () => {
  test.use(pixel)

  test('the sound of a take is kept with the project, after a reload too', async ({ page }) => {
    test.setTimeout(120_000)
    await page.goto('/?provider=scripted')
    await openTestScore(page)
    await page.getByRole('button', { name: 'Enregistrer de la musique' }).click()
    await expect(items(page).last()).toContainText(/c1 : \d+ notes/, { timeout: 60_000 })
    await page.reload()
    // The history link and the menu entry come back from IndexedDB.
    await expect(items(page).last().getByRole('link', { name: 'Son (WAV)' })).toBeVisible()
    await page.getByRole('button', { name: 'Plus d’actions' }).click()
    const download = page.waitForEvent('download')
    await page.getByRole('menuitem', { name: 'Dernier enregistrement (WAV, c1)' }).click()
    const file = await download
    expect(file.suggestedFilename()).toBe('enregistrement-c1.wav')
    const bytes = readFileSync((await file.path())!)
    expect(bytes.subarray(0, 4).toString()).toBe('RIFF')
    expect(bytes.length).toBeGreaterThan(44 + 22050)
    await expect(page.getByTestId('export-notice')).toContainText('enregistrement-c1.wav est dans les Téléchargements')
  })
})

test('an audio file opens as a capture of the score, transcribed like a take', async ({ page }) => {
  test.setTimeout(120_000)
  await page.goto('/?provider=scripted')
  await openTestScore(page)
  await page.getByRole('button', { name: 'Plus d’actions' }).click()
  await expect(page.getByRole('menuitem', { name: 'Ouvrir une prise (audio, MIDI)…' })).toBeVisible()
  await page.keyboard.press('Escape')
  // The motif of the fake microphone, as a file recorded elsewhere.
  await page.getByTestId('open-file').setInputFiles({
    name: 'motif.wav',
    mimeType: 'audio/wav',
    buffer: readFileSync(FAKE_MICROPHONE),
  })
  const entry = items(page).last()
  await expect(entry).toContainText('Fichier audio « motif.wav »', { timeout: 60_000 })
  await expect(entry).toContainText(/c1 : fichier audio « motif\.wav », \d+ notes/)
  await expect(entry.getByRole('link', { name: 'Son (WAV)' })).toBeVisible()
  // One step of undo, like a take of the record button.
  await page.getByRole('button', { name: 'Annuler', exact: true }).click()
  await expect(entry.getByTestId('capture')).toHaveCount(0)
})

test('the count-in button: toggled by a click, its tempo changed by a right click or a long press', async ({
  page,
}) => {
  await page.goto('/?provider=scripted')
  await openTestScore(page)
  const countIn = page.getByRole('button', { name: 'Décompte', exact: true })
  await expect(countIn).toHaveAttribute('aria-pressed', 'false')
  await expect(countIn).toContainText('90')
  await countIn.click()
  await expect(countIn).toHaveAttribute('aria-pressed', 'true')

  // Right click: the tempo panel, without toggling.
  await countIn.click({ button: 'right' })
  const panel = page.getByTestId('tempo-panel')
  await expect(panel).toBeVisible()
  await expect(countIn).toHaveAttribute('aria-pressed', 'true')
  await panel.getByRole('spinbutton', { name: 'Tempo' }).fill('118')
  await panel.getByRole('spinbutton', { name: 'Tempo' }).press('Enter')
  await panel.getByRole('button', { name: 'Plus vite' }).click()
  await panel.getByRole('button', { name: 'Plus vite' }).click()
  await expect(countIn).toContainText('120')
  await page.keyboard.press('Escape')
  await expect(panel).toHaveCount(0)

  // A long press opens it too, and does not toggle the count-in when released.
  const box = (await countIn.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await expect(panel).toBeVisible()
  await page.mouse.up()
  await expect(countIn).toHaveAttribute('aria-pressed', 'true')
  await panel.getByRole('button', { name: 'Fermer' }).click()

  // Kept after a reload.
  await page.reload()
  await expect(countIn).toHaveAttribute('aria-pressed', 'true')
  await expect(countIn).toContainText('120')

  // The count-in at 120: the beats light up during the count-in, then during the take.
  await page.getByRole('button', { name: 'Enregistrer de la musique' }).click()
  const marker = page.getByTestId('beat-marker')
  await expect(page.getByTestId('recording')).toHaveAttribute('data-phase', 'count-in')
  await expect(marker).toHaveAttribute('data-count-in', 'true')
  await expect(marker).toHaveAttribute('data-beat', '3')
  const during = (await marker.boundingBox())!
  await expect(page.getByTestId('recording')).toHaveAttribute('data-phase', 'recording')
  await expect(marker).toHaveAttribute('data-count-in', 'false')
  // The marker stays where it was during the count-in, whatever the texts around it.
  await page.waitForTimeout(1500)
  expect(await marker.boundingBox()).toEqual(during)
  await expect(countIn).toBeDisabled()
  await expect(items(page).last()).toContainText(/c1 : \d+ notes en [\d,]+ s, décompte à 120/, { timeout: 60_000 })
})

test('the piano model (Onsets & Frames) transcribes a piano take in its worker', async ({ page }) => {
  test.setTimeout(120_000)
  await page.goto('/?provider=scripted')
  await openTestScore(page)
  await page.getByTestId('agent-button').click()
  await page.getByTestId('recording-transcription').selectOption('onsets-frames')
  await page.getByRole('button', { name: 'Enregistrer', exact: true }).click()
  // The first 16 s of André's FP-7 take of 13 Dec. 2026, recorded by his phone: 64 notes played.
  await page.getByTestId('open-file').setInputFiles({
    name: 'piano.wav',
    mimeType: 'audio/wav',
    buffer: readFileSync('src/audio/fixtures/fp7-two-parts-16k-16s.wav'),
  })
  const entry = items(page).last()
  await expect(entry).toContainText(/c1 : fichier audio « piano\.wav », \d+ notes/, { timeout: 60_000 })
  const count = Number((await entry.textContent())?.match(/(\d+) notes/)?.[1])
  expect(count).toBeGreaterThan(50)
  expect(count).toBeLessThan(75)
})
