/**
 * MIDI export for the control playback. The score is first "performed": tied notes merged,
 * articulations and slurs turned into note lengths, dynamics and hairpins into velocities, and
 * trills, mordents, turns and tremolos written out. The result is then written as a Standard MIDI
 * File (format 1: a conductor track, then one track per staff).
 */
import { eventLength, measureLength } from '../model/duration'
import { add, compare, div, type Fraction, frac, mul, sub, ZERO } from '../model/fraction'
import { getInstrument } from '../model/instruments'
import { diatonicStepAbove, diatonicStepBelow, midiNumber, samePitch } from '../model/pitch'
import type { DynamicMark, Event, Id, NoteEvent, NoteHead, Ornament, Pitch, Score, Staff } from '../model/types'

export interface PlaybackOptions {
  /** Quarter notes per minute. The model has no tempo yet: the listener chooses it. */
  tempo: number
}

export const DEFAULT_TEMPO = 80
export const MIN_TEMPO = 30
export const MAX_TEMPO = 240

/** A sounding note. Times are in whole notes from the start of the score. */
export interface PerformedNote {
  key: number
  velocity: number
  start: Fraction
  end: Fraction
}

export interface PerformedPart {
  staffId: Id
  name: string
  channel: number
  /** General MIDI program, 0-based. */
  program: number
  notes: PerformedNote[]
}

/** A written note (with its tied continuation) and when it sounds: used to follow the playback on the score. */
export interface Cue {
  /** Note heads to highlight while the note sounds. */
  ids: Id[]
  start: Fraction
  end: Fraction
}

export interface Performance {
  tempo: number
  parts: PerformedPart[]
  /** Sorted by start. */
  cues: Cue[]
  /** Start of each measure, in whole notes. */
  measureStarts: Fraction[]
  /** Length of the score, in whole notes. */
  length: Fraction
}

/** MIDI velocity of each dynamic level. `sfz` and `fp` only change the attack of the note they start on. */
const LEVELS: Record<Exclude<DynamicMark, 'sfz' | 'fp'>, number> = {
  ppp: 20,
  pp: 33,
  p: 49,
  mp: 64,
  mf: 80,
  f: 96,
  ff: 112,
  fff: 127,
}
const DEFAULT_LEVEL = LEVELS.mf
/** Velocity change of a hairpin that does not end on a dynamic: about two levels. */
const HAIRPIN_RANGE = 32
const ACCENT = { accent: 16, marcato: 24 }
/** Channel 10 (index 9) is reserved for percussion in General MIDI. */
const CHANNELS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 10, 11, 12, 13, 14, 15]
/** Target length of one note of a trill, in seconds (about 11 notes per second). */
const TRILL_NOTE_SECONDS = 0.09
/** Length of the quick notes of a mordent or a turn, in seconds. */
const GRACE_SECONDS = 0.07

const toNumber = (value: Fraction): number => value.n / value.d
const min = (a: Fraction, b: Fraction): Fraction => (compare(a, b) <= 0 ? a : b)
const clamp = (value: number, low: number, high: number): number => Math.min(high, Math.max(low, value))

/** Seconds from the start of the score at a position in whole notes. */
export function toSeconds(position: Fraction, tempo: number): number {
  return (toNumber(position) * 240) / tempo
}

export function clampTempo(tempo: number): number {
  return Number.isFinite(tempo) ? clamp(Math.round(tempo), MIN_TEMPO, MAX_TEMPO) : DEFAULT_TEMPO
}

export function measureStarts(score: Score): { starts: Fraction[]; length: Fraction } {
  const starts: Fraction[] = []
  let position = ZERO
  for (const info of score.measures) {
    starts.push(position)
    position = add(position, measureLength(info.time))
  }
  return { starts, length: position }
}

interface Placed {
  event: Event
  start: Fraction
  end: Fraction
  measure: number
}

function placeEvents(staff: Staff, starts: Fraction[]): Placed[] {
  const placed: Placed[] = []
  staff.measures.forEach((measure, index) => {
    let position = starts[index] ?? ZERO
    for (const event of measure.events) {
      const end = add(position, eventLength(event))
      placed.push({ event, start: position, end, measure: index })
      position = end
    }
  })
  return placed
}

type LevelChange =
  | { kind: 'mark'; at: Fraction; mark: DynamicMark }
  | { kind: 'hairpin'; at: Fraction; end: Fraction; type: 'crescendo' | 'diminuendo'; target?: number }

/** Dynamic level (a MIDI velocity) at any position of a staff, from its dynamics and hairpins. */
class Dynamics {
  private readonly changes: LevelChange[]
  private readonly attacks = new Map<string, number>()

