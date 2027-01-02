/**
 * Beat and measure tracking of a whole take, for performances with rubato (André, FP-7, 10 Dec. 2026:
 * a 58 s phrase without count-in whose measures last from 3.2 to 4.5 s, a measure stretched by a
 * third at the end of a phrase). Three passes, each by dynamic programming over the whole take, so that
 * a slow measure does not lose the beat as a step-by-step follower does:
 * 1. the pulse: the regular level of the attacks (often the eighth notes), in the manner of Ellis (2007,
 *    "Beat tracking by dynamic programming"), its period changing from one beat to the next at a cost;
 * 2. the measures: downbeats chosen among the attacks (a new bass note, a chord, a long note stand out),
 *    each measure lasting about its number of pulses, by the pulse of pass 1 as a ruler;
 * 3. the beats of each measure, its exact number, again on the attacks; what falls between the beats
 *    (sixteenths, triplets) is left to the quantizer.
 * The result maps played time onto the ticks of the score.
 */
import type { Onset } from './chords'
import { EIGHTH, QUARTER, SIXTEENTH } from './meter'

/** Frame of the onset strength curve, in seconds; coarser for long takes (memory and time of pass 1). */
const FRAME = 0.01
const LONG_FRAME = 0.02
const LONG_TAKE = 90
/** Spread of an attack on the curve (seconds): human timing. */
const SPREAD = 0.035
/** Pulse periods tried, in seconds. */
const MIN_PERIOD = 0.25
const MAX_PERIOD = 1.6
/** From one pulse to the next, the period changes at most by this ratio… */
const MAX_CHANGE = 1.25
/** …at a cost of CHANGE_WEIGHT × ln²(ratio): 10 % costs about 0.9. */
const CHANGE_WEIGHT = 100
/** A pulse without attack is not free: otherwise faster levels (with empty pulses) would always win. */
const PULSE_COST = 0.3
/** A measure costs MEASURE_WEIGHT × ln²(its pulses / the pulses it should have). */
const MEASURE_WEIGHT = 25
/** A measure lasts between these ratios of its number of pulses (pass 1 as the ruler). */
const MEASURE_RANGE = [0.6, 1.6]
/** Within a measure, a pulse costs SUB_WEIGHT × ln²(its length / the measure's mean pulse). */
const SUB_WEIGHT = 6
/** The preferred tempo: between two readings (quarter = 146 or 73), the one closest to it. */
export const PREFERRED_QPM = 90

/** Strength of an onset as an attack: a new bass note, a chord, a loud note stand out. */
export function onsetStrength(onset: Onset, previous?: Onset): number {
  let strength = 1
  const low = onset.midis[0]
  if (low !== undefined && low < 52 && (!previous || previous.midis[0] !== low)) strength += 1
  strength += Math.min(onset.midis.length, 4) * 0.25
  const velocity = Math.max(...onset.notes.map(({ note }) => note.velocity ?? 64))
  return strength * (0.6 + (0.4 * velocity) / 64)
}

/**
 * Strength of an onset as a downbeat: its strength as an attack, more for the lowest new note around
 * (the bass of a harmony) and for notes held long.
 */
function downbeatStrength(onsets: Onset[], i: number): number {
  const onset = onsets[i]
  let strength = onsetStrength(onset, onsets[i - 1])
  const low = onset.midis[0]
  if (low !== undefined && low < 55) {
    const around = onsets.filter((other) => Math.abs(other.time - onset.time) <= 0.6 && other !== onset)
    if (around.every((other) => other.midis[0] === undefined || other.midis[0] > low)) strength += 1.5
  }
  const held = Math.max(...onset.notes.map(({ note }) => note.duration))
  return strength + Math.min(1, held / 2)
}

export class Curve {
  readonly values: Float64Array
  readonly step: number
  constructor(
    onsets: Onset[],
    readonly origin: number,
    end: number,
  ) {
    const step = end - origin > LONG_TAKE ? LONG_FRAME : FRAME
    this.step = step
    const frames = Math.max(1, Math.ceil((end - origin) / step) + 1)
    this.values = new Float64Array(frames)
    const reach = Math.ceil((3 * SPREAD) / step)
    onsets.forEach((onset, i) => {
      const strength = onsetStrength(onset, onsets[i - 1])
      const center = (onset.time - origin) / step
      const from = Math.max(0, Math.floor(center) - reach)
      const to = Math.min(frames - 1, Math.ceil(center) + reach)
      for (let f = from; f <= to; f++) {
        const d = ((f - center) * step) / SPREAD
        this.values[f] = Math.max(this.values[f], strength * Math.exp(-0.5 * d * d))
      }
    })
  }
  frame(time: number): number {
    return Math.max(0, Math.min(this.values.length - 1, Math.round((time - this.origin) / this.step)))
  }
  time(frame: number): number {
    return this.origin + frame * this.step
  }
}

