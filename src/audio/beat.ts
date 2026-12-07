/**
 * The visual beat marker: where a count-in's beat clock stands at a given time. Pure, for the tests;
 * the marker calls it on every animation frame.
 */
import type { BeatClock } from './input'

export interface BeatPosition {
  /** Beats since the first click (0 = first click of the count-in); negative before it. */
  index: number
  /** Beat in the measure, from 1 (the first is the downbeat). */
  beat: number
  /** The count-in measure (before the downbeat of the recording). */
  countIn: boolean
  /** Within the flash that marks the beat. */
  flash: boolean
}

/** How long each beat stays lit, in milliseconds (shorter at fast tempos). */
export const FLASH_MS = 130

export function beatAt(clock: BeatClock, now: number): BeatPosition | undefined {
  const elapsed = now - clock.start
  if (elapsed < 0) return undefined
  const index = Math.floor(elapsed / clock.beatMs)
  const into = elapsed - index * clock.beatMs
  return {
    index,
    beat: (index % clock.beats) + 1,
    countIn: index < clock.beats,
    flash: into < Math.min(FLASH_MS, clock.beatMs / 2),
  }
}

/**
 * Tap tempo: the tempo of the last taps (`performance.now()` milliseconds), from the mean of up to
 * four intervals. A pause of more than two seconds starts over; undefined before two taps.
 */
export function tappedTempo(taps: readonly number[]): number | undefined {
  let first = taps.length - 1
  while (first > 0 && taps[first] - taps[first - 1] <= 2000 && taps.length - first <= 4) first -= 1
  const used = taps.slice(first)
  if (used.length < 2 || used.at(-1)! - used[0] <= 0) return undefined
  return (60_000 * (used.length - 1)) / (used.at(-1)! - used[0])
}

/** A reading of `AudioContext.getOutputTimestamp()`: `contextTime` (s) leaves the speakers at `performanceTime` (ms). */
export interface OutputStamp {
  contextTime?: number
  performanceTime?: number
}

/** The output is really playing: before it starts, both times stay at 0. */
export function outputRunning(stamp: OutputStamp | undefined): stamp is Required<OutputStamp> {
  return !!stamp && (stamp.contextTime ?? 0) > 0 && (stamp.performanceTime ?? 0) > 0
}

/**
 * When a sound scheduled at `at` on the audio clock is heard, on the page's clock (ms). From the output
 * timestamp when the output plays; otherwise from the context's clock and its declared output latency,
 * which a sound card just woken up (the first take) makes late.
 */
export function heardTime(
  at: number,
  stamp: OutputStamp | undefined,
  fallback: { currentTime: number; now: number; outputLatency: number },
): number {
  if (outputRunning(stamp)) return stamp.performanceTime + (at - stamp.contextTime) * 1000
  return fallback.now + (at - fallback.currentTime + fallback.outputLatency) * 1000
}
