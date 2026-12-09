/**
 * The selection made in the app (click, drag, marker, lasso): how it is described to the model and in
 * the selection chip, and how a set of drawn-over notes becomes a selection.
 */
import { formatPitchInKey } from '../engine/model/pitch'
import type { Event, Score, Staff } from '../engine/model/types'
import { describe, locate, type Location } from '../engine/query'
import { measureEvents } from '../engine/voices'

/**
 * What the user selected in the app: notes and rests by id, or a measure range (1-based, inclusive)
 * of one staff, or of the staves from `staffId` down to `lastStaffId` in score order.
 */
export type UISelection =
  { kind: 'notes'; ids: string[] } | { kind: 'range'; staffId: string; lastStaffId?: string; from: number; to: number }

/** Above this many notes, a note selection is described by staff and measure rather than note by note. */
const DETAILED_NOTES = 6
/** Notes listed per staff in the description of a range. */
const RANGE_NOTES = 12

/** The staves of a range, top to bottom; empty when a staff is gone. */
export function rangeStaves(score: Score, selection: Extract<UISelection, { kind: 'range' }>): Staff[] {
  const first = score.staves.findIndex((staff) => staff.id === selection.staffId)
  const last = score.staves.findIndex((staff) => staff.id === (selection.lastStaffId ?? selection.staffId))
  if (first < 0 || last < 0) return []
  return score.staves.slice(Math.min(first, last), Math.max(first, last) + 1)
}

const measuresText = (from: number, to: number) => (from === to ? `measure ${from}` : `measures ${from}–${to}`)
const mesuresText = (from: number, to: number) => (from === to ? `mesure ${from}` : `mesures ${from}–${to}`)

/** "Flûte", "Flûte et Altos", "Flûte, Hautbois et Altos", "4 portées (Flûte à Altos)". */
function staffNames(staves: Staff[]): string {
  const names = staves.map((staff) => staff.name)
  if (names.length <= 1) return names.join('')
  if (names.length > 3) return `${names.length} portées (${names[0]} à ${names.at(-1)})`
  return `${names.slice(0, -1).join(', ')} et ${names.at(-1)}`
}

/** "n12 C3", "e5 rest": an element as the model reads it, in the key of its measure. */
function elementText(score: Score, location: Location, id: string): string {
  const fifths = score.measures[location.measureIndex].key.fifths
  const voice = location.voice > 0 ? ` (voice ${location.voice + 1})` : ''
  if (location.event.kind === 'rest') return `${id} rest${voice}`
  const heads = location.head ? [location.head] : location.event.heads
  return `${id} ${heads.map((head) => formatPitchInKey(head.pitch, fifths)).join('+')}${voice}`
}

interface Located {
  id: string
  location: Location
}

function located(score: Score, ids: string[]): Located[] {
  return ids.flatMap((id) => {
    const location = locate(score, id)
    return location ? [{ id, location }] : []
  })
}

/** The staves and measure span of located elements, staves in score order. */
function span(score: Score, items: Located[]): { staves: Staff[]; from: number; to: number } {
  const staves = score.staves.filter((staff) => items.some((item) => item.location.staff === staff))
  const measures = items.map((item) => item.location.measureIndex + 1)
  return { staves, from: Math.min(...measures), to: Math.max(...measures) }
}

/** Text given to the model and kept in the history; undefined when the selection is gone. */
export function describeSelection(score: Score, selection: UISelection | undefined): string | undefined {
  if (!selection) return undefined
  if (selection.kind === 'notes') {
    const items = located(score, selection.ids)
    if (items.length === 0) return undefined
    if (items.length <= DETAILED_NOTES) {
      const fifths = (item: Located) => score.measures[item.location.measureIndex].key.fifths
      return `notes ${items.map((item) => `${item.id} (${describe(item.location, fifths(item))})`).join(', ')}`
    }
    // Many notes (a marker or a lasso): grouped by staff and measure, every id kept for the tools.
    const { staves, from, to } = span(score, items)
    const groups = staves.map((staff) => {
      const ofStaff = items.filter((item) => item.location.staff === staff)
      const measures = [...new Set(ofStaff.map((item) => item.location.measureIndex))]
      const parts = measures.map((index) => {
        const inMeasure = ofStaff.filter((item) => item.location.measureIndex === index)
        return `m${index + 1}: ${inMeasure.map((item) => elementText(score, item.location, item.id)).join(', ')}`
      })
      return `${staff.id} ${parts.join('; ')}`
    })
    const where = staves.map((staff) => `${staff.id} "${staff.name}"`).join(', ')
    return `${items.length} notes or rests on ${staves.length > 1 ? 'staves' : 'staff'} ${where}, ${measuresText(from, to)} (${groups.join(' | ')})`
  }
  const staves = rangeStaves(score, selection)
  if (staves.length === 0 || selection.to > score.measures.length) return undefined
  const range = measuresText(selection.from, selection.to)
  const fifths = score.measures[selection.from - 1].key.fifths
  const notesOf = (staff: Staff) => {
    const notes = staff.measures
      .slice(selection.from - 1, selection.to)
      .flatMap((measure) =>
        measureEvents(measure).flatMap((event) =>
          event.kind === 'note' ? event.heads.map((h) => `${h.id} ${formatPitchInKey(h.pitch, fifths)}`) : [],
        ),
      )
    return notes.length > RANGE_NOTES ? `${notes.slice(0, RANGE_NOTES).join(', ')}…` : notes.join(', ')
  }
  if (staves.length === 1) {
    const [staff] = staves
    const notes = notesOf(staff)
    return `staff ${staff.id} "${staff.name}", ${range}${notes ? ` (notes: ${notes})` : ' (rests only)'}`
  }
  const where = staves.map((staff) => `${staff.id} "${staff.name}"`).join(', ')
  const notes = staves.map((staff) => `${staff.id}: ${notesOf(staff) || 'rests only'}`).join(' | ')
  return `staves ${where}, ${range} (one tool call per staff; notes: ${notes})`
}

