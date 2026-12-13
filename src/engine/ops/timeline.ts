/**
 * Rewrites a region of a staff. New events are laid out from a position; events they cover are
 * removed, notes crossing a barline are split into tied notes, gaps are filled with rests, and the
 * score grows when the region runs past its last measure.
 */
import { restValuesToFill } from '../measure'
import { eventLength, measureLength } from '../model/duration'
import { add, compare, type Fraction, isZero, sub, toString, ZERO } from '../model/fraction'
import { newId } from '../model/ids'
import type { Event, Id, NoteEvent, RestEvent, Score, Staff, StaffMeasure } from '../model/types'
import { reanchorDirections } from './directions'
import { EngineError } from './errors'
import {
  hideSpareRests,
  MAX_VOICES,
  measureEvents,
  setVoiceEvents,
  showBareRests,
  trimVoices,
  untieDangling,
  voiceEvents,
} from '../voices'

/** Appends measures (same key and time as the last one, whole-measure rests) up to `count`. */
export function ensureMeasureCount(score: Score, count: number): void {
  while (score.measures.length < count) {
    const last = score.measures[score.measures.length - 1]
    score.measures.push({ key: { ...last.key }, time: { ...last.time } })
    for (const staff of score.staves) staff.measures.push(emptyMeasure(score))
  }
}

export function fullMeasureRest(score: Pick<Score, 'nextId'>): RestEvent {
  return { kind: 'rest', id: newId(score, 'e'), value: 'whole', dots: 0, fullMeasure: true }
}

export function emptyMeasure(score: Score): StaffMeasure {
  return { id: newId(score, 'm'), events: [fullMeasureRest(score)], dynamics: [] }
}

/** Length of an event inside a measure of the given length (a whole-measure rest fills it). */
export function lengthIn(event: Event, measureLen: Fraction): Fraction {
  return event.kind === 'rest' && event.fullMeasure ? measureLen : eventLength(event)
}

function makeRests(score: Score, start: Fraction, end: Fraction, where: string, hidden = false): RestEvent[] {
  if (compare(start, end) >= 0) return []
  const mark = hidden ? { hidden: true } : {}
  try {
    return restValuesToFill(start, end).map((value) => ({
      kind: 'rest',
      id: newId(score, 'e'),
      value,
      dots: 0,
      ...mark,
    }))
  } catch {
    throw new EngineError(
      `Cannot complete ${where} with rests from ${toString(start)} to ${toString(end)} of a whole note: ` +
        'start or end the notes on a simpler position (beat or half-beat), or complete the tuplet',
    )
  }
}

/** Copies an event for one part of a note split at a barline. */
function splitPart(score: Score, template: Event, value: Event['value'], first: boolean, last: boolean): Event {
  if (template.kind === 'rest') {
    return { kind: 'rest', id: first ? template.id : newId(score, 'e'), value, dots: 0 }
  }
  const part: NoteEvent = {
    kind: 'note',
    id: first ? template.id : newId(score, 'e'),
    value,
    dots: 0,
    heads: template.heads.map((head) => ({
      id: first ? head.id : newId(score, 'n'),
      pitch: { ...head.pitch },
      tieToNext: last ? head.tieToNext : true,
    })),
    articulations: first ? [...template.articulations] : [],
  }
  if (first && template.ornament) part.ornament = { ...template.ornament }
  if (template.tremolo) part.tremolo = template.tremolo
  if (first && template.graces) part.graces = template.graces.map((grace) => ({ pitch: { ...grace.pitch } }))
  return part
}

/** Removes slurs and trill lines that point to events which no longer exist. */
export function dropReferences(score: Score, staff: Staff, removed: Set<Id>): void {
  if (removed.size === 0) return
  score.spanners = score.spanners.filter(
    (spanner) => spanner.kind !== 'slur' || (!removed.has(spanner.start) && !removed.has(spanner.end)),
  )
  for (const measure of staff.measures) {
    for (const event of measureEvents(measure)) {
      if (event.kind === 'note' && event.ornament?.type === 'trill' && event.ornament.lineEnd) {
        if (removed.has(event.ornament.lineEnd)) delete event.ornament.lineEnd
      }
    }
  }
}

