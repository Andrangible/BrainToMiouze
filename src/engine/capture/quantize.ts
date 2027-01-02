/**
 * Quantization of a capture: from onsets in seconds to positions in ticks on a grid. The tempo comes
 * from a count-in click, from the caller, or is estimated: the tempo whose grid fits the onsets best,
 * with a preference for simple positions and for tempos near quarter = 90.
 */
import { RHYTHMS } from '../ops/insertPattern'
import { EngineError } from '../ops/errors'
import { countedBeats, pulseIndex, trackMeasures } from './beats'
import type { Onset } from './chords'
import { tidyCompound } from './compound'
import { estimateTimeOf, type TimeEstimate } from './time'
import {
  EIGHTH,
  EIGHTH_TRIPLET,
  level,
  QUARTER,
  SIXTEENTH,
  SIXTEENTH_TRIPLET,
  THIRTY_SECOND,
  TICKS,
  type Timeline,
} from './meter'

export const GRIDS = [...RHYTHMS, 'eighth_duplet', 'auto'] as const
export type Grid = (typeof GRIDS)[number]

type GridSpec =
  | { kind: 'binary'; step: number }
  | { kind: 'ternary'; window: number; unit: number }
  /** Per beat window: sixteenths, or eighth-note triplets when they fit better. */
  | { kind: 'auto'; duplets?: boolean }

const SPECS: Record<Grid, GridSpec> = {
  whole: { kind: 'binary', step: TICKS },
  half: { kind: 'binary', step: TICKS / 2 },
  quarter: { kind: 'binary', step: QUARTER },
  eighth: { kind: 'binary', step: EIGHTH },
  sixteenth: { kind: 'binary', step: SIXTEENTH },
  thirty_second: { kind: 'binary', step: THIRTY_SECOND },
  quarter_triplet: { kind: 'ternary', window: TICKS / 2, unit: 2 * EIGHTH_TRIPLET },
  eighth_triplet: { kind: 'ternary', window: QUARTER, unit: EIGHTH_TRIPLET },
  sixteenth_triplet: { kind: 'ternary', window: EIGHTH, unit: SIXTEENTH_TRIPLET },
  /** Compound time: eighths, and duplets of the right hand; sixteenths only where a beat has more notes. */
  eighth_duplet: { kind: 'auto', duplets: true },
  auto: { kind: 'auto' },
}

export const DEFAULT_QPM = 90
const MIN_QPM = 50
const MAX_QPM = 180
/** Typical timing error of a human performance, in seconds. */
const JITTER = 0.035
/**
 * After a count-in without a metronome, the player drifts from the clicks: André tapped about 8 %
 * slower than the count-in. The tempo is searched within this ratio of the click, pulled towards it.
 */
const CLICK_DRIFT = 1.12
const DRIFT_WEIGHT = 40
/**
 * After a count-in, the player may come in late, and stay late: on the FP-7, André's first chord came
 * 0.17 beat after the downbeat, and everything was written a sixteenth late. The downbeat is searched up
 * to this many beats later than the click, at a cost.
 */
const LATE_ENTRY = 0.3
const LATE_STEP = 0.025
const LATE_WEIGHT = 4
/** Below this many onsets, the drift costs more: three notes fit many tempos, and move far from the count-in. */
const DRIFT_NOTES = 12
/**
 * The tempo is searched on this many first onsets, then refined on the whole capture: the search costs
 * the number of tempos tried times the onsets, and gets finer as the span grows.
 */
const SEARCH_ONSETS = 32
/**
 * Takes with at least this many onsets follow the tempo. A 25 s phrase of André's (29 onsets once its
 * ornaments were folded) slowed down by 10 % in a run: one tempo dropped a note.
 */
const FOLLOW_ONSETS = 20
/** An onset is moved to a free grid point only if this does not displace it by more (seconds). */
const MAX_SHIFT = 0.105

/** A window where notes may be written as a 3:2 tuplet of `unit`-tick notes. */
export interface TupletWindow {
  start: number
  length: number
  unit: number
}

export interface GridWindow extends TupletWindow {
  /** Whether a ternary subdivision is possible in this window. */
  ternary: boolean
  /** Measure index. */
  index: number
}

/** Grid logic over a timeline: windows, candidate points, compatibility with the meter. */
export class GridPlan {
  readonly spec: GridSpec

  constructor(
    readonly grid: Grid,
    readonly timeline: Timeline,
  ) {
    const spec = SPECS[grid]
    if (!spec) throw new EngineError(`Unknown grid "${grid}". Grids: ${GRIDS.join(', ')}`)
    this.spec = spec
  }

