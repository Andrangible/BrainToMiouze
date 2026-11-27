/** Exact rational number, always reduced, with a positive denominator. Durations are fractions of a whole note. */
export interface Fraction {
  readonly n: number
  readonly d: number
}

export function gcd(a: number, b: number): number {
  a = Math.abs(a)
  b = Math.abs(b)
  while (b !== 0) [a, b] = [b, a % b]
  return a
}

export function lcm(a: number, b: number): number {
  return a === 0 || b === 0 ? 0 : Math.abs(a * b) / gcd(a, b)
}

export function frac(n: number, d = 1): Fraction {
  if (!Number.isInteger(n) || !Number.isInteger(d)) throw new Error(`Non-integer fraction ${n}/${d}`)
  if (d === 0) throw new Error('Zero denominator')
  const sign = d < 0 ? -1 : 1
  const g = gcd(n, d) || 1
  return { n: (sign * n) / g, d: (sign * d) / g }
}

export const ZERO: Fraction = frac(0)

export const add = (a: Fraction, b: Fraction): Fraction => frac(a.n * b.d + b.n * a.d, a.d * b.d)
export const sub = (a: Fraction, b: Fraction): Fraction => frac(a.n * b.d - b.n * a.d, a.d * b.d)
export const mul = (a: Fraction, b: Fraction): Fraction => frac(a.n * b.n, a.d * b.d)
export const div = (a: Fraction, b: Fraction): Fraction => frac(a.n * b.d, a.d * b.n)

/** Negative if a < b, zero if equal, positive if a > b. */
export const compare = (a: Fraction, b: Fraction): number => a.n * b.d - b.n * a.d
export const equals = (a: Fraction, b: Fraction): boolean => compare(a, b) === 0
export const isZero = (a: Fraction): boolean => a.n === 0

export const sum = (values: readonly Fraction[]): Fraction => values.reduce(add, ZERO)

export const toString = (a: Fraction): string => (a.d === 1 ? `${a.n}` : `${a.n}/${a.d}`)
