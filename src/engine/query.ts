import { formatPitch as formatPitchOf, formatPitchInKey } from './model/pitch'
import type { Event, Id, NoteHead, Pitch, Score, Staff } from './model/types'
import { measureVoices } from './voices'

export interface Location {
  staff: Staff
  /** 0-based measure index. */
  measureIndex: number
  event: Event
  /** Set when the id is a note head. */
  head?: NoteHead
  /** 0-based voice of the event in its measure. */
  voice: number
}

/** Finds the event or note head with this id (as found on SVG elements rendered by Verovio). */
export function locate(score: Score, id: Id): Location | undefined {
  for (const staff of score.staves) {
    for (const [measureIndex, measure] of staff.measures.entries()) {
      for (const [voice, events] of measureVoices(measure).entries()) {
        for (const event of events) {
          if (event.id === id) return { staff, measureIndex, event, voice }
          if (event.kind !== 'note') continue
          const head = event.heads.find((candidate) => candidate.id === id)
          if (head) return { staff, measureIndex, event, head, voice }
        }
      }
    }
  }
  return undefined
}

const VALUE_NAMES_FR: Record<Event['value'], string> = {
  whole: 'ronde',
  half: 'blanche',
  quarter: 'noire',
  eighth: 'croche',
  '16th': 'double croche',
  '32nd': 'triple croche',
}

/** Short French description of an element, e.g. "Flûte, mesure 1 : G5, ronde". */
export function describe(location: Location, fifths?: number): string {
  const formatPitch = (pitch: Pitch) => (fifths === undefined ? formatPitchOf(pitch) : formatPitchInKey(pitch, fifths))
  const { staff, measureIndex, event, head } = location
  const where = `${staff.name}, mesure ${measureIndex + 1}${location.voice > 0 ? `, voix ${location.voice + 1}` : ''}`
  if (event.kind === 'rest') return `${where} : silence${event.hidden ? ' caché' : ''}`
  const pitches = head ? formatPitch(head.pitch) : event.heads.map((h) => formatPitch(h.pitch)).join('+')
  const dots = event.dots > 0 ? ' pointée' : ''
  const tuplet = event.tuplet ? ` (n-olet ${event.tuplet.actual}:${event.tuplet.normal})` : ''
  return `${where} : ${pitches}, ${VALUE_NAMES_FR[event.value]}${dots}${tuplet}`
}

/** True when the score has a single instrument (both hands of a piano are one). */
export function onlyPart(score: Score): boolean {
  return new Set(score.staves.map((staff) => staff.part?.id ?? staff.id)).size === 1
}

/** Whether the name of a staff's instrument is printed: not for the only instrument of a score, unless asked. */
export function printsName(score: Score, staff: Staff): boolean {
  return !staff.nameHidden && (!!staff.nameShown || !onlyPart(score))
}
