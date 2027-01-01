import { describe, expect, it } from 'vitest'
import { createEmptyScore } from '../engine/empty'
import { buildTestScore } from '../engine/fixtures/testScore'
import { formatPitch } from '../engine/model/pitch'
import type { Score } from '../engine/model/types'
import { findTool } from './tools'

function run(score: Score, name: string, input: unknown) {
  const tool = findTool(name)!
  return tool.run(score, tool.schema.parse(input) as never)
}

/** Pitches written in a measure of a staff, as real pitches. */
function pitches(score: Score, staffId: string, measure: number): string[] {
  const staff = score.staves.find((s) => s.id === staffId)!
  return staff.measures[measure - 1].events.flatMap((event) =>
    event.kind === 'note' ? [event.heads.map((head) => formatPitch(head.pitch)).join('+')] : [],
  )
}

// The test score is in C minor (Bb Eb Ab).
describe('pitches written as the user says them', () => {
  it('take the key signature unless "n", "#" or "b" is written (insert_notes, chords)', () => {
    const score = buildTestScore()
    run(score, 'insert_notes', {
      staff: 'p1',
      measure: 5,
      notes: [
        { pitch: 'B4', duration: 'quarter' },
        { pitch: 'A', duration: 'quarter' },
        { pitch: 'En5', duration: 'quarter' },
        { chord: ['G4', 'Bn4', 'D5'], duration: 'quarter' },
      ],
    })
    expect(pitches(score, 'p1', 5)).toEqual(['Bb4', 'Ab4', 'E5', 'G4+B4+D5'])
  })

  it('apply to patterns and to the upper note of a trill', () => {
    const score = buildTestScore()
    run(score, 'insert_pattern', {
      staff: 'p19',
      measures: { from: 5, to: 5 },
      pitches: ['A2', 'C3', 'E3'],
      rhythm: 'quarter',
    })
    expect(pitches(score, 'p19', 5)).toEqual(['Ab2', 'C3', 'Eb3', 'Ab2'])

    run(score, 'insert_notes', { staff: 'p1', measure: 5, notes: [{ pitch: 'G5', duration: 'whole' }] })
    const [note] = score.staves[0].measures[4].events
    run(score, 'add_ornament', { selection: { notes: [note.id] }, ornament: 'trill', auxiliary: 'An5' })
    expect(note.kind === 'note' && note.ornament).toMatchObject({ type: 'trill', auxiliary: { step: 'A', alter: 0 } })
  })

  it('follow the key of the measure where they are written', () => {
    const score = buildTestScore()
    run(score, 'insert_notes', { staff: 'p1', measure: 5, notes: [{ pitch: 'C5', duration: 'whole' }] })
    run(score, 'set_key_time', { measure: 5, key: { tonic: 'D', mode: 'major' } })
    run(score, 'insert_notes', { staff: 'p1', measure: 5, notes: [{ pitch: 'F5', duration: 'whole' }] })
    expect(pitches(score, 'p1', 5)).toEqual(['F#5'])
  })
})

describe('double bass, bowed or plucked', () => {
  it('adds a jazz double bass, and makes an existing double bass plucked with set_staff', () => {
    const score = createEmptyScore()
    run(score, 'add_staff', { instrument: 'contrabass' })
    run(score, 'set_staff', { staff: 'contrebasse', instrument: 'jazz_bass' })
    run(score, 'add_staff', { instrument: 'jazz_bass' })
    expect(score.staves.map((s) => [s.instrument, s.name])).toEqual([
      ['jazz_bass', 'Contrebasse jazz'],
      ['jazz_bass', 'Contrebasse jazz 2'],
    ])
  })
})
