import { measureLength } from '../model/duration'
import { newId } from '../model/ids'
import type { Event, Id, Score } from '../model/types'
import {
  MAX_VOICES,
  measureEvents,
  measureVoices,
  setVoiceEvents,
  tidyRests,
  trimVoices,
  untieDangling,
  voiceEvents,
} from '../voices'
import { reanchorDirections } from './directions'
import { EngineError, type OpResult } from './errors'
import { describeSelection, resolveSelection, type SelectionInput } from './selection'
import { findStaff } from './staves'
import { dropReferences, fullMeasureRest } from './timeline'

export type DeleteWhat = 'notes' | 'measures' | 'staff'

export interface DeleteParams {
  selection: SelectionInput
  /**
   * notes (default): the selected notes become rests, with their dynamics, hairpins and slurs;
   * measures: the measures are removed from every staff; staff: the selected staff is removed.
   */
  what?: DeleteWhat
}

/** A measure made only of plain rests becomes a whole-measure rest. */
export function collapseRests(score: Score, events: Event[]): Event[] {
  if (!events.every((event) => event.kind === 'rest' && !event.tuplet)) return events
  // A measure of hidden rests stays hidden.
  const hidden = events.every((event) => event.kind === 'rest' && event.hidden)
  return [hidden ? { ...fullMeasureRest(score), hidden: true } : fullMeasureRest(score)]
}

function deleteNotes(score: Score, params: DeleteParams): OpResult {
  const selection = resolveSelection(score, params.selection)
  const removed = new Set<Id>()
  const changed: string[] = []
  if (selection.byNotes) {
    for (const { staff, measure, event, heads, voice } of selection.events) {
      const staffMeasure = staff.measures[measure]
      if (event.kind === 'rest') continue
      if (heads && heads.length < event.heads.length) {
        // Some heads of a chord: the rest of the chord stays.
        event.heads = event.heads.filter((head) => !heads.includes(head))
        continue
      }
      const rest: Event = {
        kind: 'rest',
        id: newId(score, 'e'),
        value: event.value,
        dots: event.dots,
        ...(event.tuplet ? { tuplet: event.tuplet } : {}),
      }
      const events = voiceEvents(staffMeasure, voice)!
      setVoiceEvents(
        staffMeasure,
        voice,
        events.map((other) => (other === event ? rest : other)),
      )
      removed.add(event.id)
      changed.push(rest.id)
    }
    for (const { staff, measure, voice } of selection.events) {
      const staffMeasure = staff.measures[measure]
      tidyRests(staffMeasure, voice, measureLength(score.measures[measure].time))
      measureVoices(staffMeasure).forEach((events, voice) =>
        setVoiceEvents(staffMeasure, voice, collapseRests(score, events)),
      )
      trimVoices(staffMeasure)
      // A measure left empty is one rest: a dynamic in the middle of it has no onset any more.
      reanchorDirections(score, staff, measure, measure)
    }
    for (const staff of selection.staves) dropReferences(score, staff, removed)
    // A note tied to a deleted note keeps no tie (one head of a chord too).
    for (const { staff, voice } of selection.events) untieDangling(staff, voice)
  } else {
    for (const staff of selection.staves) {
      for (let index = selection.from; index <= selection.to; index++) {
        const measure = staff.measures[index]
        measureEvents(measure).forEach((event) => removed.add(event.id))
        measure.events = [fullMeasureRest(score)]
        delete measure.extraVoices
        measure.dynamics = []
        changed.push(measure.events[0].id)
      }
      dropReferences(score, staff, removed)
      for (let voice = 0; voice < MAX_VOICES; voice++) untieDangling(staff, voice)
      score.spanners = score.spanners.filter(
        (spanner) =>
          spanner.kind !== 'hairpin' ||
          spanner.staffId !== staff.id ||
          ((spanner.start.measure < selection.from || spanner.start.measure > selection.to) &&
            (spanner.end.measure < selection.from || spanner.end.measure > selection.to)),
      )
    }
  }
  return { changedIds: changed, warnings: [], summary: `Erased ${describeSelection(selection)}` }
}

function deleteMeasures(score: Score, params: DeleteParams): OpResult {
  if (params.selection.notes?.length || params.selection.staff) {
    throw new EngineError(
      'Removing measures applies to every staff: give only a measure range (or erase the notes instead)',
    )
  }
  const selection = resolveSelection(score, params.selection)
  const count = selection.to - selection.from + 1
  const firstRemoved = structuredClone(score.measures[selection.from])
  const removed = new Set<Id>()
  for (const staff of score.staves) {
    staff.measures
      .slice(selection.from, selection.to + 1)
      .forEach((measure) => measureEvents(measure).forEach((event) => removed.add(event.id)))
    staff.measures.splice(selection.from, count)
  }
  score.measures.splice(selection.from, count)
  score.spanners = score.spanners.filter(
    (spanner) =>
      spanner.kind !== 'hairpin' ||
      ((spanner.start.measure < selection.from || spanner.start.measure > selection.to) &&
        (spanner.end.measure < selection.from || spanner.end.measure > selection.to)),
  )
  for (const spanner of score.spanners) {
    if (spanner.kind !== 'hairpin') continue
    if (spanner.start.measure > selection.to)
      spanner.start = { ...spanner.start, measure: spanner.start.measure - count }
    if (spanner.end.measure > selection.to) spanner.end = { ...spanner.end, measure: spanner.end.measure - count }
  }
  for (const staff of score.staves) dropReferences(score, staff, removed)
  if (score.measures.length === 0) {
    // A score keeps at least one measure, with the key and time of the first removed one.
    score.measures.push(firstRemoved)
    for (const staff of score.staves)
      staff.measures.push({ id: newId(score, 'm'), events: [fullMeasureRest(score)], dynamics: [] })
  }
  return {
    changedIds: [],
    warnings: [],
    summary: `Removed measures ${selection.from + 1}–${selection.to + 1} from every staff`,
  }
}

function deleteStaff(score: Score, params: DeleteParams): OpResult {
  if (!params.selection.staff) throw new EngineError('Give the staff to remove')
  const staff = findStaff(score, params.selection.staff)
  // A piano is removed with both its staves: one hand alone would leave a broken part.
  const removed = staff.part ? score.staves.filter((other) => other.part?.id === staff.part!.id) : [staff]
  const ids = new Set(removed.map((other) => other.id))
  score.staves = score.staves.filter((other) => !ids.has(other.id))
  score.spanners = score.spanners.filter((spanner) => !ids.has(spanner.staffId))
  const names = removed.map((other) => `${other.id} "${other.name}"`).join(' and ')
  return { changedIds: [], warnings: [], summary: `Removed staff ${names}` }
}

export function deleteSelection(score: Score, params: DeleteParams): OpResult {
  switch (params.what ?? 'notes') {
    case 'notes':
      return deleteNotes(score, params)
    case 'measures':
      return deleteMeasures(score, params)
    case 'staff':
      return deleteStaff(score, params)
  }
}
