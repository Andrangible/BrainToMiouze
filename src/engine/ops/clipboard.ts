/**
 * Copy and paste of the manual commands (radial menu, Ctrl+C, Ctrl+X, Ctrl+V), without the model. What is
 * copied is a `Fragment`: music on its own, with no link to the score it comes from (it can be pasted in
 * another one). The errors are read by the person, in French.
 */
import { restValuesToFill } from '../measure'
import { eventLength, measureLength } from '../model/duration'
import { add, compare, equals, type Fraction, sub, ZERO } from '../model/fraction'
import { newId } from '../model/ids'
import { samePitch } from '../model/pitch'
import type { Anchor, ChordSymbol, DynamicMark, Event, Id, NoteEvent, NoteHead, Score, Staff } from '../model/types'
import { showBareRests, staffVoiceCount, voiceEvents } from '../voices'
import { chordStaff } from './chordSymbols'
import { Cloner, writtenOut } from './clone'
import { deleteSelection } from './delete'
import { reanchorDirections } from './directions'
import { EngineError, type OpResult } from './errors'
import { changedIdsOf } from './insertNotes'
import {
  durationOf,
  endOf,
  insertionIndex,
  type Lane,
  laneName,
  lanesOf,
  measureStart,
  notesBetween,
  placedEvents,
  positionAt,
  pushedEvents,
  restsBetween,
  rewritten,
  staffEnd,
  startOf,
  tieChain,
  writeAt,
  type WriteMode,
} from './manual'
import { rangeWarnings } from './pitches'
import { resolveSelection, type SelectionInput } from './selection'

/** A place in a fragment: the time from its start, and whether it was written at the end of a measure. */
interface FragmentPlace {
  at: Fraction
  /** On a barline, the end of the measure before it rather than the start of the next one. */
  atEnd: boolean
}

interface FragmentEvent {
  at: Fraction
  /** With its ids in the source score: they only link the slurs and trill lines. */
  event: Event
}

interface FragmentStaff {
  /** Rank below the first staff of the fragment. */
  row: number
  name: string
  /** The events of each voice (0-based) that has some, in order; gaps where nothing was copied. */
  voices: { voice: number; events: FragmentEvent[] }[]
  /** Slurs with both ends copied, by the ids of these events. */
  slurs: { start: Id; end: Id }[]
  // The marks of whole measures only.
  dynamics: (FragmentPlace & { mark: DynamicMark })[]
  hairpins: { type: 'crescendo' | 'diminuendo'; start: FragmentPlace; end: FragmentPlace }[]
  /** Absent when the staff cannot hold chord symbols (the left hand of a piano). */
  chords?: { at: Fraction; chord: Omit<ChordSymbol, 'id' | 'offset'> }[]
}

/** Copied music: whole measures, or notes and rests. */
export interface Fragment {
  /** Number of whole measures; absent for notes and rests chosen one by one. */
  measures?: number
  length: Fraction
  staves: FragmentStaff[]
  /** Notes (a tied note counts once) and, without notes, rests: what the clipboard holds, in words. */
  notes: number
  rests: number
}

export interface CopyResult {
  fragment: Fragment
  /** The notes and rests copied, by id (tied notes whole): what a cut erases. */
  ids: string[]
}

/** Ties that lead to the next copied note of the same pitch stay; the others are cut by the edge of the copy. */
function cutTies(events: FragmentEvent[]): void {
  events.forEach(({ at, event }, i) => {
    if (event.kind !== 'note') return
    const next = events[i + 1]
    const follows = next?.event.kind === 'note' && equals(next.at, add(at, eventLength(event)))
    for (const head of event.heads) {
      if (!head.tieToNext) continue
      head.tieToNext =
        follows && next.event.kind === 'note' && next.event.heads.some((other) => samePitch(other.pitch, head.pitch))
    }
  })
}

