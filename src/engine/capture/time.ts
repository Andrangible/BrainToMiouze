/**
 * Likely time signature of a capture (André, 12 Dec. 2026: Chopin's prelude op. 28 no. 6, in 3/4, was
 * written in 4/4; "si pas assez clair, poser la question"). The pulse of the take (pass 1 of `beats.ts`)
 * is taken as given; what comes back every few pulses tells how they group into measures:
 * - a new bass note,
 * - a change of harmony (the pitch classes sounding before and after the pulse),
 * - a long note,
 * - a strong attack (chord, bass, velocity).
 * Each of these, one number per pulse, is correlated with itself 2, 3, 4, 6 and 8 pulses later. Measures of
 * 3 or 6 pulses (3/4, 6/8) against measures of 4 or 8 (4/4): the time is clear only when one family is well
 * ahead. Within a family, the level of the pulse (the quarter note, or the eighth) comes from how the pulses
 * group (by 2 or by 3) and from the tempo (closest to quarter = 90, or to the count-in).
 * An autocorrelation, unlike folding the pulses measure by measure, does not lose its phase when the pulse
 * tracker drops or adds a pulse in a slow measure.
 */
import type { Capture } from '../model/types'
import { soundingNotes } from '../ops/captures'
import { Curve, onsetStrength, PREFERRED_QPM, trackPulse } from './beats'
import { groupOnsets, type Onset } from './chords'

/** Fewer attacks or pulses than this say nothing about the measure. */
const MIN_ONSETS = 12
const MIN_PULSES = 16
/** The time is clear when one family scores at least this… */
const MIN_SCORE = 0.25
/** …and this much more than the other. */
const CLEAR_MARGIN = 0.3
/** The bass line: notes at most this quantile of the take's pitches. */
const BASS_QUANTILE = 0.3
/** The harmony before and after a pulse is heard over this many pulses. */
const HARMONY_SPAN = 2
/** A long note counts for at most this many pulses. */
const MAX_LONG = 4
/** A triple measure is 6 pulses rather than 3 when the pattern comes back every 3 pulses less than this ratio of every 6. */
const SIX_RATIO = 0.5
/** Eighths of a 6-pulse measure grouped by three (6/8) when they come back every 3 pulses this much more than every 2. */
const GROUPING_MARGIN = 0.2
/** An attack this close (fraction of the pulse) to a third or a half of the way divides the pulse. */
const SUBDIVISION = 0.07
/** Readings offered when the time is unclear: at most the choices of a question. */
const MAX_READINGS = 4
/** Tempos (quarter notes per minute) of the readings offered. */
const MIN_QPM = 30
const MAX_QPM = 220
/** A feature that hardly changes from pulse to pulse (all quarter notes) says nothing: it is left out. */
const MIN_CHANGES = 0.1

export interface TimeReading {
  beats: number
  beatType: number
  /** Pulses of the take per measure: the measure's length in the pulse tracked by `beats.ts`. */
  pulses: number
  /** Quarter notes per minute in this reading. */
  qpm: number
}

export interface TimeEstimate {
  /** The likely readings, the most likely first; for a clear time, the alternatives of its family only. */
  readings: TimeReading[]
  /** One reading is well ahead: write it without asking. */
  clear: boolean
}

/** Pearson correlation of a series with itself `lag` steps later, over the pairs where both are defined. */
function autocorrelation(values: number[], lag: number): number {
  const defined = values.filter((value) => Number.isFinite(value))
  const mean = defined.reduce((sum, value) => sum + value, 0) / defined.length
  const variance = defined.reduce((sum, value) => sum + (value - mean) ** 2, 0) / defined.length
  if (variance === 0) return 0
  let sum = 0
  let count = 0
  for (let i = 0; i + lag < values.length; i++) {
    if (!Number.isFinite(values[i]) || !Number.isFinite(values[i + lag])) continue
    sum += (values[i] - mean) * (values[i + lag] - mean)
    count++
  }
  return count ? sum / count / variance : 0
}

/** Whether a feature changes enough from pulse to pulse to tell anything. */
function informative(values: number[]): boolean {
  const defined = values.filter((value) => Number.isFinite(value)).sort((a, b) => a - b)
  const median = defined[defined.length >> 1]
  const changes = defined.filter((value) => Math.abs(value - median) > 0.1).length
  return changes >= Math.max(2, MIN_CHANGES * defined.length)
}

