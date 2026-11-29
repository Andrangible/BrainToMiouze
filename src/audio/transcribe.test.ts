import { describe, expect, it } from 'vitest'
import { performance } from '../engine/capture/performance'
import type { CaptureData } from '../engine/model/types'
import { analyzeRecording, type CaptureKind } from './analyze'
import { nodeModel } from './nodeModel'
import { synthesize, type Timbre } from './synth'
import { transcribePitches } from './transcribe'

const JITTER = [0, 25, -30, 15, -20, 30, -10, 20]
const model = nodeModel()
const transcriber = (audio: Float32Array) => transcribePitches(audio, model)

async function heard(played: CaptureData, timbre: Timbre, kind: CaptureKind = 'auto', sampleRate = 22050) {
  const samples = synthesize(played, { timbre, sampleRate })
  return analyzeRecording({ samples, sampleRate }, { kind, transcriber })
}

/** Played onsets (chords once) against heard ones: same count, within 35 ms. */
function expectOnsets(played: CaptureData, capture: CaptureData) {
  const expected = [...new Set(played.notes.map((n) => Math.round(n.start * 1000)))]
  const found = [...new Set(capture.notes.map((n) => Math.round(n.start * 1000)))]
  // Notes of one chord may be found a few milliseconds apart.
  const groups = found.filter((time, i) => i === 0 || time - found[i - 1] > 40)
  expect(groups, `heard ${found.join(' ')}`).toHaveLength(expected.length)
  groups.forEach((time, i) => expect(Math.abs(time - expected[i])).toBeLessThan(35))
}

const midis = (capture: CaptureData) => capture.notes.map((n) => n.midi)

// Chords, humming and taps are covered by the audio corpus (src/corpus/audio.test.ts).
describe('analyzeRecording with Basic Pitch', { timeout: 120_000 }, () => {
  it('transcribes a piano melody', async () => {
    const played = performance('C4q D4e E4e F4q G4q | A4e B4e C5q G4h', { jitter: JITTER })
    const capture = await heard(played, 'piano')
    expect(capture.kind).toBe('notes')
    expect(midis(capture)).toEqual(midis(played))
    expectOnsets(played, capture)
  })

  it('hears no notes in the noise of the room after the last note', async () => {
    // Rumble and 50 Hz hum: Basic Pitch heard G1 notes there before the noise filter (29 Nov. 2026).
    const played = performance('C4q E4q G4q C5q', { legato: 0.9 })
    const samples = synthesize(played, { timbre: 'piano', tail: 3, room: { rumbleDb: -38, humDb: -48, knocks: [4.6] } })
    const capture = await analyzeRecording({ samples, sampleRate: 22050 }, { kind: 'auto', transcriber })
    expect(midis(capture)).toEqual([60, 64, 67, 72])
    expect(capture.ignored).toBeGreaterThan(0)
  })

  it('transcribes a sung melody without splitting held notes, from a 48 kHz recording', async () => {
    const played = performance('G4q A4e B4e C5q D5h B4q', { jitter: JITTER, legato: 0.95 })
    const capture = await heard(played, 'voice', 'auto', 48000)
    expect(midis(capture)).toEqual(midis(played))
    expectOnsets(played, capture)
  })
})