/**
 * Rebuilds one voice of one measure: keeps events before `regionStart` and after `regionEnd`, puts
 * `written` in between and fills the gaps with rests. Returns the events removed, with their offsets.
 */
function rebuildMeasure(
  score: Score,
  staff: Staff,
  index: number,
  voice: number,
  regionStart: Fraction,
  regionEnd: Fraction,
  written: Event[],
): { event: Event; offset: Fraction }[] {
  const measure = staff.measures[index]
  const len = measureLength(score.measures[index].time)
  const where = `measure ${index + 1}${voice > 0 ? ` (voice ${voice + 1})` : ''} of ${staff.name}`
  addVoice(score, measure, voice)
  const current = voiceEvents(measure, voice)!
  const before: Event[] = []
  const after: Event[] = []
  const removed: Event[] = []
  const removedAt: Fraction[] = []
  // End of the last event kept before the region, and start of the first event kept after it.
  // Removed events that straddle the region boundaries leave gaps that become rests.
  let beforeEnd = ZERO
  let afterStart: Fraction | undefined
  let position = ZERO
  for (const event of current) {
    const end = add(position, lengthIn(event, len))
    if (compare(end, regionStart) <= 0) {
      before.push(event)
      beforeEnd = end
    } else if (compare(position, regionEnd) >= 0) {
      afterStart ??= position
      after.push(event)
    } else {
      removed.push(event)
      removedAt.push(position)
    }
    position = end
  }

  const removedTuplets = new Set(removed.flatMap((event) => (event.tuplet ? [event.tuplet.id] : [])))
  if ([...before, ...after].some((event) => event.tuplet && removedTuplets.has(event.tuplet.id))) {
    throw new EngineError(
      `The position cuts a tuplet in ${where}: write from the start of the tuplet or overwrite the whole tuplet`,
    )
  }

  const writtenLength = written.reduce((total, event) => add(total, eventLength(event)), ZERO)
  if (compare(add(regionStart, writtenLength), regionEnd) !== 0) {
    throw new Error(`Internal: region ${toString(regionStart)}-${toString(regionEnd)} does not match the events`)
  }

  // What is left of a hidden rest cut by the region stays hidden.
  const hiddenRest = (event: Event | undefined) => event?.kind === 'rest' && !!event.hidden
  let events: Event[] = [
    ...before,
    ...makeRests(score, beforeEnd, regionStart, where, hiddenRest(removed[0])),
    ...written,
    ...makeRests(score, regionEnd, afterStart ?? len, where, hiddenRest(removed.at(-1))),
    ...after,
  ]
  // Voices 2 to 4 show only the rests that place a note.
  if (voice > 0) hideSpareRests(events)
  if (events.every((event) => event.kind === 'rest' && !event.tuplet)) {
    const existing = events.length === 1 && events[0].kind === 'rest' && events[0].fullMeasure
    const hidden = events.every(hiddenRest)
    events = existing ? events : [hidden ? { ...fullMeasureRest(score), hidden: true } : fullMeasureRest(score)]
  }
  setVoiceEvents(measure, voice, events)
  trimVoices(measure)
  showBareRests(measure, len)
  return removed.map((event, i) => ({ event, offset: removedAt[i] }))
}

export interface WriteResult {
  /** Events placed in the score, in order (split notes appear as several tied events). */
  placed: Event[]
  /** 0-based index of the last measure touched. */
  lastMeasure: number
  /**
   * Notes of the voice that the new events replaced (not kept among them), with their measure (0-based)
   * and their offset in it.
   */
  overwritten: { event: NoteEvent; measure: number; offset: Fraction }[]
}

