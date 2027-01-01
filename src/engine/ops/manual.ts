/**
 * Operations of the manual commands (radial menu, keyboard shortcuts): run on the selection without
 * the model. Unlike the tools' errors, read by the model in English, their errors are read by the
 * person, in French.
 */
import { dottedLength, eventLength, measureLength, NOTE_VALUES } from '../model/duration'
import { restValuesToFill } from '../measure'
import { add, compare, div, equals, type Fraction, frac, isZero, mul, sub, sum, ZERO } from '../model/fraction'
import { newId } from '../model/ids'
import { chromaticNeighbor, enharmonicPitch, midiNumber, samePitch, spellMidi, transposeOctaves } from '../model/pitch'
import type { Event, NoteHead, NoteValue, Pitch, RestEvent, Score, Staff, TupletRef } from '../model/types'
import { EngineError, type OpResult } from './errors'
import { changedIdsOf } from './insertNotes'
import { centerMidi, rangeWarnings } from './pitches'
import { type ResolvedSelection, resolveSelection, type SelectedEvent, type SelectionInput } from './selection'
import { ensureMeasureCount, lengthIn, writeEvents } from './timeline'
import {
  MAX_VOICES,
  measureVoices,
  setVoiceEvents,
  tidyRests,
  trimVoices,
  untieDangling,
  voiceChain,
  voiceEvents,
} from '../voices'
import { collapseRests } from './delete'
import { findStaff } from './staves'

/** An event of a staff with its measure index and its offset in the measure. */
export interface Placed {
  event: Event
  measure: number
  start: Fraction
}

/** One voice of one staff: the commands below work on each voice of the selection on its own. */
export interface Lane {
  staff: Staff
  /** 0-based. */
  voice: number
  /** The selected events of this voice, in order. */
  selected: SelectedEvent[]
}

/** The voices of the selection, staff after staff, each with its selected events. */
export function lanesOf(selection: ResolvedSelection): Lane[] {
  const lanes = new Map<string, Lane>()
  for (const entry of selection.events) {
    const key = `${entry.staff.id}/${entry.voice}`
    const lane = lanes.get(key) ?? { staff: entry.staff, voice: entry.voice, selected: [] }
    lane.selected.push(entry)
    lanes.set(key, lane)
  }
  const order = (lane: Lane) => selection.staves.indexOf(lane.staff) * MAX_VOICES + lane.voice
  return [...lanes.values()].sort((a, b) => order(a) - order(b))
}

/** The staff's name, with the voice when it is not the first ("Piano main droite, voix 2"). */
export const laneName = (lane: Pick<Lane, 'staff' | 'voice'>) =>
  lane.voice > 0 ? `${lane.staff.name}, voix ${lane.voice + 1}` : lane.staff.name

/**
 * The events of one voice of a staff, in order. A measure without the voice counts as a
 * whole-measure rest (not in the score: it is never written as such, only its place is).
 */
export function placedEvents(score: Score, lane: Pick<Lane, 'staff' | 'voice'>): Placed[] {
  const list: Placed[] = []
  lane.staff.measures.forEach((measure, index) => {
    const len = measureLength(score.measures[index].time)
    let start = ZERO
    const events = voiceEvents(measure, lane.voice) ?? [
      { kind: 'rest', id: `${measure.id}-v${lane.voice + 1}`, value: 'whole', dots: 0, fullMeasure: true },
    ]
    for (const event of events) {
      list.push({ event, measure: index, start })
      start = add(start, lengthIn(event, len))
    }
  })
  return list
}

/** The head of `event` with this pitch, if any. */
const headOf = (event: Event | undefined, pitch: Pitch): NoteHead | undefined =>
  event?.kind === 'note' ? event.heads.find((head) => samePitch(head.pitch, pitch)) : undefined

/** A note head and the heads tied to it, before and after: they sound as one note and move together. */
export function tieChain(flat: Placed[], index: number, head: NoteHead): { head: NoteHead; placed: Placed }[] {
  const chain = [{ head, placed: flat[index] }]
  for (let i = index - 1; i >= 0; i--) {
    const previous = headOf(flat[i].event, head.pitch)
    if (!previous?.tieToNext) break
    chain.unshift({ head: previous, placed: flat[i] })
  }
  let current = head
  for (let i = index + 1; i < flat.length && current.tieToNext; i++) {
    const next = headOf(flat[i].event, head.pitch)
    if (!next) break
    chain.push({ head: next, placed: flat[i] })
    current = next
  }
  return chain
}

export interface MovePitchesParams {
  selection: SelectionInput
  /** semitone: chromatic, spelled in the key (sharp going up, flat going down); octave: same spelling. */
  by: 'semitone' | 'octave'
  direction: 1 | -1
}

export interface MovePitchesResult extends OpResult {
  /** The new pitch of each note moved, once for notes tied together. */
  pitches: Pitch[]
}

/** Moves the selected notes (and the notes tied to them) by a semitone or an octave. */
export function movePitches(score: Score, params: MovePitchesParams): MovePitchesResult {
  const result = rewritePitches(score, params.selection, (pitch, measure) =>
    params.by === 'octave'
      ? transposeOctaves(pitch, params.direction)
      : chromaticNeighbor(pitch, params.direction, score.measures[measure].key),
  )
  return {
    ...result,
    summary: `Moved ${result.changedIds.length} note head(s) ${params.direction > 0 ? 'up' : 'down'} by a ${params.by}`,
  }
}

/** Writes each selected note (and the notes tied to it) under its other name: F♯ ↔ G♭ (`enharmonicPitch`). */
export function respellEnharmonic(score: Score, params: { selection: SelectionInput }): MovePitchesResult {
  const result = rewritePitches(score, params.selection, (pitch) => enharmonicPitch(pitch), false)
  return { ...result, summary: `Respelled ${result.changedIds.length} note head(s) enharmonically` }
}

/**
 * Gives each selected note head a new pitch, the same along its chain of ties; the written auxiliary of a
 * trill moves with its note (`trill`), unless only the name changes.
 */
function rewritePitches(
  score: Score,
  input: SelectionInput,
  move: (pitch: Pitch, measure: number) => Pitch,
  trill = true,
): Omit<MovePitchesResult, 'summary'> {
  const selection = resolveSelection(score, input)
  const moved = new Set<NoteHead>()
  const pitches: Pitch[] = []
  const touched = new Map<Staff, Set<Event>>()
  const flats = new Map(lanesOf(selection).map((lane) => [`${lane.staff.id}/${lane.voice}`, placedEvents(score, lane)]))

  for (const { staff, event, heads, voice } of selection.events) {
    if (event.kind !== 'note') continue
    const flat = flats.get(`${staff.id}/${voice}`)!
    const index = flat.findIndex((placed) => placed.event === event)
    for (const target of heads ?? event.heads) {
      if (moved.has(target)) continue
      const chain = tieChain(flat, index, target)
      const to = move(target.pitch, chain[0].placed.measure)
      pitches.push(to)
      for (const link of chain) {
        if (moved.has(link.head)) continue
        link.head.pitch = { ...to }
        moved.add(link.head)
        const events = touched.get(staff) ?? new Set()
        events.add(link.placed.event)
        touched.set(staff, events)
      }
    }
    if (trill && event.ornament?.type === 'trill' && event.ornament.auxiliary) {
      event.ornament.auxiliary = move(event.ornament.auxiliary, flat[index].measure)
    }
  }
  if (moved.size === 0) throw new EngineError('La sélection ne contient aucune note (seulement des silences).')
  const warnings = [...touched].flatMap(([staff, events]) => rangeWarnings(staff, [...events]))
  return { pitches, changedIds: [...moved].map((head) => head.id), warnings }
}

/**
 * How a change of length treats what follows: `insert` moves it later (or earlier) up to the next
 * rests, which shrink (or grow); `overwrite` writes over it (or leaves rests).
 */
export type WriteMode = 'insert' | 'overwrite'

// Positions on a staff, from the start of the score: the operations below lay out their events there.