  /** The window of a tick: tuplet windows for triplet grids, beat windows otherwise. */
  window(tick: number): GridWindow {
    const { index, local } = this.timeline.locate(tick)
    const meter = this.timeline.meter(index)
    const start = this.timeline.start(index)
    const spec = this.spec
    if (spec.kind === 'ternary') {
      if ((meter.compound && spec.window >= QUARTER) || meter.length % spec.window !== 0) {
        throw new EngineError(
          `The grid ${this.grid} does not fit ${meter.time.beats}/${meter.time.beatType} (measure ${index + 1}): choose another grid`,
        )
      }
      const windowStart = start + Math.floor(local / spec.window) * spec.window
      return { start: windowStart, length: spec.window, unit: spec.unit, ternary: true, index }
    }
    if (spec.kind === 'auto' && spec.duplets && !meter.compound) {
      throw new EngineError(
        `The grid ${this.grid} is for compound time (6/8, 9/8, 12/8), not ${meter.time.beats}/${meter.time.beatType} (measure ${index + 1}): choose another grid`,
      )
    }
    const length = meter.window
    const windowStart = start + Math.floor(local / length) * length
    const ternary = spec.kind === 'auto' && !meter.compound && length === QUARTER
    return { start: windowStart, length, unit: length / 3, ternary, index }
  }

  /** Smallest distance between two grid points, in ticks. */
  get minStep(): number {
    const spec = this.spec
    return spec.kind === 'binary' ? spec.step : spec.kind === 'ternary' ? spec.unit : SIXTEENTH
  }

  /** Grid points of a window in a mode (start included, end included). */
  points(window: GridWindow, mode: 'binary' | 'ternary'): number[] {
    const spec = this.spec
    if (spec.kind === 'binary') {
      // Fixed binary grids are aligned on the measure, and the barline is always a point.
      const index = window.index
      const start = this.timeline.start(index)
      const length = this.timeline.meter(index).length
      const points: number[] = []
      for (let local = 0; local < length; local += spec.step) points.push(start + local)
      points.push(start + length)
      return points.filter(
        (point) => point >= window.start - spec.step && point <= window.start + window.length + spec.step,
      )
    }
    const step = mode === 'ternary' ? window.unit : SIXTEENTH
    const points: number[] = []
    for (let local = 0; local <= window.length; local += step) points.push(window.start + local)
    return points
  }

  /** Points where a note end may fall in a window: the grid, at most a half beat apart in auto mode. */
  endPoints(window: GridWindow, ternary: boolean): number[] {
    if (this.spec.kind !== 'auto' || ternary) return this.points(window, ternary ? 'ternary' : 'binary')
    const step = window.length >= QUARTER ? EIGHTH : SIXTEENTH
    const points: number[] = []
    for (let local = 0; local <= window.length; local += step) points.push(window.start + local)
    return points
  }

  /** Metric weight of a tick. */
  level(tick: number): number {
    const { index, local } = this.timeline.locate(tick)
    return level(local, this.timeline.meter(index))
  }
}

const nearest = (points: number[], x: number) =>
  points.reduce((best, point) => (Math.abs(point - x) < Math.abs(best - x) ? point : best))

/** Cost of placing an onset at `tick` when it was played at raw position `x` (ticks). */
function placementCost(plan: GridPlan, tick: number, x: number, secondsPerTick: number): number {
  const error = ((tick - x) * secondsPerTick) / JITTER
  return Math.min(error * error, 9) + plan.level(tick)
}

interface Snap {
  ticks: number[]
  /** Start ticks of the auto windows written as triplets. */
  ternary: Set<number>
  cost: number
}

interface SnapContext {
  plan: GridPlan
  /** Tick where the first onset (or the click downbeat) is written. */
  anchor: number
  /** The first onset is fixed on the anchor (no count-in). */
  firstOnAnchor: boolean
}

