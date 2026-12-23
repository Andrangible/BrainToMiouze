/**
 * Compound beats (6/8, 9/8, 12/8) of a piano take: a left hand that plays steady eighths is written in
 * eighths, and the right hand is read against its attacks, in eighths or in duplets (two notes in a
 * dotted beat), rather than each attack on the nearest sixteenth.
 *
 * André, 23 Dec. 2026 (a 6/8 at dotted quarter = 90): « the left hand in constant eighths; the right hand
 * in duplets, except where sixteenths are obvious ». The hands were placed together on sixteenths: a
 * bass struck with a duplet note took its place, and chords a tenth of a second late began on a sixteenth.
 */
import type { Onset } from './chords'
import { EIGHTH, type Timeline } from './meter'

/** A dotted quarter: the only compound beat that divides into three eighths. */
export const DOTTED_BEAT = 3 * EIGHTH
/** The second note of a duplet: half of the dotted beat. */
export const DUPLET = DOTTED_BEAT / 2

/** The left hand plays steady eighths when it has this many onsets, and this share of them on eighths. */
const STEADY_ONSETS = 12
const STEADY_SHARE = 0.75
/** An attack moves at most this far (ticks) from where it was played. */
const MAX_MOVE = 10
/** A duplet must be closer to the attack than the eighths by this much (ticks): chords are not that tight. */
const DUPLET_MARGIN = 1

/** A note joins the left hand's eighths up to this far (semitones: a fourth) over its last notes… */
const FILL_REACH = 5
/** …when it is not struck louder than them by more than this: a melody note is. */
const FILL_VELOCITY = 15
/** The left hand's last notes. */
const FILL_RECENT = 4
/** The left hand comes back at most this long after a missing eighth: two in a row may be missing. */
const FILL_GAP = 3 * EIGHTH

/** The onsets placed again, with the left hand's pitches in each. */
export interface Tidied {
  entries: PlacedOnset[]
  left: Map<Onset['notes'], number[]>
}

export interface PlacedOnset {
  onset: Onset
  start: number
}

export interface CompoundOptions {
  timeline: Timeline
  /** Tick of the first onset, which stays there. */
  anchor: number
  /** The left hand's pitches in each onset. */
  left: (onset: Onset) => readonly number[]
  /** Raw tick of a played time (seconds). */
  tickAt: (time: number) => number
  /** A played time (seconds) on the clock of the onsets' `time` and `end`. */
  clock: (time: number) => number
  /** Written so even when the left hand is not steady (grid "eighth_duplet"). */
  force?: boolean
}

type Notes = Onset['notes']

/** The notes of one hand in an onset. */
interface Part {
  source: PlacedOnset
  hand: 'left' | 'right'
  notes: Notes
  start: number
  /** Mean time of its attacks (seconds). */
  time: number
}

const mean = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length

