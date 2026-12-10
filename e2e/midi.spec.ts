import tonejsMidi from '@tonejs/midi'
import { expect, type Page, test } from '@playwright/test'

// A CommonJS package: Node gives it as the default export.
const { Midi } = tonejsMidi

type MidiWindow = Window & {
  /** Plays MIDI messages on the fake keyboard: [milliseconds from now, bytes]. */
  __midiPlay: (messages: [number, number[]][]) => void
  __midiRequests: number
}

/**
 * Replaces Web MIDI: `requestMIDIAccess` gives one keyboard, "Piano de test", whose messages are
 * played by `window.__midiPlay`, stamped on the page's clock like Chrome's.
 */
async function fakeMidi(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as MidiWindow
    w.__midiRequests = 0
    const input = new EventTarget() as EventTarget & { name: string; state: string; id: string }
    Object.assign(input, { name: 'Piano de test', state: 'connected', id: 'fake-1' })
    const access = new EventTarget() as EventTarget & { inputs: Map<string, unknown>; outputs: Map<string, unknown> }
    access.inputs = new Map([['fake-1', input]])
    access.outputs = new Map()
    Object.defineProperty(navigator, 'requestMIDIAccess', {
      value: async () => {
        w.__midiRequests += 1
        return access
      },
    })
    w.__midiPlay = (messages) => {
      for (const [delay, bytes] of messages) {
        setTimeout(() => {
          const event = new Event('midimessage') as Event & { data: Uint8Array }
          Object.defineProperty(event, 'data', { value: new Uint8Array(bytes) })
          Object.defineProperty(event, 'timeStamp', { value: performance.now() })
          input.dispatchEvent(event)
        }, delay)
      }
    }
  })
}

async function chooseMidiKeyboard(page: Page): Promise<void> {
  await page.getByTestId('agent-button').click()
  await page.getByTestId('recording-source').selectOption('midi')
  await expect(page.getByTestId('midi-devices')).toContainText('Enregistrez les réglages')
  await page.getByRole('button', { name: 'Enregistrer', exact: true }).click()
}

/** Four quarter notes at quarter = 120, with the pedal under the last two: [delay, bytes]. */
const MOTIF: [number, number[]][] = [
  [0, [0x90, 67, 90]],
  [450, [0x80, 67, 0]],
  [500, [0x90, 68, 80]],
  [950, [0x80, 68, 0]],
  [1000, [0xb0, 64, 127]],
  [1000, [0x90, 71, 70]],
  [1200, [0x80, 71, 0]],
  [1500, [0x90, 72, 100]],
  [1700, [0x80, 72, 0]],
  [2400, [0xb0, 64, 0]],
]

test('the MIDI keyboard is chosen in the settings, and ⏺ records what is played on it', async ({ page }) => {
  await fakeMidi(page)
  await page.goto('/?player=fake')
  // No permission prompt before the setting is chosen.
  expect(await page.evaluate(() => (window as unknown as MidiWindow).__midiRequests)).toBe(0)
  await chooseMidiKeyboard(page)
  await page.getByTestId('agent-button').click()
  await expect(page.getByTestId('midi-devices')).toContainText('Clavier : Piano de test')
  await page.getByRole('dialog').getByRole('button', { name: 'Annuler', exact: true }).click()

  await page.getByRole('button', { name: 'Enregistrer de la musique' }).click()
  const recording = page.getByTestId('recording')
  await expect(recording).toContainText('À vous : jouez au clavier')
  await page.evaluate((motif) => (window as unknown as MidiWindow).__midiPlay(motif), MOTIF)
  await expect(recording).toContainText('4 notes')
  // The take ends 2 s after the pedal is lifted.
  await expect(recording).toHaveCount(0, { timeout: 8000 })
  const entry = page.getByTestId('history-item').last()
  await expect(entry).toContainText('c1 : clavier MIDI « Piano de test », 4 notes')
  await expect(entry).toContainText('(sol4 sol♯4 si4 do5)')
  await expect(entry).toContainText('pédale ×1')
  await expect(entry.getByTestId('capture')).toContainText('🎹 c1')

  // Listened to with its velocities.
  await entry.getByRole('button', { name: 'Écouter les notes' }).click()
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __played?: { velocity: number }[] }).__played?.length))
    .toBe(4)
  const velocities = await page.evaluate(() =>
    (window as unknown as { __played: { velocity: number }[] }).__played.map((note) => note.velocity),
  )
  expect(velocities).toEqual([90, 80, 70, 100])

  // Downloaded as a MIDI file, with its notes and pedal.
  const download = page.waitForEvent('download')
  await entry.getByRole('button', { name: 'Fichier MIDI' }).click()
  const file = await download
  expect(file.suggestedFilename()).toBe('Piano de test-c1.mid')
  const midi = new Midi(await streamBytes(await file.createReadStream()))
  expect(midi.tracks[0].notes.map((note) => note.midi)).toEqual([67, 68, 71, 72])
  expect(midi.tracks[0].controlChanges[64]).toHaveLength(2)
})

