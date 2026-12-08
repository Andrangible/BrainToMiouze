/**
 * Quantization of a capture: from onsets in seconds to positions in ticks on a grid. The tempo comes
 * from a count-in click, from the caller, or is estimated: the tempo whose grid fits the onsets best,
 * with a preference for simple positions and for tempos near quarter = 90.
 */
import { RHYTHMS, type Rhythm } from '../ops/insertPattern'
import { EngineError } from '../ops/errors'
import type { Onset } from './chords'
import { level, QUARTER, type Timeline } from './meter'

export const GRIDS = [...RHYTHMS, 'auto'] as const
export type Grid = Rhythm | 'auto'

type GridSpec =
  | { kind: 'binary'; step: number }
  | { kind: 'ternary'; window: number; unit: number }
  /** Per beat window: sixteenths, or eighth-note triplets when they fit better. */
  | { kind: 'auto' }

const SPECS: Record<Grid, GridSpec> = {
  whole: { kind: 'binary', step: 48 },
  half: { kind: 'binary', step: 24 },
  quarter: { kind: 'binary', step: 12 },
  eighth: { kind: 'binary', step: 6 },
  sixteenth: { kind: 'binary', step: 3 },
  quarter_triplet: { kind: 'ternary', window: 24, unit: 8 },
  eighth_triplet: { kind: 'ternary', window: 12, unit: 4 },
  sixteenth_triplet: { kind: 'ternary', window: 6, unit: 2 },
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
/** Below this many onsets, the drift costs more: three notes fit many tempos, and move far from the count-in. */
const DRIFT_NOTES = 12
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
    const length = meter.window
    const windowStart = start + Math.floor(local / length) * length
    const ternary = spec.kind === 'auto' && !meter.compound && length === QUARTER
    return { start: windowStart, length, unit: length / 3, ternary, index }
  }

  /** Smallest distance between two grid points, in ticks. */
  get minStep(): number {
    const spec = this.spec
    return spec.kind === 'binary' ? spec.step : spec.kind === 'ternary' ? spec.unit : 3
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
    const step = mode === 'ternary' ? window.unit : 3
    const points: number[] = []
    for (let local = 0; local <= window.length; local += step) points.push(window.start + local)
    return points
  }

  /** Points where a note end may fall in a window: the grid, at most a half beat apart in auto mode. */
  endPoints(window: GridWindow, ternary: boolean): number[] {
    if (this.spec.kind !== 'auto' || ternary) return this.points(window, ternary ? 'ternary' : 'binary')
    const step = window.length >= QUARTER ? 6 : 3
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
        if (tick > window.start && tick < window.start + window.length && (tick - window.start) % 3 !== 0)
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
  /** Tempo given by the caller, in quarter notes per minute. */
  qpm?: number
  click?: { qpm: number; downbeat: number }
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

  if (options.click) {
    // The downbeat is fixed (latency measured on the clicks); the tempo may drift a little from the
    // count-in when the onsets fit a nearby tempo much better.
    const click = options.click
    let best: { cost: number; qpm: number; snap: Snap; timing: Timing } | undefined
    for (let qpm = click.qpm / CLICK_DRIFT; qpm <= click.qpm * CLICK_DRIFT; qpm *= 1.0025) {
      const timing = { secondsPerTick: spt(qpm), phase: click.downbeat }
      const first = snapAll(times, timing.phase, timing.secondsPerTick, context)
      const phase = adjustPhase(times, first, timing, context)
      const snap = snapAll(times, phase, timing.secondsPerTick, context)
      const drift = Math.log2(qpm / click.qpm)
      const weight = DRIFT_WEIGHT * Math.max(1, DRIFT_NOTES / times.length)
      const cost = (snap.cost + snap.ternary.size) / times.length + weight * drift * drift
      const closer = best && Math.abs(drift) < Math.abs(Math.log2(best.qpm / click.qpm))
      if (!best || cost < best.cost - 1e-9 || (Math.abs(cost - best.cost) <= 1e-9 && closer)) {
        best = { cost, qpm, snap, timing: { ...timing, phase } }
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

  // Search the tempo on a logarithmic scale: grid fit + metric simplicity + prior near 90.
  const span = times[times.length - 1] - times[0]
  const ratio = 1 + Math.min(0.005, 0.01 / Math.max(span, 0.01))
  let best: { cost: number; qpm: number; snap: Snap; timing: Timing } | undefined
  for (let qpm = MIN_QPM; qpm <= MAX_QPM; qpm *= ratio) {
    const timing = { secondsPerTick: spt(qpm), phase: times[0] }
    const snap = fitted(times, timing, context)
    const prior = Math.log2(qpm / DEFAULT_QPM)
    const ternaryPenalty = snap.ternary.size
    const cost = (snap.cost + ternaryPenalty) / (times.length - 1) + 2 * prior * prior
    const closer = best && Math.abs(Math.log2(qpm / DEFAULT_QPM)) < Math.abs(Math.log2(best.qpm / DEFAULT_QPM))
    if (!best || cost < best.cost - 1e-9 || (Math.abs(cost - best.cost) <= 1e-9 && closer)) {
      best = { cost, qpm, snap, timing: { ...timing, phase: adjustPhase(times, snap, timing, context) } }
    }
  }
  let { snap, timing } = best!

  // Refine tempo and phase by least squares on the chosen positions, then place again.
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
  warnings: string[]
}

/**
 * Quantizes onsets with their lengths. `taps`: the sounds have no meaningful length (a tapped rhythm),
 * each note lasts until the next one. Otherwise short notes followed by a long silence keep a rest.
 */
export function placeOnsets(
  onsets: Onset[],
  options: QuantizeOptions & { taps: boolean; label: (onset: Onset) => string },
): PlacedOnsets {
  const { plan, anchor } = options
  const quantized = quantizeOnsets(
    onsets.map((onset) => onset.time),
    options,
  )
  const { timing } = quantized
  const warnings: string[] = []
  const secondsAt = (tick: number) => timing.phase + (tick - anchor) * timing.secondsPerTick

  // Collisions: two onsets on the same point. Move the later one to the next free point, or drop the
  // weaker one.
  let entries = onsets.map((onset, i) => ({ onset, start: quantized.ticks[i] }))
  const kept: typeof entries = []
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]
    const previous = kept.at(-1)
    if (!previous || entry.start > previous.start) {
      kept.push(entry)
      continue
    }
    const window = plan.window(previous.start)
    const points = [
      ...plan.points(window, quantized.ternary.has(window.start) ? 'ternary' : 'binary'),
      ...plan.points(plan.window(window.start + window.length), 'binary'),
    ]
      .filter((point) => point > previous.start)
      .sort((a, b) => a - b)
    const free = points[0]
    const following = entries[i + 1]?.start
    if (
      free !== undefined &&
      Math.abs(secondsAt(free) - entry.onset.time) <= MAX_SHIFT &&
      (following === undefined || free < following)
    ) {
      kept.push({ ...entry, start: free })
      continue
    }
    const weaker = entry.onset.weight > previous.onset.weight ? previous : entry
    warnings.push(
      `${options.label(weaker.onset)} was dropped: too close to another note for this grid (use a finer grid)`,
    )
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
  return { notes, ternary: quantized.ternary, qpm: quantized.qpm, tempo: quantized.tempo, warnings }
}
