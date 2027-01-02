/**
 * insert_capture: writes an audio capture on a staff. Its pitches and quantized rhythm ("both"), its
 * pitches only, each on one grid value ("pitches": "transcris ces notes en croches"), or its rhythm
 * with given pitches ("rhythm").
 */
import type { Voice } from '../capture/chords'
import { fromTicks, QUARTER, toTicks, Timeline } from '../capture/meter'
import type { Grid } from '../capture/quantize'
import { type CaptureTime, type Hand, type Keep, renderCapture, type Rendered, sectionText } from '../capture/render'
import { measureLength } from '../model/duration'
import { formatPitch, midiNumber, transposeOctaves } from '../model/pitch'
import { isOneStaffOfMany } from '../model/instruments'
import type { Score, Staff } from '../model/types'
import { findCapture } from './captures'
import { EngineError, type OpResult } from './errors'
import { buildEvents, changedIdsOf, extendTrillLines } from './insertNotes'
import { centerMidi, rangeWarnings, resolvePitch } from './pitches'
import { beatOffset, measureIndex, voiceIndex, voiceText } from './position'
import { findStaff } from './staves'
import { measureEvents, showBareRests, voiceEvents } from '../voices'
import { ensureMeasureCount, writeEvents } from './timeline'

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
  /**
   * "free": the measures take the lengths found in the take (2 to 6 beats, a time signature each);
   * "cadenza": one measure as long as its notes, its time signature not printed. From beat 1 of
   * `measure`, on measures still empty.
   */
  time?: CaptureTime
}

/** Longest cadenza measure, in quarter notes (the longest time signature the engine writes). */
const CADENZA_QUARTERS = 32

/** "4/4 (m1–3), 3/4 (m4), 5/4 (m5)". */
function timesText(score: Score, from: number, to: number): string {
  const runs: string[] = []
  for (let i = from; i <= to;) {
    const time = score.measures[i].time
    let j = i
    while (
      j < to &&
      score.measures[j + 1].time.beats === time.beats &&
      score.measures[j + 1].time.beatType === time.beatType
    )
      j++
    runs.push(`${time.beats}/${time.beatType} (${i === j ? `m${i + 1}` : `m${i + 1}–${j + 1}`})`)
    i = j + 1
  }
  return runs.join(', ')
}

/**
 * time "free" or "cadenza": a first rendering finds the measures (on measures set to 4/4, or one long
 * measure), whose time signatures are then set; the capture is written on them afterwards.
 */
