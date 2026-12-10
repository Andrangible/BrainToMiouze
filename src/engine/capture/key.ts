/**
 * Likely key of a capture, to spell its black keys: a phrase in Ab major played into a score still in
 * C major is written Ab Db Gb, not G# C# F# (André's first takes on the FP-7, 10 Dec. 2026).
 * Krumhansl–Schmuckler: the pitch-class profile of the capture, weighted by count and length, is correlated
 * with the Krumhansl–Kessler profile of each of the 24 keys.
 */
import { keyTonic } from '../model/key'
import type { Capture, KeySignature } from '../model/types'
import { soundingNotes } from '../ops/captures'

/** Krumhansl–Kessler probe-tone profiles, from the tonic (Krumhansl, 1990). */
const MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88]
const MINOR = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17]
/** Key signature of the major key on each pitch class (Gb rather than F#). */
const MAJOR_FIFTHS = [0, -5, 2, -3, 4, -1, -6, 1, -4, 3, -2, 5]

/** Fewer pitched notes than this say nothing about a key. */
const MIN_NOTES = 6
/** Below this correlation, no key is clear (chromatic or atonal music). */
const MIN_CORRELATION = 0.5
/** The score's key is kept unless another key fits better by more than this. */
const KEY_MARGIN = 0.1
/**
 * Each note counts once, plus its length up to this many seconds: by length alone, notes held under the
 * pedal outweighed the rest, and André's phrase in Eb major (every note of its scale) read as G minor.
 */
const MAX_WEIGHT = 1

export interface KeyEstimate {
  key: KeySignature
  correlation: number
  /** Correlation of any key with the capture. */
  fit(key: KeySignature): number
}

const keyOf = (tonic: number, mode: 'major' | 'minor'): KeySignature => ({
  fifths: MAJOR_FIFTHS[mode === 'major' ? tonic : (tonic + 3) % 12],
  mode,
})

/** Pitch class of the tonic: a fifth is 7 semitones; a minor tonic is a minor third below its relative. */
const tonicOf = (key: KeySignature): number => (((key.fifths * 7) % 12) + 12 + (key.mode === 'minor' ? 9 : 0)) % 12

function correlation(histogram: number[], profile: number[], tonic: number): number {
  const xs = histogram
  const ys = xs.map((_, pc) => profile[(pc - tonic + 12) % 12])
  const mean = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length
  const mx = mean(xs)
  const my = mean(ys)
  let num = 0
  let dx = 0
  let dy = 0
  xs.forEach((x, i) => {
    num += (x - mx) * (ys[i] - my)
    dx += (x - mx) ** 2
    dy += (ys[i] - my) ** 2
  })
  return dx && dy ? num / Math.sqrt(dx * dy) : 0
}

const estimates = new WeakMap<Capture, KeyEstimate | null>()

/** The most likely key of a capture, or undefined when it is too short or not tonal. */
export function estimateKey(capture: Capture): KeyEstimate | undefined {
  const cached = estimates.get(capture)
  if (cached !== undefined) return cached ?? undefined
  const histogram = new Array<number>(12).fill(0)
  let count = 0
  for (const note of soundingNotes(capture)) {
    if (note.midi === undefined) continue
    histogram[note.midi % 12] += (1 + Math.min(note.duration, MAX_WEIGHT)) * note.confidence
    count += 1
  }
  let result: KeyEstimate | undefined
  if (count >= MIN_NOTES && capture.kind !== 'rhythm') {
    const fit = (key: KeySignature) => correlation(histogram, key.mode === 'major' ? MAJOR : MINOR, tonicOf(key))
    let best: { key: KeySignature; correlation: number } | undefined
    for (const mode of ['major', 'minor'] as const) {
      for (let tonic = 0; tonic < 12; tonic++) {
        const key = keyOf(tonic, mode)
        const value = correlation(histogram, mode === 'major' ? MAJOR : MINOR, tonic)
        if (!best || value > best.correlation) best = { key, correlation: value }
      }
    }
    if (best && best.correlation >= MIN_CORRELATION) result = { ...best, fit }
  }
  estimates.set(capture, result ?? null)
  return result
}

/** The key to spell a capture's pitches in: the score's, unless the capture is clearly in another. */
export function spellingKey(capture: Capture, scoreKey: KeySignature): KeySignature {
  const estimate = estimateKey(capture)
  if (!estimate || estimate.fit(scoreKey) >= estimate.correlation - KEY_MARGIN) return scoreKey
  return estimate.key
}

/** "Ab major". */
export function keyLabel(key: KeySignature): string {
  return `${keyTonic(key)} ${key.mode}`
}
