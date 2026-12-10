/**
 * insert_capture: writes an audio capture on a staff. Its pitches and quantized rhythm ("both"), its
 * pitches only, each on one grid value ("pitches": "transcris ces notes en croches"), or its rhythm
 * with given pitches ("rhythm").
 */
import type { Voice } from '../capture/chords'
import { fromTicks, toTicks, Timeline } from '../capture/meter'
import type { Grid } from '../capture/quantize'
import { type Keep, renderCapture, type Rendered } from '../capture/render'
import { formatPitch, midiNumber, transposeOctaves } from '../model/pitch'
import type { Score, Staff } from '../model/types'
import { findCapture } from './captures'
import { EngineError, type OpResult } from './errors'
import { buildEvents, changedIdsOf } from './insertNotes'
import { centerMidi, rangeWarnings, resolvePitch } from './pitches'
import { beatOffset, measureIndex, voiceIndex, voiceText } from './position'
import { findStaff } from './staves'
import { writeEvents } from './timeline'

/** Measures a capture may fill: a long MIDI take (ten minutes at quarter = 120 in 4/4 is 300 measures). */
const MAX_MEASURES = 400

export interface InsertCaptureParams {
  capture: string
  staff: string
  /** 1-based measure where the first note goes (or the count-in downbeat); the next one extends the score. */
  measure: number
  /** 1-based beat, in units of the time signature's lower number (default 1). */
  beat?: number
  grid: Grid
  keep: Keep
  /** keep "rhythm": pitches used in turn for the notes ("C4", "Eb"; without octave, near the staff's center). */
  pitches?: string[]
  /** Octaves added to the captured pitches, or to the given pitches. */
  octave?: number
  /** Tempo of the recording in quarter notes per minute, instead of the count-in or the estimate. */
  tempo?: number
  /** Chords: keep all notes, the highest or the lowest. */
  chords?: Voice
  /** 1-based voice of the staff (default 1); the other voices stay. */
  voice?: number
}

/** Pitch names with octave for keep "rhythm", resolved near the staff's center. */
export function rhythmSequence(staff: Staff, pitches: string[] | undefined, octave = 0): string[][] | undefined {
  if (!pitches?.length) return undefined
  return pitches.map((name) => [formatPitch(transposeOctaves(resolvePitch(name, centerMidi(staff)), octave))])
}

/** Describes the grid and tempo used, for summaries. */
export function renderedText(
  rendered: Pick<Rendered, 'qpm' | 'tempo' | 'clickQpm' | 'tripletBeats' | 'range'>,
  grid: Grid,
): string {
  const parts = [`grid ${grid}`]
  if (rendered.tripletBeats > 0) parts.push(`eighth-note triplets in ${rendered.tripletBeats} beat(s)`)
  if (rendered.qpm !== undefined) {
    const source =
      rendered.clickQpm !== undefined
        ? `count-in at ${Math.round(rendered.clickQpm)}, played ${rendered.qpm < rendered.clickQpm ? 'slower' : 'faster'}`
        : { click: 'count-in', given: 'given', estimated: 'estimated' }[rendered.tempo!]
    parts.push(`tempo quarter = ${Math.round(rendered.qpm)} (${source})`)
    if (rendered.range) {
      parts.push(`then followed between ${Math.round(rendered.range[0])} and ${Math.round(rendered.range[1])}`)
    }
  }
  return parts.join(', ')
}

export function insertCapture(score: Score, params: InsertCaptureParams): OpResult {
  const capture = findCapture(score, params.capture)
  const staff = findStaff(score, params.staff)
  const voice = voiceIndex(params.voice)
  const index = measureIndex(score, params.measure, { allowAppend: true })
  const offset = toTicks(beatOffset(score, index, params.beat ?? 1))
  if (offset === undefined) throw new EngineError(`Beat ${params.beat} is not a sixteenth or triplet position`)
  const timeline = new Timeline(score, index + MAX_MEASURES)
  const anchor = timeline.start(index) + offset
  const octave = params.octave ?? 0
  const rendered = renderCapture({
    capture,
    timeline,
    anchor,
    grid: params.grid,
    keep: params.keep,
    qpm: params.tempo,
    voice: params.chords,
    octave: params.keep === 'rhythm' ? 0 : octave,
    sequence: params.keep === 'rhythm' ? rhythmSequence(staff, params.pitches, octave) : undefined,
  })
  const start = timeline.locate(rendered.regionStart)
  const where = `${capture.id} on ${staff.name}${voiceText(voice)}`
  const events = buildEvents(score, staff, rendered.notes, where)
  const { placed, lastMeasure } = writeEvents(score, staff, start.index, fromTicks(start.local), events, voice)
  const notes = placed.filter((event) => event.kind === 'note')
  const heads = notes.flatMap((event) => (event.kind === 'note' ? event.heads.map((h) => midiNumber(h.pitch)) : []))
  const register = heads.length > 0 ? `, ${formatMidiRange(Math.min(...heads), Math.max(...heads), placed)}` : ''
  return {
    changedIds: changedIdsOf(placed),
    warnings: [...rendered.warnings, ...rangeWarnings(staff, placed)],
    summary:
      `Wrote ${capture.id} (keep ${params.keep}) on ${staff.id} "${staff.name}"${voiceText(voice)}, measures ${start.index + 1}–${lastMeasure + 1}: ` +
      `${rendered.count} note(s) or chord(s)${register}; ${renderedText(rendered, params.grid)}` +
      (octave && params.keep !== 'rhythm' ? `; shifted ${octave > 0 ? '+' : ''}${octave} octave(s)` : ''),
  }
}

function formatMidiRange(low: number, high: number, placed: ReturnType<typeof writeEvents>['placed']): string {
  const name = (midi: number) => {
    for (const event of placed) {
      if (event.kind !== 'note') continue
      const head = event.heads.find((h) => midiNumber(h.pitch) === midi)
      if (head) return formatPitch(head.pitch)
    }
    return String(midi)
  }
  return low === high ? name(low) : `${name(low)}–${name(high)}`
}
