/**
 * insert_capture: writes an audio capture on a staff. Its pitches and quantized rhythm ("both"), its
 * pitches only, each on one grid value ("pitches": "transcris ces notes en croches"), or its rhythm
 * with given pitches ("rhythm").
 */
import type { Voice } from '../capture/chords'
import { fromTicks, toTicks, Timeline } from '../capture/meter'
import type { Grid } from '../capture/quantize'
import { type Hand, type Keep, renderCapture, type Rendered, sectionText } from '../capture/render'
import { measureLength } from '../model/duration'
import { formatPitch, midiNumber, transposeOctaves } from '../model/pitch'
import type { Score, Staff } from '../model/types'
import { findCapture } from './captures'
import { EngineError, type OpResult } from './errors'
import { buildEvents, changedIdsOf, extendTrillLines } from './insertNotes'
import { centerMidi, rangeWarnings, resolvePitch } from './pitches'
import { beatOffset, measureIndex, voiceIndex, voiceText } from './position'
import { findStaff } from './staves'
import { showBareRests, voiceEvents } from '../voices'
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
  /** Chords: keep all notes, the highest or the lowest; "split" shares them between the hands of a piano. */
  chords?: Voice | 'split'
  /** 1-based voice of the staff (default 1); the other voices stay. */
  voice?: number
  /** Only the part of the capture from this time (seconds in the capture), written as a take of its own. */
  from?: number
  /** Only the part of the capture before this time (seconds). */
  to?: number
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
  given?: number,
): string {
  const parts = [`grid ${grid}`]
  if (rendered.tripletBeats > 0) parts.push(`eighth-note triplets in ${rendered.tripletBeats} beat(s)`)
  if (rendered.qpm !== undefined) {
    const source =
      rendered.clickQpm !== undefined
        ? `count-in at ${Math.round(rendered.clickQpm)}, played ${rendered.qpm < rendered.clickQpm ? 'slower' : 'faster'}`
        : { click: 'count-in', given: 'given', estimated: 'estimated' }[rendered.tempo!]
    // A long take followed from a given tempo: the tempo found differs a little from the one given.
    const followed = rendered.tempo === 'given' && given !== undefined && Math.round(given) !== Math.round(rendered.qpm)
    parts.push(
      followed
        ? `tempo quarter ≈ ${Math.round(rendered.qpm)} (pulse level from the given ${Math.round(given)})`
        : `tempo quarter = ${Math.round(rendered.qpm)} (${source})`,
    )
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
  const split = params.chords === 'split'
  const partStaves = staff.part ? score.staves.filter((other) => other.part?.id === staff.part!.id) : [staff]
  if (split && partStaves.length < 2) {
    throw new EngineError(
      `chords "split" shares a capture between the two staves of a piano; ${staff.id} "${staff.name}" has one staff`,
    )
  }
  const targets: { staff: Staff; hand?: Hand }[] = split
    ? [
        { staff: partStaves[0], hand: 'right' },
        { staff: partStaves[1], hand: 'left' },
      ]
    : [{ staff }]

  const changedIds: string[] = []
  const warnings: string[] = []
  const written: string[] = []
  let first: Rendered | undefined
  const render = (target: { staff: Staff; hand?: Hand }, layer?: 1 | 2): Rendered =>
    renderCapture({
      capture,
      timeline,
      anchor,
      grid: params.grid,
      keep: params.keep,
      qpm: params.tempo,
      voice: split ? 'all' : (params.chords as Voice | undefined),
      hand: target.hand,
      layer,
      octave: params.keep === 'rhythm' ? 0 : octave,
      sequence: params.keep === 'rhythm' ? rhythmSequence(target.staff, params.pitches, octave) : undefined,
      from: params.from,
      to: params.to,
    })
  for (const target of targets) {
    let rendered: Rendered
    try {
      rendered = render(target, voice < 3 ? 1 : undefined)
    } catch (error) {
      // A hand that played nothing keeps its measures.
      if (split && error instanceof EngineError && /has no note for the/.test(error.message)) {
        written.push(`nothing for the ${target.hand} hand (${target.staff.id})`)
        continue
      }
      throw error
    }
    if (!first) {
      first = rendered
      warnings.push(...rendered.warnings)
    }
    // A hand that plays two voices (a bass held under chords): the lower one in the next voice of the staff.
    const layers: { rendered: Rendered; voice: number }[] = [{ rendered, voice }]
    if (rendered.layers === 2) {
      if (voice === 3) {
        warnings.push(`${capture.id}: the ${target.hand} hand plays two voices, written in one (voice 4 is the last)`)
      } else {
        layers.push({ rendered: render(target, 2), voice: voice + 1 })
      }
    }
    const measures: number[] = []
    for (const layer of layers) {
      const start = timeline.locate(layer.rendered.regionStart)
      const where = `${capture.id} on ${target.staff.name}${voiceText(layer.voice)}`
      const events = buildEvents(score, target.staff, layer.rendered.notes, where)
      const { placed, lastMeasure } = writeEvents(
        score,
        target.staff,
        start.index,
        fromTicks(start.local),
        events,
        layer.voice,
      )
      extendTrillLines(target.staff, placed, layer.voice)
      measures.push(start.index, lastMeasure)
      const heads = placed.flatMap((event) =>
        event.kind === 'note' ? event.heads.map((h) => midiNumber(h.pitch)) : [],
      )
      const register = heads.length > 0 ? `, ${formatMidiRange(Math.min(...heads), Math.max(...heads), placed)}` : ''
      changedIds.push(...changedIdsOf(placed))
      warnings.push(...rangeWarnings(target.staff, placed))
      written.push(
        `on ${target.staff.id} "${target.staff.name}"${voiceText(layer.voice)}` +
          `${target.hand ? ` (${target.hand} hand${layers.length > 1 ? (layer.voice === voice ? ', upper voice' : ', lower voice') : ''})` : ''}, ` +
          `measures ${start.index + 1}–${lastMeasure + 1}: ${layer.rendered.count} note(s) or chord(s)${register}`,
      )
    }
    if (layers.length > 1) {
      const held = layers[rendered.heldLayer === 1 ? 0 : 1].voice
      hideHeldRests(
        score,
        target.staff,
        Math.min(...measures),
        Math.max(...measures),
        held,
        held === voice ? voice + 1 : voice,
      )
    }
  }
  if (!first) throw new EngineError(`${capture.id} is empty: nothing was heard`)
  const section = sectionText(params.from, params.to)
  return {
    changedIds,
    warnings,
    summary:
      `Wrote ${capture.id}${section ? ` ${section}` : ''} (keep ${params.keep}${split ? ', shared between the hands' : ''}) ` +
      `${written.join('; ')}; ` +
      renderedText(first, params.grid, params.tempo) +
      (octave && params.keep !== 'rhythm' ? `; shifted ${octave > 0 ? '+' : ''}${octave} octave(s)` : ''),
  }
}

/**
 * A hand written in two voices: the held voice shows only its notes (its rests after its last note of
 * a measure are hidden, as in printed piano music; a rest before a note shows where the note starts),
 * and a measure where the other voice only rests shows the held note alone. A rest of voice 1 stays
 * printed where no other voice attacks a note inside it (`showBareRests`).
 */
function hideHeldRests(score: Score, staff: Staff, from: number, to: number, held: number, other: number): void {
  for (let index = from; index <= to; index++) {
    const measure = staff.measures[index]
    const heldEvents = voiceEvents(measure, held)
    if (!heldEvents) continue
    const last = heldEvents.findLastIndex((event) => event.kind === 'note')
    heldEvents.forEach((event, i) => {
      if (event.kind === 'rest' && (i > last || last < 0)) event.hidden = true
    })
    const otherEvents = voiceEvents(measure, other)
    if (otherEvents?.every((event) => event.kind === 'rest') && heldEvents.some((event) => event.kind === 'note')) {
      for (const event of otherEvents) if (event.kind === 'rest') event.hidden = true
    }
    showBareRests(measure, measureLength(score.measures[index].time))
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