/** Places every onset on the grid, choosing binary or ternary windows in auto mode. */
function snapAll(times: number[], phase: number, secondsPerTick: number, context: SnapContext): Snap {
  const { plan, anchor } = context
  const xs = times.map((time) => anchor + (time - phase) / secondsPerTick)
  const ticks: number[] = new Array(xs.length)
  const ternary = new Set<number>()
  let cost = 0
  const fixed = (i: number) => context.firstOnAnchor && i === 0

  if (plan.spec.kind !== 'auto') {
    xs.forEach((x, i) => {
      if (fixed(i)) {
        ticks[i] = anchor
        return
      }
      const window = plan.window(Math.max(0, Math.floor(x)))
      const points = [...plan.points(window, window.ternary ? 'ternary' : 'binary')]
      if (window.ternary) points.push(...plan.points(plan.window(window.start + window.length), 'ternary'))
      ticks[i] = nearest(points, x)
      cost += placementCost(plan, ticks[i], x, secondsPerTick)
      if (window.ternary) ternary.add(plan.window(Math.min(ticks[i], window.start + window.length - 1)).start)
    })
    return { ticks, ternary, cost }
  }

  // Auto: onsets are grouped by window (an onset slightly before a window belongs to it), then each
  // window is written in sixteenths or in triplets, whichever costs less.
  const groups = new Map<number, { window: GridWindow; members: number[] }>()
  xs.forEach((x, i) => {
    const probe = plan.window(Math.max(0, Math.floor(x)))
    const window = plan.window(Math.max(0, Math.floor(x + probe.length / 8)))
    const group = groups.get(window.start) ?? { window, members: [] }
    group.members.push(i)
    groups.set(window.start, group)
  })
  for (const { window, members } of groups.values()) {
    const place = (mode: 'binary' | 'ternary') => {
      const points = plan.points(window, mode)
      let total = 0
      let internal = false
      const placed = members.map((i) => {
        if (fixed(i)) return anchor
        const tick = nearest(points, xs[i])
        total += placementCost(plan, tick, xs[i], secondsPerTick)
        if (tick > window.start && tick < window.start + window.length && (tick - window.start) % SIXTEENTH !== 0)
          internal = true
        return tick
      })
      return { placed, cost: total + (mode === 'ternary' && internal ? 1 : 0), internal }
    }
    const binary = place('binary')
    // The anchor forces sixteenths when it is not a triplet position of its window.
    const anchorInside = context.firstOnAnchor && anchor > window.start && anchor < window.start + window.length
    const ternaryAllowed = window.ternary && !(anchorInside && (anchor - window.start) % window.unit !== 0)
    const triplet = ternaryAllowed ? place('ternary') : undefined
    const chosen = triplet && triplet.internal && triplet.cost < binary.cost ? triplet : binary
    if (chosen === triplet) ternary.add(window.start)
    members.forEach((i, k) => (ticks[i] = chosen.placed[k]))
    cost += chosen.cost
  }
  return { ticks, ternary, cost }
}

export interface Timing {
  /** Seconds per tick. */
  secondsPerTick: number
  /** Time of the anchor tick, in seconds. */
  phase: number
}

export interface QuantizedOnsets {
  ticks: number[]
  ternary: Set<number>
  /** Quarter notes per minute. */
  qpm: number
  tempo: 'click' | 'given' | 'estimated'
  timing: Timing
}

export interface QuantizeOptions {
  plan: GridPlan
  anchor: number
  /** Tempo already decided (tempo following): the onsets are placed with it, labelled as `tempo`. */
  fixed?: { timing: Timing; tempo: QuantizedOnsets['tempo'] }
  /** Tempo given by the caller, in quarter notes per minute. */
  qpm?: number
  click?: { qpm: number; downbeat: number }
  /** Likely time of the take (the one the model sees): the level of its pulse when the score is in it. */
  time?: TimeEstimate
  /** Free measures (`MeasureOptions.free`): the beats found give each measure its length. */
  free?: boolean
  /** A cadenza: one tempo for the whole take, without following the player. */
  steady?: boolean
}

const mean = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length

/** Moves the phase by the mean timing error, within a fraction of a grid step. */
function adjustPhase(times: number[], snap: Snap, timing: Timing, context: SnapContext): number {
  const errors = times.map(
    (time, i) => time - (timing.phase + (snap.ticks[i] - context.anchor) * timing.secondsPerTick),
  )
  const limit = 0.4 * context.plan.minStep * timing.secondsPerTick
  return timing.phase + Math.max(-limit, Math.min(limit, mean(errors)))
}

function fitted(times: number[], timing: Timing, context: SnapContext): Snap {
  const first = snapAll(times, timing.phase, timing.secondsPerTick, context)
  const phase = adjustPhase(times, first, timing, context)
  return snapAll(times, phase, timing.secondsPerTick, context)
}