/** Prior of the main pulse period (seconds) and its spread (octaves), after Ellis (2007). */
const PRIOR_PERIOD = 0.5
const PRIOR_OCTAVES = 1
/**
 * The pulse stays within this ratio of the take's main period: with rubato it changes little by little,
 * and could otherwise slide from one level to another (André's Chopin prelude, 12 Dec. 2026: the left
 * hand's sixteenths at 0.36 s in the first measures, then the right hand's eighths at 0.6 s).
 */
const PULSE_BAND = 1.45
/**
 * Each pulse costs PERIOD_WEIGHT × ln²(its period / the main period): 20 % off costs about 0.17. Without
 * it, the pulse followed the left hand's dotted rhythms and arpeggios of André's Chopin prelude (seven
 * pulses to a measure of six eighths), and the barlines came up to two beats early; with it, the eight
 * barlines fall within 0.05 s of the score's (13 Dec. 2026: 4 to 6 work, 3 and 7 do not).
 */
const PERIOD_WEIGHT = 5

/** Smoothing of the onset curve before its autocorrelation (seconds): human timing, ±30 ms. */
const ACF_SMOOTH = 0.05

/** Gaussian smoothing of a curve, `sigma` in frames. */
function smoothed(values: Float64Array, sigma: number): Float64Array {
  if (sigma < 1) return values
  const reach = 3 * sigma
  const kernel = Array.from({ length: 2 * reach + 1 }, (_, i) => Math.exp(-0.5 * ((i - reach) / sigma) ** 2))
  const result = new Float64Array(values.length)
  for (let i = 0; i < values.length; i++) {
    let sum = 0
    for (let j = -reach; j <= reach; j++) {
      const k = i + j
      if (k >= 0 && k < values.length) sum += values[k] * kernel[j + reach]
    }
    result[i] = sum
  }
  return result
}

/** Among the autocorrelation peaks, the fastest one at least this fraction of the best is the pulse. */
const FASTEST_PEAK = 0.5

/**
 * The take's main pulse period (seconds): among the lags at which the onset curve repeats itself
 * (autocorrelation peaks, weighted towards PRIOR_PERIOD), the fastest one nearly as strong as the best.
 * A waltz repeats itself better every two beats than every beat (a bass, then two chords); its pulse is
 * still the beat.
 */
export function mainPeriod(curve: Curve): number {
  const values = smoothed(curve.values, Math.round(ACF_SMOOTH / curve.step))
  const n = values.length
  const mean = values.reduce((sum, value) => sum + value, 0) / Math.max(1, n)
  const minP = Math.round(MIN_PERIOD / curve.step)
  const maxP = Math.min(n - 2, Math.round(MAX_PERIOD / curve.step))
  const weighted: number[] = []
  for (let lag = minP - 1; lag <= maxP + 1; lag++) {
    let sum = 0
    for (let i = 0; i + lag < n; i++) sum += (values[i] - mean) * (values[i + lag] - mean)
    const octaves = Math.log2((lag * curve.step) / PRIOR_PERIOD) / PRIOR_OCTAVES
    weighted.push((sum / Math.max(1, n - lag)) * Math.exp(-0.5 * octaves * octaves))
  }
  const peaks: { lag: number; value: number }[] = []
  for (let i = 1; i + 1 < weighted.length; i++)
    if (weighted[i] > 0 && weighted[i] > weighted[i - 1] && weighted[i] >= weighted[i + 1])
      peaks.push({ lag: minP - 1 + i, value: weighted[i] })
  if (!peaks.length) return PRIOR_PERIOD
  const best = Math.max(...peaks.map((peak) => peak.value))
  return peaks.find((peak) => peak.value >= FASTEST_PEAK * best)!.lag * curve.step
}

/** The beat of a count-in: its period (seconds), and the eighths it holds (2, or 3 in compound meters). */
export interface KnownBeat {
  period: number
  eighths: number
}
/**
 * With a count-in, the attacks on the eighths inside a beat count for this much of an attack on it: they
 * are expected there. Without it, a syncopated passage pulled the pulse onto the off-beats.
 */