/**
 * The selected notes and rests of a voice, by their place in the score. A tied note is one note: copied
 * whole. A tuplet is copied whole too, the notes that were not selected as rests.
 */
function selectedEvents(score: Score, lane: Lane): { events: FragmentEvent[]; ids: string[] } {
  const flat = placedEvents(score, lane)
  const picked = new Map<number, Set<NoteHead> | 'rest'>()
  for (const { event, heads } of lane.selected) {
    const index = flat.findIndex((placed) => placed.event === event)
    if (event.kind === 'rest') {
      picked.set(index, 'rest')
      continue
    }
    for (const head of heads ?? event.heads) {
      for (const link of tieChain(flat, index, head)) {
        const at = flat.indexOf(link.placed)
        const known = picked.get(at)
        picked.set(at, (known instanceof Set ? known : new Set<NoteHead>()).add(link.head))
      }
    }
  }
  const tuplets = new Set([...picked.keys()].flatMap((index) => flat[index].event.tuplet?.id ?? []))
  const events: FragmentEvent[] = []
  const ids: string[] = []
  flat.forEach((placed, index) => {
    const heads = picked.get(index)
    const { event } = placed
    if (!heads && !(event.tuplet && tuplets.has(event.tuplet.id))) return
    let at = startOf(score, placed)
    if (event.kind === 'rest') {
      for (const part of writtenOut(event, measureLength(score.measures[placed.measure].time))) {
        events.push({ at, event: structuredClone(part) })
        at = add(at, eventLength(part))
      }
      if (heads) ids.push(event.id)
      return
    }
    if (!(heads instanceof Set)) {
      const { id, value, dots, tuplet } = event
      events.push({ at, event: structuredClone({ kind: 'rest', id, value, dots, tuplet }) })
      return
    }
    ids.push(...[...heads].map((head) => head.id))
    const copy = structuredClone(event)
    if (heads.size < event.heads.length) {
      // Part of a chord: its ornament and grace notes stay with the chord, as when it changes voice.
      const kept = new Set([...heads].map((head) => head.id))
      copy.heads = copy.heads.filter((head) => kept.has(head.id))
      delete copy.ornament
      delete copy.graces
    }
    events.push({ at, event: copy })
  })
  cutTies(events)
  return { events, ids }
}

/** Every event of a voice in measures `from`–`to` (0-based), from the start of the first one. */
function measuresEvents(score: Score, staff: Staff, voice: number, from: number, to: number): FragmentEvent[] {
  const events: FragmentEvent[] = []
  let start = ZERO
  for (let index = from; index <= to; index++) {
    const length = measureLength(score.measures[index].time)
    let at = start
    for (const event of voiceEvents(staff.measures[index], voice) ?? []) {
      for (const part of writtenOut(event, length)) {
        events.push({ at, event: structuredClone(part) })
        at = add(at, eventLength(part))
      }
    }
    start = add(start, length)
  }
  cutTies(events)
  return events
}

/** The dynamics, hairpins (whole ones only) and chord symbols of measures `from`–`to` of a staff. */
function measuresMarks(score: Score, staff: Staff, from: number, to: number) {
  const origin = measureStart(score, from)
  const end = measureStart(score, to + 1)
  const place = (anchor: Anchor): FragmentPlace => {
    const time = add(measureStart(score, anchor.measure), anchor.offset)
    const length = measureLength(score.measures[anchor.measure].time)
    return { at: sub(time, origin), atEnd: equals(anchor.offset, length) || equals(time, end) }
  }
  const marks: Pick<FragmentStaff, 'dynamics' | 'hairpins' | 'chords'> = { dynamics: [], hairpins: [] }
  if (chordStaff(score, staff) === staff) marks.chords = []
  for (let measure = from; measure <= to; measure++) {
    for (const { mark, offset } of staff.measures[measure].dynamics) {
      marks.dynamics.push({ ...place({ measure, offset }), mark })
    }
    for (const { id: _id, offset, ...chord } of staff.measures[measure].chords ?? []) {
      marks.chords?.push({ at: place({ measure, offset }).at, chord: structuredClone(chord) })
    }
  }
  for (const spanner of score.spanners) {
    if (spanner.kind !== 'hairpin' || spanner.staffId !== staff.id) continue
    const [start, stop] = [place(spanner.start), place(spanner.end)]
    if (compare(start.at, ZERO) < 0 || compare(stop.at, sub(end, origin)) > 0) continue
    marks.hairpins.push({ type: spanner.type, start, end: stop })
  }
  return marks
}

