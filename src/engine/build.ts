/**
 * Small internal builder used to write scores in code (test score, unit tests).
 * It is not the agent tool layer: the typed tools of milestone 2 will be built on the engine model.
 * Measure numbers in this API are 1-based, as printed on the score.
 */
import { fillMeasure } from './measure'
import { addStaff as addStaffOperation } from './ops/addStaff'
import { measureLength } from './model/duration'
import { compare, equals, type Fraction, toString } from './model/fraction'
import { newId } from './model/ids'
import { parsePitch } from './model/pitch'
import { addVoice } from './ops/timeline'
import { MAX_VOICES, measureOnsets, setVoiceEvents, trimVoices } from './voices'
import type {
  Anchor,
  Articulation,
  Dynamic,
  DynamicMark,
  Event,
  KeySignature,
  NoteEvent,
  NoteValue,
  Ornament,
  Score,
  Spanner,
  Staff,
  StaffMeasure,
  TimeSignature,
  TupletRef,
} from './model/types'

export type OrnamentSpec =
  { type: 'trill'; auxiliary?: string } | { type: 'mordent' } | { type: 'inverted-mordent' } | { type: 'turn' }

export interface NoteSpec {
  kind: 'note'
  pitches: string[]
  value: NoteValue
  dots?: number
  /** Tie every head of this note to the same pitch in the next event. */
  tie?: boolean
  articulations?: Articulation[]
  ornament?: OrnamentSpec
  tremolo?: number
}

export interface RestSpec {
  kind: 'rest'
  value: NoteValue
  dots?: number
  hidden?: boolean
}

export interface TupletSpec {
  kind: 'tuplet'
  actual: number
  normal: number
  events: (NoteSpec | RestSpec)[]
}

export type EventSpec = NoteSpec | RestSpec | TupletSpec

type NoteOptions = Omit<NoteSpec, 'kind' | 'pitches' | 'value'>

/** A note, or a chord when several pitches are given. */
export function note(pitch: string | string[], value: NoteValue, options: NoteOptions = {}): NoteSpec {
  return { kind: 'note', pitches: Array.isArray(pitch) ? pitch : [pitch], value, ...options }
}

export function rest(value: NoteValue, dots = 0, options: { hidden?: boolean } = {}): RestSpec {
  return { kind: 'rest', value, dots, ...(options.hidden ? { hidden: true } : {}) }
}

export function tuplet(actual: number, normal: number, events: (NoteSpec | RestSpec)[]): TupletSpec {
  return { kind: 'tuplet', actual, normal, events }
}

export const triplet = (events: (NoteSpec | RestSpec)[]): TupletSpec => tuplet(3, 2, events)

export function createScore(options: {
  title: string
  key: KeySignature
  time: TimeSignature
  measureCount: number
}): Score {
  return {
    title: options.title,
    nextId: 1,
    measures: Array.from({ length: options.measureCount }, () => ({
      key: { ...options.key },
      time: { ...options.time },
    })),
    staves: [],
    spanners: [],
  }
}

/** Adds a staff at the bottom of the score, filled with whole-measure rests. */
export function addStaff(score: Score, instrumentKey: string, options: { name?: string } = {}): Staff {
  return addStaffOperation(score, { instrument: instrumentKey, name: options.name }).staff
}

/** Adds an instrument and returns all its staves, top to bottom (two for a piano). */
export function addInstrument(score: Score, instrumentKey: string, options: { name?: string } = {}): Staff[] {
  return addStaffOperation(score, { instrument: instrumentKey, name: options.name }).staves
}

function buildOrnament(spec: OrnamentSpec): Ornament {
  if (spec.type === 'trill') {
    return spec.auxiliary ? { type: 'trill', auxiliary: parsePitch(spec.auxiliary) } : { type: 'trill' }
  }
  return { type: spec.type }
}

function buildEvent(score: Score, spec: NoteSpec | RestSpec, tupletRef?: TupletRef): Event {
  const base = { id: newId(score, 'e'), value: spec.value, dots: spec.dots ?? 0 }
  const withTuplet = tupletRef ? { ...base, tuplet: tupletRef } : base
  if (spec.kind === 'rest') return { kind: 'rest', ...withTuplet, ...(spec.hidden ? { hidden: true } : {}) }
  const event: NoteEvent = {
    kind: 'note',
    ...withTuplet,
    heads: spec.pitches.map((name) => ({
      id: newId(score, 'n'),
      pitch: parsePitch(name),
      tieToNext: spec.tie ?? false,
    })),
    articulations: spec.articulations ?? [],
  }
  if (spec.ornament) event.ornament = buildOrnament(spec.ornament)
  if (spec.tremolo) event.tremolo = spec.tremolo
  return event
}

