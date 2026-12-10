/**
 * From a capture to written notes: onsets are grouped into chords, quantized on a grid and spelled.
 * Pure: it does not change the score, so the same code gives the preview shown to the model and the
 * notes written by `insert_capture`.
 */
import { formatPitch, spellMidi } from '../model/pitch'
import type { Capture } from '../model/types'
import { soundingNotes } from '../ops/captures'
import { EngineError } from '../ops/errors'
import type { NoteInput } from '../ops/insertNotes'
import { groupOnsets, type Onset, type Voice } from './chords'
import type { Timeline } from './meter'
import { type Grid, GridPlan, placeOnsets, type TupletWindow } from './quantize'
import { type Span, spell } from './spell'

export const KEEPS = ['both', 'pitches', 'rhythm'] as const
export type Keep = (typeof KEEPS)[number]

export interface RenderOptions {
  capture: Capture
  timeline: Timeline
  /** Tick where the first note (or the count-in downbeat) is written. */
  anchor: number
  grid: Grid
  keep: Keep
  /** Tempo in quarter notes per minute, instead of the count-in or the estimate. */
  qpm?: number
  voice?: Voice
  /** Octaves added to the captured pitches. */
  octave?: number
  /** keep "rhythm": pitch names with octave, used in turn for the onsets (one entry per onset, chords allowed). */
  sequence?: string[][]
}

export interface Rendered {
  notes: NoteInput[]
  spans: Span[]
  regionStart: number
  regionEnd: number
  /** Number of notes or chords written. */
  count: number
  /** Tempo used, when the rhythm was kept. */
  qpm?: number
  tempo?: 'click' | 'given' | 'estimated'
  /** Tempo of the count-in, when the player drifted from it. */
  clickQpm?: number
  /** Long takes: slowest and fastest tempos followed (quarter notes per minute). */
  range?: [number, number]
  /** Number of beats written in triplets with the auto grid. */
  tripletBeats: number
  warnings: string[]
}

const seconds = (value: number) => `${value.toFixed(2)} s`

/** "c1 note 3 (F#4 at 1.98 s)". */
export function onsetLabel(capture: Capture, onset: Onset, name?: string): string {
  return `${capture.id} note ${onset.notes[0].number} (${name ? `${name} ` : ''}at ${seconds(onset.time)})`
}