/** The onsets placed again, or undefined when nothing has to move. */
export function tidyCompound(entries: PlacedOnset[], options: CompoundOptions): Tidied | undefined {
  const { timeline, anchor } = options
  /** Position in the dotted beat, or undefined outside of compound time. */
  const beatStart = (tick: number): number | undefined => {
    const { index, local } = timeline.locate(tick)
    const meter = timeline.meter(index)
    if (!meter.compound || meter.window !== DOTTED_BEAT) return undefined
    return tick - (local % DOTTED_BEAT)
  }
  if (entries.some((entry) => entry.onset.midis.length === 0)) return undefined

  const parts: Part[] = entries.flatMap((source) => {
    const low = new Set(options.left(source.onset))
    return (['left', 'right'] as const).flatMap((hand): Part[] => {
      const notes = source.onset.notes.filter((entry) => low.has(entry.note.midi!) === (hand === 'left'))
      if (notes.length === 0) return []
      return [{ source, hand, notes, start: source.start, time: mean(notes.map((entry) => entry.note.start)) }]
    })
  })
  const inCompound = (part: Part) => beatStart(part.start) !== undefined
  let lefts = parts.filter((part) => part.hand === 'left' && inCompound(part))
  const offEighth = (tick: number) => (tick - beatStart(tick)!) % EIGHTH !== 0
  const steady =
    lefts.length >= STEADY_ONSETS &&
    lefts.filter((part) => !offEighth(part.start)).length >= STEADY_SHARE * lefts.length
  if (!steady && !options.force) return undefined

  // The left hand: to the nearest eighth it leaves free, in the order played.
  lefts.forEach((part, i) => {
    if (!offEighth(part.start) || part.start === anchor) return
    const x = options.tickAt(part.time)
    const below = part.start - ((part.start - beatStart(part.start)!) % EIGHTH)
    const free = [below, below + EIGHTH].filter(
      (tick) =>
        tick > (lefts[i - 1]?.start ?? -1) &&
        tick < (lefts[i + 1]?.start ?? Infinity) &&
        tick >= anchor &&
        Math.abs(tick - x) <= MAX_MOVE,
    )
    if (free.length > 0) part.start = free.reduce((a, b) => (Math.abs(b - x) < Math.abs(a - x) ? b : a))
  })

  if (steady) {
    fillEighths(parts)
    lefts = parts.filter((part) => part.hand === 'left' && inCompound(part))
  }

  // The right hand is heard against the left hand's attacks, closer to it than any tempo curve.
  const position = (time: number): number => {
    const next = lefts.findIndex((part) => part.time >= time)
    const [a, b] = [lefts[next - 1], lefts[next]]
    if (!a || !b || b.start - a.start > 2 * EIGHTH || b.time - a.time <= 0 || b.start <= a.start) {
      return options.tickAt(time)
    }
    return a.start + ((time - a.time) / (b.time - a.time)) * (b.start - a.start)
  }
  const rights = parts.filter((part) => part.hand === 'right' && inCompound(part))
  const byBeat = new Map<number, Part[]>()
  for (const part of rights) {
    const beat = beatStart(part.start)!
    byBeat.set(beat, [...(byBeat.get(beat) ?? []), part])
  }
  for (const [beat, members] of byBeat) {
    const next = beat + DOTTED_BEAT
    const taken = byBeat.get(next)?.some((part) => part.start === next)
    const xs = members.map((part) => position(part.time))
    /** The members on the given points, nearest first, or undefined when two would share one. */
    const place = (points: number[]) => {
      const ticks = members.map((part, i) =>
        part.start === anchor ? anchor : points.reduce((a, b) => (Math.abs(b - xs[i]) < Math.abs(a - xs[i]) ? b : a)),
      )
      const apart = ticks.every((tick, i) => i === 0 || tick > ticks[i - 1])
      const near = ticks.every((tick, i) => tick === members[i].start || Math.abs(tick - xs[i]) <= MAX_MOVE)
      return apart && near
        ? { ticks, cost: ticks.reduce((sum, tick, i) => sum + Math.abs(tick - xs[i]), 0) }
        : undefined
    }
    const end = taken ? [] : [next]
    const eighths = place([beat, beat + EIGHTH, beat + 2 * EIGHTH, ...end])
    const duplet = members.length <= 2 ? place([beat, beat + DUPLET, ...end]) : undefined
    const best =
      duplet?.ticks.includes(beat + DUPLET) && (!eighths || duplet.cost + DUPLET_MARGIN < eighths.cost)
        ? duplet
        : eighths
    // More notes than eighths (a run in sixteenths): as played.
    if (best) members.forEach((part, i) => (part.start = best.ticks[i]))
  }

  const placed = rebuild(entries, parts, options.clock)
  const low = new Set(parts.filter((part) => part.hand === 'left').flatMap((part) => part.notes))
  const left = new Map(
    placed.map(({ onset }) => [
      onset.notes,
      onset.notes.filter((entry) => low.has(entry)).map((entry) => entry.note.midi!),
    ]),
  )
  return { entries: placed, left }
}

/**
 * Eighths missing from a steady left hand that the right hand was given: a soft note under the melody
 * around it, or the bottom of a chord that the left hand has just played (B♭2 A♭3 C4 A♭3 C4 A♭3 under a
 * held F4: every C4 went to the right hand, over middle C, and an A♭3 struck with the melody too).
 */