/** The features of each pulse (see the module comment). */
function features(onsets: Onset[], pulses: number[]): number[][] {
  const n = pulses.length
  const period = (pulses[n - 1] - pulses[0]) / (n - 1)
  const bounds = [pulses[0] - period / 2]
  for (let i = 1; i < n; i++) bounds.push((pulses[i - 1] + pulses[i]) / 2)
  bounds.push(pulses[n - 1] + period / 2)
  const notes = onsets.flatMap((onset) => onset.notes.map(({ note }) => note))
  const pitches = notes.flatMap((note) => (note.midi === undefined ? [] : [note.midi])).sort((a, b) => a - b)
  const bassLine = pitches[Math.floor(pitches.length * BASS_QUANTILE)]
  const chroma = (from: number, to: number): number[] => {
    const result = new Array<number>(12).fill(0)
    for (const note of notes) {
      if (note.midi === undefined) continue
      result[note.midi % 12] += Math.max(0, Math.min(to, note.start + note.duration) - Math.max(from, note.start))
    }
    return result
  }
  const change = (a: number[], b: number[]): number => {
    const dot = a.reduce((sum, x, i) => sum + x * b[i], 0)
    const norms = Math.hypot(...a) * Math.hypot(...b)
    return norms ? 1 - dot / norms : NaN
  }
  const attack: number[] = []
  const bass: number[] = []
  const harmony: number[] = []
  const long: number[] = []
  let lastBass: number | undefined
  let k = 0
  for (let i = 0; i < n; i++) {
    const inside: Onset[] = []
    let strength = 0
    while (k < onsets.length && onsets[k].time < bounds[i + 1]) {
      if (onsets[k].time >= bounds[i]) {
        inside.push(onsets[k])
        strength = Math.max(strength, onsetStrength(onsets[k], onsets[k - 1]))
      }
      k++
    }
    attack.push(strength)
    const lows = inside.flatMap((onset) => (onset.midis.length ? [onset.midis[0]] : []))
    const low = lows.length ? Math.min(...lows) : undefined
    const isBass = bassLine !== undefined && low !== undefined && low <= bassLine
    bass.push(isBass && low !== lastBass ? 1 : 0)
    if (isBass) lastBass = low
    harmony.push(
      i < HARMONY_SPAN || i + HARMONY_SPAN >= n
        ? NaN
        : change(chroma(pulses[i - HARMONY_SPAN], pulses[i]), chroma(pulses[i], pulses[i + HARMONY_SPAN])),
    )
    const held = inside.flatMap((onset) => onset.notes.map(({ note }) => note.duration))
    long.push(Math.min(MAX_LONG, Math.max(0, ...held) / period))
  }
  return [attack, bass, harmony, long]
}

const reading = (beats: number, beatType: number, pulses: number, period: number): TimeReading => {
  const quarters = (beats * 4) / beatType
  return { beats, beatType, pulses, qpm: (60 * quarters) / (pulses * period) }
}

/** The reading whose quarter note is closest to the preferred tempo. */
const closest = (readings: TimeReading[], qpm: number): TimeReading =>
  readings.reduce((best, r) => (Math.abs(Math.log(r.qpm / qpm)) < Math.abs(Math.log(best.qpm / qpm)) ? r : best))

/**
 * Likely time signature of a take, from its attacks; undefined when the take is too short. `qpm`: the
 * count-in's tempo, if any, to choose the level of the pulse.
 */
