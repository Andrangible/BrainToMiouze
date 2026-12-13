/**
 * Sections of a long take, where the playing changes (André, FP-7, 13 Dec. 2026: « la 1ère partie est
 * très rubato, même parfois en mesures libres. À la moitié, le rythme est plus cadencé »): the take's
 * time is unclear as a whole, but clear from a bass note on. The capture view gives the sections, and
 * insert_capture writes each one as a take of its own (`from`, `to`).
 */
import type { Capture } from '../model/types'
import { soundingNotes } from '../ops/captures'
import { groupOnsets } from './chords'
import { estimateTime, estimateTimeOf, readingLabel, type TimeEstimate } from './time'

export interface CaptureSection {
  /** Seconds in the capture (the first onset of the section). */
  from: number
  /** Seconds: the start of the next section, or the end of the capture. */
  to: number
  time?: TimeEstimate
}

/** Takes shorter than this, or with fewer onsets, are not cut. */
const MIN_SECONDS = 30
const MIN_ONSETS = 60
/** A section starts on a bass note below this (MIDI), between these fractions of the take. */
const BASS = 50
const SPAN = [0.15, 0.85]
/** First pass: one candidate every so many seconds; then every bass note before the first clear one. */
const COARSE = 1.5
/** Two readings of the same time differ when their tempos are this far apart. */
const TEMPO_RATIO = 1.15

const cache = new Map<string, CaptureSection[] | null>()
const fingerprint = (capture: Capture) =>
  `${capture.id}:${capture.duration}:${capture.notes.length}:${capture.notes.at(-1)?.start ?? 0}`

function sameTime(a: TimeEstimate | undefined, b: TimeEstimate | undefined): boolean {
  const [x, y] = [a?.readings[0], b?.readings[0]]
  if (!a?.clear || !b?.clear || !x || !y) return false
  const ratio = Math.max(x.qpm, y.qpm) / Math.min(x.qpm, y.qpm)
  return x.beats === y.beats && x.beatType === y.beatType && ratio < TEMPO_RATIO
}

/**
 * The sections of a long take whose time is unclear as a whole: the first bass note from which the
 * rest of the take has a clear time, unlike what comes before it. Undefined when the take is short, has
 * a written time (a MIDI file), is clear as a whole, or no such point exists.
 */
export function captureSections(capture: Capture): CaptureSection[] | undefined {
  if (capture.kind !== 'notes' || capture.midi?.time) return undefined
  if (capture.duration < MIN_SECONDS || capture.notes.length < MIN_ONSETS) return undefined
  const key = fingerprint(capture)
  if (!cache.has(key)) {
    cache.set(key, find(capture) ?? null)
    if (cache.size > 32) cache.delete(cache.keys().next().value!)
  }
  return cache.get(key) ?? undefined
}

function find(capture: Capture): CaptureSection[] | undefined {
  const whole = estimateTime(capture)
  if (!whole || whole.clear) return undefined
  const onsets = groupOnsets(soundingNotes(capture), 'all', capture.click?.qpm)
  if (onsets.length < MIN_ONSETS) return undefined
  const last = onsets[onsets.length - 1].time
  const bass = onsets.flatMap((onset, index) =>
    onset.midis.length > 0 &&
    onset.midis[0] < BASS &&
    onset.time >= SPAN[0] * last &&
    onset.time <= SPAN[1] * last &&
    onset.midis[0] !== onsets[index - 1]?.midis[0]
      ? [index]
      : [],
  )
  const clearFrom = (index: number) => estimateTimeOf(onsets.slice(index))
  const boundary = (index: number, after: TimeEstimate): CaptureSection[] | undefined => {
    const before = estimateTimeOf(onsets.slice(0, index))
    if (sameTime(before, after)) return undefined
    const at = onsets[index].time
    return [
      { from: onsets[0].time, to: at, ...(before ? { time: before } : {}) },
      { from: at, to: capture.duration, time: after },
    ]
  }
  // Coarse pass, then the bass notes between the last unclear candidate and the first clear one.
  let previous = -1
  let lastTime = -Infinity
  for (const index of bass) {
    if (onsets[index].time - lastTime < COARSE) continue
    lastTime = onsets[index].time
    const after = clearFrom(index)
    if (after?.clear) {
      for (const earlier of bass.filter((i) => i > previous && i < index)) {
        const sooner = clearFrom(earlier)
        if (sooner?.clear) return boundary(earlier, sooner)
      }
      return boundary(index, after)
    }
    previous = index
  }
  return undefined
}

/** For the capture view: "sections: 0.00–43.37 s time unclear (…); from 43.37 s likely 4/4 (quarter ≈ 71)". */
export function sectionsText(sections: CaptureSection[]): string {
  const parts = sections.map((section, index) => {
    const span =
      index === sections.length - 1
        ? `from ${section.from.toFixed(2)} s`
        : `${section.from.toFixed(2)}–${section.to.toFixed(2)} s`
    const time = section.time
    const reading = !time
      ? 'free'
      : time.clear
        ? `regular, likely ${readingLabel(time.readings[0])}`
        : `free, time unclear (${time.readings.slice(0, 2).map(readingLabel).join(', ')})`
    return `${span} ${reading}`
  })
  return `sections where the playing changes: ${parts.join('; ')}`
}