export function measureStart(score: Score, index: number): Fraction {
  let total = ZERO
  for (let i = 0; i < index; i++) total = add(total, measureLength(score.measures[i].time))
  return total
}

export const startOf = (score: Score, placed: Placed) => add(measureStart(score, placed.measure), placed.start)
export const endOf = (score: Score, placed: Placed) =>
  add(startOf(score, placed), lengthIn(placed.event, measureLength(score.measures[placed.measure].time)))
export const staffEnd = (score: Score) => measureStart(score, score.measures.length)

/** The measure and offset of a position; measures are added past the end of the score. */
export function positionAt(score: Score, at: Fraction): { measure: number; offset: Fraction } {
  let start = ZERO
  for (let index = 0; ; index++) {
    ensureMeasureCount(score, index + 1)
    const end = add(start, measureLength(score.measures[index].time))
    if (compare(at, end) < 0) return { measure: index, offset: sub(at, start) }
    start = end
  }
}

/** Rests from one position to a later one, measure by measure. */
export function restsBetween(score: Score, from: Fraction, to: Fraction): Event[] {
  const rests: Event[] = []
  if (compare(from, to) >= 0) return rests
  let { measure, offset } = positionAt(score, from)
  let at = from
  while (compare(at, to) < 0) {
    ensureMeasureCount(score, measure + 1)
    const len = measureLength(score.measures[measure].time)
    const room = sub(len, offset)
    const end = compare(sub(to, at), room) < 0 ? add(offset, sub(to, at)) : len
    for (const value of restValuesToFill(offset, end))
      rests.push({ kind: 'rest', id: newId(score, 'e'), value, dots: 0 })
    at = add(at, sub(end, offset))
    measure += 1
    offset = ZERO
  }
  return rests
}

/** Whether a note sounds somewhere between two positions (it would be written over). */
export function notesBetween(score: Score, flat: Placed[], from: Fraction, to: Fraction): boolean {
  return flat.some(
    (placed) =>
      placed.event.kind === 'note' &&
      compare(startOf(score, placed), to) < 0 &&
      compare(endOf(score, placed), from) > 0,
  )
}

/**
 * The events after `from` pushed later by `length`: up to the plain rests that absorb it (they are
 * left out: the rewrite shortens or removes them). Without such rests, the staff runs on.
 */
export function pushedEvents(score: Score, flat: Placed[], from: number, length: Fraction): Event[] {
  let remaining = length
  const moved: Event[] = []
  for (let i = from; i < flat.length && !isZero(remaining); i++) {
    const { event, measure } = flat[i]
    if (event.kind === 'rest' && !event.tuplet) {
      const len = lengthIn(event, measureLength(score.measures[measure].time))
      remaining = compare(len, remaining) <= 0 ? sub(remaining, len) : ZERO
    } else {
      moved.push(event)
    }
  }
  return moved
}

/** The events after `from` pulled earlier: up to the next plain rest, which grows (`until`: its start). */
function pulledEvents(score: Score, flat: Placed[], from: number): { moved: Event[]; until: Fraction } {
  const moved: Event[] = []
  for (let i = from; i < flat.length; i++) {
    const { event } = flat[i]
    if (event.kind === 'rest' && !event.tuplet) return { moved, until: startOf(score, flat[i]) }
    moved.push(event)
  }
  return { moved, until: staffEnd(score) }
}

/** An event to move elsewhere: a whole-measure rest becomes plain rests of its length. */
function movable(score: Score, placed: Placed): Event[] {
  const { event, measure } = placed
  if (event.kind !== 'rest' || !event.fullMeasure) return [event]
  return restValuesToFill(ZERO, measureLength(score.measures[measure].time)).map((value): Event => ({
    kind: 'rest',
    id: newId(score, 'e'),
    value,
    dots: 0,
  }))
}

/**
 * Writes events from a position, with the errors in French: `verb` names the command ("Insertion",
 * "Durée", "Décalage"). Returns the placed events, each with the written event it comes from.
 */
export function writeAt(
  score: Score,
  lane: Pick<Lane, 'staff' | 'voice'>,
  at: Fraction,
  events: Event[],
  verb: string,
): { placed: Event[]; source: Map<Event, Event> } {
  const { measure, offset } = positionAt(score, at)
  let placed: Event[]
  try {
    placed = writeEvents(score, lane.staff, measure, offset, events, lane.voice).placed
  } catch (error) {
    const where = `${verb} impossible sur ${laneName(lane)}, mesure ${measure + 1}`
    if (error instanceof EngineError && /crosses the barline/.test(error.message)) {
      throw new EngineError(
        `${where} : un n-olet passerait une barre de mesure. Choisissez une valeur ou une place qui le garde dans sa mesure.`,
      )
    }
    if (error instanceof EngineError && /tuplet/i.test(error.message)) {
      throw new EngineError(
        `${where} : un n-olet serait coupé. Sélectionnez tout le n-olet, ou choisissez une autre valeur.`,
      )
    }
    if (error instanceof EngineError) throw new EngineError(`${where} : ${error.message}`)
    throw error
  }
  untieDangling(lane.staff, lane.voice)
  // A note split at a barline: its first part keeps the id, the next parts follow it.
  const byId = new Map(events.map((event) => [event.id, event]))
  const source = new Map<Event, Event>()
  let current: Event | undefined
  for (const part of placed) {
    current = byId.get(part.id) ?? current
    if (current) source.set(part, current)
  }
  return { placed, source }
}

/** Rests that cannot be laid out between two positions (off the grid of the rests): a French error. */
function restsOrFail(score: Score, staff: Staff, from: Fraction, to: Fraction, verb: string): Event[] {
  try {
    return restsBetween(score, from, to)
  } catch {
    throw new EngineError(
      `${verb} impossible sur ${staff.name} : la place laissée ne se remplit pas de silences simples (après un n-olet ?).`,
    )
  }
}

export interface InsertEventParams {
  selection: SelectionInput
  /** Before the first selected event of each staff, or after the last one. */
  where: 'before' | 'after'
  rest: boolean
  value: NoteValue
  dots?: number
  /** insert (default): what follows moves later; overwrite: the new event is written over its neighbour. */
  mode?: WriteMode
}

export interface InsertEventResult extends OpResult {
  /** Ids of the inserted notes or rests (first part when split at a barline): the new selection. */
  inserted: string[]
  /** The pitch of each inserted note. */
  pitches: Pitch[]
  /** Notes were written over (overwrite mode). */
  overwrote: boolean
}

/** Pitch of a note to insert: the selected note next to it, else the nearest note, else the instrument's center. */
function referencePitch(score: Score, staff: Staff, flat: Placed[], selected: SelectedEvent[], where: string): Pitch {
  const notes = selected.filter((entry) => entry.event.kind === 'note')
  const chosen = where === 'before' ? notes[0] : notes.at(-1)
  if (chosen && chosen.event.kind === 'note') {
    if (chosen.head) return { ...chosen.head.pitch }
    const top = chosen.event.heads.reduce((a, b) => (midiNumber(b.pitch) > midiNumber(a.pitch) ? b : a))
    return { ...top.pitch }
  }
  const anchor = flat.findIndex((placed) => placed.event === selected[0]?.event)
  const order = [...flat.slice(0, Math.max(anchor, 0)).reverse(), ...flat.slice(Math.max(anchor, 0))]
  const near = order.find((placed) => placed.event.kind === 'note')
  if (near && near.event.kind === 'note') return { ...near.event.heads.at(-1)!.pitch }
  return spellMidi(centerMidi(staff), score.measures[selected[0]?.measure ?? 0].key)
}

/**
 * Where to insert on a staff: before the first selected event or after the last one, moved out of a
 * tie chain or a tuplet so that the new event does not cut them. Returns an index into `flat`
 * (flat.length: after the end of the staff).
 */
