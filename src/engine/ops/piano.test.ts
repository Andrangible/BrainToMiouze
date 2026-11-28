import { describe, expect, it } from 'vitest'
import { createEmptyScore } from '../empty'
import { formatPitch } from '../model/pitch'
import type { Score, Staff } from '../model/types'
import { scoreView } from '../scoreView'
import { validateScore } from '../validate'
import { addStaff } from './addStaff'
import { deleteSelection } from './delete'
import { double } from './double'
import { insertNotes } from './insertNotes'
import { findStaff } from './staves'

const pitches = (staff: Staff, measure: number): string[] =>
  staff.measures[measure - 1].events.flatMap((e) =>
    e.kind === 'note' ? [e.heads.map((h) => formatPitch(h.pitch)).join('+')] : [],
  )

function orchestra(): Score {
  const score = createEmptyScore()
  for (const instrument of ['flute', 'oboe', 'viola', 'cello']) addStaff(score, { instrument })
  return score
}

describe('piano', () => {
  it('adds two braced staves, right hand above left hand, between woodwinds and strings', () => {
    const score = orchestra()
    const result = addStaff(score, { instrument: 'piano' })
    const [right, left] = result.staves
    expect(score.staves.map((s) => s.instrument)).toEqual(['flute', 'oboe', 'piano', 'piano', 'viola', 'cello'])
    expect([right.name, right.clef, left.name, left.clef]).toEqual([
      'Piano main droite',
      'treble',
      'Piano main gauche',
      'bass',
    ])
    expect(right.part).toEqual({ id: right.id, index: 0, name: 'Piano' })
    expect(left.part).toEqual({ id: right.id, index: 1, name: 'Piano' })
    expect(result.changedIds).toEqual([right.id, left.id])
    expect(result.summary).toContain('2 braced staves')
    expect(validateScore(score)).toEqual([])
  })

  it('numbers a second piano and keeps both parts valid', () => {
    const score = orchestra()
    addStaff(score, { instrument: 'piano' })
    const second = addStaff(score, { instrument: 'piano' }).staves
    expect(second.map((s) => s.name)).toEqual(['Piano 2 main droite', 'Piano 2 main gauche'])
    expect(validateScore(score)).toEqual([])
  })

  it('finds a staff by its hand, and asks for an id when "piano" names both', () => {
    const score = orchestra()
    const [right, left] = addStaff(score, { instrument: 'piano' }).staves
    expect(findStaff(score, 'main gauche')).toBe(left)
    expect(findStaff(score, 'piano main droite')).toBe(right)
    expect(findStaff(score, 'md')).toBe(right)
    expect(() => findStaff(score, 'piano')).toThrow(/ambiguous.*Use the staff id/)
  })

  it('places pitches without octave in the register of each hand', () => {
    const score = orchestra()
    const [right, left] = addStaff(score, { instrument: 'piano' }).staves
    insertNotes(score, { staff: right.id, measure: 1, notes: [{ pitch: 'E', duration: 'whole' }] })
    insertNotes(score, { staff: left.id, measure: 1, notes: [{ pitches: ['C', 'Eb', 'G'], duration: 'whole' }] })
    expect(pitches(right, 1)).toEqual(['E5'])
    expect(pitches(left, 1)).toEqual(['C3+Eb3+G3'])
    expect(scoreView(score, { from: 1, to: 1 })).toMatch(
      /"Piano main gauche": piano, bottom staff .* central register C3/,
    )
  })

  it('doubles a staff onto one hand', () => {
    const score = orchestra()
    const [, left] = addStaff(score, { instrument: 'piano' }).staves
    insertNotes(score, {
      staff: 'cello',
      measure: 1,
      notes: ['C3', 'D3', 'Eb3', 'F3'].map((pitch) => ({ pitch, duration: 'quarter' as const })),
    })
    double(score, { selection: { staff: 'cello', measures: { from: 1, to: 1 } }, target: 'main gauche' })
    expect(pitches(left, 1)).toEqual(['C3', 'D3', 'Eb3', 'F3'])
    expect(validateScore(score)).toEqual([])
  })

  it('removes both staves when one hand is removed', () => {
    const score = orchestra()
    addStaff(score, { instrument: 'piano' })
    const result = deleteSelection(score, { selection: { staff: 'main gauche' }, what: 'staff' })
    expect(score.staves.map((s) => s.instrument)).toEqual(['flute', 'oboe', 'viola', 'cello'])
    expect(result.summary).toMatch(/main droite.*main gauche/)
    expect(validateScore(score)).toEqual([])
  })

  it('reports a part left with one staff', () => {
    const score = orchestra()
    const [, left] = addStaff(score, { instrument: 'piano' }).staves
    score.staves = score.staves.filter((s) => s !== left)
    expect(validateScore(score)).toContainEqual(expect.stringMatching(/has 1 staves, not 2/))
  })
})
