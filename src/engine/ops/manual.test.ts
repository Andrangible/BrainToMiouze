import { describe, expect, it } from 'vitest'
import { createEmptyScore } from '../empty'
import { toMusicXml } from '../export/musicxml'
import { chromaticNeighbor, formatPitch, parsePitch } from '../model/pitch'
import type { Event, KeySignature, Score } from '../model/types'
import { validateScore } from '../validate'
import { addStaff } from './addStaff'
import type { EngineError } from './errors'
import { insertNotes, type NoteInput } from './insertNotes'
import {
  changeDuration,
  insertEvent,
  makeTuplet,
  movePitches,
  nudge,
  removeTuplet,
  selectionDurations,
  toggleTie,
  tupletName,
} from './manual'
import { setKeyTime } from './setKeyTime'

function flute(notes: NoteInput[], key: { tonic: string; mode: 'major' | 'minor' } = { tonic: 'C', mode: 'major' }) {
  const score = createEmptyScore()
  addStaff(score, { instrument: 'flute' })
  setKeyTime(score, { key, time: { beats: 4, beatType: 4 } })
  insertNotes(score, { staff: 'flute', measure: 1, notes })
  return score
}

const eventText = (event: Event) => {
  const value = `${event.value}${'.'.repeat(event.dots)}`
  if (event.kind === 'rest') return event.fullMeasure ? 'R' : `r/${value}`
  const tie = event.heads.some((head) => head.tieToNext) ? '~' : ''
  return `${event.heads.map((head) => formatPitch(head.pitch)).join('+')}${tie}/${value}`
}
const measures = (score: Score, staff = 0) =>
  score.staves[staff].measures.map((measure) => measure.events.map(eventText).join(' '))
const noteIds = (score: Score, measure: number, staff = 0) =>
  score.staves[staff].measures[measure - 1].events.flatMap((event) =>
    event.kind === 'note' ? [event.heads[0].id] : [event.id],
  )

function expectValid(score: Score): void {
  expect(validateScore(score)).toEqual([])
  expect(() => toMusicXml(score)).not.toThrow()
}

describe('chromaticNeighbor', () => {
  const cMajor: KeySignature = { fifths: 0, mode: 'major' }
  const cMinor: KeySignature = { fifths: -3, mode: 'minor' }
  const step = (name: string, direction: 1 | -1, key: KeySignature) =>
    formatPitch(chromaticNeighbor(parsePitch(name), direction, key))

  it('writes a sharp going up and a flat going down outside the key', () => {
    expect(step('C4', 1, cMajor)).toBe('C#4')
    expect(step('D4', -1, cMajor)).toBe('Db4')
    expect(step('E4', 1, cMajor)).toBe('F4')
    expect(step('C4', -1, cMajor)).toBe('B3')
    expect(step('B3', 1, cMajor)).toBe('C4')
  })

  it('prefers the notes of the key', () => {
    expect(step('D4', 1, cMinor)).toBe('Eb4')
    expect(step('G4', 1, cMinor)).toBe('Ab4')
    expect(step('Bb4', 1, cMinor)).toBe('B4')
    expect(step('E4', -1, cMinor)).toBe('Eb4')
  })
})