export function insertionIndex(flat: Placed[], selected: SelectedEvent[], where: 'before' | 'after'): number {
  if (where === 'before') {
    let index = flat.findIndex((placed) => placed.event === selected[0].event)
    while (index > 0) {
      const previous = flat[index - 1].event
      const current = flat[index].event
      const sameTuplet = !!current.tuplet && previous.tuplet?.id === current.tuplet.id
      if (!tiedTo(previous, current) && !sameTuplet) break
      index -= 1
    }
    return index
  }
  let index = flat.findIndex((placed) => placed.event === selected.at(-1)!.event)
  while (index < flat.length - 1) {
    const current = flat[index].event
    const next = flat[index + 1].event
    const sameTuplet = !!current.tuplet && next.tuplet?.id === current.tuplet.id
    if (!tiedTo(current, next) && !sameTuplet) break
    index += 1
  }
  return index + 1
}

/**
 * Inserts a note or a rest next to the selection, on each selected staff. In insert mode, what
 * follows moves later, up to the first rests, which shrink to make room: the next measures stay in
 * place when there is a rest to absorb the new event, otherwise the staff runs on and the score gets
 * new measures. In overwrite mode, the new event is written over what follows (after) or precedes
 * (before) the selection.
 */
export function insertEvent(score: Score, params: InsertEventParams): InsertEventResult {
  const selection = resolveSelection(score, params.selection)
  const mode = params.mode ?? 'insert'
  const inserted: string[] = []
  const changed: string[] = []
  const pitches: Pitch[] = []
  const warnings: string[] = []
  let overwrote = false
  for (const lane of lanesOf(selection)) {
    const { staff, selected } = lane
    if (selected.length === 0) continue
    const flat = placedEvents(score, lane)
    const index = insertionIndex(flat, selected, params.where)
    const point = index < flat.length ? startOf(score, flat[index]) : staffEnd(score)

    const base = { id: newId(score, 'e'), value: params.value, dots: params.dots ?? 0 }
    let event: Event
    if (params.rest) {
      event = { kind: 'rest', ...base }
    } else {
      const pitch = referencePitch(score, staff, flat, selected, params.where)
      pitches.push(pitch)
      event = { kind: 'note', ...base, heads: [{ id: newId(score, 'n'), pitch, tieToNext: false }], articulations: [] }
    }
    const length = eventLength(event)

    let at = point
    let events: Event[] = [event]
    if (mode === 'overwrite') {
      if (params.where === 'before') at = sub(point, length)
      if (compare(at, ZERO) < 0) {
        throw new EngineError(`Pas de place avant la sélection sur ${laneName(lane)} : elle est au début de la portée.`)
      }
      overwrote = notesBetween(score, flat, at, add(at, length)) || overwrote
    } else {
      events = [event, ...pushedEvents(score, flat, index, length)]
    }
    const { placed, source } = writeAt(score, lane, at, events, 'Insertion')
    const parts = placed.filter((part) => source.get(part) === event)
    inserted.push(...changedIdsOf(parts.slice(0, 1)))
    changed.push(...changedIdsOf(parts))
    warnings.push(...rangeWarnings(staff, parts))
  }
  if (inserted.length === 0) throw new EngineError('Rien de sélectionné où insérer.')
  return {
    inserted,
    pitches,
    overwrote,
    changedIds: changed,
    warnings,
    summary: `Inserted a ${params.rest ? 'rest' : 'note'} (${params.value}) ${params.where} the selection`,
  }
}

/** Two events of a staff tied together (some head of `a` tied to the same pitch in `b`). */
function tiedTo(a: Event, b: Event): boolean {
  return a.kind === 'note' && a.heads.some((head) => head.tieToNext && !!headOf(b, head.pitch))
}

/**
 * A note or rest as the person sees it: one event, or the events of a tie chain (they sound as one
 * note), as a range of indexes into the staff's events.
 */
interface Unit {
  first: number
  last: number
  /** The selected heads (single heads of chords), on the first event of the unit. */
  heads?: Pitch[]
}

function unitAt(flat: Placed[], index: number): Unit {
  let first = index
  while (first > 0 && tiedTo(flat[first - 1].event, flat[first].event)) first -= 1
  let last = index
  while (last < flat.length - 1 && tiedTo(flat[last].event, flat[last + 1].event)) last += 1
  return { first, last }
}

/** The selected units of a staff, in order, once each. */
function selectedUnits(flat: Placed[], selected: SelectedEvent[]): Unit[] {
  const units = new Map<number, Unit>()
  for (const entry of selected) {
    const index = flat.findIndex((placed) => placed.event === entry.event)
    if (index < 0) continue
    const unit = unitAt(flat, index)
    const known = units.get(unit.first)
    // Single heads of a chord stay single; a whole event selected makes it the whole chord.
    const heads = entry.heads && [...(known?.heads ?? []), ...entry.heads.map((head) => head.pitch)]
    units.set(unit.first, { ...unit, heads: known && !known.heads ? undefined : heads })
  }
  return [...units.values()].sort((a, b) => a.first - b.first)
}

/** Sounding length of a unit, a whole-measure rest filling its measure. */
function unitLength(score: Score, flat: Placed[], unit: Unit): Fraction {
  return sub(endOf(score, flat[unit.last]), startOf(score, flat[unit.first]))
}

export interface Duration {
  value: NoteValue
  dots: number
}

/** The value of a unit: the single value (dotted or not) of its length, else that of its first event. */
function unitDuration(score: Score, flat: Placed[], unit: Unit): Duration {
  const length = unitLength(score, flat, unit)
  for (const value of NOTE_VALUES) {
    for (const dots of [0, 1, 2]) {
      if (compare(dottedLength(value, dots), length) === 0) return { value, dots }
    }
  }
  const { value, dots } = flat[unit.first].event
  return { value, dots }
}

/** The durations of the selected notes and rests (a tied note once), and whether they are all rests. */
export function selectionDurations(score: Score, input: SelectionInput): { durations: Duration[]; rests: boolean } {
  const selection = resolveSelection(score, input)
  const durations: Duration[] = []
  for (const lane of lanesOf(selection)) {
    const flat = placedEvents(score, lane)
    for (const unit of selectedUnits(flat, lane.selected)) {
      durations.push(unitDuration(score, flat, unit))
    }
  }
  return { durations, rests: selection.events.every((entry) => entry.event.kind === 'rest') }
}

/** What a change of length did to its surroundings, for the summary. */
export interface TimeEffects {
  /** Notes were written over. */
  overwrote: boolean
  /** Rests were left where the selection was. */
  leftRests: boolean
  /** What follows moved later (insert mode). */
  pushed: boolean
  /** What follows moved earlier (insert mode). */
  pulled: boolean
}

const noEffects = (): TimeEffects => ({ overwrote: false, leftRests: false, pushed: false, pulled: false })

export interface ChangeDurationParams {
  selection: SelectionInput
  /** A new value for each selected note and rest, or a dot added to each (removed when all have one). */
  change: { value: NoteValue } | { dot: true }
  /** overwrite (default): longer writes over what follows, shorter leaves rests; insert: what follows moves. */
  mode?: WriteMode
}

export interface ChangeDurationResult extends OpResult, TimeEffects {
  /** The ids to keep selected: the selected heads or rests, on the first part of a tied note. */
  selected: string[]
  /** The new durations, one per note or rest. */
  durations: Duration[]
  /** For a dot: added (true) or removed (false). */
  dotted?: boolean
}

/** A unit as written again with its new duration: the first event, not tied, outside any tuplet. */
export function rewritten(event: Event, duration: Duration): Event {
  if (event.kind === 'rest') return { kind: 'rest', id: event.id, ...duration }
  const copy = structuredClone(event)
  copy.value = duration.value
  copy.dots = duration.dots
  delete copy.tuplet
  copy.heads.forEach((head) => (head.tieToNext = false))
  return copy
}

/**
 * Changes the duration of the selected notes and rests. A tied note is one note. Selected notes and
 * rests that follow each other are written again one after the other from where the first started.
 * Overwrite mode: longer, they write over what follows (a note partly covered leaves a rest);
 * shorter, rests fill the rest of their former place. Insert mode: what follows moves later or
 * earlier, up to the next rests. A tuplet changes only as a whole.
 */
