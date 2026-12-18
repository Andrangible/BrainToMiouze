/**
 * Rewrites the measures of a staff in two voices: the chosen notes in one voice, every other note of
 * those measures in another ("la ligne mélodique que j'ai jouée à la voix aiguë, les accords à la voix
 * grave", « Test O & F », 18 Dec. 2026). Unlike `changeVoice`, which moves notes as they are written,
 * each voice is written again from the sounds (pitch, start, end): a voice's note lasts until its next
 * note, so values that crossed between voices become simple again.
 */

import type { Score, Staff } from '../model/types'
import { eventLength } from '../model/duration'
import { formatPitch, midiNumber } from '../model/pitch'
import { ZERO } from '../model/fraction'
import { Timeline, THIRTY_SECOND, toTicks } from '../capture/meter'
import type { TupletWindow } from '../capture/quantize'
import { spell, type Span } from '../capture/spell'
import { locate } from '../query'
import { MAX_VOICES, measureVoices, trimVoices } from '../voices'
import { EngineError, type OpResult } from './errors'
import { buildEvents, changedIdsOf } from './insertNotes'
import { writeEvents } from './timeline'

export interface RevoiceParams {
  /** Ids of note heads or note events: the notes of `voice`. */
  notes: string[]
  /** 1-based voice of the chosen notes. */
  voice: number
  /** 1-based voice of the other notes of the same measures. */
  others: number
}

/** A sounding note: a head and the heads tied to it, in ticks from the start of the score. */
interface Sound {
  start: number
  end: number
  midi: number
  name: string
  ids: string[]
  /** 0-based voice it was written in. */
  voice: number
  marked: boolean
}

/** The sounds of a staff, all voices, ties followed. */
function staffSounds(staff: Staff, timeline: Timeline): { sounds: Sound[]; odd: Set<number> } {
  const sounds: Sound[] = []
  /** Measures with tuplets off the tick grid (5:4…): not rewritten. */
  const odd = new Set<number>()
  const voices = Math.max(...staff.measures.map((measure) => measureVoices(measure).length))
  for (let voice = 0; voice < voices; voice++) {
    const open = new Map<number, Sound>()
    staff.measures.forEach((measure, index) => {
      const events = measureVoices(measure)[voice]
      if (!events) {
        open.clear()
        return
      }
      let tick = timeline.start(index)
      for (const event of events) {
        const length = toTicks(eventLength(event))
        if (length === undefined) {
          odd.add(index)
          open.clear()
          return
        }
        const still = new Map<number, Sound>()
        if (event.kind === 'note') {
          for (const head of event.heads) {
            const midi = midiNumber(head.pitch)
            const previous = open.get(midi)
            let sound = previous && previous.end === tick ? previous : undefined
            if (sound) sound.ids.push(head.id)
            else {
              sound = {
                start: tick,
                end: tick,
                midi,
                name: formatPitch(head.pitch),
                ids: [head.id],
                voice,
                marked: false,
              }
              sounds.push(sound)
            }
            sound.end = tick + length
            sound.marked ||=
              event.articulations.length > 0 || event.ornament !== undefined || event.tremolo !== undefined
            if (head.tieToNext) still.set(midi, sound)
          }
        }
        open.clear()
        for (const [midi, sound] of still) open.set(midi, sound)
        tick += length
      }
    })
  }
  return { sounds, odd }
}

/** One voice from its sounds: chords by start, each until the next (or its end), rests between. */
function voiceSpans(sounds: Sound[], from: number, to: number): Span[] {
  const starts = [...new Set(sounds.map((sound) => sound.start))].sort((a, b) => a - b)
  const spans: Span[] = []
  let tick = from
  starts.forEach((start, i) => {
    const chord = sounds.filter((sound) => sound.start === start)
    const next = starts[i + 1] ?? to
    const end = Math.min(next, Math.max(...chord.map((sound) => sound.end)))
    if (start > tick) spans.push({ start: tick, end: start })
    const names = [...new Map(chord.sort((a, b) => a.midi - b.midi).map((s) => [s.midi, s.name])).values()]
    spans.push({ start, end, pitches: names })
    tick = end
  })
  if (tick < to) spans.push({ start: tick, end: to })
  return spans
}

/** Beat windows written in triplets: those where a boundary is not on a 32nd. */
function tupletWindows(spans: Span[], timeline: Timeline, from: number, to: number, staff: Staff): TupletWindow[] {
  const windows: TupletWindow[] = []
  const boundaries = spans.flatMap((span) => [span.start, span.end])
  for (let tick = from; tick < to;) {
    const window = timeline.windowAt(tick)
    const inside = boundaries.filter((b) => b > window.start && b < window.start + window.length)
    if (inside.some((b) => (b - window.start) % THIRTY_SECOND !== 0)) {
      const unit = [window.length / 3, window.length / 6].find(
        (unit) => Number.isInteger(unit) && inside.every((b) => (b - window.start) % unit === 0),
      )
      if (unit === undefined) {
        throw new EngineError(
          `Measure ${window.index + 1} of ${staff.name}: its rhythm cannot be rewritten in two voices (mixed tuplets)`,
        )
      }
      windows.push({ start: window.start, length: window.length, unit })
    }
    tick = window.start + window.length
  }
  return windows
}

