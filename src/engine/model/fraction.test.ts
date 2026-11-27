import { describe, expect, it } from 'vitest'
import { add, compare, div, equals, frac, lcm, mul, sub, sum, toString } from './fraction'

describe('fraction', () => {
  it('reduces and normalizes the sign', () => {
    expect(frac(6, 8)).toEqual({ n: 3, d: 4 })
    expect(frac(3, -6)).toEqual({ n: -1, d: 2 })
    expect(frac(0, 5)).toEqual({ n: 0, d: 1 })
  })

  it('rejects invalid fractions', () => {
    expect(() => frac(1, 0)).toThrow()
    expect(() => frac(0.5, 2)).toThrow()
  })

  it('does exact arithmetic', () => {
    expect(add(frac(1, 12), frac(1, 12))).toEqual(frac(1, 6))
    expect(sub(frac(1, 2), frac(1, 3))).toEqual(frac(1, 6))
    expect(mul(frac(1, 8), frac(2, 3))).toEqual(frac(1, 12))
    expect(div(frac(3, 8), frac(1, 8))).toEqual(frac(3))
    expect(sum([frac(1, 12), frac(1, 12), frac(1, 12)])).toEqual(frac(1, 4))
  })

  it('compares', () => {
    expect(compare(frac(1, 3), frac(1, 4))).toBeGreaterThan(0)
    expect(equals(frac(2, 4), frac(1, 2))).toBe(true)
    expect(toString(frac(3, 4))).toBe('3/4')
    expect(lcm(4, 6)).toBe(12)
  })
})
