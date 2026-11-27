import { describe, expect, it } from 'vitest'
import { fillMeasure, isMeasureFull, onsets, restValuesToFill } from './measure'
import { frac } from './model/fraction'
import type { Event } from './model/types'

const time44 = { beats: 4, beatType: 4 }
const eighth = (id: string): Event => ({ kind: 'note', id, value: 'eighth', dots: 0, heads: [], articulations: [] })

describe('measure', () => {
  it('fills with rests aligned on their own length', () => {
    expect(restValuesToFill(frac(5, 16), frac(1))).toEqual(['16th', 'eighth', 'half'])
    expect(restValuesToFill(frac(1, 4), frac(1))).toEqual(['quarter', 'half'])
    expect(restValuesToFill(frac(0), frac(3, 4))).toEqual(['half', 'quarter'])
  })

  it('completes a partial measure and leaves a full one alone', () => {
    const score = { nextId: 1 }
    const events = fillMeasure(score, [eighth('a')], time44)
    expect(events.map((e) => `${e.kind}:${e.value}`)).toEqual([
      'note:eighth',
      'rest:eighth',
      'rest:quarter',
      'rest:half',
    ])
    expect(isMeasureFull(events, time44)).toBe(true)
    const full = Array.from({ length: 8 }, (_, i) => eighth(`e${i}`))
    expect(fillMeasure(score, full, time44)).toBe(full)
  })

  it('uses a whole-measure rest for an empty measure', () => {
    const [rest] = fillMeasure({ nextId: 1 }, [], { beats: 3, beatType: 4 })
    expect(rest).toMatchObject({ kind: 'rest', fullMeasure: true })
  })

  it('rejects an overfull measure', () => {
    const tooMany = Array.from({ length: 9 }, (_, i) => eighth(`e${i}`))
    expect(() => fillMeasure({ nextId: 1 }, tooMany, time44)).toThrow(/overfull/)
  })

  it('computes onsets', () => {
    expect(onsets([eighth('a'), eighth('b'), eighth('c')])).toEqual([frac(0), frac(1, 8), frac(1, 4)])
  })
})