export function revoice(score: Score, params: RevoiceParams): OpResult {
  for (const [name, value] of [
    ['voice', params.voice],
    ['others', params.others],
  ] as const) {
    if (!Number.isInteger(value) || value < 1 || value > MAX_VOICES) {
      throw new EngineError(`${name} must be a voice from 1 to ${MAX_VOICES}, not ${value}`)
    }
  }
  if (params.voice === params.others) throw new EngineError('voice and others must be two different voices')
  if (params.notes.length === 0) throw new EngineError('No notes given')
  const chosen = new Set<string>()
  let staff: Staff | undefined
  for (const id of params.notes) {
    const where = locate(score, id)
    if (!where || where.event.kind !== 'note')
      throw new EngineError(`No note with id ${id}: read the ids again with get_score_view`)
    if (staff && staff !== where.staff) {
      throw new EngineError(`The notes are on several staves (${staff.id}, ${where.staff.id}): one call per staff`)
    }
    staff = where.staff
    for (const head of where.head ? [where.head] : where.event.heads) chosen.add(head.id)
  }
  const timeline = new Timeline(score)
  const { sounds, odd } = staffSounds(staff!, timeline)
  // The measures of the chosen notes, widened to the whole length of the sounds that cross them.
  const picked = sounds.filter((sound) => sound.ids.some((id) => chosen.has(id)))
  const measureOf = (tick: number) => timeline.locate(tick).index
  let first = Math.min(...picked.map((sound) => measureOf(sound.start)))
  let last = Math.max(...picked.map((sound) => measureOf(sound.end - 1)))
  for (let changed = true; changed;) {
    changed = false
    const from = timeline.start(first)
    const to = timeline.start(last + 1)
    for (const sound of sounds) {
      if (sound.end <= from || sound.start >= to) continue
      if (sound.start < from) {
        first = measureOf(sound.start)
        changed = true
      }
      if (sound.end > to) {
        last = measureOf(sound.end - 1)
        changed = true
      }
    }
  }
  const from = timeline.start(first)
  const to = timeline.start(last + 1)
  for (let index = first; index <= last; index++) {
    if (odd.has(index)) {
      throw new EngineError(`Measure ${index + 1} of ${staff!.name} has a tuplet that cannot be rewritten in voices`)
    }
  }
  const inside = sounds.filter((sound) => sound.start >= from && sound.end <= to)
  // Before the first chosen note and after the last one, the notes of the chosen voice stay in it: the
  // line goes on past the notes played to point at it (« Test O & F » m. 5: C5 after G4).
  const lineFrom = Math.min(...picked.map((sound) => sound.start))
  const lineTo = Math.max(...picked.map((sound) => sound.end))
  const isMine = (sound: Sound) =>
    picked.includes(sound) || ((sound.start < lineFrom || sound.start >= lineTo) && sound.voice === params.voice - 1)
  const mine = inside.filter(isMine)
  const rest = inside.filter((sound) => !isMine(sound))

  const where = `${staff!.name}, measures ${first + 1}–${last + 1}`
  const written = new Map<number, Span[]>([
    [params.voice - 1, voiceSpans(mine, from, to)],
    [params.others - 1, voiceSpans(rest, from, to)],
  ])
  // The other voices of these measures are emptied: their notes are in one of the two.
  const used = Math.max(...staff!.measures.slice(first, last + 1).map((measure) => measureVoices(measure).length))
  for (let voice = 0; voice < used; voice++) {
    if (!written.has(voice)) written.set(voice, [{ start: from, end: to }])
  }
  const changedIds: string[] = []
  for (const [voice, spans] of [...written].sort(([a], [b]) => a - b)) {
    const inputs = spell(spans, timeline, tupletWindows(spans, timeline, from, to, staff!))
    const events = buildEvents(score, staff!, inputs, where)
    const { placed } = writeEvents(score, staff!, first, ZERO, events, voice)
    changedIds.push(...changedIdsOf(placed).filter(() => voice === params.voice - 1 || voice === params.others - 1))
  }
  for (const measure of staff!.measures.slice(first, last + 1)) trimVoices(measure)
  const lost = inside.filter((sound) => sound.marked).length
  return {
    changedIds,
    warnings:
      lost > 0 ? [`the articulations and ornaments of ${lost} note(s) were not kept: add them again if needed`] : [],
    summary:
      `Rewrote ${where}: ${mine.length} note(s) in voice ${params.voice}, ` +
      `${rest.length} other note(s) in voice ${params.others}`,
  }
}