export function renderCapture(options: RenderOptions): Rendered {
  const { capture, timeline, anchor, keep } = options
  const onsets = groupOnsets(soundingNotes(capture), options.voice ?? 'all')
  if (onsets.length === 0) throw new EngineError(`${capture.id} is empty: nothing was heard`)
  if (keep !== 'rhythm' && onsets.some((onset) => onset.midis.length === 0)) {
    throw new EngineError(
      `${capture.id} is a rhythm without pitches: use keep "rhythm" with pitches, or apply_rhythm on existing notes`,
    )
  }
  if (keep === 'rhythm' && !options.sequence?.length) {
    throw new EngineError('keep "rhythm" needs pitches: give the pitches to play in this rhythm')
  }
  const plan = new GridPlan(options.grid, timeline)
  const octave = options.octave ?? 0
  if (!Number.isInteger(octave) || Math.abs(octave) > 4) throw new EngineError(`Invalid octave shift ${octave}`)
  const keyAt = (tick: number) => timeline.meter(timeline.locate(tick).index).key
  const names = (onset: Onset, index: number, tick: number): string[] =>
    keep === 'rhythm'
      ? options.sequence![index % options.sequence!.length]
      : onset.midis.map((midi) => {
          const shifted = midi + 12 * octave
          if (shifted < 0 || shifted > 127) throw new EngineError(`Octave shift ${octave} goes out of the MIDI range`)
          return formatPitch(spellMidi(shifted, keyAt(tick)))
        })

  const warnings: string[] = []
  const firstName = (onset: Onset) =>
    onset.midis.length ? formatPitch(spellMidi(onset.midis.at(-1)!, keyAt(anchor))) : undefined
  for (const onset of onsets) {
    for (const { note, number } of onset.notes) {
      if (note.confidence >= 0.5 || keep === 'rhythm') continue
      const name = note.midi !== undefined ? formatPitch(spellMidi(note.midi, keyAt(anchor))) : undefined
      const alt = note.alt !== undefined ? formatPitch(spellMidi(note.alt, keyAt(anchor))) : undefined
      warnings.push(
        `${capture.id} note ${number} (${name ?? 'sound'} at ${seconds(note.start)}) is uncertain` +
          (alt ? `: it may be ${alt}` : ''),
      )
    }
  }

  const spans: Span[] = []
  let tuplets: TupletWindow[] = []
  let regionStart: number
  let regionEnd: number
  let qpm: number | undefined
  let tempo: Rendered['tempo']
  let range: [number, number] | undefined
  let count: number
  let tripletBeats = 0

  if (keep === 'pitches') {
    const spec = plan.spec
    if (spec.kind === 'auto') {
      throw new EngineError('keep "pitches" writes every note with the same value: give a grid such as "eighth"')
    }
    const step = spec.kind === 'binary' ? spec.step : spec.unit
    if (spec.kind === 'ternary' && plan.window(anchor).start !== anchor) {
      throw new EngineError(`Triplets must start on a beat: write ${capture.id} on a beat`)
    }
    onsets.forEach((onset, index) => {
      const start = anchor + index * step
      spans.push({ start, end: start + step, pitches: names(onset, index, start) })
    })
    regionStart = anchor
    regionEnd = anchor + onsets.length * step
    if (spec.kind === 'ternary') {
      const window = plan.window(regionEnd - 1)
      if (regionEnd < window.start + window.length) {
        spans.push({ start: regionEnd, end: window.start + window.length })
        regionEnd = window.start + window.length
      }
      for (let tick = regionStart; tick < regionEnd; tick = plan.window(tick).start + plan.window(tick).length) {
        tuplets.push(plan.window(tick))
      }
    }
    count = onsets.length
  } else {
    const placed = placeOnsets(onsets, {
      plan,
      anchor,
      qpm: options.qpm,
      click: options.qpm === undefined ? capture.click : undefined,
      taps: capture.kind === 'rhythm',
      label: (onset) => onsetLabel(capture, onset, firstName(onset)),
    })
    warnings.push(...placed.warnings)
    qpm = placed.qpm
    tempo = placed.tempo
    range = placed.range
    count = placed.notes.length
    const ternaryWindows = (tick: number) => {
      const window = plan.window(tick)
      return plan.spec.kind === 'ternary' || placed.ternary.has(window.start) ? window : undefined
    }
    regionStart = placed.notes[0].start
    const startWindow = ternaryWindows(regionStart)
    if (startWindow && startWindow.start < regionStart) regionStart = startWindow.start
    let cursor = regionStart
    placed.notes.forEach((note, index) => {
      if (note.start > cursor) spans.push({ start: cursor, end: note.start })
      spans.push({ start: note.start, end: note.end, pitches: names(note.onset, index, note.start) })
      cursor = note.end
    })
    regionEnd = cursor
    const endWindow = ternaryWindows(regionEnd - 1)
    if (endWindow && regionEnd < endWindow.start + endWindow.length) {
      spans.push({ start: regionEnd, end: endWindow.start + endWindow.length })
      regionEnd = endWindow.start + endWindow.length
    }
    for (let tick = regionStart; tick < regionEnd;) {
      const window = ternaryWindows(tick)
      const next = plan.window(tick)
      if (window) tuplets.push(window)
      tick = next.start + next.length
    }
    tripletBeats = plan.spec.kind === 'auto' ? placed.ternary.size : 0
  }
  tuplets = tuplets.filter((window, index) => tuplets.findIndex((other) => other.start === window.start) === index)
  const notes = spell(spans, timeline, tuplets)
  const click = capture.click?.qpm
  const drifted = tempo === 'click' && click !== undefined && Math.round(qpm!) !== Math.round(click)
  return {
    notes,
    spans,
    regionStart,
    regionEnd,
    count,
    qpm,
    tempo,
    ...(drifted ? { clickQpm: click } : {}),
    ...(range && Math.round(range[0]) !== Math.round(range[1]) ? { range } : {}),
    tripletBeats,
    warnings,
  }
}