describe('movePitches', () => {
  it('moves the selected notes by a semitone, spelled in the key', () => {
    const score = flute(
      [
        { pitch: 'C5', duration: 'quarter' },
        { pitch: 'D5', duration: 'quarter' },
        { pitch: 'G5', duration: 'half' },
      ],
      { tonic: 'C', mode: 'minor' },
    )
    const [c, d] = noteIds(score, 1)
    const result = movePitches(score, { selection: { notes: [c, d] }, by: 'semitone', direction: 1 })
    expect(measures(score)[0]).toBe('C#5/quarter Eb5/quarter G5/half')
    expect(result.changedIds).toEqual([c, d])
    expectValid(score)
  })

  it('moves a tied note as a whole, from any of its parts', () => {
    const score = flute([
      { pitch: 'C5', duration: 'half' },
      { pitch: 'E5', duration: 'whole' },
      { pitch: 'G5', duration: 'half' },
    ])
    // E5 crosses the barline: two tied halves.
    const second = noteIds(score, 2)[0]
    movePitches(score, { selection: { notes: [second] }, by: 'octave', direction: -1 })
    expect(measures(score)).toEqual(['C5/half E4~/half', 'E4/half G5/half'])
    expectValid(score)
  })

  it('moves every chosen head of a chord, and keeps them selected when their length changes', () => {
    const score = flute([{ chord: ['C5', 'E5', 'G5'], duration: 'half' }])
    const chord = score.staves[0].measures[0].events[0]
    const notes = chord.kind === 'note' ? chord.heads.map((head) => head.id) : []
    movePitches(score, { selection: { notes }, by: 'octave', direction: 1 })
    expect(measures(score)[0]).toBe('C6+E6+G6/half r/half')
    movePitches(score, { selection: { notes: notes.slice(0, 2) }, by: 'octave', direction: -1 })
    expect(measures(score)[0]).toBe('C5+E5+G6/half r/half')
    expect(changeDuration(score, { selection: { notes }, change: { value: 'quarter' } }).selected).toEqual(notes)
  })

  it('moves the whole range of a staff, and refuses rests only', () => {
    const score = flute([{ pitch: 'C5', duration: 'quarter' }])
    movePitches(score, { selection: { staff: 'flute', measures: { from: 1, to: 1 } }, by: 'semitone', direction: -1 })
    expect(measures(score)[0]).toBe('B4/quarter r/quarter r/half')
    const rest = noteIds(score, 1)[1]
    expect(() => movePitches(score, { selection: { notes: [rest] }, by: 'semitone', direction: 1 })).toThrow(
      /aucune note/,
    )
  })
})

