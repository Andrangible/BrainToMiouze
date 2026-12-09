import { measureLength } from '../model/duration'
import { compare, type Fraction, frac } from '../model/fraction'
import type { Score } from '../model/types'
import { MAX_VOICES } from '../voices'
import { EngineError } from './errors'

/** Converts a decimal such as 1.5 or 0.333333 to an exact fraction (denominators up to 96). */
export function decimalToFraction(value: number): Fraction {
  for (let d = 1; d <= 96; d++) {
    const n = Math.round(value * d)
    if (Math.abs(value * d - n) < 1e-6) return frac(n, d)
  }
  throw new EngineError(`Cannot use ${value} as a position: give beats as simple decimals such as 1, 2.5 or 3.25`)
}

/** Validates a 1-based measure number and returns its index. */
export function measureIndex(score: Score, measure: number, options: { allowAppend?: boolean } = {}): number {
  const limit = score.measures.length + (options.allowAppend ? 1 : 0)
  if (!Number.isInteger(measure) || measure < 1 || measure > limit) {
    throw new EngineError(
      `Measure ${measure} does not exist: the score has ${score.measures.length} measure(s)` +
        (options.allowAppend ? `; you may write at measure ${limit} to extend it` : ''),
    )
  }
  return measure - 1
}

/** Offset from the start of the measure for a 1-based beat in the measure's time signature. */
export function beatOffset(score: Score, index: number, beat = 1): Fraction {
  const time = score.measures[Math.min(index, score.measures.length - 1)].time
  if (beat < 1) throw new EngineError(`Beat ${beat} is invalid: beats start at 1`)
  const offset = frac(decimalToFraction(beat - 1).n, decimalToFraction(beat - 1).d * time.beatType)
  if (compare(offset, measureLength(time)) >= 0) {
    throw new EngineError(`Beat ${beat} is beyond the end of measure ${index + 1} (${time.beats}/${time.beatType})`)
  }
  return offset
}

/** Validates a 1-based voice number (default 1) and returns its 0-based index. */
export function voiceIndex(voice: number | undefined): number {
  const value = voice ?? 1
  if (!Number.isInteger(value) || value < 1 || value > MAX_VOICES) {
    throw new EngineError(`Voice ${value} does not exist: a staff has voices 1 to ${MAX_VOICES} (1 = the main voice)`)
  }
  return value - 1
}

/** ", voice 2" for summaries; nothing for voice 1. */
export function voiceText(voice: number): string {
  return voice > 0 ? `, voice ${voice + 1}` : ''
}