export function changeDuration(score: Score, params: ChangeDurationParams): ChangeDurationResult {
  const selection = resolveSelection(score, params.selection)
  const mode = params.mode ?? 'overwrite'
  const selected: string[] = []
  const durations: Duration[] = []
  const changed: string[] = []
  const warnings: string[] = []
  const effects = noEffects()

  // The dot: added to every unit, unless all have one already.
  let dotted: boolean | undefined
  if ('dot' in params.change) {
    const current = selectionDurations(score, params.selection).durations
    dotted = !current.every((duration) => duration.dots > 0)
  }

  for (const lane of lanesOf(selection)) {
    const { staff } = lane
    const initial = placedEvents(score, lane)
    // Units by the ids of their events: a unit overwritten by an earlier one is dropped.
    const queue = selectedUnits(initial, lane.selected).map((unit) => ({
      ids: initial.slice(unit.first, unit.last + 1).map((placed) => placed.event.id),
      heads: unit.heads,
    }))
    while (queue.length > 0) {
      const flat = placedEvents(score, lane)
      const indexOf = (id: string) => flat.findIndex((placed) => placed.event.id === id)
      const alive = (ids: string[]) => ids.every((id) => indexOf(id) >= 0)
      while (queue.length > 0 && !alive(queue[0].ids)) queue.shift()
      if (queue.length === 0) break
      // A run: units that follow each other with nothing in between.
      const run = [queue.shift()!]
      while (
        queue.length > 0 &&
        alive(queue[0].ids) &&
        indexOf(queue[0].ids[0]) === indexOf(run.at(-1)!.ids.at(-1)!) + 1
      ) {
        run.push(queue.shift()!)
      }
      const first = indexOf(run[0].ids[0])
      const last = indexOf(run.at(-1)!.ids.at(-1)!)
      const start = startOf(score, flat[first])
      const oldEnd = endOf(score, flat[last])

      const written: Event[] = []
      for (const unit of run) {
        const range = { first: indexOf(unit.ids[0]), last: indexOf(unit.ids.at(-1)!) }
        const current = unitDuration(score, flat, range)
        const duration: Duration =
          'value' in params.change
            ? { value: params.change.value, dots: 0 }
            : { value: current.value, dots: dotted ? Math.max(current.dots, 1) : 0 }
        const event = rewritten(flat[range.first].event, duration)
        written.push(event)
        durations.push(duration)
        if (event.kind === 'rest') selected.push(event.id)
        else {
          const heads = unit.heads?.flatMap((pitch) => headOf(event, pitch) ?? []) ?? []
          selected.push(...(heads.length > 0 ? heads : event.heads).map((head) => head.id))
        }
      }
      const newEnd = add(
        start,
        written.reduce((total, event) => add(total, eventLength(event)), ZERO),
      )
      const events = [
        ...written,
        ...following(score, staff, flat, last + 1, { oldEnd, newEnd }, mode, 'Durée', effects),
      ]
      const { placed, source } = writeAt(score, lane, start, events, 'Durée')
      const parts = placed.filter((part) => written.includes(source.get(part)!))
      changed.push(...changedIdsOf(parts))
      warnings.push(...rangeWarnings(staff, parts))
    }
  }
  if (durations.length === 0) throw new EngineError('Rien de sélectionné dont changer la durée.')
  return {
    selected,
    durations,
    ...effects,
    ...(dotted === undefined ? {} : { dotted }),
    changedIds: changed,
    warnings,
    summary: `Changed the duration of ${durations.length} note(s) or rest(s)`,
  }
}

export interface NudgeParams {
  selection: SelectionInput
  /** Later (1) or earlier (-1). */
  direction: 1 | -1
  /** By how much: a note value. */
  value: NoteValue
  /** overwrite: the selection is written over its neighbours, rests where it was; insert: the rest of the staff moves too. */
  mode?: WriteMode
}

export interface NudgeResult extends OpResult, TimeEffects {
  /** The events moved, by the id of their first part. */
  moved: string[]
}

/**
 * Moves the selection later or earlier by a note value, on each staff: everything from its first
 * selected note or rest to its last one. Overwrite mode: it is written over what it reaches, and
 * rests fill the place it left. Insert mode: later, rests are inserted before it and what follows
 * moves too, up to the next rests; earlier, it writes over what precedes it and what follows moves
 * earlier with it, up to the next rest, which grows.
 */
export function nudge(score: Score, params: NudgeParams): NudgeResult {
  const selection = resolveSelection(score, params.selection)
  const mode = params.mode ?? 'overwrite'
  const length = dottedLength(params.value)
  const moved: string[] = []
  const changed: string[] = []
  const warnings: string[] = []
  const effects = noEffects()
  for (const lane of lanesOf(selection)) {
    const { staff } = lane
    const flat = placedEvents(score, lane)
    const units = selectedUnits(flat, lane.selected)
    if (units.length === 0) continue
    const first = units[0].first
    const last = units.at(-1)!.last
    const start = startOf(score, flat[first])
    const end = endOf(score, flat[last])
    const span = flat
      .slice(first, last + 1)
      .flatMap((placed) => movable(score, placed).map((event) => structuredClone(event)))

    let at: Fraction
    let events: Event[]
    if (params.direction > 0) {
      at = start
      events = [...restsOrFail(score, staff, start, add(start, length), 'Décalage'), ...span]
      if (mode === 'insert') {
        const pushed = pushedEvents(score, flat, last + 1, length)
        events.push(...pushed)
        if (pushed.length > 0) effects.pushed = true
      } else if (notesBetween(score, flat, end, add(end, length))) {
        effects.overwrote = true
      }
    } else {
      at = sub(start, length)
      if (compare(at, ZERO) < 0) {
        throw new EngineError(
          `Impossible de décaler plus tôt sur ${laneName(lane)} : la sélection est trop près du début.`,
        )
      }
      if (notesBetween(score, flat, at, start)) effects.overwrote = true
      events = [...span]
      if (mode === 'insert') {
        const { moved: pulled, until } = pulledEvents(score, flat, last + 1)
        events.push(...pulled, ...restsOrFail(score, staff, sub(until, length), until, 'Décalage'))
        if (pulled.length > 0) effects.pulled = true
      } else {
        events.push(...restsOrFail(score, staff, sub(end, length), end, 'Décalage'))
        effects.leftRests = true
      }
    }
    const { placed, source } = writeAt(score, lane, at, events, 'Décalage')
    const parts = placed.filter((part) => span.includes(source.get(part)!))
    moved.push(...span.flatMap((event) => (placed.some((part) => part.id === event.id) ? [event.id] : [])))
    changed.push(...changedIdsOf(parts))
    warnings.push(...rangeWarnings(staff, parts))
  }
  if (moved.length === 0) throw new EngineError('Rien de sélectionné à décaler.')
  return {
    moved,
    ...effects,
    changedIds: changed,
    warnings,
    summary: `Moved the selection ${params.direction > 0 ? 'later' : 'earlier'} by a ${params.value}`,
  }
}

/**
 * What follows a span whose end moves from `oldEnd` to `newEnd`: shorter, rests fill the gap
 * (overwrite) or what follows is pulled earlier up to the next rest (insert); longer, what follows
 * is written over (overwrite) or pushed later up to the next rests (insert). Returns the events to
 * write after the span.
 */
function following(
  score: Score,
  staff: Staff,
  flat: Placed[],
  after: number,
  ends: { oldEnd: Fraction; newEnd: Fraction },
  mode: WriteMode,
  verb: string,
  effects: TimeEffects,
): Event[] {
  const { oldEnd, newEnd } = ends
  if (compare(newEnd, oldEnd) < 0) {
    if (mode === 'insert') {
      const { moved, until } = pulledEvents(score, flat, after)
      if (moved.length > 0) effects.pulled = true
      else effects.leftRests = true
      return [...moved, ...restsOrFail(score, staff, sub(until, sub(oldEnd, newEnd)), until, verb)]
    }
    effects.leftRests = true
    return restsOrFail(score, staff, newEnd, oldEnd, verb)
  }
  if (compare(newEnd, oldEnd) > 0) {
    if (mode === 'insert') {
      const moved = pushedEvents(score, flat, after, sub(newEnd, oldEnd))
      if (moved.length > 0) effects.pushed = true
      return moved
    }
    if (notesBetween(score, flat, oldEnd, newEnd)) effects.overwrote = true
  }
  return []
}