function prepareMeasures(
  score: Score,
  index: number,
  params: InsertCaptureParams,
  render: (timeline: Timeline) => Rendered,
): string {
  const what = `time "${params.time}"`
  if (params.keep === 'pitches') throw new EngineError(`${what} keeps the rhythm played: use keep "both" or "rhythm"`)
  for (let i = index; i < score.measures.length; i++) {
    for (const staff of score.staves) {
      const measure = staff.measures[i]
      if (
        measureEvents(measure).some((event) => event.kind === 'note') ||
        measure.dynamics.length ||
        measure.chords?.length
      ) {
        throw new EngineError(
          `${what} sets the time signatures from measure ${index + 1}, which must be empty on every staff up to the end ` +
            `(measure ${i + 1} of ${staff.name} is not): write it after the last measure, or delete these measures first`,
        )
      }
    }
  }
  const original = score.measures.map((info) => ({ ...info.time }))
  const setTime = (i: number, beats: number, hidden = false) => {
    ensureMeasureCount(score, i + 1)
    score.measures[i].time = { beats, beatType: 4 }
    if (hidden) score.measures[i].timeHidden = true
    else delete score.measures[i].timeHidden
  }
  if (params.time === 'free') {
    for (let i = index; i < score.measures.length; i++) setTime(i, 4)
    const measures = render(new Timeline(score, index + MAX_MEASURES)).measures
    if (!measures) throw new EngineError(`${what}: no measures found`)
    measures.forEach((beats, k) => setTime(index + k, beats))
    const last = index + measures.length - 1
    // Empty measures after them get their time signatures back.
    for (let i = last + 1; i < original.length; i++) score.measures[i].time = original[i]
    return `measures ${index + 1}–${last + 1} in free time: ${timesText(score, index, last)}`
  }
  setTime(index, CADENZA_QUARTERS, true)
  const timeline = new Timeline(score, index + MAX_MEASURES)
  const rendered = render(timeline)
  const quarters = Math.ceil((rendered.regionEnd - timeline.start(index)) / QUARTER)
  if (quarters > CADENZA_QUARTERS) {
    throw new EngineError(
      `${params.capture} is too long for one cadenza measure (${quarters} quarter notes, ${CADENZA_QUARTERS} at most): ` +
        `use time "free", or write it in parts with from/to`,
    )
  }
  setTime(index, Math.max(1, quarters), true)
  return `measure ${index + 1} as a cadenza: ${Math.max(1, quarters)}/4, time signature not printed`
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

/** What is written on the staves and the measures, whatever the ids. */
const writtenText = (score: Score) =>
  JSON.stringify([score.staves, score.measures], (_key, value: unknown) =>
    typeof value === 'string' && /^[a-z]\d+$/.test(value) ? undefined : value,
  )

/**
 * The same capture written over itself gives the same notes with many grids: told so, the model does not
 * announce a new transcription, nor go over the notes by hand (23 Dec. 2026).
 */
const UNCHANGED =
  '. Nothing changed: these are exactly the notes that were already written, this is how the engine reads the take. ' +
  'Another call with the same tempo or a rewriting by hand would not make it cleaner: tell the user that the score is ' +
  'the same as before, and ask which measures are wrong if the command does not say'

/** What `insertCapture` wrote, for a summary made without the model. */
export interface InsertCaptureResult extends OpResult {
  /** Tempo read: quarter notes per minute, where it comes from, and the slowest and fastest followed. */
  reading: Pick<Rendered, 'qpm' | 'tempo' | 'clickQpm' | 'range'>
  /** The staves written, with their first and last measures (1-based). */
  places: { staff: Staff; from: number; to: number }[]
}

export function insertCapture(score: Score, params: InsertCaptureParams): InsertCaptureResult {
  const before = writtenText(score)
  const capture = findCapture(score, params.capture)
  const staff = findStaff(score, params.staff)
  const voice = voiceIndex(params.voice)
  const index = measureIndex(score, params.measure, { allowAppend: true })
  const offset = toTicks(beatOffset(score, index, params.beat ?? 1))
  if (offset === undefined) throw new EngineError(`Beat ${params.beat} is not a sixteenth or triplet position`)
  const octave = params.octave ?? 0
  let measuresText = ''
  if (params.time) {
    if (offset !== 0) throw new EngineError(`time "${params.time}" starts a measure: write it on beat 1`)
    // The measures are found on all the notes played, the hands together.
    measuresText = prepareMeasures(score, index, params, (timeline) =>
      renderCapture({
        capture,
        timeline,
        anchor: timeline.start(index),
        grid: params.grid,
        keep: params.keep,
        qpm: params.tempo,
        voice: params.chords === 'split' ? 'all' : (params.chords as Voice | undefined),
        octave: 0,
        sequence: params.keep === 'rhythm' ? rhythmSequence(staff, params.pitches, octave) : undefined,
        from: params.from,
        to: params.to,
        time: params.time,
      }),
    )
  }
  const timeline = new Timeline(score, index + MAX_MEASURES)
  const anchor = timeline.start(index) + offset
  // A piano on one staff takes the whole capture, in the voices of a hand ("split" has nowhere to share).
  const wholeHand =
    isOneStaffOfMany(staff) && params.keep === 'both' && params.chords !== 'top' && params.chords !== 'bottom'
  const split = params.chords === 'split' && !wholeHand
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
    : wholeHand
      ? [{ staff, hand: staff.clef === 'bass' ? 'left' : 'right' }]
      : [{ staff }]

  const changedIds: string[] = []
  const warnings: string[] = []
  const written: string[] = []
  const places: InsertCaptureResult['places'] = []
  let first: Rendered | undefined
  const render = (target: { staff: Staff; hand?: Hand }, layer?: 1 | 2): Rendered =>
    renderCapture({
      capture,
      timeline,
      anchor,
      grid: params.grid,
      keep: params.keep,
      qpm: params.tempo,
      voice: split || wholeHand ? 'all' : (params.chords as Voice | undefined),
      hand: target.hand,
      wholeHand,
      layer,
      octave: params.keep === 'rhythm' ? 0 : octave,
      sequence: params.keep === 'rhythm' ? rhythmSequence(target.staff, params.pitches, octave) : undefined,
      from: params.from,
      to: params.to,
      time: params.time,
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
          `${handText(target.hand, wholeHand, layers.length > 1 ? (layer.voice === voice ? 'upper' : 'lower') : undefined)}, ` +
          `measures ${start.index + 1}–${lastMeasure + 1}: ${layer.rendered.count} note(s) or chord(s)${register}`,
      )
    }
    places.push({ staff: target.staff, from: Math.min(...measures) + 1, to: Math.max(...measures) + 1 })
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
  const { qpm, tempo, clickQpm, range } = first
  return {
    changedIds,
    warnings,
    reading: { qpm, tempo, clickQpm, range },
    places,
    summary:
      `Wrote ${capture.id}${section ? ` ${section}` : ''} (keep ${params.keep}${split ? ', shared between the hands' : ''}) ` +
      `${written.join('; ')}; ` +
      (measuresText ? `${measuresText}; ` : '') +
      renderedText(first, params.grid, params.tempo) +
      (octave && params.keep !== 'rhythm' ? `; shifted ${octave > 0 ? '+' : ''}${octave} octave(s)` : '') +
      (params.time
        ? `. A measure added after these would copy the time of the last one: before writing the next part, set its time with set_key_time at measure ${score.measures.length + 1} (this adds the measure)`
        : '') +
      (writtenText(score) === before ? UNCHANGED : ''),
  }
}

/** " (right hand, upper voice)" after a staff written as a hand; a piano on one staff names only the voice. */
function handText(hand: Hand | undefined, wholeHand: boolean, layer: 'upper' | 'lower' | undefined): string {
  if (!hand) return ''
  const parts = [wholeHand ? undefined : `${hand} hand`, layer && `${layer} voice`].filter(Boolean)
  return parts.length ? ` (${parts.join(', ')})` : ''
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
