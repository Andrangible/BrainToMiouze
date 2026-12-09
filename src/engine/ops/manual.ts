/**
 * Operations of the manual commands (radial menu, keyboard shortcuts): run on the selection without
 * the model. Unlike the tools' errors, read by the model in English, their errors are read by the
 * person, in French.
 */
import { dottedLength, eventLength, measureLength, NOTE_VALUES } from '../model/duration'
import { restValuesToFill } from '../measure'
import { add, compare, type Fraction, isZero, sub, ZERO } from '../model/fraction'
import { newId } from '../model/ids'
import { chromaticNeighbor, midiNumber, samePitch, spellMidi, transposeOctaves } from '../model/pitch'
import type { Event, NoteHead, NoteValue, Pitch, Score, Staff } from '../model/types'
import { EngineError, type OpResult } from './errors'
import { changedIdsOf } from './insertNotes'
import { centerMidi, rangeWarnings } from './pitches'
import { resolveSelection, type SelectedEvent, type SelectionInput } from './selection'
import { ensureMeasureCount, lengthIn, writeEvents } from './timeline'

/** An event of a staff with its measure index and its offset in the measure. */
interface Placed {
  event: Event
  measure: number
  start: Fraction
}

function placedEvents(score: Score, staff: Staff): Placed[] {
  const list: Placed[] = []
  staff.measures.forEach((measure, index) => {
    const len = measureLength(score.measures[index].time)
    let start = ZERO
    for (const event of measure.events) {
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
function tieChain(flat: Placed[], index: number, head: NoteHead): { head: NoteHead; placed: Placed }[] {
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
  const selection = resolveSelection(score, params.selection)
  const moved = new Set<NoteHead>()
  const pitches: Pitch[] = []
  const touched = new Map<Staff, Set<Event>>()
  const flats = new Map(selection.staves.map((staff) => [staff, placedEvents(score, staff)]))
  const move = (pitch: Pitch, measure: number): Pitch =>
    params.by === 'octave'
      ? transposeOctaves(pitch, params.direction)
      : chromaticNeighbor(pitch, params.direction, score.measures[measure].key)

  for (const { staff, event, head } of selection.events) {
    if (event.kind !== 'note') continue
    const flat = flats.get(staff)!
    const index = flat.findIndex((placed) => placed.event === event)
    for (const target of head ? [head] : event.heads) {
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
    // The written auxiliary of a trill follows its note.
    if (event.ornament?.type === 'trill' && event.ornament.auxiliary) {
      event.ornament.auxiliary = move(event.ornament.auxiliary, flat[index].measure)
    }
  }
  if (moved.size === 0) throw new EngineError('La sélection ne contient aucune note (seulement des silences).')
  const warnings = [...touched].flatMap(([staff, events]) => rangeWarnings(staff, [...events]))
  return {
    pitches,
    changedIds: [...moved].map((head) => head.id),
    warnings,
    summary: `Moved ${moved.size} note head(s) ${params.direction > 0 ? 'up' : 'down'} by a ${params.by}`,
  }
}

/** The selected events of one staff, in order. */
const ofStaff = (events: SelectedEvent[], staff: Staff) => events.filter((entry) => entry.staff === staff)

/**
 * How a change of length treats what follows: `insert` moves it later (or earlier) up to the next
 * rests, which shrink (or grow); `overwrite` writes over it (or leaves rests).
 */
export type WriteMode = 'insert' | 'overwrite'

// Positions on a staff, from the start of the score: the operations below lay out their events there.

function measureStart(score: Score, index: number): Fraction {
  let total = ZERO
  for (let i = 0; i < index; i++) total = add(total, measureLength(score.measures[i].time))
  return total
}

const startOf = (score: Score, placed: Placed) => add(measureStart(score, placed.measure), placed.start)
const endOf = (score: Score, placed: Placed) =>
  add(startOf(score, placed), lengthIn(placed.event, measureLength(score.measures[placed.measure].time)))
const staffEnd = (score: Score) => measureStart(score, score.measures.length)

/** The measure and offset of a position; measures are added past the end of the score. */
function positionAt(score: Score, at: Fraction): { measure: number; offset: Fraction } {
  let start = ZERO
  for (let index = 0; ; index++) {
    ensureMeasureCount(score, index + 1)
    const end = add(start, measureLength(score.measures[index].time))
    if (compare(at, end) < 0) return { measure: index, offset: sub(at, start) }
    start = end
  }
}

/** Rests from one position to a later one, measure by measure. */
function restsBetween(score: Score, from: Fraction, to: Fraction): Event[] {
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
function notesBetween(score: Score, flat: Placed[], from: Fraction, to: Fraction): boolean {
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
function pushedEvents(score: Score, flat: Placed[], from: number, length: Fraction): Event[] {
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

/** A tie that no longer leads to the same pitch (what followed was moved or overwritten) is removed. */
function untieDangling(staff: Staff): void {
  const events = staff.measures.flatMap((measure) => measure.events)
  events.forEach((event, index) => {
    if (event.kind !== 'note') return
    for (const head of event.heads) {
      if (head.tieToNext && !headOf(events[index + 1], head.pitch)) head.tieToNext = false
    }
  })
}

/**
 * Writes events from a position, with the errors in French: `verb` names the command ("Insertion",
 * "Durée", "Décalage"). Returns the placed events, each with the written event it comes from.
 */
function writeAt(
  score: Score,
  staff: Staff,
  at: Fraction,
  events: Event[],
  verb: string,
): { placed: Event[]; source: Map<Event, Event> } {
  const { measure, offset } = positionAt(score, at)
  let placed: Event[]
  try {
    placed = writeEvents(score, staff, measure, offset, events).placed
  } catch (error) {
    const where = `${verb} impossible sur ${staff.name}, mesure ${measure + 1}`
    if (error instanceof EngineError && /crosses the barline/.test(error.message)) {
      throw new EngineError(
        `${where} : un n-olet décalé passerait une barre de mesure. Choisissez une valeur qui le garde dans sa mesure.`,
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
  untieDangling(staff)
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
function insertionIndex(flat: Placed[], selected: SelectedEvent[], where: 'before' | 'after'): number {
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
  for (const staff of selection.staves) {
    const selected = ofStaff(selection.events, staff)
    if (selected.length === 0) continue
    const flat = placedEvents(score, staff)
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
        throw new EngineError(`Pas de place avant la sélection sur ${staff.name} : elle est au début de la portée.`)
      }
      overwrote = notesBetween(score, flat, at, add(at, length)) || overwrote
    } else {
      events = [event, ...pushedEvents(score, flat, index, length)]
    }
    const { placed, source } = writeAt(score, staff, at, events, 'Insertion')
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
    const heads = entry.head ? [...(known ? (known.heads ?? []) : []), entry.head.pitch] : undefined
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
  for (const staff of selection.staves) {
    const flat = placedEvents(score, staff)
    for (const unit of selectedUnits(flat, ofStaff(selection.events, staff))) {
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
function rewritten(event: Event, duration: Duration): Event {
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

  for (const staff of selection.staves) {
    const initial = placedEvents(score, staff)
    // Units by the ids of their events: a unit overwritten by an earlier one is dropped.
    const queue = selectedUnits(initial, ofStaff(selection.events, staff)).map((unit) => ({
      ids: initial.slice(unit.first, unit.last + 1).map((placed) => placed.event.id),
      heads: unit.heads,
    }))
    while (queue.length > 0) {
      const flat = placedEvents(score, staff)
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
      const events = [...written]
      if (compare(newEnd, oldEnd) < 0) {
        if (mode === 'insert') {
          const { moved, until } = pulledEvents(score, flat, last + 1)
          events.push(...moved, ...restsOrFail(score, staff, sub(until, sub(oldEnd, newEnd)), until, 'Durée'))
          if (moved.length > 0) effects.pulled = true
          else effects.leftRests = true
        } else {
          events.push(...restsOrFail(score, staff, newEnd, oldEnd, 'Durée'))
          effects.leftRests = true
        }
      } else if (compare(newEnd, oldEnd) > 0) {
        if (mode === 'insert') {
          const moved = pushedEvents(score, flat, last + 1, sub(newEnd, oldEnd))
          events.push(...moved)
          if (moved.length > 0) effects.pushed = true
        } else if (notesBetween(score, flat, oldEnd, newEnd)) {
          effects.overwrote = true
        }
      }
      const { placed, source } = writeAt(score, staff, start, events, 'Durée')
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
  for (const staff of selection.staves) {
    const flat = placedEvents(score, staff)
    const units = selectedUnits(flat, ofStaff(selection.events, staff))
    if (units.length === 0) continue
    const first = units[0].first
    const last = units.at(-1)!.last
    const start = startOf(score, flat[first])
    const end = endOf(score, flat[last])
    const span = flat.slice(first, last + 1).flatMap((placed) => movable(score, placed))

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
        throw new EngineError(`Impossible de décaler plus tôt sur ${staff.name} : la sélection est trop près du début.`)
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
    const { placed, source } = writeAt(score, staff, at, events, 'Décalage')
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