const INNER_WEIGHT = 0.7

/**
 * Pass 1: the pulse, from a beat at `curve.origin` to the last attack, near the take's main period, or
 * near the beat of the count-in (`known`).
 */
export function trackPulse(curve: Curve, lastTime: number, known?: KnownBeat): number[] {
  const values = curve.values
  const frames = values.length
  const main = known?.period ?? mainPeriod(curve)
  const minP = Math.round(Math.max(MIN_PERIOD, main / PULSE_BAND) / curve.step)
  const maxP = Math.round(Math.min(known ? Infinity : MAX_PERIOD, main * PULSE_BAND) / curve.step)
  const periods = maxP - minP + 1
  const score = new Float32Array(frames * periods).fill(-Infinity)
  const back = new Int16Array(frames * periods).fill(-1)
  const START = -2
  const maxChange = Math.log(MAX_CHANGE)
  for (let k = 0; k < periods; k++) {
    const f = minP + k
    if (f >= frames) break
    score[f * periods + k] = values[0] + values[f] - PULSE_COST
    back[f * periods + k] = START
  }
  for (let f = 2 * minP; f < frames; f++) {
    for (let k = 0; k < periods; k++) {
      const p = minP + k
      const from = f - p
      if (from < minP) continue
      // Previous periods within the allowed change.
      const low = Math.max(0, Math.ceil(p / MAX_CHANGE) - minP)
      const high = Math.min(periods - 1, Math.floor(p * MAX_CHANGE) - minP)
      let best = -Infinity
      let arg = -1
      const base = from * periods
      for (let j = low; j <= high; j++) {
        const s = score[base + j]
        if (s === -Infinity) continue
        const r = Math.log(p / (minP + j))
        if (Math.abs(r) > maxChange) continue
        const value = s - CHANGE_WEIGHT * r * r
        if (value > best) {
          best = value
          arg = j
        }
      }
      const index = f * periods + k
      const drift = Math.log((p * curve.step) / main)
      let own = values[f] - PULSE_COST - PERIOD_WEIGHT * drift * drift
      if (known)
        for (let n = 1; n < known.eighths; n++) own += INNER_WEIGHT * values[Math.round(f - (n * p) / known.eighths)]
      if (arg >= 0 && best + own > score[index]) {
        score[index] = best + own
        back[index] = arg
      }
    }
  }
  const lastFrame = curve.frame(lastTime)
  let end = { f: 0, k: -1, value: -Infinity }
  // The last attack is on a pulse, or, when the beat is known, within the beat after the last pulse.
  for (let f = Math.max(0, lastFrame - (known ? maxP : 3)); f < frames; f++)
    for (let k = 0; k < periods; k++) {
      if (known && f + minP + k <= lastFrame) continue
      const value = score[f * periods + k]
      if (value > end.value) end = { f, k, value }
    }
  const path: number[] = []
  let { f, k } = end
  while (k >= 0) {
    path.push(f)
    const j = back[f * periods + k]
    f -= minP + k
    if (j === START) break
    k = j
  }
  path.push(0)
  return path.reverse().map((frame) => curve.time(frame))
}

/** Fractional index of a time among sorted pulse times (extrapolated at the ends). */
export function pulseIndex(pulses: number[], time: number): number {
  const n = pulses.length
  if (n === 1) return 0
  if (time <= pulses[0]) return (time - pulses[0]) / (pulses[1] - pulses[0])
  if (time >= pulses[n - 1]) return n - 1 + (time - pulses[n - 1]) / (pulses[n - 1] - pulses[n - 2])
  let [low, high] = [0, n - 1]
  while (high - low > 1) {
    const middle = (low + high) >> 1
    if (pulses[middle] <= time) low = middle
    else high = middle
  }
  return low + (time - pulses[low]) / (pulses[high] - pulses[low])
}

/**
 * Pass 3: `count` pulses from `a` to `b` (seconds, both beats), on the attacks, each pulse near the mean.
 * Returns the inner pulse times.
 */
