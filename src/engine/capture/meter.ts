/**
 * Integer time for quantization: 96 ticks per whole note, so that 32nd notes (3), eighth-note
 * triplets (8) and sixteenth-note triplets (4) are whole numbers. Converted to exact fractions at the
 * edges only.
 */
import { beatLength, measureLength } from '../model/duration'
import { type Fraction, frac } from '../model/fraction'
import type { KeySignature, MeasureInfo, Score, TimeSignature } from '../model/types'
import { EngineError } from '../ops/errors'

export const TICKS = 96
/** Ticks in a quarter note: tempos are in quarter notes per minute. */
export const QUARTER = TICKS / 4
export const EIGHTH = TICKS / 8
export const SIXTEENTH = TICKS / 16
export const THIRTY_SECOND = TICKS / 32
/** A note of an eighth-note triplet: a third of a quarter. */
export const EIGHTH_TRIPLET = QUARTER / 3
/** A note of a sixteenth-note triplet: a third of an eighth. */
export const SIXTEENTH_TRIPLET = EIGHTH / 3

export function toTicks(value: Fraction): number | undefined {
  const ticks = (value.n * TICKS) / value.d
  return Number.isInteger(ticks) ? ticks : undefined
}

export const fromTicks = (ticks: number): Fraction => frac(ticks, TICKS)

export interface Meter {
  time: TimeSignature
  key: KeySignature
  /** Measure length in ticks. */
  length: number
  /** Beat in ticks: a dotted beat in compound meters (18 in 6/8). */
  beat: number
  compound: boolean
  /**
   * Window used to group notes and to choose between binary and ternary subdivisions: the beat in
   * compound meters, otherwise the beat but at most a quarter (a quarter in 2/2).
   */
  window: number
}

export function meterOf(info: MeasureInfo): Meter {
  const length = toTicks(measureLength(info.time))
  const beat = toTicks(beatLength(info.time))
  if (length === undefined || beat === undefined) {
    throw new EngineError(
      `Captures cannot be written in ${info.time.beats}/${info.time.beatType}: use a time signature with an eighth or longer beat`,
    )
  }
  const compound = info.time.beatType >= 8 && info.time.beats % 3 === 0 && info.time.beats > 3
  const window = compound ? beat : Math.min(beat, QUARTER)
  if (length % window !== 0) throw new EngineError(`Cannot divide ${info.time.beats}/${info.time.beatType} into beats`)
  return { time: info.time, key: info.key, length, beat, compound, window }
}

/**
 * The measures of a score in ticks from its start. Measures past the end repeat the key and time of
 * the last one, as the engine does when it extends the score.
 */
export class Timeline {
  private readonly starts: number[] = [0]

  constructor(
    private readonly score: Score,
    /** Last measure index that may be used (writes are limited: 64 measures by default). */
    readonly lastIndex = score.measures.length + 63,
  ) {}

  meter(index: number): Meter {
    return meterOf(this.score.measures[Math.min(index, this.score.measures.length - 1)])
  }

  /** Start of a measure (0-based index), in ticks from the start of the score. */
  start(index: number): number {
    while (this.starts.length <= index) {
      const previous = this.starts.length - 1
      this.starts.push(this.starts[previous] + this.meter(previous).length)
    }
    return this.starts[index]
  }

  /** Measure index and position in the measure of a tick. */
  locate(tick: number): { index: number; local: number } {
    if (tick < 0) throw new EngineError('The capture would start before the first measure: write it later')
    // Measures are added as needed, then found by bisection (long MIDI takes locate many ticks).
    let last = this.starts.length - 1
    while (this.starts[last] <= tick && last <= this.lastIndex + 1) this.start(++last)
    let [low, high] = [0, this.starts.length - 1]
    while (low < high) {
      const middle = Math.ceil((low + high) / 2)
      if (this.starts[middle] <= tick) low = middle
      else high = middle - 1
    }
    if (low > this.lastIndex) {
      throw new EngineError(`The capture would run past measure ${this.lastIndex + 1}: give a tempo, or a coarser grid`)
    }
    return { index: low, local: tick - this.starts[low] }
  }

  /** The beat window containing a tick. */
  windowAt(tick: number): { start: number; length: number; index: number } {
    const { index, local } = this.locate(tick)
    const length = this.meter(index).window
    return { start: this.start(index) + Math.floor(local / length) * length, length, index }
  }
}

/**
 * Metric weight of a position, used to prefer simple readings: 0 on a beat, then eighth, eighth-note
 * triplet, sixteenth or sixteenth-note triplet, and 32nd positions.
 */
export function level(local: number, meter: Meter): number {
  if (local % meter.window === 0) return 0
  if (local % EIGHTH === 0) return 0.5
  if (local % EIGHTH_TRIPLET === 0) return 0.8
  if (local % SIXTEENTH === 0) return 2
  if (local % SIXTEENTH_TRIPLET === 0) return 2
  if (local % THIRTY_SECOND === 0) return 3
  return 4
}
