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
/**
 * A key is a candidate only if the weight of the notes outside its scale is within this share of all the
 * notes of the most fitting scale: by profile alone, "Vive le vent" in C major (C D E F G, mostly E) read as
 * E minor, whose scale has no F natural (20 % of the notes; André, 18 Dec. 2026). A borrowed chord stays
 * within the margin: the Gb major chord of André's phrase in Ab major (10 Dec.) is 12 % of its notes.
 */
const OUTSIDE_MARGIN = 0.15
/** Pitch classes of a major scale, and of a minor one with its raised 6th and 7th (melodic, harmonic). */
const MAJOR_SCALE = [0, 2, 4, 5, 7, 9, 11]
const MINOR_SCALE = [0, 2, 3, 5, 7, 8, 9, 10, 11]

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
    const total = histogram.reduce((a, b) => a + b, 0)
    const outside = (tonic: number, mode: 'major' | 'minor') => {
      const scale = mode === 'major' ? MAJOR_SCALE : MINOR_SCALE
      return histogram.reduce((sum, weight, pc) => (scale.includes((pc - tonic + 12) % 12) ? sum : sum + weight), 0)
    }
    const modes = ['major', 'minor'] as const
    const tonics = [...Array(12).keys()]
    const fewest = Math.min(...modes.flatMap((mode) => tonics.map((tonic) => outside(tonic, mode))))
    let best: { key: KeySignature; correlation: number } | undefined
    // Whether the music is tonal at all is judged on every key; the key itself among those whose scale fits.
    let clearest = -1
    for (const mode of modes) {
      for (const tonic of tonics) {
        const value = correlation(histogram, mode === 'major' ? MAJOR : MINOR, tonic)
        clearest = Math.max(clearest, value)
        if (outside(tonic, mode) > fewest + OUTSIDE_MARGIN * total) continue
        if (!best || value > best.correlation) best = { key: keyOf(tonic, mode), correlation: value }
      }
    }
    if (best && clearest >= MIN_CORRELATION) result = { ...best, fit }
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
