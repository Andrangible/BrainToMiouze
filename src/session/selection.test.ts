import { describe, expect, it } from 'vitest'
import { addStaff, createScore, note, rest, tuplet, writeMeasure } from '../engine/build'
import type { Event, Staff } from '../engine/model/types'
import { describeSelection, selectionFocus, selectionFromIds, selectionLabel } from './selection'

/** Flute, violas and cellos (score order) over 3 measures in C minor; the cellos play eighths in measure 1. */
function setup() {
  const score = createScore({
    title: 't',
    key: { fifths: -3, mode: 'minor' },
    time: { beats: 4, beatType: 4 },
    measureCount: 3,
  })
  const flute = addStaff(score, 'flute')
  const cellos = addStaff(score, 'cello')
  const violas = addStaff(score, 'viola')
  expect(score.staves.map((staff) => staff.name)).toEqual(['Flûte', 'Altos', 'Violoncelles'])
  writeMeasure(score, flute, 1, [note('G5', 'whole')])
  writeMeasure(
    score,
    cellos,
    1,
    ['C3', 'Eb3', 'G3', 'C4', 'G3', 'Eb3', 'C3', 'G2'].map((p) => note(p, 'eighth')),
  )
  writeMeasure(score, cellos, 2, [note('C3', 'half'), rest('half')])
  /** Ids of every head and rest of a measure (1-based) of a staff. */
  const ids = (staff: Staff, measure: number) =>
    staff.measures[measure - 1].events.flatMap((event: Event) =>
      event.kind === 'note' ? event.heads.map((head) => head.id) : [event.id],
    )
  return { score, flute, violas, cellos, ids }
}

