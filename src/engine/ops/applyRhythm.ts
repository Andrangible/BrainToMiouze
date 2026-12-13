/**
 * apply_rhythm: gives the rhythm of a capture to existing notes ("applique ce rythme aux arpèges des
 * violoncelles"). The rhythm is repeated over the selected measures; the pitches (and chords) of the
 * selection are used in turn.
 */
import { groupOnsets } from '../capture/chords'
import { fromTicks, QUARTER, Timeline, toTicks } from '../capture/meter'
import { type Grid, GridPlan, placeOnsets, type TupletWindow } from '../capture/quantize'
import { onsetLabel } from '../capture/render'
import { type Span, spell } from '../capture/spell'
import { formatPitch, samePitch } from '../model/pitch'
import { eventLength } from '../model/duration'
import type { Event, NoteEvent, Score, Staff } from '../model/types'
import { findCapture, soundingNotes } from './captures'
import { EngineError, type OpResult } from './errors'
import { renderedText } from './insertCapture'
import { buildEvents, changedIdsOf } from './insertNotes'
import { rangeWarnings } from './pitches'
import { resolveSelection, type SelectionInput } from './selection'
import { voiceIndex, voiceText } from './position'
import { writeEvents } from './timeline'
import { measureVoices, voiceEvents } from '../voices'

export interface ApplyRhythmParams {
  capture: string
  /** One staff and a range of measures (or note ids on one staff). */
  selection: SelectionInput
  grid: Grid
  /** Tempo of the recording in quarter notes per minute, instead of the count-in or the estimate. */
  tempo?: number
  /** 1-based voice whose notes get the rhythm, for a range of measures (default 1); with note ids, their voice. */
  voice?: number
}

/** A note attack of the staff: not tied from the previous note; chords kept. */
interface Attack {
  pitches: string[]
  /** In ticks from the start of the score. */
  start: number
  /** End of the note and the notes tied to it. */
  end: number
  event: NoteEvent
  /** Inside a tuplet that started on an earlier event. */
  midTuplet: boolean
}