/**
 * Copies the selection: whole measures of adjacent staves (every voice, rests, dynamics, hairpins and
 * chord symbols included), or notes and rests by id with what is written on them (articulations,
 * ornaments, grace notes) and the slurs between them. The score does not change.
 */
export function copyFragment(score: Score, inputs: SelectionInput[]): CopyResult {
  const ids: string[] = []
  const staves: FragmentStaff[] = []
  let measures: number | undefined
  let origin = ZERO
  let end = ZERO
  const selections = inputs.map((input) => resolveSelection(score, input))
  if (selections.length > 0 && !selections[0].byNotes) {
    const { from, to } = selections[0]
    measures = to - from + 1
    origin = measureStart(score, from)
    end = measureStart(score, to + 1)
    for (const staff of selections.flatMap((selection) => selection.staves)) {
      const voices = Array.from({ length: staffVoiceCount(staff) }, (_, voice) => ({
        voice,
        events: measuresEvents(score, staff, voice, from, to),
      })).filter(({ voice, events }) => voice === 0 || events.some(({ event }) => event.kind === 'note'))
      const row = score.staves.indexOf(staff)
      staves.push({ row, name: staff.name, voices, slurs: [], ...measuresMarks(score, staff, from, to) })
    }
  } else {
    for (const lane of selections.flatMap(lanesOf)) {
      const copied = selectedEvents(score, lane)
      if (copied.events.length === 0) continue
      ids.push(...copied.ids)
      const row = score.staves.indexOf(lane.staff)
      let staff = staves.find((other) => other.row === row)
      if (!staff)
        staves.push((staff = { row, name: lane.staff.name, voices: [], slurs: [], dynamics: [], hairpins: [] }))
      staff.voices.push({ voice: lane.voice, events: copied.events })
    }
    const all = staves.flatMap((staff) => staff.voices.flatMap((voice) => voice.events))
    if (all.length > 0) {
      origin = all.map(({ at }) => at).reduce((a, b) => (compare(b, a) < 0 ? b : a))
      end = all.map(({ at, event }) => add(at, eventLength(event))).reduce((a, b) => (compare(b, a) > 0 ? b : a))
      for (const entry of all) entry.at = sub(entry.at, origin)
    }
  }
  if (staves.length === 0) throw new EngineError('Rien à copier : sélectionnez des notes ou des mesures.')

  const top = Math.min(...staves.map((staff) => staff.row))
  let notes = 0
  let rests = 0
  for (const staff of staves) {
    const events = staff.voices.flatMap((voice) => voice.events.map((entry) => entry.event))
    const copied = new Set(events.flatMap((event) => (event.kind === 'note' ? [event.id] : [])))
    for (const spanner of score.spanners) {
      if (spanner.kind === 'slur' && copied.has(spanner.start) && copied.has(spanner.end)) {
        staff.slurs.push({ start: spanner.start, end: spanner.end })
      }
    }
    for (const event of events) {
      if (event.kind === 'rest') rests += 1
      else notes += event.heads.filter((head) => !head.tieToNext).length
    }
    staff.row -= top
  }
  return { fragment: { ...(measures ? { measures } : {}), length: sub(end, origin), staves, notes, rests }, ids }
}