test('nothing played on the keyboard gives up with a message', async ({ page }) => {
  await fakeMidi(page)
  await page.clock.install()
  await page.goto('/')
  await chooseMidiKeyboard(page)
  await page.getByRole('button', { name: 'Enregistrer de la musique' }).click()
  await expect(page.getByTestId('recording')).toContainText('À vous : jouez au clavier')
  await page.clock.runFor(21_000)
  await expect(page.getByTestId('recording')).toHaveCount(0)
  await expect(page.getByText('Aucune note jouée sur le clavier MIDI.')).toBeVisible()
})

test('a MIDI file opens as captures of the score, one per track', async ({ page }) => {
  const midi = new Midi()
  midi.header.setTempo(100)
  midi.header.timeSignatures.push({ ticks: 0, timeSignature: [3, 4] })
  midi.header.update()
  const right = midi.addTrack()
  right.name = 'Main droite'
  ;[60, 62, 64, 65, 67, 69].forEach((key, i) => right.addNote({ midi: key, time: i * 0.3, duration: 0.3 }))
  const left = midi.addTrack()
  left.name = 'Main gauche'
  left.addNote({ midi: 48, time: 0, duration: 1.8 })
  await page.goto('/?provider=scripted')
  await page.getByTestId('open-file').setInputFiles({
    name: 'valse.mid',
    mimeType: 'audio/midi',
    buffer: Buffer.from(midi.toArray()),
  })
  const entry = page.getByTestId('history-item').last()
  await expect(entry).toContainText('Fichier MIDI « valse.mid »')
  await expect(entry).toContainText('c1 : fichier MIDI « valse · Main droite », 6 notes')
  await expect(entry).toContainText('écrit à 100 en 3/4')
  await expect(entry).toContainText('c2 : fichier MIDI « valse · Main gauche », 1 notes')
  await expect(entry.getByTestId('capture')).toHaveCount(2)
  // One step of undo for the whole file.
  await page.getByRole('button', { name: 'Annuler', exact: true }).click()
  await expect(entry.getByRole('button', { name: 'Fichier MIDI' })).toHaveCount(0)
})

async function streamBytes(stream: NodeJS.ReadableStream): Promise<Uint8Array> {
  const chunks: Buffer[] = []
  for await (const chunk of stream) chunks.push(Buffer.from(chunk as Buffer))
  return new Uint8Array(Buffer.concat(chunks))
}

test('a command that announces music listens to the MIDI keyboard (record_audio)', async ({ page }) => {
  await fakeMidi(page)
  await page.goto('/?provider=scripted')
  await chooseMidiKeyboard(page)
  // A5 of the audio corpus; on an empty score its insert_capture fails, but the take is kept.
  await page.getByRole('textbox', { name: 'Commande' }).fill('insère ce motif à la mesure 7 à la flûte')
  await page.getByRole('button', { name: 'Envoyer' }).click()
  const recording = page.getByTestId('recording')
  await expect(recording).toContainText('À vous : jouez au clavier')
  await page.evaluate((motif) => (window as unknown as MidiWindow).__midiPlay(motif), MOTIF)
  await expect(page.getByTestId('history-pending')).toHaveCount(0, { timeout: 10_000 })
  const captures = page.getByTestId('capture')
  await expect(captures.first()).toContainText('🎹 c1')
  await expect(page.getByRole('button', { name: 'Fichier MIDI' }).first()).toBeVisible()
})
