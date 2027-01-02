/**
 * Moving the selection from note to note without drawing it again: the arrows of the radial menu.
 */
import { onsets } from '../engine/measure'
import { compare, type Fraction } from '../engine/model/fraction'
import { midiNumber } from '../engine/model/pitch'
import type { Event, NoteHead, Score, Staff } from '../engine/model/types'
import { locate, type Location } from '../engine/query'
import { measureVoices } from '../engine/voices'
import { eventIds, rangeStaves, type UISelection } from './selection'

export type MoveDirection = 'previous' | 'next' | 'up' | 'down'

/** What each arrow selects; a direction that leads nowhere is absent. */
export type SelectionMoves = Partial<Record<MoveDirection, UISelection>>

const select = (ids: string[]): UISelection => ({ kind: 'notes', ids })

/**
 * From notes or rests: the figure (a note, a whole chord or a rest) before the first one or after the
 * last one, in the same voice of the same staff; up and down, the notes struck together on that staff,
 * in any voice. From a range of measures: the measure before or after it, on the same staves.
 */
export function selectionMoves(score: Score, selection: UISelection | undefined): SelectionMoves {
  if (!selection) return {}
  if (selection.kind === 'range') {
    if (rangeStaves(score, selection).length === 0) return {}
    const measure = (number: number): UISelection => ({ ...selection, from: number, to: number })
    return {
      ...(selection.from > 1 ? { previous: measure(selection.from - 1) } : {}),
      ...(selection.to < score.measures.length ? { next: measure(selection.to + 1) } : {}),
    }
  }
  const places = selection.ids.flatMap((id) => {
    const location = locate(score, id)
    return location ? [{ location, at: onsetOf(location) }] : []
  })
  if (places.length === 0) return {}
  // Notes of several staves: the arrows go on from the upper one.
  const staff = score.staves.find((candidate) => places.some((place) => place.location.staff === candidate))!
  const ordered = places
    .filter((place) => place.location.staff === staff)
    .sort(
      (a, b) =>
        a.location.measureIndex - b.location.measureIndex || compare(a.at, b.at) || a.location.voice - b.location.voice,
    )
  const first = ordered[0].location
  // Of several voices ending together, the upper one goes on.
  const end = ordered.at(-1)!
  const last = ordered.find(
    (place) => place.location.measureIndex === end.location.measureIndex && compare(place.at, end.at) === 0,
  )!.location

  const previous = neighbor(staff, first, -1)
  const next = neighbor(staff, last, 1)
  // Up and down make sense from one figure only.
  const single = ordered.length === places.length && ordered.every((place) => place.location.event === first.event)
  return {
    ...(previous ? { previous: select(eventIds(previous)) } : {}),
    ...(next ? { next: select(eventIds(next)) } : {}),
    ...(single ? verticalMoves(staff, first, selection.ids) : {}),
  }
}

function onsetOf(location: Location): Fraction {
  const events = measureVoices(location.staff.measures[location.measureIndex])[location.voice]
  return onsets(events)[events.indexOf(location.event)]
}

/** The next or previous event of the voice; hidden rests, and the measures without the voice, are passed over. */
function neighbor(staff: Staff, { event, voice }: Location, step: 1 | -1): Event | undefined {
  const events = staff.measures.flatMap((measure) => measureVoices(measure)[voice] ?? [])
  const shown = (candidate: Event) => candidate.kind === 'note' || !candidate.hidden
  const index = events.indexOf(event)
  return step === 1 ? events.slice(index + 1).find(shown) : events.slice(0, index).findLast(shown)
}

/**
 * Up and down among the notes struck at the place of `location`. A whole chord leads to its top or its
 * bottom note; beyond the last note, back to the whole chord. A rest stands above the notes in voices
 * 1 and 3, below them in voices 2 and 4.
 */
function verticalMoves(staff: Staff, location: Location, ids: string[]): SelectionMoves {
  const at = onsetOf(location)
  const column: { head: NoteHead; event: Event }[] = measureVoices(staff.measures[location.measureIndex])
    .flatMap((events) => {
      const starts = onsets(events)
      return events.filter((_, i) => compare(starts[i], at) === 0)
    })
    .flatMap((event) => (event.kind === 'note' ? event.heads.map((head) => ({ head, event })) : []))
    .sort((a, b) => midiNumber(a.head.pitch) - midiNumber(b.head.pitch))
  const go = (direction: 'up' | 'down', note: { head: NoteHead } | undefined): SelectionMoves =>
    note ? { [direction]: select([note.head.id]) } : {}

  const { event } = location
  if (event.kind === 'rest') return location.voice % 2 === 0 ? go('down', column.at(-1)) : go('up', column[0])
  const chosen = event.heads.filter((head) => ids.includes(head.id) || ids.includes(event.id))
  if (chosen.length > 1) {
    const own = column.filter((note) => chosen.includes(note.head))
    return { ...go('up', own.at(-1)), ...go('down', own[0]) }
  }
  const index = column.findIndex((note) => note.head === chosen[0])
  const chord: SelectionMoves[MoveDirection] = event.heads.length > 1 ? select(eventIds(event)) : undefined
  const beyond = (direction: 'up' | 'down'): SelectionMoves => (chord ? { [direction]: chord } : {})
  return {
    ...(index + 1 < column.length ? go('up', column[index + 1]) : beyond('up')),
    ...(index > 0 ? go('down', column[index - 1]) : beyond('down')),
  }
}