/**
 * Creates voice `voice` (0-based) of a measure, and the voices before it, as whole-measure rests,
 * hidden: an empty voice 2 to 4 is not printed.
 */
export function addVoice(score: Score, measure: StaffMeasure, voice: number): void {
  if (voice >= MAX_VOICES) throw new EngineError(`A staff has at most ${MAX_VOICES} voices`)
  if (voice === 0) return
  measure.extraVoices ??= []
  while (measure.extraVoices.length < voice) measure.extraVoices.push([{ ...fullMeasureRest(score), hidden: true }])
}

/**
 * Writes `events` on `staff` from `offset` in measure `startIndex` (0-based), overwriting what was
 * there in the same voice (0-based, voice 1 by default); the other voices stay. Event ids are kept;
 * a split note keeps its ids on its first part.
 */
export function writeEvents(
  score: Score,
  staff: Staff,
  startIndex: number,
  offset: Fraction,
  events: Event[],
  voice = 0,
): WriteResult {
  if (events.length === 0) throw new EngineError('No notes to write')
  ensureMeasureCount(score, startIndex + 1)
  const placements = new Map<number, Event[]>()
  const place = (index: number, event: Event) => {
    const list = placements.get(index) ?? []
    list.push(event)
    placements.set(index, list)
  }

  let index = startIndex
  let local = offset
  const placed: Event[] = []
  for (const event of events) {
    let remaining = eventLength(event)
    let first = true
    while (!isZero(remaining)) {
      ensureMeasureCount(score, index + 1)
      const len = measureLength(score.measures[index].time)
      const room = sub(len, local)
      if (first && compare(remaining, room) <= 0) {
        place(index, event)
        placed.push(event)
        local = add(local, remaining)
        remaining = ZERO
      } else {
        if (event.tuplet) {
          throw new EngineError(
            `A tuplet crosses the barline at the end of measure ${index + 1} of ${staff.name}: tuplets must fit in one measure`,
          )
        }
        const span = compare(remaining, room) <= 0 ? remaining : room
        const values = restValuesToFill(local, add(local, span))
        const lastChunk = compare(remaining, room) <= 0
        values.forEach((value, i) => {
          const part = splitPart(score, event, value, first && i === 0, lastChunk && i === values.length - 1)
          place(index, part)
          placed.push(part)
        })
        first = false
        local = add(local, span)
        remaining = sub(remaining, span)
      }
      if (compare(local, len) === 0 && (!isZero(remaining) || event !== events[events.length - 1])) {
        index += 1
        local = ZERO
      }
    }
  }

  // Region: from (startIndex, offset) to (index, local).
  const removed = new Set<Id>()
  const overwritten: WriteResult['overwritten'] = []
  const kept = new Set(placed.map((event) => event.id))
  for (let i = startIndex; i <= index; i++) {
    const written = placements.get(i) ?? []
    const regionStart = i === startIndex ? offset : ZERO
    const regionEnd = i === index ? local : measureLength(score.measures[i].time)
    for (const { event, offset } of rebuildMeasure(score, staff, i, voice, regionStart, regionEnd, written)) {
      if (kept.has(event.id)) continue
      removed.add(event.id)
      if (event.kind === 'note') overwritten.push({ event, measure: i, offset })
    }
  }
  dropReferences(score, staff, removed)
  reanchorDirections(score, staff, startIndex, index)
  // A note before the write tied to a note it overwrote: the tie goes (the notes just written keep theirs).
  if (overwritten.length > 0) untieDangling(staff, voice, kept)
  return { placed, lastMeasure: index, overwritten }
}

/** All events of voice 1 of a staff in order, with their measure index. */
export function staffEvents(staff: Staff): { event: Event; measure: number }[] {
  return staff.measures.flatMap((measure, index) => measure.events.map((event) => ({ event, measure: index })))
}
