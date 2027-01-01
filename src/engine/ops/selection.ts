/**
 * Selections, as given by the user (click, range) or by the model: note ids, or a staff and a
 * measure range. A missing staff means every staff; missing measures mean the whole score.
 */
import { locate } from '../query'
import type { Event, NoteHead, Score, Staff } from '../model/types'
import { EngineError } from './errors'
import { measureIndex } from './position'
import { findStaff } from './staves'
import { measureVoices, voiceEvents } from '../voices'

export interface SelectionInput {
  /** Note head, rest or event ids. */
  notes?: string[]
  staff?: string
  /** 1-based, inclusive. */
  measures?: { from: number; to: number }
}

export interface SelectedEvent {
  staff: Staff
  /** 0-based measure index. */
  measure: number
  event: Event
  /** When a single head of a chord was selected. */
  head?: NoteHead
  /** All the heads selected one by one in this event; absent when the event was selected whole. */
  heads?: NoteHead[]
  /** 0-based voice of the event in its measure. */
  voice: number
}

export interface ResolvedSelection {
  staves: Staff[]
  /** 0-based inclusive measure range covered by the selection. */
  from: number
  to: number
  /** Selected events, in score order (staff, measure, voice, then time). */
  events: SelectedEvent[]
  byNotes: boolean
  /** Every staff and every measure (e.g. "transpose tout"). */
  wholeScore: boolean
}

export function resolveSelection(score: Score, selection: SelectionInput = {}): ResolvedSelection {
  if (score.staves.length === 0) throw new EngineError('The score has no staff yet')
  if (selection.notes && selection.notes.length > 0) {
    const events: SelectedEvent[] = []
    const seen = new Map<string, SelectedEvent>()
    for (const id of selection.notes) {
      // The score view writes "C4#n274": accept the id copied with its pitch or its "#".
      const location = locate(score, id.slice(id.lastIndexOf('#') + 1))
      if (!location) throw new EngineError(`Unknown note id "${id}": use ids from the score view or the selection`)
      const { staff, measureIndex: measure, event, head, voice } = location
      const known = seen.get(event.id)
      if (known) {
        // Another head of the same chord, or the whole chord.
        if (!head) delete known.heads
        else if (known.heads && !known.heads.includes(head)) known.heads.push(head)
        continue
      }
      const entry: SelectedEvent = { staff, measure, event, head, voice, ...(head ? { heads: [head] } : {}) }
      seen.set(event.id, entry)
      events.push(entry)
    }
    const order = (entry: SelectedEvent) => score.staves.indexOf(entry.staff) * 1e6 + entry.measure * 10 + entry.voice
    const indexIn = (entry: SelectedEvent) =>
      voiceEvents(entry.staff.measures[entry.measure], entry.voice)!.indexOf(entry.event)
    events.sort((a, b) => order(a) - order(b) || indexIn(a) - indexIn(b))
    const staves = [...new Set(events.map((entry) => entry.staff))]
    const measures = events.map((entry) => entry.measure)
    return { staves, from: Math.min(...measures), to: Math.max(...measures), events, byNotes: true, wholeScore: false }
  }

  const staves = selection.staff ? [findStaff(score, selection.staff)] : score.staves
  const from = selection.measures ? measureIndex(score, selection.measures.from) : 0
  const to = selection.measures ? measureIndex(score, selection.measures.to) : score.measures.length - 1
  if (to < from) throw new EngineError(`Invalid measure range ${from + 1}–${to + 1}`)
  const events: SelectedEvent[] = []
  for (const staff of staves) {
    for (let measure = from; measure <= to; measure++) {
      measureVoices(staff.measures[measure]).forEach((list, voice) => {
        for (const event of list) events.push({ staff, measure, event, voice })
      })
    }
  }
  const wholeScore = !selection.staff && from === 0 && to === score.measures.length - 1
  return { staves, from, to, events, byNotes: false, wholeScore }
}

/** "p1 "Flûte" m1–2" style description for summaries. */
export function describeSelection(selection: ResolvedSelection): string {
  const staves = selection.staves.map((staff) => `${staff.id} "${staff.name}"`).join(', ')
  const range =
    selection.from === selection.to ? `m${selection.from + 1}` : `m${selection.from + 1}–${selection.to + 1}`
  return `${staves}, ${range}`
}
