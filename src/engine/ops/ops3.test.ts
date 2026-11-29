import { spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createEmptyScore } from '../empty'
import { toMusicXml } from '../export/musicxml'
import { buildTestScore } from '../fixtures/testScore'
import { formatPitch } from '../model/pitch'
import type { NoteEvent, Score } from '../model/types'
import { validateScore } from '../validate'
import { addArticulation } from './addArticulation'
import { addDynamic } from './addDynamic'
import { addOrnament } from './addOrnament'
import { addStaff } from './addStaff'
import { deleteSelection } from './delete'
import { double } from './double'
import { insertNotes } from './insertNotes'
import { insertPattern } from './insertPattern'
import { setKeyTime } from './setKeyTime'
import { transpose } from './transpose'

/** Corpus commands 1–3, written with the operations. */
function corpusStart(): Score {
  const score = createEmptyScore()
  addStaff(score, { instrument: 'flute' })
  addStaff(score, { instrument: 'cello' })
  setKeyTime(score, { key: { tonic: 'C', mode: 'minor' }, time: { beats: 4, beatType: 4 } })
  insertPattern(score, {
    staff: 'cello',
    measures: { from: 1, to: 2 },
    pitches: ['C', 'Eb', 'G'],
    pattern: 'up',
    rhythm: 'eighth_triplet',
  })
  insertNotes(score, {
    staff: 'flute',
    measure: 1,
    notes: [
      { pitch: 'G5', duration: 'whole', tie: true, ornament: { type: 'trill' } },
      { pitch: 'G5', duration: 'whole' },
    ],
  })
  return score
}

const pitchesOf = (score: Score, staffIndex: number, measure: number) =>
  score.staves[staffIndex].measures[measure - 1].events.flatMap((e) =>
    e.kind === 'note' ? e.heads.map((h) => formatPitch(h.pitch)) : ['r'],
  )

const staffNamed = (score: Score, instrument: string) => score.staves.find((s) => s.instrument === instrument)!

function expectValid(score: Score): void {
  expect(validateScore(score)).toEqual([])
}

describe('addStaff order', () => {
  it('places staves in orchestral order and numbers repeated names', () => {
    const score = corpusStart()
    addStaff(score, { instrument: 'viola' })
    addStaff(score, { instrument: 'oboe' })
    addStaff(score, { instrument: 'cello' })
    expect(score.staves.map((s) => s.name)).toEqual(['Flûte', 'Hautbois', 'Altos', 'Violoncelles', 'Violoncelles 2'])
    expectValid(score)
  })
})

describe('transpose', () => {
  it('transposes the whole score and its key (corpus 9)', () => {
    const score = corpusStart()
    const result = transpose(score, { selection: {}, interval: '3m' })
    expect(score.measures.map((m) => m.key)).toEqual([
      { fifths: -6, mode: 'minor' },
      { fifths: -6, mode: 'minor' },
    ])
    expect(pitchesOf(score, 1, 1).slice(0, 3)).toEqual(['Eb3', 'Gb3', 'Bb3'])
    expect(pitchesOf(score, 0, 1)).toEqual(['Bb5'])
    expect(result.summary).toMatch(/key signature too/)
    expectValid(score)
  })

  it('keeps the key for a partial selection and spells by interval', () => {
    const score = corpusStart()
    transpose(score, { selection: { staff: 'cello', measures: { from: 1, to: 1 } }, interval: '-2M' })
    expect(score.measures[0].key.fifths).toBe(-3)
    expect(pitchesOf(score, 1, 1).slice(0, 3)).toEqual(['Bb2', 'Db3', 'F3'])
    expect(pitchesOf(score, 1, 2).slice(0, 3)).toEqual(['C3', 'Eb3', 'G3'])
  })

  it('uses the enharmonic key beyond 7 accidentals', () => {
    const score = createEmptyScore()
    addStaff(score, { instrument: 'violin' })
    setKeyTime(score, { key: { tonic: 'E', mode: 'major' } })
    insertNotes(score, {
      staff: 'p1',
      measure: 1,
      notes: ['E4', 'B4', 'C5', 'G#4'].map((pitch) => ({ pitch, duration: 'quarter' as const })),
    })
    transpose(score, { selection: {}, interval: '3M' })
    expect(score.measures[0].key).toEqual({ fifths: -4, mode: 'major' })
    expect(pitchesOf(score, 0, 1)).toEqual(['Ab4', 'Eb5', 'Fb5', 'C5'])
  })

  it('rejects unknown intervals', () => {
    expect(() => transpose(corpusStart(), { selection: {}, interval: 'tierce' })).toThrow(/Unknown interval/)
  })
})

