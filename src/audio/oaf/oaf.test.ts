import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { analyzeRecording } from '../analyze'
import { compareTake, findOffset } from '../takeFixture'
import { decodeWav } from '../wav'
import { decodeNotes, dropWeakOctaves, OAF_PITCHES } from './decode'
import { MEL_BINS, melSpectrogram } from './mel'
import { nodeOafSession, nodeTensor } from './node'
import { transcribePiano } from './run'

const read = <T>(path: string): T => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8')) as T

/** The signal whose spectrogram magenta computed for fixtures/mel-magenta.json. */
function signal(): Float32Array {
  const audio = new Float32Array(16000)
  for (let i = 0; i < audio.length; i++) {
    const t = i / 16000
    const env = Math.exp(-3 * t) * (t > 0.25 ? 1 : 0)
    audio[i] =
      0.3 * env * Math.sin(2 * Math.PI * 261.63 * t) +
      0.2 * env * Math.sin(2 * Math.PI * 329.63 * t) +
      0.1 * Math.exp(-2 * t) * Math.sin(2 * Math.PI * 98 * t) +
      0.001 * Math.sin((i * i) % 7919)
  }
  return audio
}

describe('Onsets & Frames: mel spectrogram', () => {
  it('is the one magenta computes', () => {
    const fixture = read<{ frames: number; rows: Record<string, number[]> }>('./fixtures/mel-magenta.json')
    const mel = melSpectrogram(signal())
    expect(mel.length / MEL_BINS).toBe(fixture.frames)
    for (const [frame, row] of Object.entries(fixture.rows)) {
      const ours = mel.subarray(Number(frame) * MEL_BINS, (Number(frame) + 1) * MEL_BINS)
      for (let m = 0; m < MEL_BINS; m++) expect(Math.abs(ours[m] - row[m])).toBeLessThan(0.02)
    }
  })
})

describe('Onsets & Frames: decoding', () => {
  /** Outputs of `count` frames where the given pitches (0..87) have onsets and frames. */
  function outputs(count: number, marks: { pitch: number; onsets: number[]; frames: number[] }[]) {
    const make = () => new Float32Array(count * OAF_PITCHES)
    const result = { onsets: make(), frames: make(), velocities: make() }
    for (const { pitch, onsets, frames } of marks) {
      for (const f of onsets) {
        result.onsets[f * OAF_PITCHES + pitch] = 0.9
        result.velocities[f * OAF_PITCHES + pitch] = 0.5
      }
      for (const f of frames) result.frames[f * OAF_PITCHES + pitch] = 0.9
    }
    return result
  }

  it('starts a note on an onset, holds it while its frames sound, and starts again on a new onset', () => {
    const notes = decodeNotes(
      outputs(20, [
        // Middle C (39): struck on frame 2, held to frame 6, struck again on frame 8 while still sounding.
        { pitch: 39, onsets: [2, 3, 8], frames: [2, 3, 4, 5, 6, 7, 8, 9] },
        // A frame without an onset starts nothing.
        { pitch: 50, onsets: [], frames: [4, 5] },
      ]),
      { shift: 0 },
    )
    expect(notes.map(({ midi, start, duration, velocity }) => ({ midi, start, duration, velocity }))).toEqual([
      { midi: 60, start: 0.064, duration: 0.192, velocity: 50 },
      { midi: 60, start: 0.256, duration: 0.064, velocity: 50 },
    ])
  })

  it('leaves out a weak note an octave below a clearer one struck with it, and keeps the others', () => {
    const note = (midi: number, start: number, onset: number) => ({ midi, start, onset })
    const kept = [
      note(60, 1, 0.9),
      // Clear enough to be an octave played; struck at another time; not an octave below.
      note(48, 1.02, 0.6),
      note(48, 2, 0.4),
      note(57, 1, 0.4),
    ]
    expect(dropWeakOctaves([...kept, note(48, 1.03, 0.4), note(36, 1, 0.45)])).toEqual(kept)
  })

  it('moves the starts by the shift measured against the MIDI', () => {
    const [note] = decodeNotes(outputs(4, [{ pitch: 39, onsets: [1], frames: [1] }]))
    expect(note.start).toBeCloseTo(0.032 + 0.056, 3)
  })
})

describe("Onsets & Frames on André's FP-7 take of 13 Dec. 2026 (phone, first 16 s), against its MIDI", () => {
  const reference = read<{ notes: number[][] }>('../../midi/fixtures/fp7-two-parts.json')
    .notes.map(([midi, start, duration]) => ({ midi, start, duration }))
    // The excerpt ends 16 s into the recording, which leads the MIDI by 1.98 s.
    .filter((note) => note.start + 1.98 < 15.5)
  const { samples, sampleRate } = decodeWav(
    new Uint8Array(readFileSync(new URL('../fixtures/fp7-two-parts-16k-16s.wav', import.meta.url))),
  )

  it('hears nearly every note played, and almost nothing else', async () => {
    const notes = dropWeakOctaves(await transcribePiano(await nodeOafSession(), nodeTensor, samples))
    expect(findOffset(reference, notes)).toBeCloseTo(1.98, 1)
    const comparison = compareTake(reference, notes, 1.98)
    // 23 Dec. 2026, on this fast opening: recall 0.88, precision 0.85 (0.83 and 0.88 with magenta's
    // threshold); on the whole take 0.90 and 0.93, Basic Pitch cleaned 0.85 and 0.87.
    expect(comparison.recall).toBeGreaterThan(0.86)
    expect(comparison.precision).toBeGreaterThan(0.82)
  }, 30_000)

  it('gives a capture with the confidence and velocity of each note', async () => {
    expect(sampleRate).toBe(16000)
    const piano = async (audio: Float32Array) => transcribePiano(await nodeOafSession(), nodeTensor, audio)
    const capture = await analyzeRecording(
      { samples, sampleRate },
      { kind: 'auto', transcriber: () => Promise.reject(new Error('not Basic Pitch')), piano },
    )
    expect(capture.kind).toBe('notes')
    expect(capture.notes.length).toBeGreaterThan(30)
    for (const note of capture.notes) {
      expect(note.velocity).toBeGreaterThanOrEqual(10)
      expect(note.confidence).toBeGreaterThanOrEqual(0.5)
    }
  }, 30_000)
})
