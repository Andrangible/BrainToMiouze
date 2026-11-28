/**
 * apply_rhythm: gives the rhythm of a capture to existing notes ("applique ce rythme aux arpèges des
 * violoncelles"). The rhythm is repeated over the selected measures; the pitches (and chords) of the
 * selection are used in turn.
 */
import { groupOnsets } from '../capture/chords'
import { fromTicks, Timeline } from '../capture/meter'
import { type Grid, GridPlan, placeOnsets, type TupletWindow } from '../capture/quantize'
import { onsetLabel } from '../capture/render'
import { type Span, spell } from '../capture/spell'
import { formatPitch, samePitch } from '../model/pitch'
import type { Event, NoteEvent, Score } from '../model/types'
import { findCapture } from './captures'
import { EngineError, type OpResult } from './errors'
import { renderedText } from './insertCapture'
import { buildEvents, changedIdsOf } from './insertNotes'
import { rangeWarnings } from './pitches'
import { resolveSelection, type SelectionInput } from './selection'
import { writeEvents } from './timeline'

export interface ApplyRhythmParams {
  capture: string
  /** One staff and a range of measures (or note ids on one staff). */
  selection: SelectionInput
  grid: Grid
  /** Tempo of the recording in quarter notes per minute, instead of the count-in or the estimate. */
  tempo?: number
}

/** Pitches of the attacks of a list of events: notes not tied from the previous one, chords kept. */
function attacks(events: Event[]): string[][] {
  const result: string[][] = []
  let previous: NoteEvent | undefined
  for (const event of events) {
    if (event.kind !== 'note') {
      previous = undefined
      continue
    }
    const tiedFromPrevious =
      previous?.heads.some((head) => head.tieToNext && event.heads.some((h) => samePitch(h.pitch, head.pitch))) ?? false
    if (!tiedFromPrevious) result.push(event.heads.map((head) => formatPitch(head.pitch)))
    previous = event
  }
  return result
}

export function applyRhythm(score: Score, params: ApplyRhythmParams): OpResult {
  const capture = findCapture(score, params.capture)
  const selection = resolveSelection(score, params.selection)
  if (selection.staves.length !== 1 || selection.wholeScore) {
    throw new EngineError('apply_rhythm works on one staff: give the staff and its measures')
  }
  const staff = selection.staves[0]
  const { from, to } = selection
  const time = score.measures[from].time
  for (let index = from; index <= to; index++) {
    const other = score.measures[index].time
    if (other.beats !== time.beats || other.beatType !== time.beatType) {
      throw new EngineError(
        `The measures ${from + 1}–${to + 1} change time signature: apply the rhythm to fewer measures`,
      )
    }
  }
  const events = staff.measures.slice(from, to + 1).flatMap((measure) => measure.events)
  const pitches = attacks(selection.byNotes ? selection.events.map((entry) => entry.event) : events)
  if (pitches.length === 0) {
    throw new EngineError(
      `There are no notes in measures ${from + 1}–${to + 1} of ${staff.name}: use insert_capture with keep "rhythm" and pitches`,
    )
  }

  const timeline = new Timeline(score)
  const plan = new GridPlan(params.grid, timeline)
  const anchor = timeline.start(from)
  const rangeEnd = timeline.start(to + 1)
  const placed = placeOnsets(groupOnsets(capture.notes), {
    plan,
    anchor,
    qpm: params.tempo,
    click: params.tempo === undefined ? capture.click : undefined,
    taps: capture.kind === 'rhythm',
    label: (onset) => onsetLabel(capture, onset),
  })
  if (placed.notes[0].start < anchor) {
    throw new EngineError(`${capture.id} starts before the count-in downbeat: insert it with insert_capture instead`)
  }

  // The cycle: the shortest beat division or whole number of measures that holds the rhythm.
  const meter = timeline.meter(from)
  const length = placed.notes.at(-1)!.end - anchor
  const beats = meter.length / meter.window
  const cycles = [
    ...Array.from({ length: beats }, (_, k) => k + 1)
      .filter((k) => beats % k === 0)
      .map((k) => k * meter.window),
    ...Array.from({ length: 64 }, (_, k) => (k + 1) * meter.length),
  ]
  const cycle = cycles.find((candidate) => candidate >= length)!

  // Tile the rhythm over the range, with the selection's pitches in turn.
  const spans: Span[] = []
  const tuplets: TupletWindow[] = []
  let cursor = anchor
  let attack = 0
  for (let shift = 0; anchor + shift < rangeEnd; shift += cycle) {
    for (const note of placed.notes) {
      const start = note.start + shift
      if (start >= rangeEnd) break
      const end = Math.min(note.end + shift, rangeEnd)
      if (start > cursor) spans.push({ start: cursor, end: start })
      spans.push({ start, end, pitches: pitches[attack % pitches.length] })
      attack += 1
      cursor = end
    }
    for (const windowStart of placed.ternary) {
      if (windowStart + shift < rangeEnd) tuplets.push({ ...plan.window(windowStart + shift) })
    }
  }
  if (cursor < rangeEnd) spans.push({ start: cursor, end: rangeEnd })
  if (plan.spec.kind === 'ternary') {
    for (let tick = anchor; tick < rangeEnd; tick = plan.window(tick).start + plan.window(tick).length) {
      tuplets.push(plan.window(tick))
    }
  }

  const where = `measures ${from + 1}–${to + 1} of ${staff.name}`
  const marked = (event: Event) =>
    event.kind === 'note' && (event.articulations.length > 0 || !!event.ornament || !!event.tremolo)
  const slurred = (event: Event) =>
    score.spanners.some(
      (s) => s.kind === 'slur' && s.staffId === staff.id && (s.start === event.id || s.end === event.id),
    )
  const lost = events.some((event) => marked(event) || slurred(event))
  const built = buildEvents(score, staff, spell(spans, timeline, tuplets), where)
  const { placed: written } = writeEvents(score, staff, from, fromTicks(0), built)
  const warnings = [...placed.warnings, ...rangeWarnings(staff, written)]
  if (lost) warnings.push(`The slurs, articulations and ornaments of the old notes in ${where} were removed`)
  const use =
    attack > pitches.length
      ? `the ${pitches.length} pitch(es) of the selection were used in turn for ${attack} attacks`
      : attack < pitches.length
        ? `only the first ${attack} of the ${pitches.length} pitches of the selection were used`
        : `the ${attack} pitches of the selection were kept in order`
  return {
    changedIds: changedIdsOf(written),
    warnings,
    summary:
      `Applied the rhythm of ${capture.id} (${placed.notes.length} attack(s), repeated every ${cycle / 12} quarter(s)) ` +
      `to ${staff.id} "${staff.name}", ${where.split(' of ')[0]}; ${use}; ` +
      renderedText({ qpm: placed.qpm, tempo: placed.tempo, tripletBeats: placed.ternary.size }, params.grid),
  }
}
