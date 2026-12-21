import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { createEmptyScore } from '../engine/empty'
import { midiNumber } from '../engine/model/pitch'
import type { Score } from '../engine/model/types'
import { addStaff } from '../engine/ops/addStaff'
import { addCapture } from '../engine/ops/captures'
import { insertCapture } from '../engine/ops/insertCapture'
import { setKeyTime } from '../engine/ops/setKeyTime'
import { validateScore } from '../engine/validate'
import { measureEvents } from '../engine/voices'
import { dropStrayEdges, pianoNotes } from './analyze'

/** André's waltz heard by Onsets & Frames on the Surface (21 Dec. 2026): [midi, start, duration, velocity, onset]. */
const take = JSON.parse(readFileSync(new URL('./fixtures/oaf-waltz.json', import.meta.url), 'utf8')) as {
  duration: number
  notes: [number, number, number, number, number][]
}
const heard = take.notes.map(([midi, start, duration, velocity, onset]) => ({ midi, start, duration, velocity, onset }))

describe('stray sounds at the ends of a piano take', () => {
  it('drops the noises before and after the music, and a one-frame click', () => {
    const notes = pianoNotes(heard)
    const dropped = heard.filter((note) => !notes.some((kept) => kept.start === note.start && kept.midi === note.midi))
    // D♯4 and D♯5 before the first bass; B4 of 30 ms in the middle; A♯6 F♯6 C7 after the last chord.
    expect(dropped.map((note) => note.midi)).toEqual([63, 75, 71, 94, 90, 96])
    expect(dropped[2].start).toBeCloseTo(15, 1)
    expect(notes[0].midi).toBe(48)
  })

  it('keeps a short note close to the music, and a long one far from it', () => {
    const music = [0, 0.5, 1, 1.5, 2].map((start) => ({ midi: 60, start, duration: 0.4, velocity: 60 }))
    // A staccato pickup 0.25 s before the first note, and a held last note well after the others.
    const pickup = { midi: 55, start: -0.35, duration: 0.1, velocity: 50 }
    const last = { midi: 48, start: 4, duration: 1.5, velocity: 50 }
    expect(dropStrayEdges([pickup, ...music, last])).toHaveLength(7)
    // A loud short sound far before: louder than the music, it may be a note.
    const loud = { midi: 72, start: -2, duration: 0.1, velocity: 90 }
    expect(dropStrayEdges([loud, ...music])).toHaveLength(6)
    expect(dropStrayEdges([{ ...loud, velocity: 30 }, ...music])).toHaveLength(5)
  })
})

describe('hands of a waltz: the melody first', () => {
  function written(): Score {
    const score = createEmptyScore()
    setKeyTime(score, { key: { tonic: 'E', mode: 'minor' }, time: { beats: 3, beatType: 4 } })
    addStaff(score, { instrument: 'piano' })
    addCapture(score, { kind: 'notes', duration: take.duration, notes: pianoNotes(heard) })
    insertCapture(score, {
      capture: 'c1',
      staff: score.staves[0].id,
      measure: 1,
      grid: 'auto',
      keep: 'both',
      chords: 'split',
      tempo: 134,
    })
    expect(validateScore(score)).toEqual([])
    return score
  }
  const pitches = (score: Score, staff: number) =>
    score.staves[staff].measures.flatMap((measure) =>
      measureEvents(measure).flatMap((event) =>
        event.kind === 'note' ? event.heads.map((head) => midiNumber(head.pitch)) : [],
      ),
    )

  it('writes the accompaniment, E3–G3 and D♯3–F♯3 under the melody, in the left hand', () => {
    const score = written()
    // The right hand had G3, E3–G3 and G♯3 under F4 F♯4 G4 (split by register): now it has the melody only.
    expect(Math.min(...pitches(score, 0))).toBeGreaterThanOrEqual(60)
    const left = pitches(score, 1)
    for (const midi of [48, 52, 55, 51, 54, 44]) expect(left).toContain(midi)
  })

  it('starts the measures on the first bass, not on the noise before it', () => {
    const score = written()
    const first = measureEvents(score.staves[1].measures[0])[0]
    expect(first.kind === 'note' && first.heads.map((head) => midiNumber(head.pitch))).toEqual([48])
  })
})
