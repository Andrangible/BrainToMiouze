import { onsets } from '../measure'
import { beatLength } from '../model/duration'
import { div } from '../model/fraction'
import { newId } from '../model/ids'
import type { Articulation, Event, NoteEvent, Score, Staff } from '../model/types'
import { EngineError, type OpResult } from './errors'
import { describeSelection, resolveSelection, type SelectionInput } from './selection'
import { staffVoiceCount, voiceChain, voiceEvents } from '../voices'

export type ArticulationKind = Articulation | 'slur'
export type SlurGrouping = 'selection' | 'tuplet' | 'beat' | 'measure'

export interface AddArticulationParams {
  selection: SelectionInput
  articulation: ArticulationKind
  /** Slurs only: one slur over each run of notes in the selection (default), each tuplet, each beat or each measure. */
  slurGroups?: SlurGrouping
  /** Remove the articulation (or the slurs) instead of adding it. */
  remove?: boolean
}

/** Distance between the positions of two voices, more than the events of a staff. */
const VOICE_SPACING = 1e7

/** Articulations that replace each other on the same note. */
const EXCLUSIVE: Partial<Record<Articulation, Articulation>> = {
  staccato: 'staccatissimo',
  staccatissimo: 'staccato',
  accent: 'marcato',
  marcato: 'accent',
}

function slurGroups(score: Score, staff: Staff, events: Set<string>, grouping: SlurGrouping): NoteEvent[][] {
  const groups: NoteEvent[][] = []
  let current: NoteEvent[] = []
  let currentKey: string | undefined
  const flush = () => {
    if (current.length >= 2) groups.push(current)
    current = []
    currentKey = undefined
  }
  // Slurs stay in one voice: each voice is grouped on its own, through the staff.
  for (let voice = 0; voice < staffVoiceCount(staff); voice++) {
    flush()
    staff.measures.forEach((measure, index) => {
      const events = voiceEvents(measure, voice)
      if (!events) return flush()
      voiceSlurGroups(index, events)
    })
  }
  flush()
  return groups

  function voiceSlurGroups(index: number, measureEvents: Event[]): void {
    const starts = onsets(measureEvents)
    const beat = beatLength(score.measures[index].time)
    measureEvents.forEach((event, i) => {
      if (!events.has(event.id) || event.kind !== 'note') {
        flush()
        return
      }
      let key: string | undefined
      if (grouping === 'tuplet') key = event.tuplet?.id
      else if (grouping === 'beat') key = `${index}:${Math.floor(div(starts[i], beat).n / div(starts[i], beat).d)}`
      else if (grouping === 'measure') key = `${index}`
      else key = 'run'
      if (key === undefined) {
        flush()
        return
      }
      if (currentKey !== undefined && key !== currentKey) flush()
      current.push(event)
      currentKey = key
    })
  }
}

/** Adds or removes an articulation, or slurs, on the selected notes. */
export function addArticulation(score: Score, params: AddArticulationParams): OpResult {
  const selection = resolveSelection(score, params.selection)
  const notes = selection.events.filter((entry) => entry.event.kind === 'note')
  if (notes.length === 0) throw new EngineError(`No notes in the selection (${describeSelection(selection)})`)

  if (params.articulation === 'slur') {
    const changed: string[] = []
    let count = 0
    for (const staff of selection.staves) {
      const selected = new Set(notes.filter((entry) => entry.staff === staff).map((entry) => entry.event.id))
      // Positions along each voice, far apart, so that spans of different voices never overlap.
      const position = new Map<string, number>()
      for (let voice = 0; voice < staffVoiceCount(staff); voice++) {
        voiceChain(staff, voice).forEach((entry, index) => {
          if (entry) position.set(entry.event.id, voice * VOICE_SPACING + index)
        })
      }
      const span = (start: string, end: string) => [position.get(start) ?? -1, position.get(end) ?? -1]
      const overlaps = (a: number[], b: number[]) => a[0] <= b[1] && b[0] <= a[1]
      if (params.remove) {
        // One range per voice, from the first to the last selected note of the voice.
        const ranges = new Map<number, number[]>()
        for (const id of selected) {
          const at = position.get(id) ?? -1
          const voice = Math.floor(at / VOICE_SPACING)
          const range = ranges.get(voice)
          ranges.set(voice, range ? [Math.min(range[0], at), Math.max(range[1], at)] : [at, at])
        }
        const before = score.spanners.length
        score.spanners = score.spanners.filter(
          (s) =>
            s.kind !== 'slur' ||
            s.staffId !== staff.id ||
            ![...ranges.values()].some((range) => overlaps(span(s.start, s.end), range)),
        )
        count += before - score.spanners.length
        continue
      }
      const groups = slurGroups(score, staff, selected, params.slurGroups ?? 'selection')
      for (const group of groups) {
        const range = [position.get(group[0].id)!, position.get(group[group.length - 1].id)!]
        // A new slur replaces the slurs it overlaps on this staff.
        score.spanners = score.spanners.filter(
          (s) => s.kind !== 'slur' || s.staffId !== staff.id || !overlaps(span(s.start, s.end), range),
        )
        const slur = {
          kind: 'slur' as const,
          id: newId(score, 's'),
          staffId: staff.id,
          start: group[0].id,
          end: group[group.length - 1].id,
        }
        score.spanners.push(slur)
        changed.push(slur.id)
        count += 1
      }
    }
    if (!params.remove && count === 0) {
      throw new EngineError(
        `No group of at least 2 notes to slur with grouping "${params.slurGroups ?? 'selection'}" in ${describeSelection(selection)}`,
      )
    }
    return {
      changedIds: changed,
      warnings: [],
      summary: `${params.remove ? 'Removed' : 'Added'} ${count} slur(s) (${describeSelection(selection)})`,
    }
  }

  const articulation = params.articulation
  const touched: Event[] = []
  for (const { event } of notes) {
    if (event.kind !== 'note') continue
    const has = event.articulations.includes(articulation)
    if (params.remove) {
      if (has) event.articulations = event.articulations.filter((a) => a !== articulation)
    } else if (!has) {
      const exclusive = EXCLUSIVE[articulation]
      event.articulations = [...event.articulations.filter((a) => a !== exclusive), articulation]
    }
    touched.push(event)
  }
  return {
    changedIds: touched.flatMap((event) => (event.kind === 'note' ? event.heads.map((head) => head.id) : [])),
    warnings: [],
    summary: `${params.remove ? 'Removed' : 'Added'} ${articulation} on ${touched.length} note(s) (${describeSelection(selection)})`,
  }
}
