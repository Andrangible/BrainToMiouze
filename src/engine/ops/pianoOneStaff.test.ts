import { describe, expect, it } from 'vitest'
import { TOOLS } from '../../agent/tools'
import { createEmptyScore } from '../empty'
import { toMusicXml } from '../export/musicxml'
import { scoreView } from '../scoreView'
import { validateScore } from '../validate'
import { addStaff } from './addStaff'
import { EngineError } from './errors'
import { insertNotes } from './insertNotes'

const tool = (name: string) => TOOLS.find((t) => t.name === name)!

describe('piano on one staff', () => {
  it('adds a single staff named "Piano", without a hand or a brace, between woodwinds and strings', () => {
    const score = createEmptyScore()
    addStaff(score, { instrument: 'flute' })
    addStaff(score, { instrument: 'cello' })
    const result = addStaff(score, { instrument: 'piano', oneStaff: 'treble' })
    expect(score.staves.map((s) => [s.instrument, s.name, s.clef, s.part])).toEqual([
      ['flute', 'Flûte', 'treble', undefined],
      ['piano', 'Piano', 'treble', undefined],
      ['cello', 'Violoncelles', 'bass', undefined],
    ])
    expect(result.summary).toContain('(piano on one staff, treble clef)')
    expect(validateScore(score)).toEqual([])
    const view = scoreView(score)
    expect(view).toContain(`${result.staff.id} "Piano": piano, on a single staff (both hands), treble clef`)
    expect(view).toContain('central register C5')
    const xml = toMusicXml(score)
    expect(xml).toContain('<part-name>Piano</part-name>')
    expect(xml).not.toContain('<staves>')
    expect(xml).not.toContain('<part-group')
  })

  it('takes the register of its clef, and refuses a clef the piano has no staff for', () => {
    const score = createEmptyScore()
    const bass = addStaff(score, { instrument: 'piano', oneStaff: 'bass' }).staff
    expect(scoreView(score)).toContain('bass clef')
    expect(scoreView(score)).toContain('central register C3')
    insertNotes(score, { staff: bass.id, measure: 1, notes: [{ pitch: 'C', duration: 'whole' }] })
    expect(scoreView(score)).toMatch(/m1: C3w \|/)
    expect(() => addStaff(score, { instrument: 'piano', oneStaff: 'alto' })).toThrow(EngineError)
  })

  it('is chosen by add_staff with "piano_one_staff" and "piano_one_staff_bass"', () => {
    const score = createEmptyScore()
    const addTool = tool('add_staff')
    addTool.run(score, addTool.schema.parse({ instrument: 'piano_one_staff' }), { origin: score, confirmed: false })
    addTool.run(score, addTool.schema.parse({ instrument: 'piano_one_staff_bass', name: 'Clavier' }), {
      origin: score,
      confirmed: false,
    })
    expect(score.staves.map((s) => [s.instrument, s.name, s.clef, s.part])).toEqual([
      ['piano', 'Piano', 'treble', undefined],
      ['piano', 'Clavier', 'bass', undefined],
    ])
    expect(validateScore(score)).toEqual([])
  })
})
