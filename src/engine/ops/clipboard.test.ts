import { describe, expect, it } from 'vitest'
import { createEmptyScore } from '../empty'
import { toMusicXml } from '../export/musicxml'
import { ZERO } from '../model/fraction'
import { formatPitch } from '../model/pitch'
import type { Event, NoteEvent, Score } from '../model/types'
import { validateScore } from '../validate'
import { addArticulation } from './addArticulation'
import { addDynamic } from './addDynamic'
import { addStaff } from './addStaff'
import { setChordSymbols } from './chordSymbols'
import { copyFragment, cutFragment, pasteFragment } from './clipboard'
import { deleteSelection } from './delete'
import { insertNotes, type NoteInput } from './insertNotes'
import type { WriteMode } from './manual'
import type { SelectionInput } from './selection'
import { setKeyTime } from './setKeyTime'

const NAMES = { q: 'quarter', h: 'half', w: 'whole', e: 'eighth' } as const
/** "C5q D5q r-h": notes and rests, for `insertNotes`. */
const input = (text: string): NoteInput[] =>
  text.split(' ').map((item) => {
    const [, pitch, dot, value] = /^(r|[A-G][#b]?\d)(\.?)([qhwe])$/.exec(item)!
    const dots = dot ? { dots: 1 } : {}
    return pitch === 'r'
      ? { rest: true, duration: NAMES[value as 'q'], ...dots }
      : { pitch, duration: NAMES[value as 'q'], ...dots }
  }) as NoteInput[]

const triplet = (...pitches: string[]): NoteInput[] =>
  pitches.map((pitch) => ({ pitch, duration: 'eighth', tuplet: { actual: 3, normal: 2 } })) as NoteInput[]

function start(...staves: (string | NoteInput[])[]): Score {
  const score = createEmptyScore()
  for (const _ of staves) addStaff(score, { instrument: 'flute' })
  setKeyTime(score, { key: { tonic: 'C', mode: 'major' }, time: { beats: 4, beatType: 4 } })
  staves.forEach((notes, i) => {
    insertNotes(score, {
      staff: score.staves[i].id,
      measure: 1,
      notes: typeof notes === 'string' ? input(notes) : notes,
    })
  })
  return score
}
const write = (score: Score, text: string, where: { staff?: number; measure?: number; voice?: number } = {}) =>
  insertNotes(score, {
    staff: score.staves[where.staff ?? 0].id,
    measure: where.measure ?? 1,
    voice: where.voice ?? 1,
    notes: input(text),
  })

const text = (event: Event) => {
  const value = `${'.'.repeat(event.dots)}${{ whole: 'w', half: 'h', quarter: 'q', eighth: 'e', '16th': 's', '32nd': 't' }[event.value]}${event.tuplet ? '3' : ''}`
  if (event.kind === 'rest') return event.fullMeasure ? 'R' : `r${value}`
  const tie = event.heads.some((head) => head.tieToNext) ? '~' : ''
  return `${event.heads.map((head) => formatPitch(head.pitch)).join('+')}${value}${tie}`
}
const voice1 = (score: Score, staff = 0) =>
  score.staves[staff].measures.map((measure) => measure.events.map(text).join(' '))
const voice2 = (score: Score, staff = 0) =>
  score.staves[staff].measures.map((measure) => (measure.extraVoices?.[0] ?? []).map(text).join(' '))
const at = (score: Score, measure: number, index: number, { staff = 0, voice = 1 } = {}): string => {
  const m = score.staves[staff].measures[measure - 1]
  const event = (voice === 1 ? m.events : m.extraVoices![voice - 2])[index]
  return event.kind === 'note' ? event.heads[0].id : event.id
}
const bars = (score: Score, from: number, to = from, staff = 0): SelectionInput => ({
  staff: score.staves[staff].id,
  measures: { from, to },
})
function paste(
  score: Score,
  from: SelectionInput | SelectionInput[],
  to: SelectionInput,
  mode: WriteMode = 'overwrite',
) {
  const before = structuredClone(score)
  const { fragment } = copyFragment(score, [from].flat())
  expect(score).toEqual(before)
  const result = pasteFragment(score, fragment, { selection: to, mode })
  expect(validateScore(score)).toEqual([])
  expect(() => toMusicXml(score)).not.toThrow()
  return result
}

describe('copy and paste of notes', () => {
  it('writes over what is at the place, and only there', () => {
    const score = start('C5q D5q E5q F5q G5q G5q G5q G5q')
    const result = paste(score, { notes: [at(score, 1, 0), at(score, 1, 1)] }, { notes: [at(score, 2, 1)] })
    expect(voice1(score)).toEqual(['C5q D5q E5q F5q', 'G5q C5q D5q G5q'])
    expect(result).toMatchObject({ overwrote: true, pushed: false, measuresAdded: 0 })
    expect(result.pasted).toHaveLength(2)
  })

  it('leaves what lies between notes chosen apart, but makes room for all of it when inserting', () => {
    const score = start('C5q D5q E5q F5q G5q A5q B5q r.q r.q')
    const ids = { notes: [at(score, 1, 0), at(score, 1, 2)] }
    const other = structuredClone(score)
    paste(score, ids, { notes: [at(score, 2, 0)] })
    expect(voice1(score)[1]).toMatch(/^C5q A5q E5q/)
    paste(other, ids, { notes: [at(other, 2, 0)] }, 'insert')
    expect(voice1(other)[1]).toBe('C5q rq E5q G5q')
    expect(voice1(other)[2]).toMatch(/^A5q B5q/)
  })

  it('splits a note that crosses the barline, and adds the measures it needs', () => {
    const score = start('C5h D5h G5w')
    const result = paste(score, { notes: [at(score, 1, 0), at(score, 1, 1)] }, { notes: [at(score, 2, 0)] })
    expect(voice1(score)).toEqual(['C5h D5h', 'C5h D5h'])
    expect(result.measuresAdded).toBe(0)
    write(score, 'E5q F5.h', { measure: 2 })
    const over = paste(score, { notes: [at(score, 1, 0), at(score, 1, 1)] }, { notes: [at(score, 2, 1)] })
    // Written from beat 2: the D crosses into a measure that did not exist.
    expect(voice1(score)).toEqual(['C5h D5h', 'E5q C5h D5q~', 'D5q rq rh'])
    expect(over.measuresAdded).toBe(1)
  })

  it('copies a tied note whole, and never ties a pasted note to what was there', () => {
    const score = start('C5h D5w E5h')
    expect(voice1(score)).toEqual(['C5h D5h~', 'D5h E5h'])
    // Either half of the D is the whole D.
    paste(score, { notes: [at(score, 2, 0)] }, { notes: [at(score, 2, 1)] })
    expect(voice1(score)).toEqual(['C5h D5h~', 'D5h D5h~', 'D5h rh'])
    // Pasting the same pitch over the second half of a tied note: a new attack.
    const tied = start('D5h C5h D5h D5w r.h')
    expect(voice1(tied)[1]).toBe('D5h D5h~')
    paste(tied, { notes: [at(tied, 1, 0)] }, { notes: [at(tied, 3, 0)] })
    expect(voice1(tied)[1]).toBe('D5h D5h')
    expect(voice1(tied)[2]).toMatch(/^D5h /)
  })

  it('copies a tuplet whole, the notes not chosen as rests, and never cuts one', () => {
    const score = start([...triplet('C5', 'D5', 'E5'), ...input('F5.h G5w')])
    paste(score, { notes: [at(score, 1, 1)] }, { notes: [at(score, 2, 0)] })
    expect(voice1(score)[1]).toMatch(/^re3 D5e3 re3 /)
    // Into the middle of a tuplet.
    const copy = copyFragment(score, [{ notes: [at(score, 1, 3)] }]).fragment
    expect(() => pasteFragment(structuredClone(score), copy, { selection: { notes: [at(score, 1, 1)] } })).toThrow(
      /Collage impossible sur Flûte, mesure 1 : un n-olet serait coupé\. Collez au début/,
    )
    const two = copyFragment(score, [{ notes: [at(score, 1, 1), at(score, 1, 3)] }]).fragment
    expect(() =>
      pasteFragment(structuredClone(score), two, { selection: bars(score, 1), mode: 'insert' }),
    ).not.toThrow()
    expect(() => pasteFragment(structuredClone(score), two, { selection: { notes: [at(score, 1, 2)] } })).toThrow(
      /n-olet/,
    )
    // Across a barline.
    const late = start([...input('r.h'), ...triplet('C5', 'D5', 'E5'), ...input('r.h re G5e')] as NoteInput[])
    const group = copyFragment(late, [{ notes: [at(late, 1, late.staves[0].measures[0].events.length - 1)] }]).fragment
    const last = late.staves[0].measures[1].events.at(-1) as NoteEvent
    expect(() => pasteFragment(late, group, { selection: { notes: [last.id] } })).toThrow(
      /n-olet passerait une barre de mesure\. Collez-le/,
    )
  })

  it('goes to the voice of the chosen note, and keeps the voices of several', () => {
    const score = start('C5q D5q E5q F5q G5w')
    write(score, 'C4h D4h', { voice: 2 })
    write(score, 'E4w', { measure: 2, voice: 2 })
    paste(score, { notes: [at(score, 1, 0)] }, { notes: [at(score, 2, 0, { voice: 2 })] })
    expect(voice1(score)[1]).toBe('G5w')
    expect(voice2(score)[1]).toMatch(/^C5q r/)
    // Two voices: each to its own, from the beat of the chosen note, whatever its voice.
    paste(
      score,
      { notes: [at(score, 1, 2), at(score, 1, 1, { voice: 2 })] },
      { notes: [at(score, 2, 0, { voice: 2 })] },
    )
    expect(voice1(score)[1]).toMatch(/^E5q r/)
    expect(voice2(score)[1]).toMatch(/^D4h r/)
  })

  it('shortens a note of another voice held when the paste starts', () => {
    const score = start('C5q D5q E5q F5q G5q G5q G5h')
    write(score, 'C4h D4h', { voice: 2 })
    write(score, 'E4w', { measure: 2, voice: 2 })
    paste(score, { notes: [at(score, 1, 0), at(score, 1, 0, { voice: 2 })] }, { notes: [at(score, 2, 1)] })
    expect(voice1(score)[1]).toBe('G5q C5q G5h')
    expect(voice2(score)[1]).toBe('E4q C4h rq')
  })

  it('takes single heads of a chord, and what is written on whole notes', () => {
    const score = start([{ chord: ['C5', 'E5', 'G5'], duration: 'half' } as NoteInput, ...input('A5h C5w')])
    const chord = score.staves[0].measures[0].events[0] as NoteEvent
    const a = at(score, 1, 1)
    addArticulation(score, { selection: { notes: [a] }, articulation: 'staccato' })
    paste(score, { notes: [chord.heads[0].id, chord.heads[2].id, a] }, { notes: [at(score, 2, 0)] })
    expect(voice1(score)).toEqual(['C5+E5+G5h A5h', 'C5+G5h A5h'])
    expect((score.staves[0].measures[1].events[1] as NoteEvent).articulations).toEqual(['staccato'])
  })

  it('goes down the staves from the one chosen, and refuses when there are not enough', () => {
    const score = start('C5q D5q E5h', 'C4q D4q E4h', 'r.h r.q r.e')
    const ids = { notes: [at(score, 1, 0), at(score, 1, 0, { staff: 1 })] }
    paste(score, ids, { notes: [at(score, 1, 2, { staff: 1 })] })
    expect(voice1(score, 1)[0]).toBe('C4q D4q C5q rq')
    expect(voice1(score, 2)[0]).toMatch(/ C4q rq$/)
    expect(() => paste(score, ids, { notes: [at(score, 1, 0, { staff: 2 })] })).toThrow(/tient sur 2 portées/)
  })
})

describe('copy and paste of measures', () => {
  /** Two measures with a dynamic, a hairpin, a slur, a chord symbol and a second voice, then a third one. */
  function marked(): Score {
    const score = start('C5q D5q E5q F5q G5h A5h B5w')
    write(score, 'C4w', { voice: 2 })
    addDynamic(score, { staff: score.staves[0].id, measure: 1, beat: 1, mark: 'p' } as never)
    score.spanners.push(
      {
        kind: 'hairpin',
        id: 'x1',
        staffId: score.staves[0].id,
        type: 'crescendo',
        start: { measure: 0, offset: ZERO },
        end: { measure: 1, offset: ZERO },
      },
      {
        kind: 'slur',
        id: 'x2',
        staffId: score.staves[0].id,
        start: score.staves[0].measures[0].events[0].id,
        end: score.staves[0].measures[0].events[3].id,
      },
      {
        kind: 'slur',
        id: 'x3',
        staffId: score.staves[0].id,
        start: score.staves[0].measures[0].events[3].id,
        end: score.staves[0].measures[1].events[0].id,
      },
    )
    setChordSymbols(score, {
      staff: score.staves[0].id,
      measures: { from: 1, to: 3 },
      chords: [
        { measure: 1, beat: 1, symbol: 'C' },
        { measure: 3, beat: 3, symbol: 'G7' },
      ],
    })
    expect(validateScore(score)).toEqual([])
    return score
  }

  it('replaces the whole measure: voices, dynamics, hairpins, slurs and chord symbols', () => {
    const score = marked()
    const result = paste(score, bars(score, 1), bars(score, 3))
    const [first, , third] = score.staves[0].measures
    expect(voice1(score)[2]).toBe('C5q D5q E5q F5q')
    expect(voice2(score)[2]).toBe('C4w')
    expect(third.dynamics.map(({ mark, offset }) => [mark, offset.n])).toEqual([['p', 0]])
    expect(third.chords?.map(({ text, offset }) => [text, offset.n])).toEqual([['', 0]])
    expect(first.dynamics).toHaveLength(1)
    const hairpins = score.spanners.filter((spanner) => spanner.kind === 'hairpin')
    expect(hairpins).toHaveLength(2)
    // To the end of the measure, not into a fourth one.
    expect(hairpins[1]).toMatchObject({ start: { measure: 2 }, end: { measure: 2, offset: { n: 1, d: 1 } } })
    expect(score.measures).toHaveLength(3)
    // The slur inside the measure is copied, not the one that leaves it.
    expect(score.spanners.filter((spanner) => spanner.kind === 'slur')).toHaveLength(3)
    expect(result.measures).toEqual({ from: 3, to: 3 })
    // Back the other way: measure 2 has nothing of this, and clears it.
    paste(score, bars(score, 2), bars(score, 3))
    expect(voice1(score)[2]).toBe('G5h A5h')
    expect(third.extraVoices).toBeUndefined()
    expect(third.dynamics).toEqual([])
    expect(third.chords).toBeUndefined()
  })

  it('inserts measures: every voice moves, and the score grows', () => {
    const score = marked()
    const result = paste(score, bars(score, 2), bars(score, 1), 'insert')
    expect(voice1(score)).toEqual(['G5h A5h', 'C5q D5q E5q F5q', 'G5h A5h', 'B5w'])
    expect(voice2(score)[0]).toBe('')
    expect(voice2(score)[1]).toBe('C4w')
    expect(result).toMatchObject({ pushed: true, overwrote: false, measuresAdded: 1 })
  })

  it('cuts the ties that leave the range', () => {
    const score = start('C5h D5w D5h r.h')
    expect(voice1(score).slice(0, 2)).toEqual(['C5h D5h~', 'D5h D5h'])
    paste(score, bars(score, 1), bars(score, 2))
    expect(voice1(score).slice(0, 2)).toEqual(['C5h D5h', 'C5h D5h'])
  })

  it('flows into other time signatures, past the last measure', () => {
    const score = start('C5w r.h')
    setKeyTime(score, { measure: 2, time: { beats: 3, beatType: 4 } })
    write(score, 'G5.h', { measure: 2 })
    expect(voice1(score)).toEqual(['C5w', 'G5.h'])
    const result = paste(score, bars(score, 1), bars(score, 2))
    expect(voice1(score)).toEqual(['C5w', 'C5h~ C5q~', 'C5q rq rq'])
    expect(result.measures).toBeUndefined()
    expect(result.measuresAdded).toBe(1)
  })

  it('leaves the chord symbols out on the left hand of a piano', () => {
    const score = marked()
    addStaff(score, { instrument: 'piano' })
    const left = score.staves.findIndex((staff) => staff.part?.index === 1)
    const result = paste(score, bars(score, 1), bars(score, 2, 2, left))
    expect(result.chordsLeftOut).toBe(true)
    expect(voice1(score, left)[1]).toBe('C5q D5q E5q F5q')
  })

  it('pastes in another score', () => {
    const { fragment } = copyFragment(marked(), [{ staff: 'Flûte', measures: { from: 1, to: 2 } }])
    const other = start('G5w')
    pasteFragment(other, fragment, { selection: bars(other, 1) })
    expect(validateScore(other)).toEqual([])
    expect(voice1(other)).toEqual(['C5q D5q E5q F5q', 'G5h A5h'])
  })
})

describe('cut', () => {
  it('leaves rests, and takes a tied note whole', () => {
    const score = start('C5h D5w E5h')
    const { fragment } = cutFragment(score, [{ notes: [at(score, 2, 0)] }])
    expect(fragment.notes).toBe(1)
    expect(voice1(score)).toEqual(['C5h rh', 'rh E5h'])
    expect(validateScore(score)).toEqual([])
  })

  it('keeps the score valid when a dynamic stood on the notes cut', () => {
    const score = start('r.h C5q')
    score.staves[0].measures[0].dynamics.push({ id: 'x1', mark: 'p', offset: { n: 3, d: 4 } })
    expect(validateScore(score)).toEqual([])
    cutFragment(score, [{ notes: [at(score, 1, score.staves[0].measures[0].events.length - 1)] }])
    expect(voice1(score)).toEqual(['R'])
    expect(validateScore(score)).toEqual([])
  })

  it('erases every chosen head of a chord', () => {
    const chord = (): Score => start([{ chord: ['C5', 'E5', 'G5'], duration: 'whole' } as NoteInput])
    const heads = (score: Score) => (score.staves[0].measures[0].events[0] as NoteEvent).heads.map((head) => head.id)
    const two = chord()
    deleteSelection(two, { selection: { notes: heads(two).slice(0, 2) } })
    expect(voice1(two)).toEqual(['G5w'])
    const all = chord()
    deleteSelection(all, { selection: { notes: heads(all) } })
    expect(voice1(all)).toEqual(['R'])
  })
})