/** Places onset times (seconds, sorted) on the grid, with a tempo from the click, the caller or an estimate. */
export function quantizeOnsets(times: number[], options: QuantizeOptions): QuantizedOnsets {
  const { plan, anchor } = options
  if (times.length === 0) throw new EngineError('The capture has no notes')
  const context: SnapContext = { plan, anchor, firstOnAnchor: !options.click }
  const spt = (qpm: number) => 60 / (qpm * QUARTER)
  const result = (snap: Snap, timing: Timing, tempo: QuantizedOnsets['tempo']): QuantizedOnsets => ({
    ticks: snap.ticks,
    ternary: snap.ternary,
    qpm: 60 / (timing.secondsPerTick * QUARTER),
    tempo,
    timing,
  })

  if (options.fixed) {
    const { timing, tempo } = options.fixed
    const fixedContext: SnapContext = { ...context, firstOnAnchor: tempo !== 'click' }
    return result(snapAll(times, timing.phase, timing.secondsPerTick, fixedContext), timing, tempo)
  }
  if (options.click) {
    // The downbeat is fixed (latency measured on the clicks); the tempo may drift a little from the
    // count-in when the onsets fit a nearby tempo much better.
    const click = options.click
    let best: { cost: number; qpm: number; snap: Snap; timing: Timing } | undefined
    const few = Math.max(1, DRIFT_NOTES / times.length)
    for (let late = 0; late <= LATE_ENTRY + 1e-9; late += LATE_STEP) {
      for (let qpm = click.qpm / CLICK_DRIFT; qpm <= click.qpm * CLICK_DRIFT; qpm *= 1.0025) {
        const timing = { secondsPerTick: spt(qpm), phase: click.downbeat + (late * 60) / qpm }
        const first = snapAll(times, timing.phase, timing.secondsPerTick, context)
        const phase = adjustPhase(times, first, timing, context)
        const snap = snapAll(times, phase, timing.secondsPerTick, context)
        const drift = Math.log2(qpm / click.qpm)
        const penalty = few * (DRIFT_WEIGHT * drift * drift + LATE_WEIGHT * late * late)
        const cost = (snap.cost + snap.ternary.size) / times.length + penalty
        const closer = best && Math.abs(drift) < Math.abs(Math.log2(best.qpm / click.qpm))
        if (!best || cost < best.cost - 1e-9 || (Math.abs(cost - best.cost) <= 1e-9 && closer)) {
          best = { cost, qpm, snap, timing: { ...timing, phase } }
        }
      }
    }
    return result(best!.snap, best!.timing, 'click')
  }
  if (options.qpm !== undefined) {
    if (!(options.qpm >= 20 && options.qpm <= 300))
      throw new EngineError(`Tempo ${options.qpm} is not between 20 and 300`)
    const timing = { secondsPerTick: spt(options.qpm), phase: times[0] }
    const snap = fitted(times, timing, context)
    return result(snap, { ...timing, phase: adjustPhase(times, snap, timing, context) }, 'given')
  }
  if (times.length === 1) {
    const timing = { secondsPerTick: spt(DEFAULT_QPM), phase: times[0] }
    return result(snapAll(times, timing.phase, timing.secondsPerTick, context), timing, 'estimated')
  }

  // Search the tempo on a logarithmic scale: grid fit + metric simplicity + prior near 90. On the first
  // onsets only: the search step shrinks as the span grows, and a long MIDI take would cost minutes.
  const head = times.slice(0, SEARCH_ONSETS)
  const span = head[head.length - 1] - head[0]
  const ratio = 1 + Math.min(0.005, 0.01 / Math.max(span, 0.01))
  let best: { cost: number; qpm: number; snap: Snap; timing: Timing } | undefined
  for (let qpm = MIN_QPM; qpm <= MAX_QPM; qpm *= ratio) {
    const timing = { secondsPerTick: spt(qpm), phase: head[0] }
    const snap = fitted(head, timing, context)
    const prior = Math.log2(qpm / DEFAULT_QPM)
    const ternaryPenalty = snap.ternary.size
    const cost = (snap.cost + ternaryPenalty) / (head.length - 1) + 2 * prior * prior
    const closer = best && Math.abs(Math.log2(qpm / DEFAULT_QPM)) < Math.abs(Math.log2(best.qpm / DEFAULT_QPM))
    if (!best || cost < best.cost - 1e-9 || (Math.abs(cost - best.cost) <= 1e-9 && closer)) {
      best = { cost, qpm, snap, timing: { ...timing, phase: adjustPhase(head, snap, timing, context) } }
    }
  }
  let { snap, timing } = best!

  // Refine tempo and phase by least squares on the chosen positions, then place again.
  if (times.length > head.length) snap = snapAll(times, timing.phase, timing.secondsPerTick, context)
  for (let round = 0; round < 3; round++) {
    const ps = snap.ticks.map((tick) => tick - anchor)
    const pm = mean(ps)
    const tm = mean(times)
    const variance = ps.reduce((total, p) => total + (p - pm) ** 2, 0)
    if (variance === 0) break
    const slope = ps.reduce((total, p, i) => total + (p - pm) * (times[i] - tm), 0) / variance
    if (!(slope > 0)) break
    const refined = { secondsPerTick: slope, phase: tm - slope * pm }
    const next = snapAll(times, refined.phase, refined.secondsPerTick, context)
    timing = refined
    if (next.ticks.every((tick, i) => tick === snap.ticks[i])) {
      snap = next
      break
    }
    snap = next
  }
  return result(snap, timing, 'estimated')
}

