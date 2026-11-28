import { describe, expect, it } from 'vitest'
import { addDynamic, addInstrument, addStaff, createScore, note, triplet, writeMeasure } from '../engine/build'
import { buildTestScore } from '../engine/fixtures/testScore'
import { frac, ZERO } from '../engine/model/fraction'
import { playbackNotes } from './events'

function score() {
  const s = createScore({
    title: 't',
    key: { fifths: 0, mode: 'major' },
    time: { beats: 4, beatType: 4 },
    measureCount: 2,
  })
  return { s, flute: addStaff(s, 'flute') }
}

describe('playback notes', () => {
  it('times notes at the tempo, with exact triplets (♩ = 60: one second per quarter)', () => {
    const { s, flute } = score()
    writeMeasure(s, flute, 1, [triplet(['C5', 'D5', 'E5'].map((p) => note(p, 'eighth'))), note('F5', 'quarter')])
    const { notes, duration } = playbackNotes(s, { tempo: 60 })
    expect(notes.map((n) => [n.midi, +n.time.toFixed(3), +n.duration.toFixed(3)])).toEqual([
      [72, 0, 0.333],
      [74, 0.333, 0.333],
      [76, 0.667, 0.333],
      [77, 1, 1],
    ])
    expect(duration).toBe(8)
  })

  it('merges tied notes across the barline and starts from a measure', () => {
    const { s, flute } = score()
    writeMeasure(s, flute, 1, [note('G5', 'half'), note('G5', 'half', { tie: true })])
    writeMeasure(s, flute, 2, [note('G5', 'whole')])
    const all = playbackNotes(s, { tempo: 60 }).notes
    expect(all.map((n) => [n.time, n.duration])).toEqual([
      [0, 2],
      [2, 6],
    ])
    const fromTwo = playbackNotes(s, { tempo: 60, fromMeasure: 2 })
    expect(fromTwo.notes.map((n) => [n.time, n.duration])).toEqual([[0, 4]])
    expect(fromTwo.duration).toBe(4)
  })

  it('plays dynamics as velocity, keeps the level of earlier measures, shortens staccato', () => {
    const { s, flute } = score()
    writeMeasure(s, flute, 1, [note('C5', 'half'), note('D5', 'half', { articulations: ['staccato'] })])
    writeMeasure(s, flute, 2, [note('E5', 'whole')])
    addDynamic(s, flute, 1, ZERO, 'p')
    addDynamic(s, flute, 1, frac(1, 2), 'f')
    const { notes } = playbackNotes(s, { tempo: 60 })
    expect(notes.map((n) => n.velocity)).toEqual([50, 92, 92])
    expect(notes[1].duration).toBe(1)
    expect(playbackNotes(s, { fromMeasure: 2 }).notes[0].velocity).toBe(92)
  })

  it('plays every staff of the test score, the piano with its own sound key', () => {
    const { notes } = playbackNotes(buildTestScore())
    expect(new Set(notes.map((n) => n.instrument))).toEqual(new Set(['flute', 'piano', 'viola', 'cello']))
    expect(notes.every((n, i) => i === 0 || n.time >= notes[i - 1].time)).toBe(true)
  })

  it('plays the chords of a piano left hand as several notes at once', () => {
    const { s } = score()
    const [, left] = addInstrument(s, 'piano')
    writeMeasure(s, left, 1, [note(['C3', 'E3', 'G3'], 'whole')])
    expect(playbackNotes(s).notes.map((n) => n.midi)).toEqual([48, 52, 55])
  })
})