describe('insertEvent', () => {
  const scale = (): NoteInput[] => ['C5', 'D5', 'E5', 'F5'].map((pitch) => ({ pitch, duration: 'quarter' as const }))

  it('inserts after the selection and pushes the next notes into the rests that follow', () => {
    const score = flute(scale())
    insertNotes(score, { staff: 'flute', measure: 2, notes: [{ rest: true, duration: 'whole' }] })
    const d = noteIds(score, 1)[1]
    const result = insertEvent(score, { selection: { notes: [d] }, where: 'after', rest: false, value: 'quarter' })
    expect(measures(score)).toEqual(['C5/quarter D5/quarter D5/quarter E5/quarter', 'F5/quarter r/quarter r/half'])
    expect(result.inserted).toHaveLength(1)
    expect(noteIds(score, 1)[2]).toBe(result.inserted[0])
    expect(score.measures).toHaveLength(2)
    expectValid(score)
  })

  it('inserts before the selection, with the pitch of the selected note', () => {
    const score = flute([
      { pitch: 'C5', duration: 'quarter' },
      { pitch: 'D5', duration: 'quarter' },
    ])
    const d = noteIds(score, 1)[1]
    insertEvent(score, { selection: { notes: [d] }, where: 'before', rest: false, value: 'eighth' })
    expect(measures(score)[0]).toBe('C5/quarter D5/eighth D5/quarter r/eighth r/quarter')
    expectValid(score)
  })

  it('inserts a rest, and adds measures when no rest makes room', () => {
    const score = flute(scale())
    const c = noteIds(score, 1)[0]
    const result = insertEvent(score, { selection: { notes: [c] }, where: 'before', rest: true, value: 'half' })
    expect(measures(score)).toEqual(['r/half C5/quarter D5/quarter', 'E5/quarter F5/quarter r/half'])
    expect(result.pitches).toEqual([])
    expect(score.staves[0].measures[0].events[0].id).toBe(result.inserted[0])
    expectValid(score)
  })

  it('inserts after a range, at the start of the next measure', () => {
    const score = flute(scale())
    insertEvent(score, {
      selection: { staff: 'flute', measures: { from: 1, to: 1 } },
      where: 'after',
      rest: false,
      value: 'half',
    })
    expect(measures(score)).toEqual(['C5/quarter D5/quarter E5/quarter F5/quarter', 'F5/half r/half'])
    expectValid(score)
  })

  it('does not cut a tuplet or a tie', () => {
    const score = flute([
      { pitch: 'C5', duration: 'eighth', tuplet: { actual: 3, normal: 2 } },
      { pitch: 'D5', duration: 'eighth', tuplet: { actual: 3, normal: 2 } },
      { pitch: 'E5', duration: 'eighth', tuplet: { actual: 3, normal: 2 } },
      { pitch: 'G5', duration: 'half', tie: true },
      { pitch: 'G5', duration: 'quarter' },
    ])
    const [, d, , g] = noteIds(score, 1)
    insertEvent(score, { selection: { notes: [d] }, where: 'after', rest: false, value: 'quarter' })
    // After the triplet, not inside it.
    expect(measures(score)[0]).toBe('C5/eighth D5/eighth E5/eighth D5/quarter G5~/half')
    insertEvent(score, { selection: { notes: [g] }, where: 'after', rest: true, value: 'quarter' })
    // After the tied G5, not between its parts.
    expect(measures(score)[1]).toBe('G5/quarter r/quarter r/half')
    expectValid(score)
  })

  it('explains in French when a pushed tuplet would cross a barline', () => {
    const score = flute([
      { pitch: 'C5', duration: 'half' },
      { pitch: 'D5', duration: 'quarter' },
      { pitch: 'C5', duration: 'eighth', tuplet: { actual: 3, normal: 2 } },
      { pitch: 'D5', duration: 'eighth', tuplet: { actual: 3, normal: 2 } },
      { pitch: 'E5', duration: 'eighth', tuplet: { actual: 3, normal: 2 } },
    ])
    const c = noteIds(score, 1)[0]
    let error: EngineError | undefined
    try {
      insertEvent(score, { selection: { notes: [c] }, where: 'after', rest: false, value: 'eighth' })
    } catch (caught) {
      error = caught as EngineError
    }
    expect(error?.message).toMatch(/n-olet passerait une barre/)
  })
})