/** Onsets of the recent past that give the local tempo, and onsets placed at a time with it. */
const FOLLOW_MIN_POINTS = 3
/** Onsets whose tempo is searched before following: a few measures, shorter than a phrase of rubato. */
const FOLLOW_START = 12
/** Onsets read ahead with the local tempo before it is measured again (then up to the end of their beat). */
const FOLLOW_STEP = 1
/** The local tempo is measured on the onsets of the last four quarter notes. */
const FOLLOW_SPAN = 4 * QUARTER
/** The local tempo stays within this ratio of the tempo found at the start. */
const FOLLOW_LIMIT = 1.6

/** A tempo that follows the player: a map from played time to the time at one tempo, and its range. */
export interface FollowedTempo {
  /** Played time → time at the tempo of the start (`timing`): the onsets then fit one tempo. */
  warp: (time: number) => number
  timing: Timing
  tempo: QuantizedOnsets['tempo']
  /** Slowest and fastest local tempos, quarter notes per minute. */
  range: [number, number]
  /** Free measures: beats of each measure from the anchor's. */
  measures?: number[]
}

/**
 * Tempo following for long takes (rubato, a player slowing down over minutes): the tempo of the start
 * is searched as for a short take, then the onsets are placed a few at a time with the local tempo of
 * the last ones placed. The positions found map played times onto one tempo (`warp`), so that the
 * placement of every onset and note end can then use a single timing. Undefined for short takes,
 * placed with one tempo as before.
 */
export function followTempo(times: number[], options: QuantizeOptions): FollowedTempo | undefined {
  if (times.length < FOLLOW_ONSETS || options.fixed) return undefined
  const { plan, anchor } = options
  const start = quantizeOnsets(times.slice(0, FOLLOW_START), options)
  const base = start.timing
  const points = start.ticks.map((tick, i) => ({ tick, time: times[i] }))
  const context: SnapContext = { plan, anchor, firstOnAnchor: false }
  const qpmOf = (secondsPerTick: number) => 60 / (secondsPerTick * QUARTER)
  let [slowest, fastest] = [start.qpm, start.qpm]
  type Point = { tick: number; time: number }
  /** Local timing: least squares of time on tick (old points far away would pull it back, even light). */
  const fit = (list: Point[]): Timing => {
    const weights = list.map(() => 1)
    const total = weights.reduce((sum, weight) => sum + weight, 0)
    const tm = list.reduce((sum, point, k) => sum + weights[k] * point.time, 0) / total
    const km = list.reduce((sum, point, k) => sum + weights[k] * point.tick, 0) / total
    const variance = list.reduce((sum, point, k) => sum + weights[k] * (point.tick - km) ** 2, 0)
    let secondsPerTick =
      variance > 0
        ? list.reduce((sum, point, k) => sum + weights[k] * (point.tick - km) * (point.time - tm), 0) / variance
        : base.secondsPerTick
    if (!(secondsPerTick > 0)) secondsPerTick = base.secondsPerTick
    secondsPerTick = Math.min(
      base.secondsPerTick * FOLLOW_LIMIT,
      Math.max(base.secondsPerTick / FOLLOW_LIMIT, secondsPerTick),
    )
    return { secondsPerTick, phase: tm - (km - anchor) * secondsPerTick }
  }
  for (let i = FOLLOW_START; i < times.length;) {
    // Read the next onsets with the local tempo, from the last onset placed.
    const lastTick = points.at(-1)!.tick
    const recent = points.filter(
      (point, k) => point.tick >= lastTick - FOLLOW_SPAN || k >= points.length - FOLLOW_MIN_POINTS,
    )
    const local = fit(recent)
    const last = points.at(-1)!
    let timing: Timing = { ...local, phase: last.time - (last.tick - anchor) * local.secondsPerTick }
    // A step ends between beat windows, so that a window is written in one mode (sixteenths or triplets).
    const windowOf = (time: number) => {
      const x = rawTick(time, timing, anchor)
      const probe = plan.window(Math.max(0, Math.floor(x)))
      return plan.window(Math.max(0, Math.floor(x + probe.length / 8))).start
    }
    let end = Math.min(times.length, i + FOLLOW_STEP)
    while (end < times.length && windowOf(times[end]) === windowOf(times[end - 1])) end += 1
    const part = times.slice(i, end)
    // Place them, then fit the tempo again with them and place them again: the read-ahead tempo lags
    // behind a player who slows down or speeds up, and a tick of error turns eighths into triplets.
    let snap = snapAll(part, timing.phase, timing.secondsPerTick, context)
    for (let round = 0; round < 3; round++) {
      timing = fit([...recent, ...snap.ticks.map((tick, k) => ({ tick, time: part[k] }))])
      const next = snapAll(part, timing.phase, timing.secondsPerTick, context)
      const same = next.ticks.every((tick, k) => tick === snap.ticks[k])
      snap = next
      if (same) break
    }
    snap.ticks.forEach((tick, k) => {
      if (tick > points.at(-1)!.tick) points.push({ tick, time: part[k] })
    })
    const qpm = qpmOf(timing.secondsPerTick)
    slowest = Math.min(slowest, qpm)
    fastest = Math.max(fastest, qpm)
    i = end
  }

  // Played time → tick, piecewise linear between the onsets placed; beyond them, at the nearest local tempo.
  const edge = (a: { tick: number; time: number }, b: { tick: number; time: number }) =>
    (b.time - a.time) / (b.tick - a.tick)
  const tickAt = (time: number): number => {
    if (points.length === 1) return points[0].tick + (time - points[0].time) / base.secondsPerTick
    let [low, high] = [0, points.length - 1]
    if (time <= points[0].time) return points[0].tick + (time - points[0].time) / edge(points[0], points[1])
    if (time >= points[high].time) {
      return points[high].tick + (time - points[high].time) / edge(points[high - 1], points[high])
    }
    while (high - low > 1) {
      const middle = (low + high) >> 1
      if (points[middle].time <= time) low = middle
      else high = middle
    }
    const [a, b] = [points[low], points[high]]
    return a.tick + ((time - a.time) / (b.time - a.time)) * (b.tick - a.tick)
  }
  return {
    warp: (time) => base.phase + (tickAt(time) - anchor) * base.secondsPerTick,
    timing: base,
    tempo: start.tempo,
    range: [slowest, fastest],
  }
}