describe('double', () => {
  it('doubles the cellos an octave higher on a new viola staff (corpus 8)', () => {
    const score = corpusStart()
    addArticulation(score, { selection: { staff: 'cello' }, articulation: 'slur', slurGroups: 'tuplet' })
    addDynamic(score, { staff: 'cello', measure: 1, mark: 'p' })
    addStaff(score, { instrument: 'viola' })
    const result = double(score, {
      selection: { staff: 'cello', measures: { from: 1, to: 2 } },
      target: 'Altos',
      octaves: 1,
    })
    const viola = staffNamed(score, 'viola')
    expect(score.staves.indexOf(viola)).toBe(1)
    expect(pitchesOf(score, 1, 1).slice(0, 3)).toEqual(['C4', 'Eb4', 'G4'])
    expect(result.changedIds).toHaveLength(24)
    const violaTuplets = new Set(viola.measures[0].events.map((e) => e.tuplet?.id))
    const celloTuplets = new Set(staffNamed(score, 'cello').measures[0].events.map((e) => e.tuplet?.id))
    expect([...violaTuplets].some((id) => celloTuplets.has(id))).toBe(false)
    expect(score.spanners.filter((s) => s.kind === 'slur' && s.staffId === viola.id)).toHaveLength(8)
    expect(viola.measures[0].dynamics.map((d) => d.mark)).toEqual(['p'])
    expectValid(score)
  })

  it('doubles selected notes and refuses bad targets', () => {
    const score = corpusStart()
    addStaff(score, { instrument: 'oboe' })
    const flute = staffNamed(score, 'flute')
    const id = (flute.measures[1].events[0] as NoteEvent).heads[0].id
    double(score, { selection: { notes: [id] }, target: 'hautbois' })
    expect(pitchesOf(score, 1, 2)).toEqual(['G5'])
    expect(pitchesOf(score, 1, 1)).toEqual(['r'])
    expect(() => double(score, { selection: {}, target: 'oboe' })).toThrow(/one staff at a time/)
    expect(() => double(score, { selection: { staff: 'flute' }, target: 'flute' })).toThrow(
      /target staff is the source/,
    )
    expectValid(score)
  })
})

describe('addArticulation', () => {
  it('slurs each triplet (corpus 7) and replaces overlapping slurs', () => {
    const score = corpusStart()
    const result = addArticulation(score, { selection: { staff: 'cello' }, articulation: 'slur', slurGroups: 'tuplet' })
    expect(result.changedIds).toHaveLength(8)
    const cello = staffNamed(score, 'cello')
    const first = cello.measures[0].events
    expect(score.spanners[0]).toMatchObject({ kind: 'slur', start: first[0].id, end: first[2].id })
    addArticulation(score, { selection: { staff: 'cello', measures: { from: 1, to: 1 } }, articulation: 'slur' })
    expect(score.spanners.filter((s) => s.kind === 'slur')).toHaveLength(5)
    expectValid(score)
  })

  it('adds, swaps and removes articulations (corpus 12)', () => {
    const score = corpusStart()
    addArticulation(score, { selection: { staff: 'flute', measures: { from: 1, to: 1 } }, articulation: 'staccato' })
    const note = staffNamed(score, 'flute').measures[0].events[0] as NoteEvent
    expect(note.articulations).toEqual(['staccato'])
    addArticulation(score, {
      selection: { staff: 'flute', measures: { from: 1, to: 1 } },
      articulation: 'staccatissimo',
    })
    expect(note.articulations).toEqual(['staccatissimo'])
    addArticulation(score, { selection: { staff: 'flute' }, articulation: 'staccatissimo', remove: true })
    expect(note.articulations).toEqual([])
    expect(() => addArticulation(createEmptyScore(), { selection: {}, articulation: 'accent' })).toThrow(/no staff/)
  })
})