  constructor(score: Score, staff: Staff, starts: Fraction[]) {
    const marks: LevelChange[] = staff.measures.flatMap((measure, index) =>
      measure.dynamics.map((dynamic) => ({
        kind: 'mark' as const,
        at: add(starts[index] ?? ZERO, dynamic.offset),
        mark: dynamic.mark,
      })),
    )
    for (const mark of marks) {
      if (mark.kind !== 'mark') continue
      if (mark.mark === 'sfz') this.attacks.set(key(mark.at), LEVELS.ff)
      if (mark.mark === 'fp') this.attacks.set(key(mark.at), LEVELS.f)
    }
    const levelAt = (at: Fraction): number | undefined => {
      const found = marks.find((m) => m.kind === 'mark' && compare(m.at, at) === 0 && m.mark !== 'sfz')
      return found?.kind === 'mark' && found.mark !== 'sfz' ? markLevel(found.mark) : undefined
    }
    const hairpins: LevelChange[] = score.spanners.flatMap((spanner) => {
      if (spanner.kind !== 'hairpin' || spanner.staffId !== staff.id) return []
      const at = add(starts[spanner.start.measure] ?? ZERO, spanner.start.offset)
      const end = add(starts[spanner.end.measure] ?? ZERO, spanner.end.offset)
      if (compare(end, at) <= 0) return []
      return [{ kind: 'hairpin' as const, at, end, type: spanner.type, target: levelAt(end) }]
    })
    // At the same position, a dynamic applies before the hairpin that starts there ("p <").
    this.changes = [...marks, ...hairpins].sort(
      (a, b) => compare(a.at, b.at) || (a.kind === b.kind ? 0 : a.kind === 'mark' ? -1 : 1),
    )
  }

  /** Level at a position: the last dynamic, or a point on a hairpin ramp. */
  level(at: Fraction): number {
    let level = DEFAULT_LEVEL
    let ramp: { from: number; to: number; start: Fraction; end: Fraction } | undefined
    for (const change of this.changes) {
      if (compare(change.at, at) > 0) break
      if (ramp && compare(change.at, ramp.end) >= 0) {
        level = ramp.to
        ramp = undefined
      }
      if (change.kind === 'mark') {
        if (change.mark === 'sfz') continue
        level = markLevel(change.mark)
        ramp = undefined
      } else {
        const direction = change.type === 'crescendo' ? 1 : -1
        const to = change.target ?? clamp(level + direction * HAIRPIN_RANGE, 16, 127)
        ramp = { from: level, to, start: change.at, end: change.end }
      }
    }
    if (!ramp) return level
    if (compare(at, ramp.end) >= 0) return ramp.to
    const progress = toNumber(div(sub(at, ramp.start), sub(ramp.end, ramp.start)))
    return ramp.from + (ramp.to - ramp.from) * progress
  }

  /** Velocity of a note starting at a position, with `sfz` and `fp` attacks. */
  attack(at: Fraction): number {
    return this.attacks.get(key(at)) ?? this.level(at)
  }
}

function markLevel(mark: Exclude<DynamicMark, 'sfz'>): number {
  return mark === 'fp' ? LEVELS.p : LEVELS[mark]
}

function key(position: Fraction): string {
  return `${position.n}/${position.d}`
}

/** Sounding end of a note: shortened by staccato, a little detached unless tenuto or under a slur. */
function soundingEnd(start: Fraction, end: Fraction, first: NoteEvent, legato: boolean): Fraction {
  const length = sub(end, start)
  const articulations = first.articulations
  if (articulations.includes('staccatissimo')) return add(start, min(mul(length, frac(1, 4)), frac(1, 16)))
  if (articulations.includes('staccato')) return add(start, min(mul(length, frac(1, 2)), frac(1, 8)))
  if (legato || articulations.includes('tenuto')) return end
  return sub(end, min(mul(length, frac(1, 10)), frac(1, 32)))
}

/** Length in whole notes of a duration in seconds, as an exact fraction. */
function wholeNotes(seconds: number, tempo: number): Fraction {
  return frac(Math.round(seconds * tempo * 1000), 240_000)
}

/**
 * Splits the written length [start, writtenEnd) into `count` equal notes cycling through `keys`;
 * the last one is detached like the written note.
 */
function alternate(
  keys: number[],
  start: Fraction,
  writtenEnd: Fraction,
  end: Fraction,
  count: number,
): [number, Fraction, Fraction][] {
  const step = div(sub(writtenEnd, start), frac(count))
  // The detachment of the written note shortens the last note, by half of it at most.
  const gap = min(sub(writtenEnd, end), mul(step, frac(1, 2)))
  const notes: [number, Fraction, Fraction][] = []
  for (let i = 0; i < count; i++) {
    const noteStart = add(start, mul(step, frac(i)))
    const noteEnd = add(noteStart, step)
    notes.push([keys[i % keys.length], noteStart, i === count - 1 ? sub(noteEnd, gap) : noteEnd])
  }
  return notes
}