function subdivide(curve: Curve, a: number, b: number, count: number): number[] {
  if (count <= 1) return []
  const [fa, fb] = [curve.frame(a), curve.frame(b)]
  const mean = (fb - fa) / count
  const width = fb - fa + 1
  // score[n][f]: best with pulse n at frame fa + f.
  const score: Float64Array[] = []
  const back: Int32Array[] = []
  const cost = (length: number) => (length <= 0 ? Infinity : SUB_WEIGHT * Math.log(length / mean) ** 2)
  for (let n = 0; n <= count; n++) {
    score.push(new Float64Array(width).fill(-Infinity))
    back.push(new Int32Array(width).fill(-1))
  }
  score[0][0] = 0
  for (let n = 1; n <= count; n++) {
    const reach = [Math.round(mean * n * 0.4), Math.round(mean * n * 1.8)]
    for (let f = 1; f < width; f++) {
      if (n === count && f !== width - 1) continue
      if (f < reach[0] || f > reach[1]) continue
      let best = -Infinity
      let arg = -1
      const from = Math.max(0, f - Math.round(mean * 2.5))
      for (let g = from; g < f; g++) {
        const s = score[n - 1][g]
        if (s === -Infinity) continue
        const value = s - cost(f - g)
        if (value > best) {
          best = value
          arg = g
        }
      }
      if (arg >= 0) {
        score[n][f] = best + (n < count ? curve.values[fa + f] : 0)
        back[n][f] = arg
      }
    }
  }
  if (score[count][width - 1] === -Infinity) {
    return Array.from({ length: count - 1 }, (_, n) => a + ((b - a) * (n + 1)) / count)
  }
  const inner: number[] = []
  let f = back[count][width - 1]
  for (let n = count - 1; n >= 1; n--) {
    inner.push(curve.time(fa + f))
    f = back[n][f]
  }
  return inner.reverse()
}

export interface MeasureTrack {
  /** Beat times (seconds) from the anchor: beat i is at the anchor + i × `ticks` ticks. */
  beats: number[]
  /** Ticks per beat. */
  ticks: number
  /** Downbeat times found (seconds), the anchor's measure first when the anchor is a downbeat. */
  downbeats: number[]
  /** Slowest and fastest measures, in quarter notes per minute. */
  range: [number, number]
  /** Free measures: the number of beats of each measure from the anchor, the last one included. */
  measures?: number[]
}

export interface MeasureOptions {
  /** Time of the anchor (seconds): the first onset. */
  start: number
  /** Ticks from the anchor to the next barline (a full measure when the anchor is a downbeat). */
  toBarline: number
  /** Measure length in ticks (the meter of the anchor's measure; the take keeps it). */
  measure: number
  /** Beat in ticks (a quarter, or a dotted quarter in compound meters): the beats tracked in pass 3. */
  beat: number
  /**
   * The tempo (quarter notes per minute) whose level the pulse should be read at: given by the person, or
   * from the likely time of the take (`time.ts`). Default: the quarter closest to PREFERRED_QPM.
   */
  qpm?: number
  /**
   * Free measures: each measure has its own number of beats (2 to 6), found on the downbeats; the anchor
   * is a downbeat, and `toBarline` and `measure` are not used.
   */
  free?: boolean
}

/** Free measures: their lengths in beats, and the cost of each (a measure of 4 beats is the usual one). */
const FREE_LENGTHS: Record<number, number> = { 2: 1.2, 3: 0.4, 4: 0, 5: 1.5, 6: 1 }
/** Cost of a measure that does not hold a whole number of beats, per squared beat. */
const FREE_FIT = 10
/** Cost of a change of time signature between two measures. */
const FREE_CHANGE = 1

/**
 * Pass 2 for free measures: downbeats among the nodes, each measure a whole number of beats (2 to 6), a
 * change of length paying `FREE_CHANGE`. `index`: positions of the nodes in beats from the anchor.
 */
