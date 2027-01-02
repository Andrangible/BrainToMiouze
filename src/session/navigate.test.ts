import { describe, expect, it } from 'vitest'
import { addStaff, createScore, note, rest, writeMeasure } from '../engine/build'
import type { Event } from '../engine/model/types'
import { selectionMoves } from './navigate'
import type { UISelection } from './selection'

/** Flute: m. 1 C5 quarter, a chord, a rest, E5; m. 2 whole F5; m. 3 empty. Voice 2 in m. 1: C4 half, hidden rest. */
function setup() {
  const score = createScore({
    title: 't',
    key: { fifths: 0, mode: 'major' },
    time: { beats: 4, beatType: 4 },
    measureCount: 3,
  })
  const flute = addStaff(score, 'flute')
  const cello = addStaff(score, 'cello')
  const [c, chord, pause, e] = writeMeasure(score, flute, 1, [
    note('C5', 'quarter'),
    note(['E5', 'G5', 'B5'], 'quarter'),
    rest('quarter'),
    note('E5', 'quarter'),
  ])
  const [f] = writeMeasure(score, flute, 2, [note('F5', 'whole')])
  const [low, hidden] = writeMeasure(score, flute, 1, [note('C4', 'half'), rest('half', 0, { hidden: true })], {
    voice: 2,
  })
  return { score, flute, cello, c, chord, pause, e, f, low, hidden }
}

const heads = (event: Event) => (event.kind === 'note' ? event.heads.map((head) => head.id) : [event.id])
const notes = (...ids: string[]): UISelection => ({ kind: 'notes', ids })

describe('selectionMoves', () => {
  it('goes from figure to figure in the voice: notes, whole chords, rests, across the barlines', () => {
    const { score, flute, c, chord, pause, e, f } = setup()
    expect(selectionMoves(score, notes(...heads(c)))).toMatchObject({ next: notes(...heads(chord)) })
    expect(selectionMoves(score, notes(...heads(c))).previous).toBeUndefined()
    // From one note of a chord too.
    expect(selectionMoves(score, notes(heads(chord)[1]))).toMatchObject({
      previous: notes(...heads(c)),
      next: notes(pause.id),
    })
    expect(selectionMoves(score, notes(...heads(e))).next).toEqual(notes(...heads(f)))
    expect(selectionMoves(score, notes(...heads(f))).next).toEqual(notes(flute.measures[2].events[0].id))
    expect(selectionMoves(score, notes(flute.measures[2].events[0].id)).next).toBeUndefined()
  })

  it('goes on from both ends of several notes, without up and down', () => {
    const { score, c, chord, pause, e } = setup()
    expect(selectionMoves(score, notes(pause.id, ...heads(chord)))).toEqual({
      previous: notes(...heads(c)),
      next: notes(...heads(e)),
    })
  })

  it('goes up and down in a chord, and back to the whole chord beyond its ends', () => {
    const { score, chord } = setup()
    const [low, middle, top] = heads(chord)
    const vertical = (...ids: string[]) => {
      const { up, down } = selectionMoves(score, notes(...ids))
      return { up, down }
    }
    const whole = notes(low, middle, top)
    expect(vertical(low, middle, top)).toEqual({ up: notes(top), down: notes(low) })
    expect(vertical(middle)).toEqual({ up: notes(top), down: notes(low) })
    expect(vertical(top)).toEqual({ up: whole, down: notes(middle) })
    expect(vertical(low)).toEqual({ up: notes(middle), down: whole })
  })

  it('goes up and down between the voices struck together, and passes over hidden rests', () => {
    const { score, c, low, pause } = setup()
    expect(selectionMoves(score, notes(...heads(c))).down).toEqual(notes(...heads(low)))
    expect(selectionMoves(score, notes(...heads(low)))).toEqual({ up: notes(...heads(c)) })
    expect(selectionMoves(score, notes(pause.id)).down).toBeUndefined()
  })

  it('goes from measure to measure on the same staves', () => {
    const { score, flute, cello } = setup()
    const range = { kind: 'range', staffId: flute.id, lastStaffId: cello.id } as const
    expect(selectionMoves(score, { ...range, from: 1, to: 2 })).toEqual({ next: { ...range, from: 3, to: 3 } })
    expect(selectionMoves(score, { ...range, from: 2, to: 2 })).toEqual({
      previous: { ...range, from: 1, to: 1 },
      next: { ...range, from: 3, to: 3 },
    })
    expect(selectionMoves(score, notes('n999'))).toEqual({})
  })
})
