import { DOMParser } from '@xmldom/xmldom'
import { describe, expect, it } from 'vitest'
import { TOOLS } from '../../agent/tools'
import { createEmptyScore } from '../empty'
import { toMusicXml } from '../export/musicxml'
import { fromMusicXml } from '../import/musicxml'
import { formatPitch } from '../model/pitch'
import type { Score } from '../model/types'
import { scoreView } from '../scoreView'
import { validateScore } from '../validate'
import { measureEvents } from '../voices'
import { addStaff } from './addStaff'
import { setChordSymbols } from './chordSymbols'
import { EngineError } from './errors'
import { insertNotes } from './insertNotes'
import { setStaff } from './setStaff'

const pitches = (score: Score, staff: number) =>
  score.staves[staff].measures.flatMap((m) =>
    measureEvents(m).flatMap((e) => (e.kind === 'note' ? e.heads.map((h) => formatPitch(h.pitch)) : [])),
  )

function violins(): Score {
  const score = createEmptyScore()
  addStaff(score, { instrument: 'violin' })
  insertNotes(score, {
    staff: 'p1',
    measure: 1,
    notes: [
      { pitch: 'E4', duration: 'half' },
      { pitch: 'G4', duration: 'half' },
    ],
  })
  return score
}

describe('set_staff', () => {
  it('renames a staff, then a whole piano with its hands', () => {
    const score = violins()
    expect(setStaff(score, { staff: 'p1', name: 'Violon solo' }).summary).toBe('p1: named "Violon solo"')
    expect(score.staves[0].name).toBe('Violon solo')
    const piano = addStaff(score, { instrument: 'piano' }).staves
    setStaff(score, { staff: piano[1].id, name: 'Clavier' })
    expect(piano.map((s) => [s.name, s.part?.name])).toEqual([
      ['Clavier main droite', 'Clavier'],
      ['Clavier main gauche', 'Clavier'],
    ])
    // A name taken by another staff is numbered.
    expect(setStaff(score, { staff: 'p1', name: 'Clavier' }).summary).toContain('"Clavier 2" (the name was taken)')
    expect(validateScore(score)).toEqual([])
  })

  it('hides the printed name of a staff or of a piano, exported with print-object="no" and read back', () => {
    const score = violins()
    const piano = addStaff(score, { instrument: 'piano' }).staves
    setStaff(score, { staff: 'p1', showName: false })
    setStaff(score, { staff: piano[0].id, showName: false })
    expect(score.staves.map((s) => s.nameHidden)).toEqual([true, true, true])
    expect(validateScore(score)).toEqual([])
    expect(scoreView(score)).toContain('p1 "Violons" (name not printed): violin')
    const xml = toMusicXml(score)
    expect(xml).toContain('<part-name print-object="no">Violons</part-name>')
    expect(xml).toContain('<part-abbreviation print-object="no">Vn.</part-abbreviation>')
    const back = fromMusicXml(new DOMParser().parseFromString(xml, 'text/xml') as never).score
    expect(back.staves.map((s) => [s.name, s.nameHidden])).toEqual([
      ['Piano main droite', true],
      ['Piano main gauche', true],
      ['Violons', true],
    ])
    setStaff(score, { staff: 'p1', showName: true })
    expect(score.staves.find((s) => s.id === 'p1')!.nameHidden).toBeUndefined()
    expect(toMusicXml(score)).toContain('<part-name>Violons</part-name>')
  })

  it('does not print the name of the only instrument, unless asked', () => {
    const score = violins()
    const hidden = '<part-name print-object="no">Violons</part-name>'
    expect(toMusicXml(score)).toContain(hidden)
    expect(scoreView(score)).toContain('p1 "Violons" (name not printed): violin')
    // Read back, it is still the default: a second instrument brings both names.
    const back = fromMusicXml(new DOMParser().parseFromString(toMusicXml(score), 'text/xml') as never).score
    expect(back.staves[0].nameHidden).toBeUndefined()
    setStaff(score, { staff: 'p1', showName: true })
    expect(toMusicXml(score)).not.toContain(hidden)
    setStaff(score, { staff: 'p1', showName: false })
    expect(toMusicXml(score)).toContain(hidden)

    addStaff(back, { instrument: 'piano' })
    expect(toMusicXml(back)).not.toContain('print-object')
    // Both hands of a piano are one instrument.
    const piano = createEmptyScore()
    addStaff(piano, { instrument: 'piano' })
    expect(toMusicXml(piano)).toContain('<part-name print-object="no">Piano</part-name>')
    setStaff(piano, { staff: piano.staves[1].id, showName: true })
    expect(validateScore(piano)).toEqual([])
    expect(toMusicXml(piano)).not.toContain('print-object')
  })

  it('changes the instrument of a staff and keeps its notes and ids, with range warnings', () => {
    const score = violins()
    const ids = score.staves[0].measures[0].events.map((e) => e.id)
    const result = setStaff(score, { staff: 'p1', instrument: 'cello' })
    expect(result.summary).toBe('p1: p1 is now cello, bass clef (was violin, treble clef); named "Violoncelles"')
    expect(score.staves[0]).toMatchObject({
      instrument: 'cello',
      name: 'Violoncelles',
      clef: 'bass',
      abbreviation: 'Vc.',
    })
    expect(score.staves[0].measures[0].events.map((e) => e.id)).toEqual(ids)
    expect(pitches(score, 0)).toEqual(['E4', 'G4'])
    expect(validateScore(score)).toEqual([])
    // A name given with the instrument wins.
    setStaff(score, { staff: 'p1', instrument: 'flute', name: 'Flûte 1' })
    expect(score.staves[0]).toMatchObject({ instrument: 'flute', name: 'Flûte 1', clef: 'treble' })
    expect(setStaff(score, { staff: 'p1', instrument: 'contrabass' }).warnings.join(' ')).toMatch(/extreme register/)
  })

  it('makes a double bass staff a jazz double bass and back, notes, ids and register kept', () => {
    const score = createEmptyScore()
    addStaff(score, { instrument: 'contrabass' })
    insertNotes(score, {
      staff: 'p1',
      measure: 1,
      notes: ['E1', 'G2', 'C2', 'D4'].map((pitch) => ({ pitch, duration: 'quarter' as const })),
    })
    const before = structuredClone(score.staves[0].measures)
    const result = setStaff(score, { staff: 'p1', instrument: 'jazz_bass' })
    expect(result.warnings).toEqual([])
    expect(score.staves[0]).toMatchObject({ instrument: 'jazz_bass', name: 'Contrebasse jazz', clef: 'bass' })
    expect(score.staves[0].measures).toEqual(before)
    expect(validateScore(score)).toEqual([])
    setStaff(score, { staff: 'contrebasse jazz', instrument: 'contrabass' })
    expect(score.staves[0]).toMatchObject({ instrument: 'contrabass', name: 'Contrebasses' })
    expect(score.staves[0].measures).toEqual(before)
  })

  it('turns a staff into a piano on one staff, or into a hand of a two-staff piano', () => {
    const one = violins()
    setStaff(one, { staff: 'p1', instrument: 'piano', oneStaff: 'treble' })
    expect(one.staves.map((s) => [s.instrument, s.name, s.clef, s.part])).toEqual([
      ['piano', 'Piano', 'treble', undefined],
    ])
    expect(validateScore(one)).toEqual([])

    const two = violins()
    const result = setStaff(two, { staff: 'p1', instrument: 'piano' })
    expect(two.staves.map((s) => [s.id, s.name, s.clef, s.part?.index])).toEqual([
      ['p1', 'Piano main droite', 'treble', 0],
      [two.staves[1].id, 'Piano main gauche', 'bass', 1],
    ])
    expect(result.summary).toContain('p1 became the right hand of a two-staff piano')
    expect(pitches(two, 0)).toEqual(['E4', 'G4'])
    expect(pitches(two, 1)).toEqual([])
    expect(validateScore(two)).toEqual([])
  })

  it('makes a bass-clef staff the left hand, its chord symbols moved to the right hand above it', () => {
    const score = createEmptyScore()
    addStaff(score, { instrument: 'flute' })
    const cello = addStaff(score, { instrument: 'cello' }).staff.id
    insertNotes(score, { staff: cello, measure: 1, notes: [{ pitch: 'C3', duration: 'whole' }] })
    setChordSymbols(score, {
      staff: cello,
      measures: { from: 1, to: 1 },
      chords: [{ measure: 1, beat: 1, symbol: 'C' }],
    })
    setStaff(score, { staff: cello, instrument: 'piano' })
    const [flute, right, left] = score.staves
    expect([flute.instrument, right.name, left.id, left.name]).toEqual([
      'flute',
      'Piano main droite',
      cello,
      'Piano main gauche',
    ])
    expect(right.part).toEqual({ id: right.id, index: 0, name: 'Piano' })
    expect(right.measures[0].chords).toHaveLength(1)
    expect(left.measures[0].chords).toBeUndefined()
    expect(pitches(score, 2)).toEqual(['C3'])
    expect(validateScore(score)).toEqual([])
  })

  it('refuses to change the instrument of a hand, an empty name, and nothing to change', () => {
    const score = createEmptyScore()
    const [right] = addStaff(score, { instrument: 'piano' }).staves
    expect(() => setStaff(score, { staff: right.id, instrument: 'violin' })).toThrow(/hand of a two-staff piano/)
    expect(() => setStaff(score, { staff: right.id, instrument: 'piano', oneStaff: 'treble' })).toThrow(EngineError)
    expect(() => setStaff(score, { staff: right.id, name: '  ' })).toThrow(/show_name false/)
    expect(() => setStaff(score, { staff: right.id })).toThrow(/Nothing to change/)
  })

  it('is reached by the set_staff tool, with the one-staff piano choices', () => {
    const score = violins()
    const tool = TOOLS.find((t) => t.name === 'set_staff')!
    const ctx = { origin: score, confirmed: false }
    tool.run(score, tool.schema.parse({ staff: 'p1', instrument: 'piano_one_staff', show_name: false }), ctx)
    expect(score.staves.map((s) => [s.instrument, s.name, s.clef, s.nameHidden])).toEqual([
      ['piano', 'Piano', 'treble', true],
    ])
    expect(validateScore(score)).toEqual([])
  })
})
