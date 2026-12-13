import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { cleanNotesReport } from './postprocess'
import {
  compareTake,
  findOffset,
  fixtureNotes,
  frameLevels,
  levelFromFrames,
  matchNotes,
  type TakeFixture,
  type TimedNote,
} from './takeFixture'

const read = <T>(path: string): T => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8')) as T

describe('take fixtures', () => {
  it('measures the level of a time span from 10 ms frames as on the audio', () => {
    const rate = 1000
    const audio = new Float32Array(1000)
    for (let i = 500; i < 1000; i++) audio[i] = 0.5
    const level = levelFromFrames(frameLevels(audio, rate))
    expect(level(0.6, 0.9)).toBeCloseTo(20 * Math.log10(0.5), 1)
    expect(level(0.4, 0.6)).toBeCloseTo(10 * Math.log10(0.125), 1)
    expect(level(0, 0.3)).toBeLessThan(-100)
  })

  it('finds the offset between a transcription and its reference and matches notes by pitch and start', () => {
    const reference: TimedNote[] = [60, 64, 67, 72].map((midi, i) => ({ midi, start: i * 0.5, duration: 0.4 }))
    const transcribed = [
      ...reference.slice(0, 3).map((note) => ({ ...note, start: note.start + 1.5 })),
      { midi: 79, start: 2.5, duration: 0.3 },
    ]
    expect(findOffset(reference, transcribed)).toBeCloseTo(1.5, 2)
    expect(matchNotes(reference, transcribed, 1.5)).toEqual([
      [0, 0],
      [1, 1],
      [2, 2],
    ])
    const comparison = compareTake(reference, transcribed, 1.5)
    expect(comparison.recall).toBe(0.75)
    expect(comparison.precision).toBe(0.75)
    expect(comparison.extra.harmonic).toHaveLength(1)
  })
})

describe("André's FP-7 take of 13 Dec. 2026, recorded by a phone and as MIDI at the same time", () => {
  const fixture = read<TakeFixture>('./fixtures/fp7-two-parts-audio.json')
  const reference = read<{ notes: number[][] }>('../midi/fixtures/fp7-two-parts.json').notes.map(
    ([midi, start, duration]) => ({ midi, start, duration }),
  )
  const raw = fixtureNotes(fixture)
  const { notes } = cleanNotesReport(raw, {
    onsets: fixture.onsets.map(([time, strength]) => ({ time, strength })),
    level: levelFromFrames(fixture.levels),
    floor: fixture.floor,
    monophonic: 'auto',
  })

  it('the MIDI take starts 1.98 s into the recording', () => {
    expect(findOffset(reference, raw)).toBeCloseTo(1.98, 1)
  })

  it('keeps the notes played and drops strings ringing under the pedal, harmonics and repeats', () => {
    const before = compareTake(reference, raw, 1.98)
    const after = compareTake(reference, notes as TimedNote[], 1.98)
    // Basic Pitch heard 89 % of the notes among 608 sounds; the cleaning keeps all but a few of them.
    expect(before.recall).toBeGreaterThan(0.88)
    expect(after.recall).toBeGreaterThanOrEqual(0.85)
    // 13 Dec. before tuning: recall 84 %, precision 76 % (34 ringing notes heard again, 19 played notes lost).
    expect(after.precision).toBeGreaterThanOrEqual(0.86)
    expect(after.extra.repeat?.length ?? 0).toBeLessThanOrEqual(16)
  })
})