describe('selection', () => {
  it('turns whole measures drawn over into a measure range, on one or several staves', () => {
    const { score, flute, violas, cellos, ids } = setup()
    expect(selectionFromIds(score, ids(cellos, 1))).toEqual({ kind: 'range', staffId: cellos.id, from: 1, to: 1 })
    const block = [...ids(flute, 1), ...ids(violas, 1), ...ids(flute, 2), ...ids(violas, 2)]
    expect(selectionFromIds(score, block)).toEqual({
      kind: 'range',
      staffId: flute.id,
      lastStaffId: violas.id,
      from: 1,
      to: 2,
    })
    // The violas between the flute and the cellos are not drawn over: no range.
    const apart = [...ids(flute, 2), ...ids(cellos, 2)]
    expect(selectionFromIds(score, apart)).toEqual({ kind: 'notes', ids: apart })
    // Part of a measure: the notes.
    const some = ids(cellos, 1).slice(0, 3)
    expect(selectionFromIds(score, some)).toEqual({ kind: 'notes', ids: some })
    expect(selectionFromIds(score, ['n999'])).toBeUndefined()
  })

  it('adds a stroke to the previous selection', () => {
    const { score, flute, violas, cellos, ids } = setup()
    const first = selectionFromIds(score, ids(cellos, 1).slice(0, 4))
    expect(selectionFromIds(score, ids(cellos, 1).slice(4), first)).toEqual({
      kind: 'range',
      staffId: cellos.id,
      from: 1,
      to: 1,
    })
    const range = { kind: 'range' as const, staffId: flute.id, from: 1, to: 1 }
    expect(selectionFromIds(score, ids(violas, 1), range)).toMatchObject({ kind: 'range', lastStaffId: violas.id })
    expect(selectionFromIds(score, ids(cellos, 2).slice(0, 1), range)).toEqual({
      kind: 'notes',
      ids: [...ids(flute, 1), ids(cellos, 2)[0]],
    })
  })

  it('labels the selection chip in French', () => {
    const { score, flute, cellos, ids } = setup()
    expect(selectionLabel(score, { kind: 'range', staffId: flute.id, from: 1, to: 2 })).toBe('Flûte, mesures 1–2')
    expect(selectionLabel(score, { kind: 'range', staffId: flute.id, lastStaffId: cellos.id, from: 2, to: 2 })).toBe(
      'Flûte, Altos et Violoncelles, mesure 2',
    )
    expect(selectionLabel(score, { kind: 'notes', ids: ids(cellos, 1).slice(0, 1) })).toContain(
      'Violoncelles, mesure 1 : C3, croche',
    )
    expect(selectionLabel(score, { kind: 'notes', ids: [...ids(cellos, 1).slice(0, 3), ...ids(cellos, 2)] })).toBe(
      'Violoncelles, mesures 1–2 : 4 notes et 1 silence',
    )
    expect(selectionLabel(score, { kind: 'notes', ids: [...ids(flute, 1), ...ids(cellos, 2)] })).toBe(
      'Flûte et Violoncelles, mesures 1–2 : 2 notes et 1 silence',
    )
    expect(selectionLabel(score, { kind: 'range', staffId: 'p99', from: 1, to: 1 })).toBeUndefined()
    expect(selectionLabel(score, { kind: 'notes', ids: ['n999'] })).toBeUndefined()
  })

  it('describes a large selection to the model by staff and measure, every id kept', () => {
    const { score, flute, cellos, ids } = setup()
    const many = [...ids(cellos, 1), ...ids(cellos, 2)]
    const text = describeSelection(score, { kind: 'notes', ids: many })!
    expect(text).toMatch(
      /^10 notes or rests on staff p\d+ "Violoncelles", measures 1–2 \(p\d+ m1: n\d+ C3 \(beat 1\), n\d+ Eb3 \(beat 1.5\)/,
    )
    for (const id of many) expect(text).toContain(id)
    expect(text).toContain(`${ids(cellos, 2)[1]} rest (beat 3)`)
    // A few notes stay described one by one, in English, with their beat.
    expect(describeSelection(score, { kind: 'notes', ids: ids(flute, 1) })).toMatch(
      /^notes n\d+ \(p\d+ "Flûte", m\. 1, beat 1: G5 whole\)$/,
    )
    // A range over several staves.
    const range = describeSelection(score, {
      kind: 'range',
      staffId: flute.id,
      lastStaffId: cellos.id,
      from: 2,
      to: 2,
    })
    expect(range).toMatch(
      /^staves p\d+ "Flûte", p\d+ "Altos", p\d+ "Violoncelles", measure 2 \(one tool call per staff; notes: p\d+: rests only \| p\d+: rests only \| p\d+: n\d+ C3\)$/,
    )
    expect(selectionFocus(score, { kind: 'notes', ids: many })).toEqual({ from: 1, to: 2 })
  })

  it('gives the beat and the voice of each element, so that a note of one voice shows at the rest of another', () => {
    // 12 Dec.: "Simplifie, garde le triolet" on a triplet starting with a rest, with the D flat of the
    // lower voice at that beat; Haiku described the rest as an F.
    const { score, flute } = setup()
    const [, restId, e4, g4] = writeMeasure(score, flute, 2, [
      note('C5', 'half', { dots: 1 }),
      tuplet(3, 2, [rest('eighth'), note('E4', 'eighth'), note('G4', 'eighth')]),
    ]).flatMap((event) => (event.kind === 'note' ? event.heads.map((head) => head.id) : [event.id]))
    const [db4] = writeMeasure(score, flute, 2, [rest('half', 1), note('Db4', 'quarter')], { voice: 2 }).flatMap(
      (event) => (event.kind === 'note' ? event.heads.map((head) => head.id) : []),
    )
    expect(describeSelection(score, { kind: 'notes', ids: [restId, e4, g4, db4] })).toBe(
      `notes ${restId} (${flute.id} "Flûte", m. 2, beat 4, voice 1: eighth rest, in a 3:2 tuplet), ` +
        `${e4} (${flute.id} "Flûte", m. 2, beat 4.33, voice 1: En4 eighth, in a 3:2 tuplet), ` +
        `${g4} (${flute.id} "Flûte", m. 2, beat 4.67, voice 1: G4 eighth, in a 3:2 tuplet), ` +
        `${db4} (${flute.id} "Flûte", m. 2, beat 4, voice 2: Db4 quarter). ` +
        `Selected together: Db4 ${db4} (voice 2) starts where the rest ${restId} of voice 1 is (m. 2, beat 4). ` +
        `Unless the command says otherwise, the likely reading of a command on these notes (simplify, one voice, fill the tuplet…) moves such a note into the rest's voice, in the rest's place (insert_notes at that beat): every note is kept.`,
    )
  })
})