function getMeasure(score: Score, staff: Staff, measureNumber: number): StaffMeasure {
  const measure = staff.measures[measureNumber - 1]
  if (!measure || !score.measures[measureNumber - 1]) {
    throw new Error(`Measure ${measureNumber} does not exist (score has ${score.measures.length})`)
  }
  return measure
}

/**
 * Replaces the content of a measure (of one voice, 1 by default) and completes it with rests.
 * Returns the written events (without the filling rests), in order.
 */
export function writeMeasure(
  score: Score,
  staff: Staff,
  measureNumber: number,
  specs: EventSpec[],
  options: { voice?: number } = {},
): Event[] {
  const measure = getMeasure(score, staff, measureNumber)
  const written: Event[] = []
  for (const spec of specs) {
    if (spec.kind === 'tuplet') {
      const ref: TupletRef = { id: newId(score, 't'), actual: spec.actual, normal: spec.normal }
      for (const inner of spec.events) written.push(buildEvent(score, inner, ref))
    } else {
      written.push(buildEvent(score, spec))
    }
  }
  const voice = (options.voice ?? 1) - 1
  if (voice < 0 || voice >= MAX_VOICES) throw new Error(`Voice ${voice + 1} is not between 1 and ${MAX_VOICES}`)
  addVoice(score, measure, voice)
  setVoiceEvents(measure, voice, fillMeasure(score, written, score.measures[measureNumber - 1].time))
  trimVoices(measure)
  return written
}

export function addSlur(score: Score, staff: Staff, start: Event, end: Event): Spanner {
  const slur: Spanner = { kind: 'slur', id: newId(score, 's'), staffId: staff.id, start: start.id, end: end.id }
  score.spanners.push(slur)
  return slur
}

/** Positions where a direction can be attached: event onsets and the end of the measure. */
function checkAnchor(score: Score, staff: Staff, measureNumber: number, offset: Fraction): void {
  const measure = getMeasure(score, staff, measureNumber)
  const end = measureLength(score.measures[measureNumber - 1].time)
  const valid = [...measureOnsets(measure), end].some((onset) => equals(onset, offset))
  if (!valid || compare(offset, end) > 0) {
    throw new Error(`Offset ${toString(offset)} is not an event onset in measure ${measureNumber} of ${staff.name}`)
  }
}

export function addDynamic(
  score: Score,
  staff: Staff,
  measureNumber: number,
  offset: Fraction,
  mark: DynamicMark,
): Dynamic {
  checkAnchor(score, staff, measureNumber, offset)
  const dynamic: Dynamic = { id: newId(score, 'd'), mark, offset }
  getMeasure(score, staff, measureNumber).dynamics.push(dynamic)
  return dynamic
}

export function addHairpin(
  score: Score,
  staff: Staff,
  type: 'crescendo' | 'diminuendo',
  start: { measureNumber: number; offset: Fraction },
  end: { measureNumber: number; offset: Fraction },
): Spanner {
  checkAnchor(score, staff, start.measureNumber, start.offset)
  checkAnchor(score, staff, end.measureNumber, end.offset)
  const toAnchor = (point: { measureNumber: number; offset: Fraction }): Anchor => ({
    measure: point.measureNumber - 1,
    offset: point.offset,
  })
  const hairpin: Spanner = {
    kind: 'hairpin',
    id: newId(score, 's'),
    staffId: staff.id,
    type,
    start: toAnchor(start),
    end: toAnchor(end),
  }
  score.spanners.push(hairpin)
  return hairpin
}

/** Extends the trill of `start` with a wavy line up to `end` (inclusive). */
export function setTrillLine(start: Event, end: Event): void {
  if (start.kind !== 'note' || start.ornament?.type !== 'trill') {
    throw new Error(`Event ${start.id} has no trill`)
  }
  start.ornament.lineEnd = end.id
}