/**
 * Measures and beats tracked over the whole take (`trackMeasures`), for long takes: the beats found map
 * played time onto one tempo, as `followTempo` does, but a measure slowed down by a third at the end
 * of a phrase keeps its beats. Undefined for short takes, or when the beats found do not fit the meter.
 * Only without a count-in: after one, the beat is known (`followClick`).
 */
export function followBeats(onsets: Onset[], options: QuantizeOptions): FollowedTempo | undefined {
  if (onsets.length < FOLLOW_ONSETS || options.fixed || options.click) return undefined
  const { plan, anchor, qpm } = options
  const { index, local } = plan.timeline.locate(anchor)
  const meter = plan.timeline.meter(index)
  // The first onset is on the anchor.
  const start = onsets[0].time
  // The level of the pulse: from a given tempo, else from the likely time when the score is in it (the take
  // of Chopin's prelude in 3/4 at quarter = 47: measures of 6 eighths, not 3).
  const time = options.time ?? estimateTimeOf(onsets)
  const reading = time?.readings.find((r) => r.beats === meter.time.beats && r.beatType === meter.time.beatType)
  const track = trackMeasures(onsets, {
    start,
    toBarline: meter.length - local,
    measure: meter.length,
    beat: options.free ? QUARTER : meter.window,
    qpm: qpm ?? reading?.qpm,
    free: options.free,
  })
  if (!track) return undefined
  const { beats, ticks } = track
  const lengths = beats.slice(1).map((time, i) => time - beats[i])
  const median = [...lengths].sort((a, b) => a - b)[lengths.length >> 1]
  const timing: Timing = { secondsPerTick: median / ticks, phase: start }
  return {
    warp: (time) => start + pulseIndex(beats, time) * ticks * timing.secondsPerTick,
    timing,
    tempo: qpm !== undefined ? 'given' : 'estimated',
    range: track.range,
    ...(track.measures ? { measures: track.measures } : {}),
  }
}

/**
 * Long takes after a count-in: the beats tracked over the whole take, near the count-in's (`countedBeats`).
 * Read step by step (`followTempo`), a take that had lost the beat never found it again: played at 90, one
 * drifted to 120 (20 Dec. 2026), and others were a sixteenth early after a held note. Undefined for short
 * takes, or when the measure does not hold whole beats.
 */