/** The single (possibly dotted) value of a length, if there is one. */
export function durationOf(length: Fraction): Duration | undefined {
  for (const value of NOTE_VALUES) {
    for (const dots of [0, 1]) if (equals(dottedLength(value, dots), length)) return { value, dots }
  }
  return undefined
}

/** "triolet", "quintolet", "n-olet 11:8": the French name of a ratio. */
export function tupletName(actual: number, normal: number): string {
  const names: Record<string, string> = {
    '3:2': 'triolet',
    '2:3': 'duolet',
    '4:3': 'quartolet',
    '5:4': 'quintolet',
    '6:4': 'sextolet',
    '7:4': 'septolet',
  }
  return names[`${actual}:${normal}`] ?? `n-olet ${actual}:${normal}`
}

export interface MakeTupletParams {
  selection: SelectionInput
  /** `actual` notes in the time of `normal`, any ratio (3:2 triplet, 5:4, 11:8…). */
  actual: number
  normal: number
  /** For several notes, the time they free or take: overwrite (default) or insert. */
  mode?: WriteMode
}

export interface MakeTupletResult extends OpResult, TimeEffects {
  /** One note or rest divided (true), or the selected notes grouped. */
  divided: boolean
  /** Ids to select after: the first event of a divided note, else the same notes. */
  selected: string[]
  groups: number
}

/**
 * Makes tuplets from the selection, on each staff. One note or rest (a tied note counts as one) is
 * divided: a quarter becomes a triplet of eighths, the note first, then rests. Several notes and
 * rests (from the first selected to the last) keep their written values and become tuplets of
 * `actual` units of the shortest of them, one after the other: three eighths become a triplet in the
 * time of two; what that frees or takes follows the mode.
 */
export function makeTuplet(score: Score, params: MakeTupletParams): MakeTupletResult {
  const { actual, normal } = params
  if (
    !Number.isInteger(actual) ||
    !Number.isInteger(normal) ||
    actual < 2 ||
    normal < 1 ||
    actual > 64 ||
    normal > 64
  ) {
    throw new EngineError('Rapport de n-olet impossible : il faut deux nombres entiers, de 2 à 64 notes.')
  }
  if (actual === normal)
    throw new EngineError(`Un n-olet ${actual}:${normal} ne change rien : choisissez deux nombres différents.`)
  const name = tupletName(actual, normal)
  const selection = resolveSelection(score, params.selection)
  const mode = params.mode ?? 'overwrite'
  const effects = noEffects()
  const selected: string[] = []
  const changed: string[] = []
  const warnings: string[] = []
  let divided = false
  let groups = 0
  for (const lane of lanesOf(selection)) {
    const { staff } = lane
    const flat = placedEvents(score, lane)
    const units = selectedUnits(flat, lane.selected)
    if (units.length === 0) continue
    const first = units[0].first
    const last = units.at(-1)!.last
    if (flat.slice(first, last + 1).some((placed) => placed.event.tuplet)) {
      throw new EngineError(
        `${capital(name)} impossible sur ${laneName(lane)} : la sélection est déjà dans un n-olet (retirez-le d’abord).`,
      )
    }
    const start = startOf(score, flat[first])
    const oldEnd = endOf(score, flat[last])

    if (units.length === 1) {
      // One note or rest: divided into the tuplet.
      const length = sub(oldEnd, start)
      const each = durationOf(div(length, frac(normal)))
      if (!each) {
        throw new EngineError(
          `${capital(name)} impossible sur ${laneName(lane)} : cette durée ne se divise pas en ${normal} valeurs simples. ` +
            'Choisissez un autre rapport, ou sélectionnez les notes à grouper.',
        )
      }
      const tupletId = newId(score, 't')
      const ref = (): TupletRef => ({ id: tupletId, actual, normal })
      const head = rewritten(flat[first].event, each)
      const events: Event[] = [
        { ...head, tuplet: ref() },
        ...Array.from({ length: actual - 1 }, (): Event => ({
          kind: 'rest',
          id: newId(score, 'e'),
          ...each,
          tuplet: ref(),
        })),
      ]
      const { placed } = writeAt(score, lane, start, events, capital(name))
      divided = true
      groups += 1
      selected.push(...(head.kind === 'note' ? head.heads.map((h) => h.id) : [head.id]))
      changed.push(...changedIdsOf(placed))
      warnings.push(...rangeWarnings(staff, placed))
      continue
    }

    // Several: they keep their written values and are grouped by `actual` units of the shortest.
    const span = flat
      .slice(first, last + 1)
      .flatMap((placed) => movable(score, placed).map((event) => structuredClone(event)))
    const lengths = span.map((event) => dottedLength(event.value, event.dots))
    const unit = lengths.reduce((min, length) => (compare(length, min) < 0 ? length : min))
    const group = mul(unit, frac(actual))
    const total = sum(lengths)
    const count = div(total, group)
    const unitName = durationOf(unit)
    if (count.d !== 1) {
      const needed = unitName ? `${actual} ${valueWords(unitName)}` : `${actual} fois la plus courte`
      throw new EngineError(
        `${capital(name)} impossible sur ${laneName(lane)} : il faut ${needed} (ou un multiple) ; ` +
          'la sélection ne fait pas un compte juste.',
      )
    }
    // Each group: `actual` times its shortest value (as the validation counts it), none astride two.
    const astride = () =>
      new EngineError(
        `${capital(name)} impossible sur ${laneName(lane)} : une note serait à cheval sur deux n-olets. ` +
          'Sélectionnez des notes qui se groupent exactement.',
      )
    let into = ZERO
    let shortest = group
    let ref: TupletRef = { id: newId(score, 't'), actual, normal }
    span.forEach((event, index) => {
      if (isZero(into) && index > 0) ref = { id: newId(score, 't'), actual, normal }
      event.tuplet = { ...ref }
      into = add(into, lengths[index])
      if (compare(lengths[index], shortest) < 0) shortest = lengths[index]
      const over = compare(into, group)
      if (over > 0) throw astride()
      if (over === 0) {
        if (!equals(shortest, unit)) throw astride()
        into = ZERO
        shortest = group
      }
    })
    const newEnd = add(start, mul(total, frac(normal, actual)))
    const events = [
      ...span,
      ...following(score, staff, flat, last + 1, { oldEnd, newEnd }, mode, capital(name), effects),
    ]
    const { placed, source } = writeAt(score, lane, start, events, capital(name))
    const parts = placed.filter((part) => span.includes(source.get(part)!))
    groups += count.n
    changed.push(...changedIdsOf(parts))
    warnings.push(...rangeWarnings(staff, parts))
  }
  if (groups === 0) throw new EngineError('Rien de sélectionné à mettre en n-olet.')
  return {
    divided,
    selected,
    groups,
    ...effects,
    changedIds: changed,
    warnings,
    summary: `Made ${groups} tuplet(s) ${actual}:${normal}`,
  }
}

export interface RemoveTupletParams {
  selection: SelectionInput
  /** The time the notes take back: overwrite (default) or insert. */
  mode?: WriteMode
}

export interface RemoveTupletResult extends OpResult, TimeEffects {
  groups: number
}

/**
 * Removes the tuplets the selection touches (whole groups): their notes keep their written values,
 * so they take more time (fewer for a duplet); what follows is written over or moves, by the mode.
 */