/** The attacks of one voice (0-based) of a staff, in order, with their positions. */
function staffAttacks(staff: Staff, timeline: Timeline, voice: number): Attack[] {
  const result: Attack[] = []
  let previous: Event | undefined
  staff.measures.forEach((measure, index) => {
    let tick = timeline.start(index)
    const events = voiceEvents(measure, voice)
    if (!events) previous = undefined
    for (const event of events ?? []) {
      const length = toTicks(eventLength(event)) ?? 0
      const midTuplet = !!event.tuplet && previous?.tuplet?.id === event.tuplet.id
      if (event.kind === 'note') {
        const tied =
          previous?.kind === 'note' &&
          previous.heads.some((head) => head.tieToNext && event.heads.some((h) => samePitch(h.pitch, head.pitch)))
        if (tied && result.length > 0) result[result.length - 1].end = tick + length
        else {
          result.push({
            pitches: event.heads.map((head) => formatPitch(head.pitch)),
            start: tick,
            end: tick + length,
            event,
            midTuplet,
          })
        }
      }
      previous = event
      tick += length
    }
  })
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
  // One voice gets the rhythm: that of the selected notes, or the one given for a range of measures.
  const voices = [...new Set(selection.events.filter((entry) => entry.event.kind === 'note').map((e) => e.voice))]
  if (selection.byNotes && voices.length > 1) {
    throw new EngineError(
      `The selected notes are in voices ${voices.map((v) => v + 1).join(' and ')} of ${staff.name}: ` +
        'apply the rhythm to the notes of one voice at a time',
    )
  }
  const voice = selection.byNotes && voices.length === 1 ? voices[0] : voiceIndex(params.voice)
  const events = staff.measures.slice(from, to + 1).flatMap((measure) => voiceEvents(measure, voice) ?? [])
  const timeline = new Timeline(score)
  const all = staffAttacks(staff, timeline, voice)
  const rangeStart = timeline.start(from)
  const rangeEnd = timeline.start(to + 1)
  const selectedIds = new Set(selection.events.map((entry) => entry.event.id))
  const targets = selection.byNotes
    ? all.filter((attack) => selectedIds.has(attack.event.id))
    : all.filter((attack) => attack.start >= rangeStart && attack.start < rangeEnd)
  const pitches = targets.map((attack) => attack.pitches)
  if (pitches.length === 0) {
    throw new EngineError(
      selection.byNotes
        ? 'The selection has no note attacks: select notes, or give the staff and its measures'
        : `There are no notes in measures ${from + 1}–${to + 1} of ${staff.name}${voiceText(voice)}` +
            otherVoicesWithNotes(staff, from, to, voice) +
            ': use insert_capture with keep "rhythm" and pitches',
    )
  }

  const plan = new GridPlan(params.grid, timeline)
  const click = params.tempo === undefined ? capture.click : undefined
  // A count-in places the rhythm from the downbeat of the first measure; otherwise it starts on the
  // first selected note (by ids) or at the start of the measures.
  const anchor = selection.byNotes && !click ? targets[0].start : rangeStart
  const placed = placeOnsets(groupOnsets(soundingNotes(capture), 'all', capture.click?.qpm), {
    plan,
    anchor,
    qpm: params.tempo,
    click,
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

  // Partial: the rhythm goes to some notes only, and the notes after them stay where they are. With
  // note ids, the selected notes; with measures, when the rhythm is not repeated and has fewer attacks
  // than the notes ("applique ce rythme mesure 8" to retime the start of a passage), its first notes.
  const once = anchor + cycle >= rangeEnd
  const partial = selection.byNotes || (once && placed.notes.length < pitches.length)
  const spans: Span[] = []
  const tuplets: TupletWindow[] = []
  let attack = 0
  let regionStart = rangeStart
  let regionEnd = rangeEnd
  if (partial) {
    const count = selection.byNotes ? pitches.length : placed.notes.length
    const last = targets[count - 1]
    const kept = all.find((a) => a.start > last.start && !(selection.byNotes && selectedIds.has(a.event.id)))
    const notes = Array.from({ length: count }, (_, k) => {
      const note = placed.notes[k % placed.notes.length]
      const shift = Math.floor(k / placed.notes.length) * cycle
      return { start: note.start + shift, end: note.end + shift, shift }
    })
    regionStart = selection.byNotes ? Math.min(notes[0].start, targets[0].start) : rangeStart
    regionEnd = kept?.start ?? Math.max(notes.at(-1)!.end, last.end)
    const describe = (tick: number) => {
      const { index, local } = timeline.locate(tick)
      return `measure ${index + 1}, beat ${1 + local / meter.window}`
    }
    const overwritten = all.find(
      (a) => a.start >= regionStart && a.start < regionEnd && !targets.slice(0, count).includes(a),
    )
    if (overwritten) {
      throw new EngineError(
        `The rhythm of ${capture.id} would overwrite the note at ${describe(overwritten.start)}, which is not selected: ` +
          'select the notes it covers, or give a tempo',
      )
    }
    if (kept?.midTuplet) {
      throw new EngineError(
        `The rhythm of ${capture.id} would end inside the tuplet at ${describe(kept.start)}: select the whole tuplet`,
      )
    }
    const late = notes.find((note) => note.start >= regionEnd)
    if (late) {
      throw new EngineError(
        `The rhythm of ${capture.id} is longer than the selected notes: its attack at ${describe(late.start)} ` +
          `falls on the next note (${describe(regionEnd)}). Select more notes, or give a faster tempo`,
      )
    }
    let cursor = regionStart
    notes.forEach((note, k) => {
      if (note.start > cursor) spans.push({ start: cursor, end: note.start })
      // The last note lasts until the next note kept, rather than leaving a rest.
      const end = k === notes.length - 1 ? regionEnd : Math.min(note.end, regionEnd)
      spans.push({ start: note.start, end, pitches: pitches[k] })
      cursor = end
    })
    attack = count
    const shifts = [...new Set(notes.map((note) => note.shift))]
    for (const shift of shifts) {
      for (const windowStart of placed.ternary) {
        const window = plan.window(windowStart + shift)
        if (window.start >= regionStart && window.start + window.length <= regionEnd) tuplets.push({ ...window })
      }
    }
    if (plan.spec.kind === 'ternary') {
      for (let tick = regionStart; tick < regionEnd; tick = plan.window(tick).start + plan.window(tick).length) {
        const window = plan.window(tick)
        if (window.start >= regionStart && window.start + window.length <= regionEnd) tuplets.push(window)
      }
    }
  } else {
    // Tile the rhythm over the range, with the selection's pitches in turn.
    let cursor = anchor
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
  }

  const where = `measures ${from + 1}–${to + 1} of ${staff.name}${voiceText(voice)}`
  const marked = (event: Event) =>
    event.kind === 'note' && (event.articulations.length > 0 || !!event.ornament || !!event.tremolo)
  const slurred = (event: Event) =>
    score.spanners.some(
      (s) => s.kind === 'slur' && s.staffId === staff.id && (s.start === event.id || s.end === event.id),
    )
  const rewritten = partial ? targets.slice(0, attack).map((target) => target.event) : events
  const lost = rewritten.some((event) => marked(event) || slurred(event))
  const built = buildEvents(score, staff, spell(spans, timeline, tuplets), where)
  const start = timeline.locate(regionStart)
  const { placed: written } = writeEvents(score, staff, start.index, fromTicks(start.local), built, voice)
  const warnings = [...placed.warnings, ...rangeWarnings(staff, written)]
  if (lost) warnings.push(`The slurs, articulations and ornaments of the old notes in ${where} were removed`)
  const use = partial
    ? attack < pitches.length
      ? `the first ${attack} of the ${pitches.length} notes got the rhythm; the notes after them were kept in place`
      : `the ${attack} selected notes got the rhythm; the notes after them were kept in place`
    : attack > pitches.length
      ? `the ${pitches.length} pitch(es) of the selection were used in turn for ${attack} attacks`
      : attack < pitches.length
        ? `only the first ${attack} of the ${pitches.length} pitches of the selection were used`
        : `the ${attack} pitches of the selection were kept in order`
  return {
    changedIds: changedIdsOf(written),
    warnings,
    summary:
      `Applied the rhythm of ${capture.id} (${placed.notes.length} attack(s), repeated every ${cycle / QUARTER} quarter(s)) ` +
      `to ${staff.id} "${staff.name}"${voiceText(voice)}, measures ${from + 1}–${to + 1}; ${use}; ` +
      renderedText(
        { qpm: placed.qpm, tempo: placed.tempo, tripletBeats: placed.ternary.size, range: placed.range },
        params.grid,
        params.tempo,
      ),
  }
}

/** " (voice 2 has notes there: pass voice 2)" when other voices of the measures have notes. */
function otherVoicesWithNotes(staff: Staff, from: number, to: number, voice: number): string {
  const found = new Set<number>()
  for (const measure of staff.measures.slice(from, to + 1)) {
    measureVoices(measure).forEach((events, index) => {
      if (index !== voice && events.some((event) => event.kind === 'note')) found.add(index + 1)
    })
  }
  if (found.size === 0) return ''
  const list = [...found].sort()
  return ` (voice ${list.join(' and ')} ${list.length > 1 ? 'have' : 'has'} notes there: pass voice ${list[0]})`
}