export function followClick(onsets: Onset[], options: QuantizeOptions): FollowedTempo | undefined {
  const { plan, anchor, click } = options
  if (onsets.length < FOLLOW_ONSETS || options.fixed || !click) return undefined
  const { index, local } = plan.timeline.locate(anchor)
  const meter = plan.timeline.meter(index)
  const beat = meter.window
  if (meter.length % beat !== 0) return undefined
  // The phase of the start: the player may come in late.
  const times = onsets.slice(0, FOLLOW_START).map((onset) => onset.time)
  const { phase } = quantizeOnsets(times, options).timing
  const period = (60 / click.qpm) * (beat / QUARTER)
  // The first beat: the anchor, or the next beat when it is between two.
  const toBeat = (beat - (local % beat)) % beat
  const start = phase + (toBeat / beat) * period
  const perMeasure = meter.length / beat
  const beats = countedBeats(onsets, {
    start,
    toBarline: (meter.length - local - toBeat) / beat || perMeasure,
    perMeasure,
    beat: { period, eighths: beat / EIGHTH },
  })
  if (beats.length < 2) return undefined
  const lengths = beats.slice(1).map((time, i) => time - beats[i])
  const median = [...lengths].sort((a, b) => a - b)[lengths.length >> 1]
  const secondsPerTick = median / beat
  const qpmOf = (length: number) => (60 * (beat / QUARTER)) / length
  return {
    warp: (time) => phase + (toBeat + pulseIndex(beats, time) * beat) * secondsPerTick,
    timing: { secondsPerTick, phase },
    tempo: 'click',
    range: [qpmOf(Math.max(...lengths)), qpmOf(Math.min(...lengths))],
  }
}

/** Raw position of a time in ticks, with a timing. */
export const rawTick = (time: number, timing: Timing, anchor: number) =>
  anchor + (time - timing.phase) / timing.secondsPerTick

export interface TimedOnset {
  onset: Onset
  start: number
  end: number
}

export interface PlacedOnsets {
  notes: TimedOnset[]
  ternary: Set<number>
  qpm: number
  tempo: QuantizedOnsets['tempo']
  /** Long takes: slowest and fastest local tempos followed (quarter notes per minute). */
  range?: [number, number]
  /** Free measures: beats of each measure from the anchor's. */
  measures?: number[]
  warnings: string[]
  /** The left hand's pitches in each onset, when compound beats were tidied (`tidyCompound`). */
  left?: Map<Onset['notes'], number[]>
  /** Position of a played time (seconds), in ticks, not rounded: to place the end of a hand's notes. */
  tickAt(time: number): number
}

/**
 * Quantizes onsets with their lengths. `taps`: the sounds have no meaningful length (a tapped rhythm),
 * each note lasts until the next one. Otherwise short notes followed by a long silence keep a rest.
 */