/** The notes played for one written note: written out ornaments and tremolos, or the note itself. */
function realize(
  pitch: Pitch,
  start: Fraction,
  writtenEnd: Fraction,
  end: Fraction,
  ornament: Ornament | undefined,
  tremolo: number | undefined,
  fifths: number,
  tempo: number,
): [number, Fraction, Fraction][] {
  const main = midiNumber(pitch)
  const length = sub(end, start)
  const written = sub(writtenEnd, start)
  if (ornament?.type === 'trill') {
    const upper = midiNumber(ornament.auxiliary ?? diatonicStepAbove(pitch, fifths))
    const count = Math.max(2, Math.round(toSeconds(written, tempo) / TRILL_NOTE_SECONDS))
    return alternate([main, upper], start, writtenEnd, end, count)
  }
  if (ornament) {
    const above = midiNumber(diatonicStepAbove(pitch, fifths))
    const below = midiNumber(diatonicStepBelow(pitch, fifths))
    const keys =
      ornament.type === 'mordent'
        ? [main, below]
        : ornament.type === 'inverted-mordent'
          ? [main, above]
          : [above, main, below]
    const grace = min(wholeNotes(GRACE_SECONDS, tempo), div(length, frac(keys.length + 1)))
    const graces = keys.map((k, i): [number, Fraction, Fraction] => {
      const graceStart = add(start, mul(grace, frac(i)))
      return [k, graceStart, add(graceStart, grace)]
    })
    return [...graces, [main, add(start, mul(grace, frac(keys.length))), end]]
  }
  if (tremolo) {
    const unit = frac(1, 2 ** (tremolo + 2))
    const count = Math.max(1, Math.round(toNumber(div(written, unit))))
    return alternate([main], start, writtenEnd, end, count)
  }
  return [[main, start, end]]
}

/** The ornament plays on the top note of a chord; the other notes are held. */
function topHead(event: NoteEvent): NoteHead | undefined {
  return event.heads.reduce<NoteHead | undefined>(
    (top, head) => (!top || midiNumber(head.pitch) > midiNumber(top.pitch) ? head : top),
    undefined,
  )
}

function performStaff(
  score: Score,
  staff: Staff,
  starts: Fraction[],
  tempo: number,
): { notes: PerformedNote[]; cues: Cue[] } {
  const placed = placeEvents(staff, starts)
  const indexOf = new Map(placed.map((item, index) => [item.event.id, index]))
  const legato = new Set<Id>()
  for (const spanner of score.spanners) {
    if (spanner.kind !== 'slur' || spanner.staffId !== staff.id) continue
    const from = indexOf.get(spanner.start)
    const to = indexOf.get(spanner.end)
    if (from === undefined || to === undefined) continue
    for (let i = from; i < to; i++) legato.add(placed[i].event.id)
  }
  const dynamics = new Dynamics(score, staff, starts)
  const continued = new Set<Id>()
  const notes: PerformedNote[] = []
  const cues: Cue[] = []

  placed.forEach(({ event, start, measure }, index) => {
    if (event.kind !== 'note') return
    const top = topHead(event)
    for (const head of event.heads) {
      if (continued.has(head.id)) continue
      // Follow the tie chain to find where the note stops.
      const ids = [head.id]
      let last = index
      let current = head
      while (current.tieToNext) {
        const next = placed[last + 1]?.event
        const target = next?.kind === 'note' ? next.heads.find((h) => samePitch(h.pitch, current.pitch)) : undefined
        if (!target) break
        continued.add(target.id)
        ids.push(target.id)
        current = target
        last += 1
      }
      const writtenEnd = placed[last].end
      cues.push({ ids, start, end: writtenEnd })
      const end = soundingEnd(start, writtenEnd, event, legato.has(placed[last].event.id))
      const accent = event.articulations.includes('marcato')
        ? ACCENT.marcato
        : event.articulations.includes('accent')
          ? ACCENT.accent
          : 0
      const fifths = score.measures[measure].key.fifths
      const ornament = head === top ? event.ornament : undefined
      const played = realize(head.pitch, start, writtenEnd, end, ornament, event.tremolo, fifths, tempo)
      played.forEach(([key, noteStart, noteEnd], i) => {
        const level = i === 0 ? dynamics.attack(noteStart) : dynamics.level(noteStart)
        notes.push({ key, velocity: Math.round(clamp(level + accent, 1, 127)), start: noteStart, end: noteEnd })
      })
    }
  })
  notes.sort((a, b) => compare(a.start, b.start) || a.key - b.key)
  return { notes, cues }
}