export function estimateTimeOf(onsets: Onset[], qpm?: number): TimeEstimate | undefined {
  if (onsets.length < MIN_ONSETS) return undefined
  const start = onsets[0].time
  const lastTime = Math.max(...onsets.map((onset) => onset.time))
  const pulses = trackPulse(new Curve(onsets, start, lastTime + 0.05), lastTime)
  if (pulses.length < MIN_PULSES) return undefined
  const period = (pulses[pulses.length - 1] - pulses[0]) / (pulses.length - 1)
  const kept = features(onsets, pulses).filter(informative)
  if (kept.length === 0) return undefined
  const score = (lag: number) => kept.reduce((sum, values) => sum + autocorrelation(values, lag), 0) / kept.length
  const [s2, s3, s4, s6, s8] = [2, 3, 4, 6, 8].map(score)
  const duple = Math.max(s4, s8)
  // What comes back every 6 pulses but also every 2 is a duple measure (a barcarolle's dotted quarters).
  const triple = Math.max(s3, s6 - Math.max(0, s2))
  const prior = qpm ?? PREFERRED_QPM
  const at = (beats: number, beatType: number, k: number) => reading(beats, beatType, k, period)

  // Duple measures: 4/4, the pulse at the level closest to the tempo; a pulse divided in three is the
  // dotted quarter of a 6/8.
  const duples = ternary(onsets, pulses)
    ? [at(6, 8, 2)]
    : [
        closest(
          [2, 4, 8, 16].map((k) => at(4, 4, k)),
          prior,
        ),
      ]
  // Triple measures: 3 pulses (the beats of a 3/4), unless the pattern comes back every 6 pulses much more
  // than every 3 (eighths: grouped by three in a 6/8, else by two in a 3/4, said first as more common).
  // A waltz whose bass alternates comes back every 6 pulses too, but every 3 nearly as well.
  const six = s3 < SIX_RATIO * s6
  const triples = !six
    ? [at(3, 4, 3), at(6, 8, 6)]
    : s3 > s2 + GROUPING_MARGIN
      ? [at(6, 8, 6), at(3, 4, 6)]
      : [at(3, 4, 6), at(6, 8, 6)]
  const clear = Math.max(duple, triple) >= MIN_SCORE && Math.abs(duple - triple) >= CLEAR_MARGIN
  if (clear) return { readings: duple > triple ? duples : triples, clear }
  // Unclear: both levels of 3/4 (the same take reads as 3/4 at quarter = 95, or at 47 with measures twice
  // as long), so that the person's answer also chooses the length of the measures.
  const other = at(3, 4, triples.some((r) => r.beats === 3 && r.pulses === 3) ? 6 : 3)
  const plausible = (r: TimeReading) => r.qpm >= MIN_QPM && r.qpm <= MAX_QPM
  const allTriples = [...triples.slice(0, 1), other, ...triples.slice(1)].filter(plausible)
  const readings = (duple >= triple ? [...duples, ...allTriples] : [...allTriples, ...duples]).slice(0, MAX_READINGS)
  return { readings, clear }
}

/**
 * Whether the pulse is divided in three: attacks between two pulses at a third or two thirds of the way,
 * more than at the half (the dotted quarters of a 6/8 tracked as the pulse).
 */
function ternary(onsets: Onset[], pulses: number[]): boolean {
  let thirds = 0
  let halves = 0
  let k = 0
  for (let i = 0; i + 1 < pulses.length; i++) {
    const [a, b] = [pulses[i], pulses[i + 1]]
    while (k < onsets.length && onsets[k].time < b) {
      const phase = (onsets[k].time - a) / (b - a)
      if (phase >= 0) {
        if (Math.abs(phase - 1 / 3) < SUBDIVISION || Math.abs(phase - 2 / 3) < SUBDIVISION) thirds++
        else if (Math.abs(phase - 1 / 2) < SUBDIVISION) halves++
      }
      k++
    }
  }
  return thirds >= Math.max(4, 0.25 * pulses.length) && thirds > 2 * halves
}

const cache = new WeakMap<Capture, TimeEstimate | null>()

/** Likely time signature of a capture (cached: captures are not changed once recorded). */
export function estimateTime(capture: Capture): TimeEstimate | undefined {
  if (capture.midi?.time) return undefined
  if (!cache.has(capture)) {
    const onsets = groupOnsets(soundingNotes(capture), 'all', capture.click?.qpm)
    cache.set(capture, estimateTimeOf(onsets, capture.click?.qpm) ?? null)
  }
  return cache.get(capture) ?? undefined
}

/** "3/4 (quarter ≈ 48)", "6/8 (dotted quarter ≈ 32)". */
export function readingLabel(r: TimeReading): string {
  const compound = r.beatType === 8 && r.beats % 3 === 0
  return compound
    ? `${r.beats}/${r.beatType} (dotted quarter ≈ ${Math.round(r.qpm / 1.5)})`
    : `${r.beats}/${r.beatType} (quarter ≈ ${Math.round(r.qpm)})`
}

/** For the capture view: "likely time 3/4 (quarter ≈ 140; or 6/8 …)", or the readings to ask about. */
export function timeText(estimate: TimeEstimate): string {
  const [first, ...others] = estimate.readings
  if (estimate.clear)
    return `likely time ${readingLabel(first)}${others.length ? `, or ${others.map(readingLabel).join(' or ')}` : ''}`
  return `time unclear: ${estimate.readings.map(readingLabel).join(', ')} (most likely first)`
}