export function placeOnsets(
  played: Onset[],
  options: QuantizeOptions & {
    taps: boolean
    label: (onset: Onset) => string
    /** Piano: the left hand's pitches in each placed onset, to tidy compound beats (`tidyCompound`). */
    left?: (
      placed: { onset: Onset; start: number }[],
      tickAt: (time: number) => number,
    ) => (onset: Onset) => readonly number[]
  },
): PlacedOnsets {
  const { plan, anchor } = options
  // Long takes: the tempo follows the player, and every time below is read at the tempo of the start.
  const followed = options.steady
    ? undefined
    : options.free
      ? followBeats(played, options)
      : (followBeats(played, options) ??
        followClick(played, options) ??
        followTempo(
          played.map((onset) => onset.time),
          options,
        ))
  if (options.free && !followed?.measures) {
    throw new EngineError(
      `No steady pulse found for free measures (${played.length} onsets): write this part as a cadenza (time "cadenza")`,
    )
  }
  const warp = followed?.warp
  const onsets = warp ? played.map((onset) => ({ ...onset, time: warp(onset.time), end: warp(onset.end) })) : played
  // Warnings name the onsets as played.
  const label = (onset: Onset) => options.label(played[onsets.indexOf(onset)] ?? onset)
  const quantized = quantizeOnsets(
    onsets.map((onset) => onset.time),
    followed ? { ...options, fixed: { timing: followed.timing, tempo: followed.tempo } } : options,
  )
  const { timing } = quantized
  const warnings: string[] = []
  const secondsAt = (tick: number) => timing.phase + (tick - anchor) * timing.secondsPerTick

  // Then collisions: two onsets on the same point. Move the later one to the next free point, or drop the
  // weaker one.
  let entries = onsets.map((onset, i) => ({ onset, start: quantized.ticks[i] }))
  const tickAt = (time: number) => rawTick(warp ? warp(time) : time, timing, anchor)
  let left: PlacedOnsets['left']
  if (options.left && plan.spec.kind === 'auto') {
    const tidied = tidyCompound(entries, {
      timeline: plan.timeline,
      anchor,
      left: options.left(entries, tickAt),
      tickAt,
      clock: (time) => (warp ? warp(time) : time),
      force: plan.spec.duplets,
    })
    if (tidied) {
      entries = tidied.entries
      left = tidied.left
    }
  }
  const kept: typeof entries = []
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]
    const previous = kept.at(-1)
    if (!previous || entry.start > previous.start) {
      kept.push(entry)
      continue
    }
    const window = plan.window(previous.start)
    const ternaryWindow = quantized.ternary.has(window.start)
    const points = [
      ...plan.points(window, ternaryWindow ? 'ternary' : 'binary'),
      ...plan.points(plan.window(window.start + window.length), 'binary'),
      // In sixteenths, a 32nd note: two attacks too close for one sixteenth (a run, a turn).
      ...(plan.spec.kind === 'auto' && !ternaryWindow ? [previous.start + THIRTY_SECOND] : []),
    ].filter((point) => point > previous.start)
    const following = entries[i + 1]?.start
    // The free point closest to the attack, not past the next onset.
    const free = points
      .filter((point) => following === undefined || point < following)
      .reduce<number | undefined>(
        (best, point) =>
          best === undefined ||
          Math.abs(secondsAt(point) - entry.onset.time) < Math.abs(secondsAt(best) - entry.onset.time)
            ? point
            : best,
        undefined,
      )
    if (free !== undefined && Math.abs(secondsAt(free) - entry.onset.time) <= MAX_SHIFT) {
      kept.push({ ...entry, start: free })
      continue
    }
    // No room after it: the previous onset moves a 32nd earlier, when that point is free.
    const earlier = previous.start - THIRTY_SECOND
    const beforePrevious = kept.at(-2)?.start
    if (
      plan.spec.kind === 'auto' &&
      !ternaryWindow &&
      earlier >= 0 &&
      !quantized.ternary.has(plan.window(earlier).start) &&
      (beforePrevious === undefined || earlier > beforePrevious) &&
      !(previous.start === anchor && options.click === undefined && kept.length === 1) &&
      Math.abs(secondsAt(earlier) - previous.onset.time) <= MAX_SHIFT &&
      Math.abs(secondsAt(previous.start) - entry.onset.time) <= MAX_SHIFT
    ) {
      kept[kept.length - 1] = { ...previous, start: earlier }
      kept.push(entry)
      continue
    }
    const weaker = entry.onset.weight > previous.onset.weight ? previous : entry
    warnings.push(`${label(weaker.onset)} was dropped: too close to another note for this grid (use a finer grid)`)
    if (weaker === previous) kept[kept.length - 1] = entry
  }
  entries = kept

  const notes: TimedOnset[] = entries.map((entry, i) => {
    const next = entries[i + 1]
    const window = plan.window(entry.start)
    const minimum = entry.start + (quantized.ternary.has(window.start) ? window.unit : plan.minStep)
    const snapEnd = (time: number) => {
      const x = rawTick(time, timing, anchor)
      const endWindow = plan.window(Math.max(entry.start, Math.floor(x)))
      const points = plan.endPoints(endWindow, quantized.ternary.has(endWindow.start))
      return Math.max(minimum, nearest(points, x))
    }
    if (next) {
      if (options.taps) return { onset: entry.onset, start: entry.start, end: next.start }
      const ioi = next.onset.time - entry.onset.time
      const gap = next.onset.time - entry.onset.end
      if (gap < Math.max(0.15, 0.35 * ioi)) return { onset: entry.onset, start: entry.start, end: next.start }
      const end = Math.min(snapEnd(entry.onset.end), next.start)
      const keepRest = next.start - entry.start > window.length && next.start - end >= window.length / 2
      return { onset: entry.onset, start: entry.start, end: keepRest ? end : next.start }
    }
    // Last note: to the next beat for taps and long notes, else to the end grid.
    const beatEnd = window.start + window.length
    if (options.taps) return { onset: entry.onset, start: entry.start, end: beatEnd }
    const seconds = entry.onset.end - entry.onset.time
    if (seconds >= 0.75 * window.length * timing.secondsPerTick) {
      const x = rawTick(entry.onset.end, timing, anchor)
      const boundaries: number[] = []
      for (let tick = beatEnd; tick <= Math.max(beatEnd, x + 2 * window.length);) {
        boundaries.push(tick)
        tick = plan.window(tick).start + plan.window(tick).length
      }
      return { onset: entry.onset, start: entry.start, end: nearest(boundaries, x) }
    }
    return { onset: entry.onset, start: entry.start, end: snapEnd(entry.onset.end) }
  })
  return {
    notes,
    ternary: quantized.ternary,
    qpm: quantized.qpm,
    tempo: quantized.tempo,
    ...(followed ? { range: followed.range } : {}),
    ...(followed?.measures ? { measures: followed.measures } : {}),
    warnings,
    ...(left ? { left } : {}),
    tickAt,
  }
}
