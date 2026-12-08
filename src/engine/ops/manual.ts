/**
 * Operations of the manual commands (radial menu, keyboard shortcuts): run on the selection without
 * the model. Unlike the tools' errors, read by the model in English, their errors are read by the
 * person, in French.
 */
import { eventLength, measureLength } from '../model/duration'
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