describe('addOrnament', () => {
  it('puts a trill on the first note of a tie chain, with its line', () => {
    const score = corpusStart()
    addOrnament(score, { selection: { staff: 'flute' }, ornament: 'none' })
    const flute = staffNamed(score, 'flute')
    expect((flute.measures[0].events[0] as NoteEvent).ornament).toBeUndefined()
    addOrnament(score, { selection: { staff: 'flute', measures: { from: 1, to: 2 } }, ornament: 'trill' })
    expect((flute.measures[0].events[0] as NoteEvent).ornament).toEqual({
      type: 'trill',
      lineEnd: flute.measures[1].events[0].id,
    })
    expect((flute.measures[1].events[0] as NoteEvent).ornament).toBeUndefined()
    expectValid(score)
  })

  it('explains that a trill goes to the note above (corpus 4) and warns about MuseScore', () => {
    const score = corpusStart()
    expect(() => addOrnament(score, { selection: { staff: 'flute' }, ornament: 'trill', auxiliary: 'F#5' })).toThrow(
      /alternates with the note above.*tremolo/,
    )
    const result = addOrnament(score, { selection: { staff: 'flute' }, ornament: 'trill', auxiliary: 'A5' })
    expect(result.warnings[0]).toMatch(/MuseScore 4.6 ignores/)
    addOrnament(score, { selection: { staff: 'cello', measures: { from: 1, to: 1 } }, ornament: 'tremolo', strokes: 2 })
    expect((staffNamed(score, 'cello').measures[0].events[0] as NoteEvent).tremolo).toBe(2)
  })
})

describe('addDynamic', () => {
  it('writes p, then a crescendo to forte (corpus 5 and 6)', () => {
    const score = corpusStart()
    addDynamic(score, { staff: 'violoncelles', measure: 1, mark: 'p' })
    addDynamic(score, { staff: 'cello', measure: 1, hairpin: { type: 'crescendo', endMeasure: 2, endMark: 'f' } })
    const cello = staffNamed(score, 'cello')
    expect(cello.measures[0].dynamics.map((d) => d.mark)).toEqual(['p'])
    expect(cello.measures[1].dynamics.map((d) => d.mark)).toEqual(['f'])
    expect(score.spanners.find((s) => s.kind === 'hairpin')).toMatchObject({
      type: 'crescendo',
      start: { measure: 0 },
      end: { measure: 1 },
    })
    addDynamic(score, { staff: 'cello', measure: 1, mark: 'mp' })
    expect(cello.measures[0].dynamics.map((d) => d.mark)).toEqual(['mp'])
    expectValid(score)
  })

  it('applies to every staff and refuses positions inside a note', () => {
    const score = corpusStart()
    addDynamic(score, { staff: 'all', measure: 2, mark: 'ff' })
    expect(score.staves.map((s) => s.measures[1].dynamics.length)).toEqual([1, 1])
    expect(() => addDynamic(score, { staff: 'flute', measure: 1, beat: 3, mark: 'p' })).toThrow(/inside a note.*\(1\)/)
    expect(() => addDynamic(score, { staff: 'flute', measure: 1 })).toThrow(/Give a dynamic/)
    expect(() =>
      addDynamic(score, { staff: 'cello', measure: 2, hairpin: { type: 'diminuendo', endMeasure: 1 } }),
    ).toThrow(/end after it starts/)
  })
})

describe('rewriting under dynamics', () => {
  it('moves dynamics and hairpins to the remaining onsets', () => {
    const score = createEmptyScore()
    addStaff(score, { instrument: 'flute' })
    const quarters = ['C5', 'D5', 'E5', 'F5'].map((pitch) => ({ pitch, duration: 'quarter' as const }))
    insertNotes(score, { staff: 'flute', measure: 1, notes: quarters })
    insertNotes(score, { staff: 'flute', measure: 2, notes: quarters })
    addDynamic(score, { staff: 'flute', measure: 1, beat: 2, mark: 'p' })
    addDynamic(score, { staff: 'flute', measure: 1, beat: 3, mark: 'mf' })
    addDynamic(score, {
      staff: 'flute',
      measure: 1,
      beat: 4,
      hairpin: { type: 'crescendo', endMeasure: 2, endBeat: 2, endMark: 'f' },
    })
    // Two half notes: beats 2 and 4 are no longer onsets.
    insertNotes(score, {
      staff: 'flute',
      measure: 1,
      notes: [
        { pitch: 'G5', duration: 'half' },
        { pitch: 'A5', duration: 'half' },
      ],
    })
    insertNotes(score, { staff: 'flute', measure: 2, notes: [{ pitch: 'B5', duration: 'whole' }] })
    expectValid(score)
    const flute = staffNamed(score, 'flute')
    expect(flute.measures[0].dynamics.map((d) => `${d.mark}@${d.offset.n}/${d.offset.d}`)).toEqual(['p@0/1', 'mf@1/2'])
    expect(score.spanners.find((s) => s.kind === 'hairpin')).toMatchObject({
      start: { measure: 0, offset: { n: 1, d: 2 } },
      end: { measure: 1, offset: { n: 0, d: 1 } },
    })
    expect(flute.measures[1].dynamics.map((d) => d.mark)).toEqual(['f'])
  })
})