function freeDownbeats(
  nodes: { time: number; strength: number }[],
  index: number[],
  lastIndex: number,
): { downbeats: number[]; counts: number[] } {
  const lengths = Object.keys(FREE_LENGTHS).map(Number)
  const longest = Math.max(...lengths)
  const fit = (beats: number) => {
    const k = Math.round(beats)
    return k in FREE_LENGTHS ? { k, cost: FREE_FIT * (beats - k) ** 2 + FREE_LENGTHS[k] } : undefined
  }
  // best[j][k]: best path whose last measure, of k beats, ends on node j.
  const best = nodes.map(() => new Map<number, { value: number; from: number; fromK: number }>())
  for (let j = 0; j < nodes.length; j++) {
    const first = fit(index[j])
    if (first) best[j].set(first.k, { value: nodes[j].strength - first.cost, from: -1, fromK: 0 })
    for (let i = j - 1; i >= 0 && index[j] - index[i] <= longest + 0.5; i--) {
      const measure = fit(index[j] - index[i])
      if (!measure) continue
      for (const [k, entry] of best[i]) {
        const value = entry.value + nodes[j].strength - measure.cost - (k === measure.k ? 0 : FREE_CHANGE)
        const current = best[j].get(measure.k)
        if (!current || value > current.value) best[j].set(measure.k, { value, from: i, fromK: k })
      }
    }
  }
  // The last downbeat: the attacks after it fit in one measure.
  let end: { j: number; k: number; value: number } | undefined
  for (let j = 0; j < nodes.length; j++) {
    if (lastIndex - index[j] > longest - 0.5) continue
    for (const [k, entry] of best[j]) if (!end || entry.value > end.value) end = { j, k, value: entry.value }
  }
  const downbeats: number[] = []
  const counts: number[] = []
  for (let at = end; at;) {
    const entry = best[at.j].get(at.k)!
    downbeats.push(nodes[at.j].time)
    counts.push(at.k)
    at = entry.from < 0 ? undefined : { j: entry.from, k: entry.fromK, value: 0 }
  }
  return { downbeats: downbeats.reverse(), counts: counts.reverse() }
}

/**
 * Tracks the pulse, the measures and their subdivision of a take, from the anchor. Undefined when the
 * pulse found does not divide the measure.
 */