function fillEighths(parts: Part[]): void {
  const lefts = parts.filter((part) => part.hand === 'left')
  const velocity = (notes: Notes) => Math.max(...notes.map((entry) => entry.note.velocity ?? Infinity))
  const isAlone = (part: Part, midi: number) => part.notes.length === 1 && part.notes[0].note.midi === midi
  const top = (part: Part | undefined) => part && Math.max(...part.notes.map((entry) => entry.note.midi!))
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]
    if (part.hand !== 'right') continue
    const after = lefts.findIndex((other) => other.start >= part.start)
    if (after < 1 || lefts[after].start === part.start) continue
    const [previous, next] = [lefts[after - 1], lefts[after]]
    if (part.start - previous.start !== EIGHTH || next.start - part.start > FILL_GAP) continue
    const recent = lefts.slice(Math.max(0, after - FILL_RECENT), after).flatMap((other) => other.notes)
    const pitches = recent.map((entry) => entry.note.midi!)
    const [lowest, ...others] = part.notes
    const midi = lowest.note.midi!
    if (velocity([lowest]) > velocity(recent) + FILL_VELOCITY || lowest.note.velocity === undefined) continue
    let moved: Part
    if (others.length > 0) {
      if (!pitches.includes(midi)) continue
      moved = { ...part, hand: 'left', notes: [lowest], time: lowest.note.start }
      parts[i] = { ...part, notes: others, time: mean(others.map((entry) => entry.note.start)) }
      parts.splice(i, 0, moved)
      i++
    } else {
      const before = top(parts.slice(0, i).findLast((other) => other.hand === 'right'))
      // The melody after it: past the same note struck again alone, which may be missing from the left hand too.
      const following = top(parts.slice(i + 1).find((other) => other.hand === 'right' && !isAlone(other, midi)))
      const under = before !== undefined && following !== undefined && midi < before && midi < following
      if (!under || midi > Math.max(...pitches) + FILL_REACH) continue
      moved = { ...part, hand: 'left' }
      parts[i] = moved
    }
    lefts.splice(after, 0, moved)
  }
}

/** Onsets from parts: the ones whose parts stayed together and alone are kept as they are. */
function rebuild(entries: PlacedOnset[], parts: Part[], clock: (time: number) => number): PlacedOnset[] {
  const byTick = new Map<number, Part[]>()
  for (const part of parts) byTick.set(part.start, [...(byTick.get(part.start) ?? []), part])
  const count = new Map<PlacedOnset, number>()
  for (const part of parts) count.set(part.source, (count.get(part.source) ?? 0) + 1)
  const placed = [...byTick.entries()]
    .sort(([a], [b]) => a - b)
    .flatMap(([start, list]): PlacedOnset[] => {
      const sources = [...new Set(list.map((part) => part.source))]
      // Whole onsets that already shared this tick: left to the collision rules of the placement.
      if (sources.every((source) => list.filter((part) => part.source === source).length === count.get(source))) {
        if (sources.length === 1 || sources.every((source) => source.start === start)) {
          return sources.map((source) => (source.start === start ? source : { ...source, start }))
        }
      }
      const notes = list.flatMap((part) => part.notes).sort((a, b) => a.note.midi! - b.note.midi!)
      const kept = notes.filter((entry, i) => i === 0 || entry.note.midi !== notes[i - 1].note.midi)
      // Ornaments and grace notes go with the top note of their onset.
      const marked = sources.find(({ onset }) => kept.includes(onset.notes.at(-1)!) && (onset.ornament || onset.graces))
      const { ornament, folded, graces } = marked?.onset ?? {}
      return [
        {
          start,
          onset: {
            time: clock(Math.min(...kept.map((entry) => entry.note.start))),
            end: clock(Math.max(...kept.map((entry) => entry.note.start + entry.note.duration))),
            midis: kept.map((entry) => entry.note.midi!),
            notes: kept,
            weight: Math.max(...kept.map((entry) => entry.note.confidence * entry.note.duration)),
            ...(ornament ? { ornament } : {}),
            ...(folded ? { folded } : {}),
            ...(graces ? { graces } : {}),
          },
        },
      ]
    })
  const known = new Set(entries.map((entry) => entry.onset))
  return placed.map((entry, i) => {
    const next = placed[i + 1]
    if (!next || known.has(entry.onset) || entry.onset.end <= next.onset.time) return entry
    return { ...entry, onset: { ...entry.onset, end: Math.max(entry.onset.time, next.onset.time) } }
  })
}

/**
 * Whether the boundaries of a dotted beat make a duplet: only its middle ("e. s~ e" in 6/8, the same
 * lengths as two duplet eighths, which are easier to read).
 */
export function isDuplet(boundaries: Iterable<number>, start: number): boolean {
  const inside = [...boundaries].filter((tick) => tick > start && tick < start + DOTTED_BEAT)
  return inside.length > 0 && inside.every((tick) => tick === start + DUPLET)
}