/** The score as it should sound: what both the MIDI file and the on-screen playback follow. */
export function performScore(score: Score, options: Partial<PlaybackOptions> = {}): Performance {
  const tempo = clampTempo(options.tempo ?? DEFAULT_TEMPO)
  const { starts, length } = measureStarts(score)
  const cues: Cue[] = []
  const parts = score.staves.map((staff, index): PerformedPart => {
    const performed = performStaff(score, staff, starts, tempo)
    cues.push(...performed.cues)
    return {
      staffId: staff.id,
      name: staff.name,
      channel: CHANNELS[index % CHANNELS.length],
      program: getInstrument(staff.instrument).midiProgram - 1,
      notes: performed.notes,
    }
  })
  cues.sort((a, b) => compare(a.start, b.start))
  return { tempo, parts, cues, measureStarts: starts, length }
}

// --- Standard MIDI File ---

/** Ticks per quarter note. Triplets and quintuplets of sixteenths fall on exact ticks. */
export const PPQ = 480

const ticks = (position: Fraction): number => Math.round((position.n * 4 * PPQ) / position.d)

/** Event order at the same tick: settings first, then note-offs before note-ons (repeated notes). */
const Order = { Meta: 0, NoteOff: 1, NoteOn: 2 } as const
type Order = (typeof Order)[keyof typeof Order]

class TrackWriter {
  private readonly events: { tick: number; order: Order; bytes: number[] }[] = []

  add(tick: number, order: Order, bytes: number[]): void {
    this.events.push({ tick, order, bytes })
  }

  meta(tick: number, type: number, data: number[]): void {
    this.add(tick, Order.Meta, [0xff, type, ...variableLength(data.length), ...data])
  }

  text(tick: number, type: number, text: string): void {
    this.meta(tick, type, [...new TextEncoder().encode(text)])
  }

  encode(endTick: number): number[] {
    const sorted = this.events
      .map((event, index) => ({ ...event, index }))
      .sort((a, b) => a.tick - b.tick || a.order - b.order || a.index - b.index)
    const data: number[] = []
    let previous = 0
    for (const event of sorted) {
      data.push(...variableLength(event.tick - previous), ...event.bytes)
      previous = event.tick
    }
    data.push(...variableLength(Math.max(0, endTick - previous)), 0xff, 0x2f, 0x00)
    return [...ascii('MTrk'), ...uint32(data.length), ...data]
  }
}

function variableLength(value: number): number[] {
  const bytes = [value & 0x7f]
  for (let rest = value >>> 7; rest > 0; rest >>>= 7) bytes.unshift((rest & 0x7f) | 0x80)
  return bytes
}

const uint32 = (value: number): number[] => [
  (value >>> 24) & 0xff,
  (value >>> 16) & 0xff,
  (value >>> 8) & 0xff,
  value & 0xff,
]
const uint16 = (value: number): number[] => [(value >>> 8) & 0xff, value & 0xff]
const ascii = (text: string): number[] => [...text].map((char) => char.charCodeAt(0))

/** Standard MIDI File of the score, for the SoundFont player (and for any MIDI software). */
export function toMidi(score: Score, options: Partial<PlaybackOptions> = {}): Uint8Array {
  const performance = performScore(score, options)
  const endTick = ticks(performance.length)

  const conductor = new TrackWriter()
  conductor.text(0, 0x03, score.title)
  conductor.meta(0, 0x51, uint32(Math.round(60_000_000 / performance.tempo)).slice(1))
  score.measures.forEach((info, index) => {
    const previous = score.measures[index - 1]
    const tick = ticks(performance.measureStarts[index])
    if (!previous || previous.time.beats !== info.time.beats || previous.time.beatType !== info.time.beatType) {
      conductor.meta(tick, 0x58, [info.time.beats, Math.log2(info.time.beatType), 24, 8])
    }
    if (!previous || previous.key.fifths !== info.key.fifths || previous.key.mode !== info.key.mode) {
      conductor.meta(tick, 0x59, [info.key.fifths & 0xff, info.key.mode === 'minor' ? 1 : 0])
    }
  })

  const tracks = performance.parts.map((part) => {
    const track = new TrackWriter()
    const channel = part.channel
    track.text(0, 0x03, part.name)
    track.add(0, Order.Meta, [0xc0 | channel, part.program])
    track.add(0, Order.Meta, [0xb0 | channel, 7, 100]) // volume
    track.add(0, Order.Meta, [0xb0 | channel, 91, 40]) // reverb
    for (const note of part.notes) {
      const on = ticks(note.start)
      const off = Math.max(on + 1, ticks(note.end))
      track.add(on, Order.NoteOn, [0x90 | channel, note.key, note.velocity])
      track.add(off, Order.NoteOff, [0x80 | channel, note.key, 0])
    }
    return track
  })

  const header = [...ascii('MThd'), ...uint32(6), ...uint16(1), ...uint16(1 + tracks.length), ...uint16(PPQ)]
  return new Uint8Array([...header, ...conductor.encode(endTick), ...tracks.flatMap((track) => track.encode(endTick))])
}
