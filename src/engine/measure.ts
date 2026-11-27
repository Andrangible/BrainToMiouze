import { eventLength, eventsLength, measureLength, NOTE_VALUES, valueLength } from './model/duration'
import { add, compare, div, type Fraction, isZero, sub, toString, ZERO } from './model/fraction'
import { newId } from './model/ids'
import type { Event, NoteValue, RestEvent, Score, TimeSignature } from './model/types'

/** Onset of each event, from the start of the measure. */
export function onsets(events: readonly Event[]): Fraction[] {
  const result: Fraction[] = []
  let position = ZERO
  for (const event of events) {
    result.push(position)
    position = add(position, eventLength(event))
  }
  return result
}

/**
 * Rest values that fill [start, end) of a measure. Each rest is the longest value that fits and
 * starts on a multiple of its own length, which keeps rests aligned on beats.
 */
export function restValuesToFill(start: Fraction, end: Fraction): NoteValue[] {
  const values: NoteValue[] = []
  let position = start
  while (compare(position, end) < 0) {
    const remaining = sub(end, position)
    const value = NOTE_VALUES.find((candidate) => {
      const length = valueLength(candidate)
      return compare(length, remaining) <= 0 && div(position, length).d === 1
    })
    if (!value) throw new Error(`Cannot fill from ${toString(position)} to ${toString(end)} with rests`)
    values.push(value)
    position = add(position, valueLength(value))
  }
  return values
}

/**
 * Completes a measure with rests so that it is exactly full. An empty measure gets a whole-measure
 * rest. Throws if the events are longer than the measure.
 */
export function fillMeasure(score: Pick<Score, 'nextId'>, events: Event[], time: TimeSignature): Event[] {
  const capacity = measureLength(time)
  const content = eventsLength(events)
  const overflow = compare(content, capacity)
  if (overflow > 0) {
    throw new Error(
      `Measure overfull: ${toString(content)} of a whole note written, ${toString(capacity)} allowed in ${time.beats}/${time.beatType}`,
    )
  }
  if (events.length === 0) {
    const rest: RestEvent = { kind: 'rest', id: newId(score, 'e'), value: 'whole', dots: 0, fullMeasure: true }
    return [rest]
  }
  if (overflow === 0) return events
  const rests = restValuesToFill(content, capacity).map((value): RestEvent => ({
    kind: 'rest',
    id: newId(score, 'e'),
    value,
    dots: 0,
  }))
  return [...events, ...rests]
}

export function isMeasureFull(events: readonly Event[], time: TimeSignature): boolean {
  if (events.length === 1 && events[0].kind === 'rest' && events[0].fullMeasure) return true
  return isZero(sub(eventsLength(events), measureLength(time)))
}