describe('changeDuration', () => {
  const scale = (): NoteInput[] => ['C5', 'D5', 'E5', 'F5'].map((pitch) => ({ pitch, duration: 'quarter' as const }))
  const fail = (score: Score, ...args: Parameters<typeof changeDuration>[1][]) => {
    try {
      changeDuration(score, args[0])
    } catch (caught) {
      return (caught as EngineError).message
    }
    return undefined
  }

  it('lengthens a note over what follows, and shortens it with a rest after', () => {
    const score = flute(scale())
    const [c] = noteIds(score, 1)
    const longer = changeDuration(score, { selection: { notes: [c] }, change: { value: 'half' } })
    expect(measures(score)[0]).toBe('C5/half E5/quarter F5/quarter')
    expect(longer).toMatchObject({ selected: [c], overwrote: true, leftRests: false })
    const shorter = changeDuration(score, { selection: { notes: [c] }, change: { value: 'eighth' } })
    expect(measures(score)[0]).toBe('C5/eighth r/eighth r/quarter E5/quarter F5/quarter')
    expect(shorter).toMatchObject({ selected: [c], overwrote: false, leftRests: true })
    expectValid(score)
  })

  it('leaves a rest where a note is only partly covered, and runs on past the barline with a tie', () => {
    const score = flute([
      { pitch: 'C5', duration: 'quarter' },
      { pitch: 'D5', duration: 'half' },
      { pitch: 'E5', duration: 'quarter' },
    ])
    const [c, , e] = noteIds(score, 1)
    changeDuration(score, { selection: { notes: [c] }, change: { value: 'half' } })
    expect(measures(score)[0]).toBe('C5/half r/quarter E5/quarter')
    changeDuration(score, { selection: { notes: [e] }, change: { value: 'half' } })
    expect(measures(score)).toEqual(['C5/half r/quarter E5~/quarter', 'E5/quarter r/quarter r/half'])
    expectValid(score)
  })

  it('writes selected neighbours one after the other, notes and rests alike', () => {
    const score = flute(scale())
    const [c, d, e, f] = noteIds(score, 1)
    changeDuration(score, { selection: { notes: [d, e] }, change: { value: 'eighth' } })
    expect(measures(score)[0]).toBe('C5/quarter D5/eighth E5/eighth r/quarter F5/quarter')
    // A range: everything in it, rests included.
    changeDuration(score, { selection: { staff: 'flute', measures: { from: 1, to: 1 } }, change: { value: 'eighth' } })
    expect(measures(score)).toEqual(['C5/eighth D5/eighth E5/eighth r/eighth F5/eighth r/eighth r/quarter'])
    expect(
      [c, d, e, f].every((id) =>
        score.staves[0].measures[0].events.some((event) => event.kind === 'note' && event.heads[0].id === id),
      ),
    ).toBe(true)
    expectValid(score)
  })

  it('changes a tied note as a whole, and keeps its first part selected', () => {
    const score = flute([
      { pitch: 'C5', duration: 'half' },
      { pitch: 'G5', duration: 'half', tie: true },
      { pitch: 'G5', duration: 'half' },
      { pitch: 'A5', duration: 'half' },
    ])
    const g = noteIds(score, 1)[1]
    const tail = noteIds(score, 2)[0]
    expect(selectionDurations(score, { notes: [tail] }).durations).toEqual([{ value: 'whole', dots: 0 }])
    const result = changeDuration(score, { selection: { notes: [tail] }, change: { value: 'quarter' } })
    expect(measures(score)).toEqual(['C5/half G5/quarter r/quarter', 'r/half A5/half'])
    expect(result.selected).toEqual([g])
    expectValid(score)
  })

  it('adds a dot, then removes it', () => {
    const score = flute(scale())
    const [c, , e] = noteIds(score, 1)
    const added = changeDuration(score, { selection: { notes: [c] }, change: { dot: true } })
    expect(added.dotted).toBe(true)
    expect(measures(score)[0]).toBe('C5/quarter. r/eighth E5/quarter F5/quarter')
    // Mixed: every one gets a dot.
    changeDuration(score, { selection: { notes: [c, e] }, change: { dot: true } })
    expect(measures(score)[0]).toBe('C5/quarter. r/eighth E5/quarter. r/eighth')
    const removed = changeDuration(score, { selection: { notes: [c, e] }, change: { dot: true } })
    expect(removed.dotted).toBe(false)
    expect(measures(score)[0]).toBe('C5/quarter r/eighth r/eighth E5/quarter r/eighth r/eighth')
    expectValid(score)
  })

  it('changes a whole tuplet, and explains in French when it would cut one', () => {
    const triplet = { actual: 3, normal: 2 }
    const score = flute([
      { pitch: 'C5', duration: 'eighth', tuplet: triplet },
      { pitch: 'D5', duration: 'eighth', tuplet: triplet },
      { pitch: 'E5', duration: 'eighth', tuplet: triplet },
      { pitch: 'G5', duration: 'quarter' },
      { pitch: 'C5', duration: 'eighth', tuplet: triplet },
      { pitch: 'D5', duration: 'eighth', tuplet: triplet },
      { pitch: 'E5', duration: 'eighth', tuplet: triplet },
    ])
    const [c, d, e, g] = noteIds(score, 1)
    expect(fail(score, { selection: { notes: [d] }, change: { value: 'quarter' } })).toMatch(/n-olet serait coupé/)
    expect(fail(score, { selection: { notes: [g] }, change: { dot: true } })).toMatch(/n-olet serait coupé/)
    changeDuration(score, { selection: { notes: [c, d, e] }, change: { value: 'eighth' } })
    expect(measures(score)[0]).toBe('C5/eighth D5/eighth E5/eighth r/eighth C5/eighth D5/eighth E5/eighth r/quarter')
    expectValid(score)
  })

  it('changes rests too', () => {
    const score = flute([
      { pitch: 'C5', duration: 'quarter' },
      { rest: true, duration: 'quarter' },
      { pitch: 'E5', duration: 'quarter' },
      { pitch: 'F5', duration: 'quarter' },
    ])
    const rest = score.staves[0].measures[0].events[1].id
    expect(selectionDurations(score, { notes: [rest] }).rests).toBe(true)
    changeDuration(score, { selection: { notes: [rest] }, change: { value: 'half' } })
    expect(measures(score)[0]).toBe('C5/quarter r/half F5/quarter')
    // A measure of rests only stays one whole-measure rest.
    insertNotes(score, { staff: 'flute', measure: 2, notes: [{ rest: true, duration: 'whole' }] })
    const whole = score.staves[0].measures[1].events[0].id
    expect(selectionDurations(score, { notes: [whole] }).durations).toEqual([{ value: 'whole', dots: 0 }])
    changeDuration(score, { selection: { notes: [whole] }, change: { value: 'quarter' } })
    expect(measures(score)[1]).toBe('R')
    expectValid(score)
  })
})