describe('delete', () => {
  it('erases a measure of one staff with its marks (corpus 11)', () => {
    const score = corpusStart()
    addArticulation(score, { selection: { staff: 'cello' }, articulation: 'slur', slurGroups: 'tuplet' })
    addDynamic(score, { staff: 'cello', measure: 2, mark: 'f' })
    deleteSelection(score, { selection: { staff: 'cello', measures: { from: 2, to: 2 } } })
    const cello = staffNamed(score, 'cello')
    expect(cello.measures[1].events).toMatchObject([{ kind: 'rest', fullMeasure: true }])
    expect(cello.measures[1].dynamics).toEqual([])
    expect(score.spanners.filter((s) => s.kind === 'slur')).toHaveLength(4)
    expectValid(score)
  })

  it('erases single notes, removes measures and staves', () => {
    const score = corpusStart()
    addDynamic(score, { staff: 'cello', measure: 2, hairpin: { type: 'crescendo', endMeasure: 2, endBeat: 4 } })
    const cello = staffNamed(score, 'cello')
    const id = (cello.measures[0].events[1] as NoteEvent).heads[0].id
    deleteSelection(score, { selection: { notes: [id] } })
    expect(pitchesOf(score, 1, 1).slice(0, 3)).toEqual(['C3', 'r', 'G3'])
    expectValid(score)
    deleteSelection(score, { selection: { measures: { from: 1, to: 1 } }, what: 'measures' })
    expect(score.measures).toHaveLength(1)
    expect(score.spanners.find((s) => s.kind === 'hairpin')).toMatchObject({ start: { measure: 0 } })
    expectValid(score)
    deleteSelection(score, { selection: { staff: 'flute' }, what: 'staff' })
    expect(score.staves.map((s) => s.instrument)).toEqual(['cello'])
    expect(() => deleteSelection(score, { selection: { staff: 'cello' }, what: 'measures' })).toThrow(/every staff/)
    expectValid(score)
  })
})

describe('validateScore', () => {
  it('accepts the test score and reports broken ones', () => {
    expect(validateScore(buildTestScore())).toEqual([])
    const broken = corpusStart()
    broken.staves[0].measures[0].events.pop()
    broken.spanners.push({ kind: 'slur', id: 's999', staffId: broken.staves[1].id, start: 'e1', end: 'e2' })
    expect(validateScore(broken)).toEqual(
      expect.arrayContaining([expect.stringMatching(/m1 is not full/), expect.stringMatching(/slur s999/)]),
    )
  })
})

describe('export of scores written by the operations', () => {
  it('is valid MusicXML', (context) => {
    if (spawnSync('xmllint', ['--version']).status !== 0) context.skip()
    const score = corpusStart()
    addDynamic(score, {
      staff: 'cello',
      measure: 1,
      mark: 'p',
      hairpin: { type: 'crescendo', endMeasure: 2, endMark: 'f' },
    })
    addArticulation(score, { selection: { staff: 'cello' }, articulation: 'slur', slurGroups: 'tuplet' })
    addStaff(score, { instrument: 'viola' })
    double(score, { selection: { staff: 'cello' }, target: 'viola', octaves: 1 })
    transpose(score, { selection: {}, interval: '3m' })
    addArticulation(score, { selection: { staff: 'flute', measures: { from: 1, to: 1 } }, articulation: 'staccato' })
    insertNotes(score, { staff: 'flute', measure: 3, notes: [{ pitch: 'C7', duration: 'whole' }] })
    const file = join(mkdtempSync(join(tmpdir(), 'btm-')), 'ops.musicxml')
    writeFileSync(file, toMusicXml(score))
    const lint = spawnSync('xmllint', ['--noout', '--nonet', '--schema', 'tools/musicxml-xsd/musicxml.xsd', file], {
      encoding: 'utf8',
    })
    expect(lint.stderr).toContain('validates')
    expectValid(score)
  })
})