export function removeTuplet(score: Score, params: RemoveTupletParams): RemoveTupletResult {
  const selection = resolveSelection(score, params.selection)
  const mode = params.mode ?? 'overwrite'
  const effects = noEffects()
  const changed: string[] = []
  let groups = 0
  for (const lane of lanesOf(selection)) {
    const { staff } = lane
    const ids = [...new Set(lane.selected.flatMap((entry) => entry.event.tuplet?.id ?? []))]
    for (const id of ids) {
      const flat = placedEvents(score, lane)
      const indexes = flat.flatMap((placed, index) => (placed.event.tuplet?.id === id ? [index] : []))
      if (indexes.length === 0) continue
      const first = indexes[0]
      const last = indexes.at(-1)!
      const start = startOf(score, flat[first])
      const oldEnd = endOf(score, flat[last])
      const span = flat.slice(first, last + 1).map(({ event }) => {
        const copy = structuredClone(event)
        delete copy.tuplet
        return copy
      })
      const newEnd = add(start, sum(span.map((event) => dottedLength(event.value, event.dots))))
      const events = [
        ...span,
        ...following(score, staff, flat, last + 1, { oldEnd, newEnd }, mode, 'Retrait du n-olet', effects),
      ]
      const { placed, source } = writeAt(score, lane, start, events, 'Retrait du n-olet')
      changed.push(...changedIdsOf(placed.filter((part) => span.includes(source.get(part)!))))
      groups += 1
    }
  }
  if (groups === 0) throw new EngineError('La sélection n’est dans aucun n-olet.')
  return { groups, ...effects, changedIds: changed, warnings: [], summary: `Removed ${groups} tuplet(s)` }
}

export interface ToggleTieResult extends OpResult {
  /** Ties added (true) or removed (false). */
  tied: boolean
  count: number
}

/**
 * The pairs of heads a tie would join: each pair of selected notes that follow each other, else (no
 * such pair) each selected note and the next one, else the previous one tied to it. Only heads of
 * the same pitch tie.
 */
function tiePairs(score: Score, input: SelectionInput): { from: NoteHead; to: NoteHead }[] {
  const selection = resolveSelection(score, input)
  const pairs: { from: NoteHead; to: NoteHead }[] = []
  for (const lane of lanesOf(selection)) {
    const events = voiceChain(lane.staff, lane.voice).map((entry) => entry?.event)
    const chosen = new Set<Event | undefined>(lane.selected.map((entry) => entry.event))
    const indexes = events.flatMap((event, index) => (chosen.has(event) ? [index] : []))
    const pairOf = (a: Event | undefined, b: Event | undefined) => {
      if (a?.kind !== 'note' || b?.kind !== 'note') return
      for (const head of a.heads) {
        const next = headOf(b, head.pitch)
        if (next) pairs.push({ from: head, to: next })
      }
    }
    const before = pairs.length
    indexes.forEach((index) => chosen.has(events[index + 1]) && pairOf(events[index], events[index + 1]))
    if (pairs.length === before) indexes.forEach((index) => pairOf(events[index], events[index + 1]))
    if (pairs.length === before) {
      indexes.forEach((index) => {
        const previous = events[index - 1]
        if (
          previous?.kind === 'note' &&
          previous.heads.some((head) => head.tieToNext && headOf(events[index], head.pitch))
        ) {
          pairOf(previous, events[index])
        }
      })
    }
  }
  return pairs
}

/** Whether the selection is tied already (the tie button then unties); undefined: nothing to tie. */
export function selectionTied(score: Score, input: SelectionInput): boolean | undefined {
  const pairs = tiePairs(score, input)
  return pairs.length === 0 ? undefined : pairs.every((pair) => pair.from.tieToNext)
}

/** The ratio of the first tuplet in the selection, if any. */
export function selectionTuplet(score: Score, input: SelectionInput): { actual: number; normal: number } | undefined {
  const ref = resolveSelection(score, input).events.find((entry) => entry.event.tuplet)?.event.tuplet
  return ref ? { actual: ref.actual, normal: ref.normal } : undefined
}

/** Ties the selected notes (see `tiePairs`), or unties them when every one is tied already. */
export function toggleTie(score: Score, params: { selection: SelectionInput }): ToggleTieResult {
  const pairs = tiePairs(score, params.selection)
  if (pairs.length === 0) {
    throw new EngineError('Rien à lier : il faut une note suivie d’une note de même hauteur.')
  }
  const tied = !pairs.every((pair) => pair.from.tieToNext)
  for (const pair of pairs) pair.from.tieToNext = tied
  return {
    tied,
    count: pairs.length,
    changedIds: [...new Set(pairs.flatMap((pair) => [pair.from.id, pair.to.id]))],
    warnings: [],
    summary: `${tied ? 'Tied' : 'Untied'} ${pairs.length} note(s)`,
  }
}

const capital = (text: string) => `${text[0].toUpperCase()}${text.slice(1)}`

/** "croches", "noires pointées": a value in the plural, for the messages. */
function valueWords(duration: Duration): string {
  const names: Record<NoteValue, string> = {
    whole: 'rondes',
    half: 'blanches',
    quarter: 'noires',
    eighth: 'croches',
    '16th': 'doubles croches',
    '32nd': 'triples croches',
  }
  return `${names[duration.value]}${duration.dots > 0 ? ' pointées' : ''}`
}

const fullRest = (event: Event) => event.kind === 'rest' && !!event.fullMeasure

/** Same place and same written length (value, dots, tuplet ratio): notes that can share a stem. */
function aligned(a: Placed, b: Placed): boolean {
  const ratio = (placed: Placed) => `${placed.event.tuplet?.actual ?? 1}:${placed.event.tuplet?.normal ?? 1}`
  return (
    a.measure === b.measure &&
    equals(a.start, b.start) &&
    a.event.value === b.event.value &&
    a.event.dots === b.event.dots &&
    fullRest(a.event) === fullRest(b.event) &&
    ratio(a) === ratio(b)
  )
}

/** The voice (0-based) of a measure that holds `placed`, or undefined for a measure without the voice. */
function holder(staff: Staff, placed: Placed, voice: number): Event[] | undefined {
  const events = voiceEvents(staff.measures[placed.measure], voice)
  return events?.includes(placed.event) ? events : undefined
}

const byPitch = (a: NoteHead, b: NoteHead) => midiNumber(a.pitch) - midiNumber(b.pitch)

/**
 * Moves note heads of one voice of a staff to another voice, at the same place: `picks` gives, for
 * each event, the heads that move (all of them: the whole note). A note tied to others moves with
 * them; a note inside a tuplet takes the whole tuplet along, its other notes as rests. Where the
 * other voice has notes of the same values at the same places, the heads join them as chords
 * (`merged`); where it has rests, they are replaced; anything else is refused.
 */
