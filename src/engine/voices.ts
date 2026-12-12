/**
 * Several voices per staff. Voice 1 is `StaffMeasure.events`; voices 2 to 4 are `extraVoices`, each
 * filling the measure like voice 1. A voice keeps its number from one measure to the next: ties and
 * slurs follow it. Readers go through these helpers rather than `measure.events` when every voice
 * matters (validation, export, view, playback, lookup).
 */
import { onsets } from './measure'
import { eventLength } from './model/duration'
import { add, compare, equals, type Fraction, ZERO } from './model/fraction'
import { samePitch } from './model/pitch'
import type { Event, StaffMeasure, Staff } from './model/types'

/** Voices per staff, as in MuseScore (and MusicXML voices 1–4 per staff). */
export const MAX_VOICES = 4

/** The voices of a measure, voice 1 first (index 0). */
export function measureVoices(measure: StaffMeasure): Event[][] {
  return measure.extraVoices ? [measure.events, ...measure.extraVoices] : [measure.events]
}

/** Every event of a measure, voice after voice. */
export function measureEvents(measure: StaffMeasure): Event[] {
  return measure.extraVoices ? measureVoices(measure).flat() : measure.events
}

/** True when the measure has more than one voice. */
export function hasVoices(measure: StaffMeasure): boolean {
  return (measure.extraVoices?.length ?? 0) > 0
}

/** Onsets of all the voices of a measure, in order and without duplicates. */
export function measureOnsets(measure: StaffMeasure): Fraction[] {
  if (!hasVoices(measure)) return onsets(measure.events)
  const all = measureVoices(measure)
    .flatMap((events) => onsets(events))
    .sort(compare)
  return all.filter((onset, i) => i === 0 || !equals(onset, all[i - 1]))
}

/** 0-based voice index of an event in its measure, or -1. */
export function voiceIndexOf(measure: StaffMeasure, event: Event): number {
  return measureVoices(measure).findIndex((events) => events.includes(event))
}

/** The events of voice `voice` (0-based) in a measure, or undefined when the measure lacks it. */
export function voiceEvents(measure: StaffMeasure, voice: number): Event[] | undefined {
  return voice === 0 ? measure.events : measure.extraVoices?.[voice - 1]
}

/** Replaces the events of voice `voice` (0-based); the voice must exist. */
export function setVoiceEvents(measure: StaffMeasure, voice: number, events: Event[]): void {
  if (voice === 0) measure.events = events
  else if (measure.extraVoices && voice - 1 < measure.extraVoices.length) measure.extraVoices[voice - 1] = events
  else throw new Error(`Internal: voice ${voice + 1} does not exist in measure ${measure.id}`)
}

const restsOnly = (events: Event[]) => events.every((event) => event.kind === 'rest')

/** Removes trailing extra voices that hold only rests (an empty voice is not written). */
export function trimVoices(measure: StaffMeasure): void {
  if (!measure.extraVoices) return
  while (measure.extraVoices.length > 0 && restsOnly(measure.extraVoices.at(-1)!)) measure.extraVoices.pop()
  if (measure.extraVoices.length === 0) delete measure.extraVoices
}

/**
 * Default look of the rests of a voice 2 to 4 in a measure, given its events: the rests after its last
 * note, or all of them when it plays nothing there, are not needed and are hidden (as one deletes them
 * in MuseScore); the rests before a note show where the note starts and are shown. The rests of a
 * tuplet that holds a note stay shown. Voice 1 is never tidied: its rests are always printed.
 */
export function hideSpareRests(events: Event[]): void {
  const last = events.findLastIndex((event) => event.kind === 'note')
  const noted = new Set(events.flatMap((event) => (event.kind === 'note' && event.tuplet ? [event.tuplet.id] : [])))
  events.forEach((event, i) => {
    if (event.kind !== 'rest') return
    if (i > last && !(event.tuplet && noted.has(event.tuplet.id))) event.hidden = true
    else delete event.hidden
  })
}

/**
 * Voice 1 keeps its rests printed: a hidden rest of voice 1 stays hidden only where another voice
 * attacks a note inside it (a melody note written in a lower voice takes its place, as a MIDI take
 * writes it); with nothing attacked there any more, it is shown again. `length` is the measure's.
 */
export function showBareRests(measure: StaffMeasure, length: Fraction): void {
  if (!measure.extraVoices) {
    for (const event of measure.events) if (event.kind === 'rest') delete event.hidden
    return
  }
  const attacks = measure.extraVoices.flatMap((events) => {
    const starts = onsets(events)
    return events.flatMap((event, i) => (event.kind === 'note' ? [starts[i]] : []))
  })
  let position = ZERO
  for (const event of measure.events) {
    const end = event.kind === 'rest' && event.fullMeasure ? length : add(position, eventLength(event))
    if (event.kind === 'rest' && event.hidden) {
      const covered = attacks.some((at) => compare(at, position) >= 0 && compare(at, end) < 0)
      if (!covered) delete event.hidden
    }
    position = end
  }
}

/**
 * The default look of the rests of a measure whose voice `voice` (0-based) was rewritten:
 * `hideSpareRests` on that voice when it is a voice 2 to 4, `showBareRests` on voice 1.
 */
export function tidyRests(measure: StaffMeasure, voice: number, length: Fraction): void {
  const events = voice > 0 ? voiceEvents(measure, voice) : undefined
  if (events) hideSpareRests(events)
  showBareRests(measure, length)
}

/** Number of voices used anywhere in the staff. */
export function staffVoiceCount(staff: Staff): number {
  return Math.max(1, ...staff.measures.map((measure) => 1 + (measure.extraVoices?.length ?? 0)))
}

/**
 * The events of one voice through the staff, in order, with their measure index. Where a measure
 * lacks the voice, `undefined` marks the break: a tie does not continue across it.
 */
export function voiceChain(staff: Staff, voice: number): ({ event: Event; measure: number } | undefined)[] {
  const chain: ({ event: Event; measure: number } | undefined)[] = []
  staff.measures.forEach((measure, index) => {
    const events = voiceEvents(measure, voice)
    if (events) for (const event of events) chain.push({ event, measure: index })
    else if (chain.at(-1) !== undefined) chain.push(undefined)
  })
  return chain
}

/**
 * Removes the ties of a voice that no longer lead to the same pitch (what followed was deleted, moved or
 * overwritten), except those of the events in `keep` (just written: the next call may write their continuation).
 */
export function untieDangling(staff: Staff, voice: number, keep: ReadonlySet<string> = new Set()): void {
  const events = voiceChain(staff, voice).map((entry) => entry?.event)
  events.forEach((event, index) => {
    if (event?.kind !== 'note' || keep.has(event.id)) return
    const next = events[index + 1]
    for (const head of event.heads) {
      if (head.tieToNext && !(next?.kind === 'note' && next.heads.some((other) => samePitch(other.pitch, head.pitch))))
        head.tieToNext = false
    }
  })
}