export function trackMeasures(onsets: Onset[], options: MeasureOptions): MeasureTrack | undefined {
  const lastTime = Math.max(...onsets.map((onset) => onset.time))
  const curve = new Curve(onsets, options.start, lastTime + 0.05)
  const pulse = trackPulse(curve, lastTime)
  if (pulse.length < 3) return undefined
  const lengths = pulse.slice(1).map((time, i) => time - pulse[i])
  const median = [...lengths].sort((a, b) => a - b)[lengths.length >> 1]
  // The pulse in ticks: the one whose quarter note is closest to the tempo wanted. A half note (in 4/4) or a
  // dotted quarter (in a compound meter) only when that tempo is asked for.
  const target = options.qpm ?? PREFERRED_QPM
  const dottedQuarter = 3 * EIGHTH
  const candidates =
    options.qpm === undefined ? [QUARTER, EIGHTH, SIXTEENTH] : [2 * QUARTER, dottedQuarter, QUARTER, EIGHTH, SIXTEENTH]
  const fits = options.free
    ? candidates.filter((ticks) => ticks <= options.beat && options.beat % ticks === 0)
    : candidates.filter(
        (ticks) =>
          options.measure % ticks === 0 &&
          (ticks !== dottedQuarter || options.beat === dottedQuarter) &&
          (ticks !== 2 * QUARTER || options.beat !== dottedQuarter),
      )
  if (fits.length === 0 || (!options.free && options.measure % options.beat !== 0)) return undefined
  const qpmAt = (ticks: number) => (60 * ticks) / (QUARTER * median)
  const pulseTicks = fits.reduce((best, ticks) =>
    Math.abs(Math.log(qpmAt(ticks) / target)) < Math.abs(Math.log(qpmAt(best) / target)) ? ticks : best,
  )
  const perMeasure = options.measure / pulseTicks
  const first = options.toBarline / pulseTicks
  const ticks = options.beat
  const beatsPerMeasure = options.measure / ticks
  const firstBeats = Math.max(1, Math.round(options.toBarline / ticks))

  // Pass 2: downbeats among the attacks and the pulses of pass 1 (a downbeat without attack).
  type Node = { time: number; strength: number }
  // Strengths above the median attack's: otherwise each downbeat would pay, and measures would shrink
  // to collect more of them (a scale in even eighths read 7 to a measure).
  const strengths = onsets.map((_, i) => downbeatStrength(onsets, i))
  const typical = [...strengths].sort((a, b) => a - b)[strengths.length >> 1]
  const nodes: Node[] = onsets.map((onset, i) => ({ time: onset.time, strength: strengths[i] - typical }))
  for (const time of pulse) {
    if (!onsets.some((onset) => Math.abs(onset.time - time) < 0.05)) nodes.push({ time, strength: -typical })
  }
  nodes.sort((x, y) => x.time - y.time)
  const index = nodes.map((node) => pulseIndex(pulse, node.time))
  if (options.free) {
    // The end of the last notes: the last measure holds them.
    const last = onsets.at(-1)!
    const lastEnd = Math.max(last.end, ...last.notes.map(({ note }) => note.start + note.duration))
    return freeTrack(curve, pulse, nodes, index, { start: options.start, lastTime, lastEnd, pulseTicks, ticks })
  }
  const best = new Float64Array(nodes.length).fill(-Infinity)
  const back = new Int32Array(nodes.length).fill(-1)
  // The first barline: `first` pulses after the anchor.
  for (let j = 0; j < nodes.length; j++) {
    const count = index[j]
    if (count <= 0) continue
    const ratio = count / first
    if (ratio < MEASURE_RANGE[0] || ratio > MEASURE_RANGE[1]) continue
    best[j] = nodes[j].strength - MEASURE_WEIGHT * Math.log(ratio) ** 2
  }
  for (let j = 0; j < nodes.length; j++) {
    for (let i = 0; i < j; i++) {
      if (best[i] === -Infinity) continue
      const ratio = (index[j] - index[i]) / perMeasure
      if (ratio < MEASURE_RANGE[0] || ratio > MEASURE_RANGE[1]) continue
      const value = best[i] + nodes[j].strength - MEASURE_WEIGHT * Math.log(ratio) ** 2
      if (value > best[j]) {
        best[j] = value
        back[j] = i
      }
    }
  }
  // The last downbeat: the attacks after it fit in one measure (a longer rest of the take costs as an
  // overlong measure; forcing the last downbeat near the last attack squeezed a measure).
  const lastIndex = pulseIndex(pulse, lastTime)
  const tail = (j: number) => {
    const rest = lastIndex - index[j]
    if (rest >= perMeasure * MEASURE_RANGE[1]) return Infinity
    return rest > perMeasure ? MEASURE_WEIGHT * Math.log(rest / perMeasure) ** 2 : 0
  }
  let end = -1
  for (let j = 0; j < nodes.length; j++) {
    if (best[j] === -Infinity || tail(j) === Infinity) continue
    if (end < 0 || best[j] - tail(j) > best[end] - tail(end)) end = j
  }
  const downbeats: number[] = []
  for (let j = end; j >= 0; j = back[j]) downbeats.push(nodes[j].time)
  downbeats.reverse()

  // Pass 3: the beats of each measure.
  const beats = [options.start]
  const bounds = [options.start, ...downbeats]
  const counts = bounds.slice(1).map((_, k) => (k === 0 ? firstBeats : beatsPerMeasure))
  bounds.slice(1).forEach((time, k) => beats.push(...subdivide(curve, bounds[k], time, counts[k]), time))
  // After the last downbeat: at the pace of the last measure.
  const last = bounds.at(-1)!
  const period = downbeats.length > 0 ? (last - bounds.at(-2)!) / counts.at(-1)! : median * (ticks / pulseTicks)
  for (let time = last + period; time <= lastTime + period; time += period) beats.push(time)

  const qpms = bounds.slice(1).map((time, k) => (60 * ((counts[k] * ticks) / QUARTER)) / (time - bounds[k]))
  if (qpms.length === 0) qpms.push(60 / (period * (QUARTER / ticks)))
  return {
    beats,
    ticks,
    downbeats,
    range: [Math.min(...qpms), Math.max(...qpms)],
  }
}

