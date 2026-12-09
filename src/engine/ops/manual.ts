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
import { lengthIn, writeEvents } from './timeline'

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

export interface InsertEventParams {
  selection: SelectionInput
  /** Before the first selected event of each staff, or after the last one. */
  where: 'before' | 'after'
  rest: boolean
  value: NoteValue
  dots?: number
}

export interface InsertEventResult extends OpResult {
  /** Ids of the inserted notes or rests (first part when split at a barline): the new selection. */
  inserted: string[]
  /** The pitch of each inserted note. */
  pitches: Pitch[]
}

/** The selected events of one staff, in order. */
const ofStaff = (events: SelectedEvent[], staff: Staff) => events.filter((entry) => entry.staff === staff)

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
      const tied =
        previous.kind === 'note' &&
        current.kind === 'note' &&
        previous.heads.some((head) => head.tieToNext && headOf(current, head.pitch))
      const sameTuplet = !!current.tuplet && previous.tuplet?.id === current.tuplet.id
      if (!tied && !sameTuplet) break
      index -= 1
    }
    return index
  }
  let index = flat.findIndex((placed) => placed.event === selected.at(-1)!.event)
  while (index < flat.length - 1) {
    const current = flat[index].event
    const next = flat[index + 1].event
    const tied = current.kind === 'note' && current.heads.some((head) => head.tieToNext && headOf(next, head.pitch))
    const sameTuplet = !!current.tuplet && next.tuplet?.id === current.tuplet.id
    if (!tied && !sameTuplet) break
    index += 1
  }
  return index + 1
}

/**
 * Inserts a note or a rest next to the selection, on each selected staff. What follows moves later,
 * up to the first rests, which shrink to make room: the next measures stay in place when there is a
 * rest to absorb the new event, otherwise the staff runs on and the score gets new measures.
 */
export function insertEvent(score: Score, params: InsertEventParams): InsertEventResult {
  const selection = resolveSelection(score, params.selection)
  const inserted: string[] = []
  const changed: string[] = []
  const pitches: Pitch[] = []
  const warnings: string[] = []
  for (const staff of selection.staves) {
    const selected = ofStaff(selection.events, staff)
    if (selected.length === 0) continue
    const flat = placedEvents(score, staff)
    const index = insertionIndex(flat, selected, params.where)
    const at = flat[index]
    const measure = at ? at.measure : staff.measures.length
    const offset = at ? at.start : ZERO

    const base = { id: newId(score, 'e'), value: params.value, dots: params.dots ?? 0 }
    let event: Event
    if (params.rest) {
      event = { kind: 'rest', ...base }
    } else {
      const pitch = referencePitch(score, staff, flat, selected, params.where)
      pitches.push(pitch)
      event = { kind: 'note', ...base, heads: [{ id: newId(score, 'n'), pitch, tieToNext: false }], articulations: [] }
    }

    // The events pushed later, up to the rests that absorb the new event's length.
    let remaining = eventLength(event)
    const moved: Event[] = []
    for (let i = index; i < flat.length && !isZero(remaining); i++) {
      const { event: next, measure: m } = flat[i]
      if (next.kind === 'rest' && !next.tuplet) {
        const len = lengthIn(next, measureLength(score.measures[m].time))
        remaining = compare(len, remaining) <= 0 ? sub(remaining, len) : ZERO
      } else {
        moved.push(next)
      }
    }
    // A tie into the insertion point would now lead to the new event.
    const previous = flat[index - 1]?.event
    if (previous?.kind === 'note') previous.heads.forEach((head) => (head.tieToNext = false))

    let placed: Event[]
    try {
      placed = writeEvents(score, staff, measure, offset, [event, ...moved]).placed
    } catch (error) {
      if (error instanceof EngineError && /tuplet/i.test(error.message)) {
        throw new EngineError(
          `Insertion impossible sur ${staff.name} : un n-olet décalé passerait une barre de mesure. ` +
            'Insérez une valeur qui le garde dans sa mesure, ou faites d’abord de la place avec un silence.',
        )
      }
      if (error instanceof EngineError) {
        throw new EngineError(`Insertion impossible sur ${staff.name} : ${error.message}`)
      }
      throw error
    }
    const firstMoved = moved[0] ? placed.findIndex((part) => part.id === moved[0].id) : -1
    const parts = firstMoved < 0 ? placed : placed.slice(0, firstMoved)
    inserted.push(...changedIdsOf(parts.slice(0, 1)))
    changed.push(...changedIdsOf(parts))
    warnings.push(...rangeWarnings(staff, parts))
  }
  if (inserted.length === 0) throw new EngineError('Rien de sélectionné où insérer.')
  return {
    inserted,
    pitches,
    changedIds: changed,
    warnings,
    summary: `Inserted a ${params.rest ? 'rest' : 'note'} (${params.value}) ${params.where} the selection`,
  }
}

/** Two events of a staff tied together (some head of `a` tied to the same pitch in `b`). */
const tiedTo = (a: Event, b: Event): boolean =>
  a.kind === 'note' && a.heads.some((head) => head.tieToNext && !!headOf(b, head.pitch))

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
  let total = ZERO
  for (let i = unit.first; i <= unit.last; i++) {
    total = add(total, lengthIn(flat[i].event, measureLength(score.measures[flat[i].measure].time)))
  }
  return total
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