describe('insert and overwrite modes', () => {
  const scale = (): NoteInput[] => ['C5', 'D5', 'E5', 'F5'].map((pitch) => ({ pitch, duration: 'quarter' as const }))
  const withRest = () => {
    const score = flute(scale())
    insertNotes(score, { staff: 'flute', measure: 2, notes: [{ rest: true, duration: 'whole' }] })
    return score
  }
  const message = (run: () => unknown) => {
    try {
      run()
    } catch (caught) {
      return (caught as EngineError).message
    }
    return undefined
  }

  it('inserts over the neighbour in overwrite mode', () => {
    const score = flute(scale())
    const [c, d] = noteIds(score, 1)
    const after = insertEvent(score, {
      selection: { notes: [d] },
      where: 'after',
      rest: false,
      value: 'quarter',
      mode: 'overwrite',
    })
    expect(measures(score)[0]).toBe('C5/quarter D5/quarter D5/quarter F5/quarter')
    expect(after.overwrote).toBe(true)
    insertEvent(score, { selection: { notes: [d] }, where: 'before', rest: true, value: 'quarter', mode: 'overwrite' })
    expect(measures(score)[0]).toBe('r/quarter D5/quarter D5/quarter F5/quarter')
    expect(
      message(() =>
        insertEvent(score, {
          selection: { notes: [d] },
          where: 'before',
          rest: true,
          value: 'half',
          mode: 'overwrite',
        }),
      ),
    ).toMatch(/début de la portée/)
    expect(c).toBeDefined()
    expectValid(score)
  })

  it('changes a duration in insert mode: what follows moves, up to the next rests', () => {
    const score = withRest()
    const [c] = noteIds(score, 1)
    const longer = changeDuration(score, { selection: { notes: [c] }, change: { value: 'half' }, mode: 'insert' })
    expect(measures(score)).toEqual(['C5/half D5/quarter E5/quarter', 'F5/quarter r/quarter r/half'])
    expect(longer).toMatchObject({ pushed: true, overwrote: false })
    const shorter = changeDuration(score, { selection: { notes: [c] }, change: { value: 'eighth' }, mode: 'insert' })
    expect(measures(score)).toEqual(['C5/eighth D5/quarter E5/quarter F5/quarter r/eighth', 'R'])
    expect(shorter).toMatchObject({ pulled: true, leftRests: false })
    expectValid(score)
  })

  it('nudges the selection later or earlier, writing over its neighbours', () => {
    const later = flute(scale())
    const [, d] = noteIds(later, 1)
    const result = nudge(later, { selection: { notes: [d] }, direction: 1, value: 'eighth', mode: 'overwrite' })
    expect(measures(later)[0]).toBe('C5/quarter r/eighth D5/quarter r/eighth F5/quarter')
    expect(result).toMatchObject({ overwrote: true })
    expect(noteIds(later, 1)).toContain(d)

    const earlier = flute(scale())
    const [, d2] = noteIds(earlier, 1)
    nudge(earlier, { selection: { notes: [d2] }, direction: -1, value: 'eighth', mode: 'overwrite' })
    expect(measures(earlier)[0]).toBe('r/eighth D5/quarter r/eighth E5/quarter F5/quarter')
    expectValid(later)
    expectValid(earlier)
  })

  it('nudges in insert mode: what follows moves with the selection', () => {
    const later = withRest()
    const [, d] = noteIds(later, 1)
    nudge(later, { selection: { notes: [d] }, direction: 1, value: 'quarter', mode: 'insert' })
    expect(measures(later)).toEqual(['C5/quarter r/quarter D5/quarter E5/quarter', 'F5/quarter r/quarter r/half'])

    const earlier = withRest()
    const [c, d2] = noteIds(earlier, 1)
    const result = nudge(earlier, { selection: { notes: [d2] }, direction: -1, value: 'quarter', mode: 'insert' })
    expect(measures(earlier)).toEqual(['D5/quarter E5/quarter F5/quarter r/quarter', 'R'])
    expect(result).toMatchObject({ overwrote: true, pulled: true })
    expect(message(() => nudge(earlier, { selection: { notes: [d2] }, direction: -1, value: 'eighth' }))).toMatch(
      /trop près du début/,
    )
    expect(c).toBeDefined()
    expectValid(later)
    expectValid(earlier)
  })
})