/** Passes 2 and 3 for free measures (`MeasureOptions.free`). */
function freeTrack(
  curve: Curve,
  pulse: number[],
  nodes: { time: number; strength: number }[],
  pulseIndexes: number[],
  options: { start: number; lastTime: number; lastEnd: number; pulseTicks: number; ticks: number },
): MeasureTrack | undefined {
  const { start, lastTime, lastEnd, pulseTicks, ticks } = options
  // Positions in beats from the anchor (the anchor is a downbeat: nodes on it are not barlines).
  const perBeat = ticks / pulseTicks
  const index = pulseIndexes.map((value) => value / perBeat)
  const lastIndex = pulseIndex(pulse, lastTime) / perBeat
  const keep = nodes.flatMap((_, j) => (index[j] > 0.5 ? [j] : []))
  const { downbeats, counts } = freeDownbeats(
    keep.map((j) => nodes[j]),
    keep.map((j) => index[j]),
    lastIndex,
  )
  const beats = [start]
  const bounds = [start, ...downbeats]
  bounds.slice(1).forEach((time, k) => beats.push(...subdivide(curve, bounds[k], time, counts[k]), time))
  const last = bounds.at(-1)!
  const lengths = pulse.slice(1).map((time, i) => time - pulse[i])
  const median = [...lengths].sort((a, b) => a - b)[lengths.length >> 1]
  const period = downbeats.length > 0 ? (last - bounds.at(-2)!) / counts.at(-1)! : median * perBeat
  for (let time = last + period; time <= lastTime + period; time += period) beats.push(time)
  // The last measure: up to the end of the last notes (a quarter of a beat more is let go), at least the beat
  // of the last attack and two beats.
  const longest = Math.max(...Object.keys(FREE_LENGTHS).map(Number))
  const attack = Math.floor((lastTime - last) / period) + 1
  const lastCount = Math.min(longest, Math.max(2, attack, Math.ceil((lastEnd - last) / period - 0.25)))
  const qpms = bounds.slice(1).map((time, k) => (60 * ((counts[k] * ticks) / QUARTER)) / (time - bounds[k]))
  if (qpms.length === 0) qpms.push(60 / (period * (QUARTER / ticks)))
  return {
    beats,
    ticks,
    downbeats,
    range: [Math.min(...qpms), Math.max(...qpms)],
    measures: [...counts, lastCount],
  }
}

/** After a count-in, a measure read with one beat too many or too few costs this × ln²(ratio). */
const COUNTED_WEIGHT = 100
/** A pulse takes the strength of the attacks within this part of a beat. */
const PULSE_REACH = 0.15

export interface CountedOptions {
  /** Time of the first beat (seconds), on the downbeat of the count-in or later in its measure. */
  start: number
  /** Beats from `start` to the next barline. */
  toBarline: number
  /** Beats per measure. */
  perMeasure: number
  beat: KnownBeat
}

/**
 * The beats of a take played after a count-in, from `start`: the pulse stays near the count-in's, and the
 * measures hold whole pulses. In a free passage the pulse may count a beat too many or too few, which
 * would leave every barline after it beside the basses: a measure may then hold one pulse more or less,
 * at a high cost, and its beats are found again between its barlines.
 */
export function countedBeats(onsets: Onset[], options: CountedOptions): number[] {
  const { start, toBarline, perMeasure, beat } = options
  const lastTime = Math.max(...onsets.map((onset) => onset.time))
  const curve = new Curve(onsets, start, lastTime + 0.05)
  const pulse = trackPulse(curve, lastTime, beat)
  const attacks = onsets.map((_, i) => downbeatStrength(onsets, i))
  const typical = [...attacks].sort((a, b) => a - b)[attacks.length >> 1]
  const strengths = pulse.map((time) => {
    const near = attacks.filter((_, i) => Math.abs(onsets[i].time - time) <= PULSE_REACH * beat.period)
    return Math.max(0, ...near) - typical
  })
  // best[j]: best barlines up to pulse j, the last one there.
  const best: number[] = pulse.map(() => -Infinity)
  const back: number[] = pulse.map(() => -1)
  for (let j = 1; j < pulse.length; j++) {
    const from = (i: number, value: number, expected: number) => {
      const total = value + strengths[j] - COUNTED_WEIGHT * Math.log((j - i) / expected) ** 2
      if (total > best[j]) [best[j], back[j]] = [total, i]
    }
    if (Math.abs(j - toBarline) <= 1) from(0, 0, toBarline)
    for (const count of [perMeasure, perMeasure - 1, perMeasure + 1]) {
      const i = j - count
      if (count > 0 && i > 0 && best[i] > -Infinity) from(i, best[i], perMeasure)
    }
  }
  // The last barline: less than a measure before the end.
  let end = -1
  for (let j = Math.max(1, pulse.length - perMeasure); j < pulse.length; j++)
    if (best[j] > -Infinity && (end < 0 || best[j] > best[end])) end = j
  if (end < 0) return pulse
  const barlines: number[] = []
  for (let j = end; j > 0; j = back[j]) barlines.unshift(j)
  const beats = [pulse[0]]
  let previous = 0
  barlines.forEach((barline, k) => {
    const count = k === 0 ? toBarline : perMeasure
    if (barline - previous === count) beats.push(...pulse.slice(previous + 1, barline + 1))
    else beats.push(...subdivide(curve, pulse[previous], pulse[barline], count), pulse[barline])
    previous = barline
  })
  return [...beats, ...pulse.slice(previous + 1)]
}