/** Measure index and offset `length` after a position, across barlines. */
function advance(
  score: Score,
  measure: number,
  offset: Fraction,
  length: Fraction,
): { measure: number; offset: Fraction } {
  let remaining = length
  let local = offset
  let index = measure
  for (;;) {
    const room = sub(measureLength(score.measures[index].time), local)
    if (compare(remaining, room) <= 0) return { measure: index, offset: add(local, remaining) }
    remaining = sub(remaining, room)
    index += 1
    local = ZERO
  }
}

/** Rests from one position to a later one, measure by measure. */
function restsBetween(
  score: Score,
  from: { measure: number; offset: Fraction },
  to: { measure: number; offset: Fraction },
): Event[] {
  const rests: Event[] = []
  for (let index = from.measure; index <= to.measure; index++) {
    const start = index === from.measure ? from.offset : ZERO
    const end = index === to.measure ? to.offset : measureLength(score.measures[index].time)
    for (const value of restValuesToFill(start, end))
      rests.push({ kind: 'rest', id: newId(score, 'e'), value, dots: 0 })
  }
  return rests
}

export interface ChangeDurationParams {
  selection: SelectionInput
  /** A new value for each selected note and rest, or a dot added to each (removed when all have one). */
  change: { value: NoteValue } | { dot: true }
}

export interface ChangeDurationResult extends OpResult {
  /** The ids to keep selected: the selected heads or rests, on the first part of a tied note. */
  selected: string[]
  /** The new durations, one per note or rest. */
  durations: Duration[]
  /** Something after the selection was overwritten (longer), or rests were left after it (shorter). */
  overwrote: boolean
  leftRests: boolean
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
 * rests that follow each other are written again one after the other from where the first started:
 * longer, they overwrite what follows (a note partly covered leaves a rest); shorter, rests fill the
 * rest of their former place. A tuplet changes only as a whole.
 */
export function changeDuration(score: Score, params: ChangeDurationParams): ChangeDurationResult {
  const selection = resolveSelection(score, params.selection)
  const selected: string[] = []
  const durations: Duration[] = []
  const changed: string[] = []
  const warnings: string[] = []
  let overwrote = false
  let leftRests = false

  // The dot: added to every unit, unless all have one already.
  let dotted: boolean | undefined
  if ('dot' in params.change) {
    const current = selectionDurations(score, params.selection).durations
    dotted = !current.every((duration) => duration.dots > 0)
  }

  for (const staff of selection.staves) {
    const initial = placedEvents(score, staff)
    // Units by the ids of their events: a unit overwritten by an earlier one is dropped.
    let queue = selectedUnits(initial, ofStaff(selection.events, staff)).map((unit) => ({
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
      const oldLength = unitLength(score, flat, { first, last })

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
      const newLength = written.reduce((total, event) => add(total, eventLength(event)), ZERO)
      const start = { measure: flat[first].measure, offset: flat[first].start }
      const fill: Event[] = []
      if (compare(newLength, oldLength) < 0) {
        leftRests = true
        const end = advance(score, start.measure, start.offset, newLength)
        const oldEnd = advance(score, start.measure, start.offset, oldLength)
        try {
          fill.push(...restsBetween(score, end, oldEnd))
        } catch {
          throw new EngineError(
            `Durée impossible à changer sur ${staff.name}, mesure ${start.measure + 1} : la place laissée ne se remplit pas de silences simples.`,
          )
        }
      } else if (compare(newLength, oldLength) > 0) {
        // Notes under the new end are overwritten (rests only make room).
        let covered = ZERO
        const excess = sub(newLength, oldLength)
        for (let i = last + 1; i < flat.length && compare(covered, excess) < 0; i++) {
          if (flat[i].event.kind === 'note') overwrote = true
          covered = add(covered, lengthIn(flat[i].event, measureLength(score.measures[flat[i].measure].time)))
        }
      }

      let placed: Event[]
      try {
        placed = writeEvents(score, staff, start.measure, start.offset, [...written, ...fill]).placed
      } catch (error) {
        if (error instanceof EngineError && /tuplet/i.test(error.message)) {
          throw new EngineError(
            `Durée impossible à changer sur ${staff.name}, mesure ${start.measure + 1} : un n-olet serait coupé. ` +
              'Sélectionnez tout le n-olet, ou choisissez une valeur qui s’arrête avant lui.',
          )
        }
        if (error instanceof EngineError) {
          throw new EngineError(`Durée impossible à changer sur ${staff.name} : ${error.message}`)
        }
        throw error
      }
      const parts = placed.filter((event) => !fill.includes(event))
      changed.push(...changedIdsOf(parts))
      warnings.push(...rangeWarnings(staff, parts))
    }
  }
  if (durations.length === 0) throw new EngineError('Rien de sélectionné dont changer la durée.')
  return {
    selected,
    durations,
    overwrote,
    leftRests,
    ...(dotted === undefined ? {} : { dotted }),
    changedIds: changed,
    warnings,
    summary: `Changed the duration of ${durations.length} note(s) or rest(s)`,
  }
}