describe('tuplets and ties', () => {
  /** Like `measures`, with the tuplet ratio after each event in a tuplet. */
  const written = (score: Score, staff = 0) =>
    score.staves[staff].measures.map((measure) =>
      measure.events
        .map((event) => `${eventText(event)}${event.tuplet ? `@${event.tuplet.actual}:${event.tuplet.normal}` : ''}`)
        .join(' '),
    )
  const groups = (score: Score) =>
    new Set(score.staves[0].measures.flatMap((measure) => measure.events.flatMap((event) => event.tuplet?.id ?? [])))
      .size
  const message = (run: () => unknown) => {
    try {
      run()
    } catch (caught) {
      return (caught as EngineError).message
    }
    return undefined
  }
  const eighths = (pitches: string[]): NoteInput[] => pitches.map((pitch) => ({ pitch, duration: 'eighth' as const }))

  it('names the ratios in French', () => {
    expect(tupletName(3, 2)).toBe('triolet')
    expect(tupletName(5, 4)).toBe('quintolet')
    expect(tupletName(2, 3)).toBe('duolet')
    expect(tupletName(11, 8)).toBe('n-olet 11:8')
  })

  it('divides one note into a tuplet: the note, then rests', () => {
    const score = flute([
      { pitch: 'C5', duration: 'quarter' },
      { pitch: 'D5', duration: 'quarter' },
      { pitch: 'E5', duration: 'half' },
    ])
    const [c] = noteIds(score, 1)
    const result = makeTuplet(score, { selection: { notes: [c] }, actual: 3, normal: 2 })
    expect(written(score)[0]).toBe('C5/eighth@3:2 r/eighth@3:2 r/eighth@3:2 D5/quarter E5/half')
    expect(result).toMatchObject({ divided: true, groups: 1, selected: [c] })
    expectValid(score)

    // A half note into a quintuplet of eighths; a rest too.
    const [, , , d, e] = noteIds(score, 1)
    makeTuplet(score, { selection: { notes: [e] }, actual: 5, normal: 4 })
    expect(written(score)[0]).toMatch(/E5\/eighth@5:4( r\/eighth@5:4){4}$/)
    expect(d).toBeDefined()
    expectValid(score)
  })

  it('refuses a division into values that do not exist, and a tuplet in a tuplet', () => {
    const score = flute([{ pitch: 'C5', duration: 'quarter' }, ...eighths(['D5', 'E5', 'F5', 'G5', 'A5', 'B5'])])
    const [c, d] = noteIds(score, 1)
    expect(message(() => makeTuplet(score, { selection: { notes: [c] }, actual: 3, normal: 3 }))).toMatch(
      /ne change rien/,
    )
    expect(message(() => makeTuplet(score, { selection: { notes: [c] }, actual: 5, normal: 3 }))).toMatch(
      /ne se divise pas/,
    )
    makeTuplet(score, { selection: { notes: [c] }, actual: 3, normal: 2 })
    expect(message(() => makeTuplet(score, { selection: { notes: [c] }, actual: 3, normal: 2 }))).toMatch(
      /déjà dans un n-olet/,
    )
    expect(d).toBeDefined()
  })

  it('groups three eighths into a triplet, and six into two, leaving rests (overwrite)', () => {
    const score = flute(eighths(['C5', 'D5', 'E5', 'F5', 'G5', 'A5', 'B5', 'C6']))
    const ids = noteIds(score, 1)
    const result = makeTuplet(score, { selection: { notes: ids.slice(0, 6) }, actual: 3, normal: 2 })
    expect(written(score)[0]).toBe(
      'C5/eighth@3:2 D5/eighth@3:2 E5/eighth@3:2 F5/eighth@3:2 G5/eighth@3:2 A5/eighth@3:2 r/quarter B5/eighth C6/eighth',
    )
    expect(result).toMatchObject({ divided: false, groups: 2, leftRests: true, selected: [] })
    expect(groups(score)).toBe(2)
    expectValid(score)
  })

  it('pulls what follows in insert mode, and groups mixed values', () => {
    const score = flute([{ pitch: 'C5', duration: 'quarter' }, ...eighths(['D5', 'E5', 'F5', 'G5', 'A5', 'B5'])])
    const [c, d] = noteIds(score, 1)
    const result = makeTuplet(score, { selection: { notes: [c, d] }, actual: 3, normal: 2, mode: 'insert' })
    expect(written(score)[0]).toBe(
      'C5/quarter@3:2 D5/eighth@3:2 E5/eighth F5/eighth G5/eighth A5/eighth B5/eighth r/eighth',
    )
    expect(result).toMatchObject({ pulled: true })
    expectValid(score)
  })

  it('makes a longer duplet over what follows, or pushes it in insert mode', () => {
    const notes = [
      ...eighths(['C5', 'D5']),
      { pitch: 'E5', duration: 'quarter' as const },
      { pitch: 'F5', duration: 'half' as const },
    ]
    const over = flute(notes)
    const [c, d] = noteIds(over, 1)
    const result = makeTuplet(over, { selection: { notes: [c, d] }, actual: 2, normal: 3 })
    expect(written(over)[0]).toBe('C5/eighth@2:3 D5/eighth@2:3 r/eighth F5/half')
    expect(result).toMatchObject({ overwrote: true })
    expectValid(over)

    const pushed = flute(notes)
    const [c2, d2] = noteIds(pushed, 1)
    makeTuplet(pushed, { selection: { notes: [c2, d2] }, actual: 2, normal: 3, mode: 'insert' })
    expect(written(pushed)[0]).toBe('C5/eighth@2:3 D5/eighth@2:3 E5/quarter F5~/eighth F5~/quarter')
    expect(written(pushed)[1]).toMatch(/^F5\/eighth /)
    expectValid(pushed)
  })

  it('makes any ratio, like eleven sixteenths in the time of eight', () => {
    const score = flute([
      ...Array.from({ length: 11 }, (_, index) => ({ pitch: index % 2 ? 'D5' : 'C5', duration: '16th' as const })),
      { rest: true, duration: '16th' },
      { pitch: 'E5', duration: 'quarter' },
    ])
    const ids = noteIds(score, 1).slice(0, 11)
    makeTuplet(score, { selection: { notes: ids }, actual: 11, normal: 8 })
    const events = score.staves[0].measures[0].events
    expect(events.filter((event) => event.tuplet?.actual === 11 && event.tuplet.normal === 8)).toHaveLength(11)
    expect(written(score)[0]).toMatch(/r\/quarter( r\/16th)? E5\/quarter$|E5\/quarter$/)
    expectValid(score)
    expect(toMusicXml(score)).toContain('<actual-notes>11</actual-notes>')
  })

  it('explains a selection that does not group exactly', () => {
    const score = flute(eighths(['C5', 'D5', 'E5', 'F5', 'G5', 'A5', 'B5', 'C6']))
    const ids = noteIds(score, 1)
    expect(message(() => makeTuplet(score, { selection: { notes: ids.slice(0, 4) }, actual: 3, normal: 2 }))).toMatch(
      /il faut 3 croches \(ou un multiple\)/,
    )
  })

  it('removes a tuplet: the notes take their written time again', () => {
    const score = flute(eighths(['C5', 'D5', 'E5', 'F5', 'G5', 'A5', 'B5', 'C6']))
    const ids = noteIds(score, 1)
    makeTuplet(score, { selection: { notes: ids.slice(0, 3) }, actual: 3, normal: 2 })
    expect(written(score)[0]).toMatch(/^C5\/eighth@3:2 D5\/eighth@3:2 E5\/eighth@3:2 r\/eighth/)
    const result = removeTuplet(score, { selection: { notes: [ids[1]] } })
    // The rest left by the triplet is taken back.
    expect(written(score)[0]).toBe('C5/eighth D5/eighth E5/eighth F5/eighth G5/eighth A5/eighth B5/eighth C6/eighth')
    expect(result).toMatchObject({ groups: 1, overwrote: false })
    expectValid(score)
    expect(message(() => removeTuplet(score, { selection: { notes: [ids[1]] } }))).toMatch(/aucun n-olet/)
  })

  it('ties a note to the next one of the same pitch, then unties', () => {
    const score = flute([
      { pitch: 'C5', duration: 'quarter' },
      { pitch: 'C5', duration: 'quarter' },
      { pitch: 'D5', duration: 'half' },
    ])
    const [c1, c2, d] = noteIds(score, 1)
    expect(toggleTie(score, { selection: { notes: [c1] } })).toMatchObject({ tied: true, count: 1 })
    expect(measures(score)[0]).toBe('C5~/quarter C5/quarter D5/half')
    expectValid(score)
    // From the second part too: it unties.
    expect(toggleTie(score, { selection: { notes: [c2] } })).toMatchObject({ tied: false })
    expect(measures(score)[0]).toBe('C5/quarter C5/quarter D5/half')
    expect(message(() => toggleTie(score, { selection: { notes: [c2] } }))).toMatch(/Rien à lier/)
    expect(message(() => toggleTie(score, { selection: { notes: [d] } }))).toMatch(/Rien à lier/)
  })

  it('ties the selected notes that follow each other, chord heads of the same pitch only', () => {
    const score = flute([
      { chord: ['C5', 'E5'], duration: 'quarter' },
      { chord: ['C5', 'G5'], duration: 'quarter' },
      { pitch: 'C5', duration: 'half' },
    ])
    const ids = score.staves[0].measures[0].events.map((event) => event.id)
    toggleTie(score, { selection: { notes: ids } })
    expect(measures(score)[0]).toBe('C5+E5~/quarter C5+G5~/quarter C5/half')
    const heads = score.staves[0].measures[0].events.flatMap((event) => (event.kind === 'note' ? event.heads : []))
    expect(heads.filter((head) => head.tieToNext).map((head) => formatPitch(head.pitch))).toEqual(['C5', 'C5'])
    expectValid(score)
  })
})