/** Copies the selection, then erases it: rests in its place (and no chord symbols over whole measures). */
export function cutFragment(score: Score, inputs: SelectionInput[]): CopyResult & { result: OpResult } {
  const copy = copyFragment(score, inputs)
  if (copy.fragment.measures === undefined) {
    return { ...copy, result: deleteSelection(score, { selection: { notes: copy.ids }, what: 'notes' }) }
  }
  const results = inputs.map((selection) => deleteSelection(score, { selection, what: 'notes' }))
  for (const { staves, from, to } of inputs.map((input) => resolveSelection(score, input))) {
    for (const staff of staves) for (const measure of staff.measures.slice(from, to + 1)) delete measure.chords
  }
  return {
    ...copy,
    result: { changedIds: results.flatMap((r) => r.changedIds), warnings: [], summary: 'Cut the selection' },
  }
}

export interface PasteParams {
  /** Where: the start of the first selected note or rest, or of the first selected measure. */
  selection: SelectionInput
  /** overwrite (default): written over what is there; insert: what follows moves later. */
  mode?: WriteMode
}

export interface PasteResult extends OpResult {
  /** The pasted notes (rests when there is no note), by id. */
  pasted: string[]
  /** The measures filled (1-based) when whole measures landed on whole measures. */
  measures?: { from: number; to: number }
  /** The staves written, top to bottom. */
  staves: Staff[]
  overwrote: boolean
  pushed: boolean
  measuresAdded: number
  /** The chord symbols had no place: the staff below the top one of a part has none. */
  chordsLeftOut: boolean
}

const PASTE = 'Collage'

/** The start of a note held when something is written at `until`: shortened, in tied notes if need be. */
function shortened(score: Score, event: NoteEvent, measure: number, from: Fraction, until: Fraction): Event[] {
  const single = durationOf(sub(until, from))
  if (single) return [rewritten(event, single)]
  const start = measureStart(score, measure)
  const values = restValuesToFill(sub(from, start), sub(until, start))
  return values.map((value, i) => {
    const part = rewritten(event, { value, dots: 0 }) as NoteEvent
    for (const head of part.heads) head.tieToNext = i < values.length - 1
    if (i === 0) return part
    const heads = part.heads.map((head) => ({ ...head, id: newId(score, 'n') }))
    return { kind: 'note', id: newId(score, 'e'), value, dots: 0, heads, articulations: [] }
  })
}

/** Runs of events that follow each other, or a single one over the whole length with rests in the gaps. */
function runsOf(events: FragmentEvent[], padded: boolean): FragmentEvent[][] {
  if (padded) return [events]
  const runs: FragmentEvent[][] = []
  for (const entry of events) {
    const last = runs.at(-1)?.at(-1)
    if (last && equals(add(last.at, eventLength(last.event)), entry.at)) runs.at(-1)!.push(entry)
    else runs.push([entry])
  }
  return runs
}

/**
 * Pastes a fragment from the start of the selection, on its top staff and the staves below. Every voice
 * keeps its number, except a single voice pasted on a selected note or rest: it goes to that one's voice.
 *
 * Overwrite: notes write over what is at their place only (what lies between them, and the other voices,
 * stay); whole measures replace everything over their length, marks included. Insert: what follows moves
 * later in each voice written (every voice of the staff for whole measures), up to the first rests, which
 * shrink. Notes that cross a barline are split and tied, measures are added past the last one; a note held
 * when the paste starts is shortened. A tuplet is never cut nor written across a barline: refused.
 */
