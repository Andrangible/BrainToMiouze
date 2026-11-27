import { describe, expect, it } from 'vitest'
import { beamCount, beatLength, dottedLength, eventLength, measureLength } from './duration'
import { frac } from './fraction'

describe('duration', () => {
  it('handles dots', () => {
    expect(dottedLength('quarter')).toEqual(frac(1, 4))
    expect(dottedLength('quarter', 1)).toEqual(frac(3, 8))
    expect(dottedLength('half', 2)).toEqual(frac(7, 8))
  })

  it('applies tuplet ratios', () => {
    const tuplet = { id: 't1', actual: 3, normal: 2 }
    expect(eventLength({ value: 'eighth', dots: 0, tuplet })).toEqual(frac(1, 12))
    expect(eventLength({ value: '16th', dots: 0, tuplet: { id: 't2', actual: 5, normal: 4 } })).toEqual(frac(1, 20))
  })

  it('knows measures, beats and beams', () => {
    expect(measureLength({ beats: 3, beatType: 4 })).toEqual(frac(3, 4))
    expect(beatLength({ beats: 4, beatType: 4 })).toEqual(frac(1, 4))
    expect(beatLength({ beats: 6, beatType: 8 })).toEqual(frac(3, 8))
    expect(beatLength({ beats: 3, beatType: 8 })).toEqual(frac(1, 8))
    expect(beamCount('quarter')).toBe(0)
    expect(beamCount('eighth')).toBe(1)
    expect(beamCount('32nd')).toBe(3)
  })
})