function moveHeads(
  score: Score,
  staff: Staff,
  voice: number,
  picks: Map<Event, NoteHead[]>,
  target: number,
  options: { mergeOnly?: boolean; staff?: Staff } = {},
): { moved: string[]; merged: boolean } {
  const lane = { staff, voice }
  // The staff of the other voice: the same one, or another (the other hand of a piano).
  const toStaff = options.staff ?? staff
  const to = { staff: toStaff, voice: target }
  const flat = placedEvents(score, lane)
  // The heads that move, by index into the voice, tie chains included.
  const moving = new Map<number, Set<NoteHead>>()
  for (const [event, heads] of picks) {
    const index = flat.findIndex((placed) => placed.event === event)
    if (index < 0) continue
    for (const head of heads) {
      for (const link of tieChain(flat, index, head)) {
        const at = flat.indexOf(link.placed)
        moving.set(at, (moving.get(at) ?? new Set()).add(link.head))
      }
    }
  }
  // Runs of consecutive events to write in the other voice: a tuplet goes whole.
  const covered = new Set<number>()
  for (const index of moving.keys()) {
    const tuplet = flat[index].event.tuplet
    if (!tuplet) covered.add(index)
    else flat.forEach((placed, i) => placed.event.tuplet?.id === tuplet.id && covered.add(i))
  }
  const sorted = [...covered].sort((a, b) => a - b)
  const runs: number[][] = []
  for (const index of sorted) {
    const run = runs.at(-1)
    if (run && run.at(-1) === index - 1) run.push(index)
    else runs.push([index])
  }

  const moved: string[] = []
  let merged = false
  const touched = new Set(sorted.map((index) => flat[index].measure))
  const where = (placed: Placed) => `${toStaff.name}, mesure ${placed.measure + 1}`
  const voiceText = toStaff === staff ? `la voix ${target + 1}` : `${toStaff.name}, voix ${target + 1}`
  for (const run of runs) {
    const first = flat[run[0]]
    const from = startOf(score, first)
    const until = endOf(score, flat[run.at(-1)!])
    const targetFlat = placedEvents(score, to)
    const overlapping = targetFlat.filter(
      (placed) => compare(startOf(score, placed), until) < 0 && compare(endOf(score, placed), from) > 0,
    )
    const pairs = run.map((index) => overlapping.find((placed) => aligned(placed, flat[index])))
    const exact =
      pairs.every(Boolean) &&
      overlapping.length === run.length &&
      overlapping.every((placed) => holder(toStaff, placed, target))
    const notes = overlapping.some((placed) => placed.event.kind === 'note')
    if (!exact && notes) {
      throw new EngineError(
        `Impossible de passer ces notes dans ${voiceText} (${where(first)}) : ` +
          'elle a déjà des notes à cet endroit, d’autres valeurs. Effacez-les, ou choisissez une autre voix.',
      )
    }
    if (options.mergeOnly && !(exact && notes)) {
      throw new EngineError(
        `Rien à fusionner (${where(first)}) : il faut des notes de même valeur au même endroit dans les deux voix.`,
      )
    }

    // What goes to the other voice: the moving heads, the other notes of a tuplet as rests.
    const tuplets = new Map<string, TupletRef>()
    const copies = run.map((index): Event => {
      const { event } = flat[index]
      const heads = moving.get(index)
      const tuplet = event.tuplet && {
        ...(tuplets.get(event.tuplet.id) ??
          tuplets
            .set(event.tuplet.id, { id: newId(score, 't'), actual: event.tuplet.actual, normal: event.tuplet.normal })
            .get(event.tuplet.id)!),
      }
      const base = { value: event.value, dots: event.dots, ...(tuplet ? { tuplet } : {}) }
      if (!heads || event.kind !== 'note') return { kind: 'rest', id: newId(score, 'e'), ...base }
      const whole = heads.size === event.heads.length
      if (whole) return { ...event, ...base, heads: [...event.heads].sort(byPitch) }
      return {
        kind: 'note',
        id: newId(score, 'e'),
        ...base,
        heads: [...heads].sort(byPitch),
        articulations: [...event.articulations],
      }
    })

    // Where they were: a rest for a whole note, the other heads of a chord.
    for (const index of run) {
      const placed = flat[index]
      const heads = moving.get(index)
      if (!heads || placed.event.kind !== 'note') continue
      const event = placed.event
      if (heads.size < event.heads.length) {
        event.heads = event.heads.filter((head) => !heads.has(head))
        continue
      }
      const events = holder(staff, placed, voice)!
      const rest: Event = {
        kind: 'rest',
        id: newId(score, 'e'),
        value: event.value,
        dots: event.dots,
        ...(event.tuplet ? { tuplet: event.tuplet } : {}),
      }
      events.splice(events.indexOf(event), 1, rest)
    }

    if (exact) {
      // Same values at the same places: chords with the notes there, notes in place of the rests.
      run.forEach((index, k) => {
        const copy = copies[k]
        if (copy.kind !== 'note') return
        const pair = pairs[k]!
        const events = holder(toStaff, pair, target)!
        const there = pair.event
        if (there.kind === 'note') {
          const fresh = copy.heads.filter((head) => !there.heads.some((other) => samePitch(other.pitch, head.pitch)))
          there.heads = [...there.heads, ...fresh].sort(byPitch)
          moved.push(...copy.heads.map((head) => there.heads.find((h) => samePitch(h.pitch, head.pitch))!.id))
          merged = true
        } else {
          events.splice(events.indexOf(there), 1, { ...copy, ...(there.tuplet ? { tuplet: there.tuplet } : {}) })
          moved.push(...copy.heads.map((head) => head.id))
        }
        void index
      })
    } else {
      writeAt(score, to, from, copies, toStaff === staff ? 'Changement de voix' : 'Changement de portée')
      for (const copy of copies) if (copy.kind === 'note') moved.push(...copy.heads.map((head) => head.id))
    }
  }

  untieDangling(lane.staff, lane.voice)
  untieDangling(to.staff, to.voice)
  for (const index of touched) {
    const length = measureLength(score.measures[index].time)
    tidyRests(staff.measures[index], voice, length)
    tidyRests(toStaff.measures[index], target, length)
  }
  for (const measure of new Set([...staff.measures, ...toStaff.measures])) {
    measureVoices(measure).forEach((events, index) => setVoiceEvents(measure, index, collapseRests(score, events)))
    trimVoices(measure)
  }
  return { moved, merged }
}

export interface ChangeVoiceResult extends OpResult {
  /** Ids of the heads moved, where they are now: the selection after the command. */
  moved: string[]
  /** Some heads joined notes of the other voice as chords. */
  merged: boolean
}

/**
 * The note heads chosen in each voice of each staff: whole notes, or single heads of chords. The
 * resolved selection keeps one entry per note, so the heads chosen are read from the ids given.
 */
function picksOf(score: Score, input: SelectionInput): { lane: Lane; picks: Map<Event, NoteHead[]> }[] {
  const ids = new Set(input.notes ?? [])
  return lanesOf(resolveSelection(score, input)).flatMap((lane) => {
    const picks = new Map<Event, NoteHead[]>()
    for (const { event } of lane.selected) {
      if (event.kind !== 'note') continue
      const heads = event.heads.filter((head) => ids.has(head.id))
      picks.set(event, ids.has(event.id) || heads.length === 0 ? event.heads : heads)
    }
    return picks.size > 0 ? [{ lane, picks }] : []
  })
}

const NO_NOTES = 'La sélection ne contient aucune note (seulement des silences).'

/** Moves the selected notes (or single heads of chords) to voice `voice` (1-based) of their staff. */
export function changeVoice(score: Score, params: { selection: SelectionInput; voice: number }): ChangeVoiceResult {
  const target = params.voice - 1
  if (!Number.isInteger(params.voice) || target < 0 || target >= MAX_VOICES) {
    throw new EngineError(`La voix ${params.voice} n’existe pas : une portée a les voix 1 à ${MAX_VOICES}.`)
  }
  const chosen = picksOf(score, params.selection)
  if (chosen.length === 0) throw new EngineError(NO_NOTES)
  const others = chosen.filter(({ lane }) => lane.voice !== target)
  if (others.length === 0) throw new EngineError(`Les notes choisies sont déjà dans la voix ${params.voice}.`)
  const moved: string[] = []
  let merged = false
  for (const { lane, picks } of others) {
    const result = moveHeads(score, lane.staff, lane.voice, picks, target)
    moved.push(...result.moved)
    merged ||= result.merged
  }
  return {
    moved,
    merged,
    changedIds: moved,
    warnings: [],
    summary: `Moved ${moved.length} note head(s) to voice ${params.voice}`,
  }
}

/**
 * Splits the stems of the selected chords: the lower notes go to the next voice, the highest one
 * stays (with single heads chosen, those heads go). Notes of voice 4 cannot go further.
 */