export function pasteFragment(score: Score, fragment: Fragment, params: PasteParams): PasteResult {
  const mode = params.mode ?? 'overwrite'
  const selection = resolveSelection(score, params.selection)
  const top = score.staves.indexOf(selection.staves[0])
  const last = Math.max(...fragment.staves.map((staff) => staff.row))
  if (top + last >= score.staves.length) {
    const room = score.staves.length - top
    throw new EngineError(
      `Collage impossible : la copie tient sur ${last + 1} portées, et il n’y en a que ${room} à partir de ` +
        `${selection.staves[0].name}. Choisissez une portée plus haut, ou ajoutez une portée.`,
    )
  }

  // The place: the start of the measures, or of the earliest selected note or rest.
  let point = measureStart(score, selection.to + 1)
  let voiceOnTop = 0
  if (!selection.byNotes) point = measureStart(score, selection.from)
  else {
    for (const lane of lanesOf(selection)) {
      const flat = placedEvents(score, lane)
      const index =
        mode === 'insert'
          ? // Not in the middle of a tied note or a tuplet: before it.
            insertionIndex(flat, lane.selected, 'before')
          : flat.findIndex((placed) => placed.event === lane.selected[0].event)
      const at = startOf(score, flat[index])
      if (compare(at, point) >= 0) continue
      point = at
      // The voices of the top staff come first.
      if (lane.staff === selection.staves[0]) voiceOnTop = lane.voice
    }
  }
  const end = add(point, fragment.length)
  const voices = fragment.staves.flatMap((staff) => staff.voices)
  const moveTo = selection.byNotes && voices.length === 1 ? voiceOnTop : undefined
  /** Whole measures in their own voices: the whole staff is replaced, or moves. */
  const wholeStaff = !!fragment.measures && (moveTo === undefined || moveTo === voices[0].voice)
  const padded = mode === 'insert' || !!fragment.measures

  const before = score.measures.length
  const cloner = new Cloner(score, 0)
  const pastedEvents: Event[] = []
  const warnings: string[] = []
  const staves: Staff[] = []
  let overwrote = false
  let pushed = false
  let chordsLeftOut = false

  for (const source of fragment.staves) {
    const staff = score.staves[top + source.row]
    staves.push(staff)
    if (wholeStaff && mode === 'overwrite') clearMarks(score, staff, point, end, !!source.chords)
    const lanes = source.voices.map(({ voice, events }) => ({ voice: moveTo ?? voice, events }))
    if (wholeStaff) {
      // The other voices of the staff: emptied over the same length, or moved with the rest.
      const until = mode === 'insert' ? staffEnd(score) : end
      for (let voice = 0; voice < staffVoiceCount(staff); voice++) {
        if (lanes.some((lane) => lane.voice === voice)) continue
        const flat = placedEvents(score, { staff, voice })
        if (notesBetween(score, flat, point, until)) lanes.push({ voice, events: [] })
      }
    }
    const placedHere: Event[] = []
    const hidden = new Set<Event>()
    for (const { voice, events } of lanes) {
      for (const run of runsOf(events, padded)) {
        const lane = { staff, voice }
        const from = padded ? point : add(point, run[0].at)
        const until = padded ? end : add(point, add(run.at(-1)!.at, eventLength(run.at(-1)!.event)))
        const flat = placedEvents(score, lane)
        if (mode === 'overwrite') overwrote = notesBetween(score, flat, from, until) || overwrote

        const clones: Event[] = []
        const written: Event[] = []
        let at = from
        try {
          for (const entry of run) {
            written.push(...restsBetween(score, at, add(point, entry.at)))
            const clone = cloner.event(entry.event)
            clones.push(clone)
            written.push(clone)
            at = add(add(point, entry.at), eventLength(clone))
          }
          written.push(...restsBetween(score, at, until))
        } catch (error) {
          throw offGrid(lane, error)
        }
        const firstId = written[0].id

        // A note of this voice held when the paste starts: shortened.
        let start = from
        const held = flat.find(
          (placed) => compare(startOf(score, placed), from) < 0 && compare(endOf(score, placed), from) > 0,
        )
        if (held?.event.kind === 'note' && !held.event.tuplet) {
          start = startOf(score, held)
          try {
            written.unshift(...shortened(score, held.event, held.measure, start, from))
          } catch (error) {
            throw offGrid(lane, error)
          }
        }
        if (mode === 'insert') {
          const next = flat.findIndex((placed) => compare(startOf(score, placed), from) >= 0)
          const moved = next < 0 ? [] : pushedEvents(score, flat, next, fragment.length)
          if (moved.length > 0) pushed = true
          written.push(...moved)
        }
        let result: ReturnType<typeof writeAt>
        try {
          result = writeAt(score, lane, start, written, PASTE)
        } catch (error) {
          throw offGrid(lane, error)
        }
        const mine = new Set(clones)
        for (const part of result.placed) {
          const origin = result.source.get(part)!
          if (!mine.has(origin)) continue
          placedHere.push(part)
          const copied = run[clones.indexOf(origin)].event
          if (copied.kind === 'rest' && copied.hidden) hidden.add(part)
        }
        detach(score, lane, firstId)
      }
    }
    // The rests hidden in the source stay hidden where another voice still plays over them.
    for (const event of hidden) if (event.kind === 'rest') event.hidden = true
    const touched = { from: positionOf(score, point), to: positionOf(score, end) }
    for (let index = touched.from; index <= touched.to && index < score.measures.length; index++) {
      showBareRests(staff.measures[index], measureLength(score.measures[index].time))
    }

    cloner.fixTrillLines(placedHere)
    for (const slur of source.slurs) {
      const [from, to] = [cloner.ids.get(slur.start)!, cloner.ids.get(slur.end)!]
      score.spanners.push({ kind: 'slur', id: newId(score, 's'), staffId: staff.id, start: from, end: to })
    }
    writeMarks(score, staff, source, point)
    if (source.chords && source.chords.length > 0 && !writeChords(score, staff, source.chords, point)) {
      chordsLeftOut = true
    }
    reanchorDirections(score, staff, touched.from, touched.to)
    warnings.push(...rangeWarnings(staff, placedHere))
    pastedEvents.push(...placedHere)
  }

  const notes = pastedEvents.filter((event) => event.kind === 'note')
  const result: PasteResult = {
    pasted: changedIdsOf(notes.length > 0 ? notes : pastedEvents).filter((id) => exists(staves, id)),
    staves,
    overwrote,
    pushed,
    measuresAdded: score.measures.length - before,
    chordsLeftOut,
    changedIds: changedIdsOf(pastedEvents).filter((id) => exists(staves, id)),
    warnings,
    summary: `Pasted ${notes.length} note(s)`,
  }
  const first = positionOf(score, point)
  const until = positionOf(score, end)
  if (wholeStaff && equals(measureStart(score, first), point) && equals(measureStart(score, until), end)) {
    result.measures = { from: first + 1, to: until }
  }
  return result
}