/** Short French text of the selection chip; undefined when the selection is gone. */
export function selectionLabel(score: Score, selection: UISelection | undefined): string | undefined {
  if (!selection) return undefined
  if (selection.kind === 'range') {
    const staves = rangeStaves(score, selection)
    if (staves.length === 0) return undefined
    return `${staffNames(staves)}, ${mesuresText(selection.from, selection.to)}`
  }
  const items = located(score, selection.ids)
  if (items.length === 0) return undefined
  if (items.length === 1) return `${items[0].id} (${describe(items[0].location)})`
  const rests = items.filter((item) => item.location.event.kind === 'rest').length
  const notes = items.length - rests
  const count = [
    notes > 0 ? `${notes} note${notes > 1 ? 's' : ''}` : '',
    rests > 0 ? `${rests} silence${rests > 1 ? 's' : ''}` : '',
  ]
    .filter(Boolean)
    .join(' et ')
  const { staves, from, to } = span(score, items)
  return `${staffNames(staves)}, ${mesuresText(from, to)} : ${count}`
}

/** Ids of every note head and rest of the range: what it covers, as a note selection. */
function rangeIds(score: Score, selection: Extract<UISelection, { kind: 'range' }>): string[] {
  return rangeStaves(score, selection).flatMap((staff) =>
    staff.measures
      .slice(selection.from - 1, selection.to)
      .flatMap((measure) => measureEvents(measure).flatMap(eventIds)),
  )
}

const eventIds = (event: Event): string[] => (event.kind === 'note' ? event.heads.map((head) => head.id) : [event.id])

/**
 * The selection made by drawing over notes and rests (marker, lasso), added to `previous` if given.
 * Whole measures of adjacent staves, every note and rest of them drawn over, become a measure range;
 * otherwise the notes and rests, by id. Undefined when no id is in the score.
 */
export function selectionFromIds(score: Score, ids: string[], previous?: UISelection): UISelection | undefined {
  const before = !previous ? [] : previous.kind === 'notes' ? previous.ids : rangeIds(score, previous)
  const items = located(score, [...new Set([...before, ...ids])])
  if (items.length === 0) return undefined
  const chosen = new Set(items.map((item) => item.id))
  const { staves, from, to } = span(score, items)
  const first = score.staves.indexOf(staves[0])
  const last = score.staves.indexOf(staves.at(-1)!)
  const block = score.staves.slice(first, last + 1)
  const whole = block.every((staff) =>
    staff.measures
      .slice(from - 1, to)
      .every((measure) =>
        measureEvents(measure).every((event) => chosen.has(event.id) || eventIds(event).every((id) => chosen.has(id))),
      ),
  )
  if (whole) {
    const lastStaffId = block.length > 1 ? block.at(-1)!.id : undefined
    return { kind: 'range', staffId: block[0].id, ...(lastStaffId ? { lastStaffId } : {}), from, to }
  }
  return { kind: 'notes', ids: items.map((item) => item.id) }
}

/** The measures a selection covers, for the view of long scores and playback. */
export function selectionFocus(
  score: Score,
  selection: UISelection | undefined,
): { from: number; to: number } | undefined {
  if (!selection) return undefined
  if (selection.kind === 'range') return { from: selection.from, to: selection.to }
  const measures = located(score, selection.ids).map((item) => item.location.measureIndex + 1)
  return measures.length > 0 ? { from: Math.min(...measures), to: Math.max(...measures) } : undefined
}