export function splitStems(score: Score, params: { selection: SelectionInput }): ChangeVoiceResult {
  const chosen = picksOf(score, params.selection)
  if (chosen.length === 0) throw new EngineError(NO_NOTES)
  const moved: string[] = []
  for (const { lane, picks } of chosen) {
    const lower = new Map<Event, NoteHead[]>()
    for (const [event, heads] of picks) {
      if (event.kind !== 'note' || event.heads.length < 2) continue
      // A whole chord: all but its highest note. Single heads: those, keeping one note in place.
      const going = heads.length === event.heads.length ? [...heads].sort(byPitch).slice(0, -1) : heads
      if (going.length > 0) lower.set(event, going)
    }
    if (lower.size === 0) continue
    if (lane.voice + 1 >= MAX_VOICES) {
      throw new EngineError(
        `${laneName(lane)} : la voix ${MAX_VOICES} est la dernière, ses accords ne se séparent pas.`,
      )
    }
    moved.push(...moveHeads(score, lane.staff, lane.voice, lower, lane.voice + 1).moved)
  }
  if (moved.length === 0)
    throw new EngineError('Rien à séparer : choisissez des accords (au moins deux notes ensemble).')
  return { moved, merged: false, changedIds: moved, warnings: [], summary: `Split ${moved.length} note head(s)` }
}

/**
 * Merges the stems of notes of several voices: a selected note joins, as a chord, the note of the
 * lowest voice with the same value at the same place; a selected note of voice 1 takes in such
 * notes of the other voices.
 */
export function mergeStems(score: Score, params: { selection: SelectionInput }): ChangeVoiceResult {
  const chosen = picksOf(score, params.selection)
  if (chosen.length === 0) throw new EngineError(NO_NOTES)
  const moved: string[] = []
  for (const { lane, picks } of chosen) {
    const ownFlat = placedEvents(score, lane)
    // Moves to make, by voice from and voice to.
    const plans = new Map<string, { from: number; to: number; picks: Map<Event, NoteHead[]> }>()
    const plan = (from: number, to: number, event: Event) => {
      if (event.kind !== 'note') return
      const key = `${from}>${to}`
      const entry = plans.get(key) ?? { from, to, picks: new Map() }
      entry.picks.set(event, event.heads)
      plans.set(key, entry)
    }
    for (const event of picks.keys()) {
      // Gone already: merged while an earlier voice of the selection was.
      const placed = ownFlat.find((p) => p.event === event)
      if (!placed) continue
      const partner = (voice: number) =>
        placedEvents(score, { staff: lane.staff, voice }).find(
          (other) => other.event.kind === 'note' && aligned(other, placed) && holder(lane.staff, other, voice),
        )
      if (lane.voice > 0) {
        const lower = Array.from({ length: lane.voice }, (_, voice) => voice).find((voice) => partner(voice))
        if (lower !== undefined) plan(lane.voice, lower, event)
      } else {
        for (let voice = 1; voice < MAX_VOICES; voice++) {
          const other = partner(voice)
          if (other) plan(voice, 0, other.event)
        }
      }
    }
    for (const { from, to, picks: these } of plans.values()) {
      moved.push(...moveHeads(score, lane.staff, from, these, to, { mergeOnly: true }).moved)
    }
  }
  if (moved.length === 0) {
    throw new EngineError('Rien à fusionner : il faut des notes de même valeur au même endroit dans deux voix.')
  }
  return { moved, merged: true, changedIds: moved, warnings: [], summary: `Merged ${moved.length} note head(s)` }
}

/**
 * The other hand of the piano the selected notes are on: the other staff of their part, when they are
 * all on one staff of a part of two staves; undefined otherwise (another instrument, both hands).
 */
export function otherHand(score: Score, input: SelectionInput): Staff | undefined {
  const notes = resolveSelection(score, input).events.filter((entry) => entry.event.kind === 'note')
  const staves = new Set(notes.map((entry) => entry.staff))
  if (staves.size !== 1) return undefined
  const [staff] = staves
  if (!staff.part) return undefined
  const partId = staff.part.id
  return score.staves.find((other) => other !== staff && other.part?.id === partId)
}

/**
 * Moves the selected notes (or single heads of chords) to another staff, at the same place: the
 * other hand of a piano (« ces notes vont à la main gauche »), or any staff. In `voice` (1-based)
 * when given; otherwise in the first voice of that staff where they fit, as `changeVoice` places
 * them: chords with notes of the same values at the same places, or in place of rests.
 */
export function changeStaff(
  score: Score,
  params: { selection: SelectionInput; staff: string; voice?: number },
): ChangeVoiceResult {
  const target = findStaff(score, params.staff)
  if (
    params.voice !== undefined &&
    (!Number.isInteger(params.voice) || params.voice < 1 || params.voice > MAX_VOICES)
  ) {
    throw new EngineError(`La voix ${params.voice} n’existe pas : une portée a les voix 1 à ${MAX_VOICES}.`)
  }
  const first = picksOf(score, params.selection)
  if (first.length === 0) throw new EngineError(NO_NOTES)
  if (first.every(({ lane }) => lane.staff === target)) {
    throw new EngineError(`Les notes choisies sont déjà sur la portée ${target.name}.`)
  }
  const voices = params.voice !== undefined ? [params.voice - 1] : Array.from({ length: MAX_VOICES }, (_, v) => v)
  // Moves the notes of `into` to `voice` of the target staff.
  const move = (into: Score, voice: number): ChangeVoiceResult => {
    const staff = findStaff(into, target.id)
    const moved: string[] = []
    let merged = false
    for (const { lane, picks } of picksOf(into, params.selection)) {
      if (lane.staff === staff) continue
      const result = moveHeads(into, lane.staff, lane.voice, picks, voice, { staff })
      moved.push(...result.moved)
      merged ||= result.merged
    }
    const heads = new Set(moved)
    const events = staff.measures.flatMap((measure) =>
      measureVoices(measure).flatMap((list) =>
        list.filter((event) => event.kind === 'note' && event.heads.some((head) => heads.has(head.id))),
      ),
    )
    return {
      moved,
      merged,
      changedIds: moved,
      warnings: rangeWarnings(staff, events),
      summary: `Moved ${moved.length} note head(s) to ${staff.id} "${staff.name}", voice ${voice + 1}`,
    }
  }
  let refusal: unknown
  for (const voice of voices) {
    // Tried on a copy: a refusal may come after part of the notes moved.
    try {
      move(structuredClone(score), voice)
    } catch (error) {
      if (!(error instanceof EngineError)) throw error
      refusal ??= error
      continue
    }
    return move(score, voice)
  }
  if (params.voice === undefined) {
    throw new EngineError(
      `Impossible de passer ces notes sur ${target.name} : aucune de ses voix n’a de place pour elles ` +
        '(des notes d’autres valeurs aux mêmes endroits dans les voix 1 à 4).',
    )
  }
  throw refusal
}

/** The voices (1-based) of the selected notes. */
export function selectionVoices(score: Score, input: SelectionInput): number[] {
  const events = resolveSelection(score, input).events.filter((entry) => entry.event.kind === 'note')
  return [...new Set(events.map((entry) => entry.voice + 1))].sort()
}

/**
 * The rests that hiding or showing acts on: the selected rests; for a range of measures, the rests of
 * voices 2 to 4 and the hidden ones of voice 1 (the rests of voice 1 when no other voice has any).
 */
export function restsToHide(score: Score, input: SelectionInput): RestEvent[] {
  const selection = resolveSelection(score, input)
  const rests = selection.events.flatMap(({ event, voice }) => (event.kind === 'rest' ? [{ event, voice }] : []))
  if (selection.byNotes) return rests.map((entry) => entry.event)
  const inner = rests.filter((entry) => entry.voice > 0 || entry.event.hidden)
  return (inner.some((entry) => entry.voice > 0) ? inner : rests).map((entry) => entry.event)
}

/**
 * Hides or shows rests (see `restsToHide`). A hidden rest still fills its voice: only the printed score
 * leaves it out, as MuseScore does with the rests of a voice that plays part of a measure.
 */
export function setRestsHidden(score: Score, params: { selection: SelectionInput; hidden: boolean }): OpResult {
  const rests = restsToHide(score, params.selection)
  if (rests.length === 0) throw new EngineError('La sélection ne contient aucun silence.')
  for (const rest of rests) {
    if (params.hidden) rest.hidden = true
    else delete rest.hidden
  }
  const ids = rests.map((rest) => rest.id)
  return { changedIds: ids, warnings: [], summary: `${params.hidden ? 'Hid' : 'Showed'} ${ids.length} rest(s)` }
}