/** The errors of a paste, with its own advice; rests cannot be laid out from a place inside a tuplet. */
function offGrid(lane: Pick<Lane, 'staff' | 'voice'>, error: unknown): unknown {
  if (error instanceof EngineError) {
    // The advice of the other commands (another value) does not apply to a paste.
    return new EngineError(
      error.message
        .replace(/Choisissez une valeur ou une place qui.*$/, 'Collez-le à une place qui le garde dans sa mesure.')
        .replace(/Sélectionnez tout le n-olet.*$/, 'Collez au début ou à la fin du n-olet, ou retirez-le d’abord.'),
    )
  }
  if (error instanceof Error && /^Cannot fill/.test(error.message)) {
    return new EngineError(
      `Collage impossible sur ${laneName(lane)} : la place choisie est au milieu d’un n-olet. Collez au début ou à la fin du n-olet, ou retirez-le d’abord.`,
    )
  }
  return error
}

/** The measure (0-based) where a position falls; the number of measures for the end of the score. */
function positionOf(score: Score, at: Fraction): number {
  let index = 0
  while (index < score.measures.length && compare(measureStart(score, index + 1), at) <= 0) index += 1
  return index
}

const exists = (staves: Staff[], id: string) =>
  staves.some((staff) =>
    staff.measures.some((measure) =>
      [measure.events, ...(measure.extraVoices ?? [])].some((events) =>
        events.some(
          (event) => event.id === id || (event.kind === 'note' && event.heads.some((head) => head.id === id)),
        ),
      ),
    ),
  )

/** The note before the pasted music was tied to a note that is gone: not to a pasted one of the same pitch. */
function detach(score: Score, lane: Pick<Lane, 'staff' | 'voice'>, firstId: Id): void {
  const flat = placedEvents(score, lane)
  const previous = flat[flat.findIndex((placed) => placed.event.id === firstId) - 1]?.event
  if (previous?.kind === 'note') for (const head of previous.heads) head.tieToNext = false
}

/** Removes the dynamics, the hairpins that start or end and the chord symbols between two positions. */
function clearMarks(score: Score, staff: Staff, from: Fraction, to: Fraction, chords: boolean): void {
  const time = (anchor: Anchor) => add(measureStart(score, anchor.measure), anchor.offset)
  const startsIn = (at: Fraction) => compare(at, from) >= 0 && compare(at, to) < 0
  const endsIn = (at: Fraction) => compare(at, from) > 0 && compare(at, to) <= 0
  staff.measures.forEach((measure, index) => {
    const length = measureLength(score.measures[index].time)
    measure.dynamics = measure.dynamics.filter((dynamic) => {
      const at = time({ measure: index, offset: dynamic.offset })
      return !(equals(dynamic.offset, length) ? endsIn(at) : startsIn(at))
    })
    if (!chords || !measure.chords) return
    measure.chords = measure.chords.filter((chord) => !startsIn(time({ measure: index, offset: chord.offset })))
    if (measure.chords.length === 0) delete measure.chords
  })
  score.spanners = score.spanners.filter(
    (spanner) =>
      spanner.kind !== 'hairpin' ||
      spanner.staffId !== staff.id ||
      !(startsIn(time(spanner.start)) || endsIn(time(spanner.end))),
  )
}

/** Writes the dynamics and hairpins of a fragment; `reanchorDirections` then settles them on the onsets. */
function writeMarks(score: Score, staff: Staff, source: FragmentStaff, point: Fraction): void {
  const anchor = ({ at, atEnd }: FragmentPlace): Anchor => {
    const time = add(point, at)
    if (atEnd) {
      const next = positionOf(score, time)
      if (next > 0 && equals(measureStart(score, next), time)) {
        return { measure: next - 1, offset: measureLength(score.measures[next - 1].time) }
      }
    }
    return positionAt(score, time)
  }
  for (const dynamic of source.dynamics) {
    const { measure, offset } = anchor(dynamic)
    const { dynamics } = staff.measures[measure]
    const others = dynamics.filter((other) => !equals(other.offset, offset))
    staff.measures[measure].dynamics = [...others, { id: newId(score, 'd'), mark: dynamic.mark, offset }].sort((a, b) =>
      compare(a.offset, b.offset),
    )
  }
  for (const { type, start, end } of source.hairpins) {
    score.spanners.push({
      kind: 'hairpin',
      id: newId(score, 's'),
      staffId: staff.id,
      type,
      start: anchor(start),
      end: anchor(end),
    })
  }
}

/** Writes the chord symbols of a fragment; false when the staff has none (not the top one of its part). */
function writeChords(
  score: Score,
  staff: Staff,
  chords: NonNullable<FragmentStaff['chords']>,
  point: Fraction,
): boolean {
  if (chordStaff(score, staff) !== staff) return false
  for (const { at, chord } of chords) {
    const { measure, offset } = positionAt(score, add(point, at))
    const others = (staff.measures[measure].chords ?? []).filter((other) => !equals(other.offset, offset))
    staff.measures[measure].chords = [...others, { id: newId(score, 'h'), offset, ...structuredClone(chord) }].sort(
      (a, b) => compare(a.offset, b.offset),
    )
  }
  return true
}
