/**
 * From a capture to written notes: onsets are grouped into chords, quantized on a grid and spelled.
 * Pure: it does not change the score, so the same code gives the preview shown to the model and the
 * notes written by `insert_capture`.
 */
import { diatonicStepAbove, formatPitch, midiNumber, parsePitch, spellMidi } from '../model/pitch'
import type { Capture, KeySignature } from '../model/types'
import { soundingNotes } from '../ops/captures'
import { EngineError } from '../ops/errors'
import type { NoteInput } from '../ops/insertNotes'
import { groupOnsets, type Onset, type Voice } from './chords'
import { spellingKey } from './key'
import type { Timeline } from './meter'
import { type Grid, GridPlan, type PlacedOnsets, placeOnsets, type TimedOnset, type TupletWindow } from './quantize'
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
  /**
   * Piano: write only this hand's notes, the capture shared between the hands by `splitHands`. The
   * placement is the same for both hands, so that they stay together.
   */
  hand?: Hand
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

export type Hand = 'right' | 'left'

/**
 * Shares the notes of a piano capture between the hands, onset by onset (best effort, before the
 * voice separation of milestone 6). A chord: its top note to the right hand, with the notes it can
 * reach (an octave below it, not under G3); the others to the left hand; a chord low and near the
 * left hand goes to it entirely. A single note: to the hand that played closest to it last.
 */
export function splitHands(onsets: Onset[]): Map<Onset['notes'], Record<Hand, number[]>> {
  const result = new Map<Onset['notes'], Record<Hand, number[]>>()
  let right = 67
  let left = 48
  const mean = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length
  for (const onset of onsets) {
    const midis = onset.midis
    const split: Record<Hand, number[]> = { right: [], left: [] }
    if (midis.length === 1) {
      const [midi] = midis
      split[Math.abs(midi - right) <= Math.abs(midi - left) ? 'right' : 'left'].push(midi)
    } else if (midis.length > 1) {
      const top = midis[midis.length - 1]
      if (top < 60 && Math.abs(top - left) < Math.abs(top - right)) split.left.push(...midis)
      else
        for (const midi of midis) split[midi === top || (midi >= top - 12 && midi >= 55) ? 'right' : 'left'].push(midi)
    }
    if (split.right.length) right = mean(split.right)
    if (split.left.length) left = mean(split.left)
    result.set(onset.notes, split)
  }
  return result
}

/**
 * The placed onsets of one hand. A note lasts until the next one of its hand, or ends earlier on the
 * start or end of another onset, whichever is closest to its last note's end as played.
 */
function handNotes(placed: PlacedOnsets, midisOf: (onset: Onset) => number[], plan: GridPlan): TimedOnset[] {
  const all = placed.notes
  const own = all.flatMap((note, index) => (midisOf(note.onset).length ? [index] : []))
  return own.map((index, k) => {
    const note = all[index]
    const next = own[k + 1]
    const midis = new Set(midisOf(note.onset))
    const played = note.onset.notes.filter((entry) => midis.has(entry.note.midi!))
    const x = placed.tickAt(Math.max(...played.map((entry) => entry.note.start + entry.note.duration)))
    const last = next ?? all.length - 1
    const candidates = new Set<number>([note.end])
    for (let m = index + 1; m <= last; m++) candidates.add(all[m].start)
    for (let m = index; m < last; m++) candidates.add(all[m].end)
    if (next === undefined) {
      // After the last onset, also the beats up to the played end.
      for (let tick = all[all.length - 1].end; tick <= x + plan.window(tick).length;) {
        candidates.add(tick)
        tick = plan.window(tick).start + plan.window(tick).length
      }
    }
    const limit = next === undefined ? Infinity : all[next].start
    const points = [...candidates].filter((tick) => tick > note.start && tick <= limit)
    const end = points.reduce((best, tick) => (Math.abs(tick - x) < Math.abs(best - x) ? tick : best))
    return { ...note, end }
  })
}

/** The ornament of a single-note onset, with the trill's upper note when it is not the key's. */
function writtenOrnament(onset: Onset, pitches: string[], key: KeySignature, octave: number): Span['ornament'] {
  const ornament = onset.ornament
  if (!ornament || pitches.length !== 1) return undefined
  if (ornament.type !== 'trill') return { type: ornament.type }
  const above = diatonicStepAbove(parsePitch(pitches[0]), key.fifths)
  const upper = ornament.upper + 12 * octave
  const alter = above.alter + upper - midiNumber(above)
  if (alter === above.alter || Math.abs(alter) > 2) return { type: 'trill' }
  return { type: 'trill', auxiliary: formatPitch({ ...above, alter }) }
}

/** Ornaments and grace notes, told to the model: "c2 notes 25–33 (Eb5 F5 from 16.40 s) written as a trill on Eb5". */
function ornamentNotes(capture: Capture, onsets: Onset[], key: KeySignature): string[] {
  const name = (midi: number | undefined) => (midi === undefined ? 'sound' : formatPitch(spellMidi(midi, key)))
  const numbers = (list: number[]) =>
    list.length === 1 ? `note ${list[0]}` : `notes ${Math.min(...list)}–${Math.max(...list)}`
  const notes: string[] = []
  for (const onset of onsets) {
    const main = onset.notes[0]
    if (onset.ornament && main) {
      const all = [main, ...(onset.folded ?? [])]
      const played = [...new Set(all.map((entry) => entry.note.midi))].map(name).join(' ')
      const kind = onset.ornament.type === 'trill' ? 'a trill' : `a ${onset.ornament.type}`
      notes.push(
        `${capture.id} ${numbers(all.map((entry) => entry.number))} (${played} from ` +
          `${seconds(onset.ornament.from)}) ` +
          `written as ${kind} on ${name(main.note.midi)}`,
      )
    }
    for (const grace of onset.graces ?? []) {
      notes.push(
        `${capture.id} note ${grace.number} (${name(grace.note.midi)} at ${seconds(grace.note.start)}) is a grace note ` +
          `before ${name(onset.midis.at(-1))}: left out (the score has no grace notes yet)`,
      )
    }
  }
  return notes
}

export function renderCapture(options: RenderOptions): Rendered {
  const { capture, timeline, anchor, keep } = options
  const onsets = groupOnsets(soundingNotes(capture), options.voice ?? 'all', capture.click?.qpm)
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
  // Black keys spelled in the capture's likely key when it is clearly not the score's.
  const keyAt = (tick: number) => spellingKey(capture, timeline.meter(timeline.locate(tick).index).key)
  if (options.hand && keep !== 'both')
    throw new EngineError('chords "split" keeps the notes as played: use keep "both"')
  const hands = options.hand ? splitHands(onsets) : undefined
  const handMidis = (onset: Onset) => hands?.get(onset.notes)?.[options.hand!] ?? onset.midis
  const names = (onset: Onset, index: number, tick: number): string[] =>
    keep === 'rhythm'
      ? options.sequence![index % options.sequence!.length]
      : handMidis(onset).map((midi) => {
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

  if (keep !== 'rhythm') warnings.push(...ornamentNotes(capture, onsets, keyAt(anchor)))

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
    const timed = hands ? handNotes(placed, handMidis, plan) : placed.notes
    if (timed.length === 0) throw new EngineError(`${capture.id} has no note for the ${options.hand} hand`)
    count = timed.length
    const ternaryWindows = (tick: number) => {
      const window = plan.window(tick)
      return plan.spec.kind === 'ternary' || placed.ternary.has(window.start) ? window : undefined
    }
    regionStart = timed[0].start
    const startWindow = ternaryWindows(regionStart)
    if (startWindow && startWindow.start < regionStart) regionStart = startWindow.start
    let cursor = regionStart
    timed.forEach((note, index) => {
      if (note.start > cursor) spans.push({ start: cursor, end: note.start })
      const pitches = names(note.onset, index, note.start)
      const ornament = keep === 'rhythm' ? undefined : writtenOrnament(note.onset, pitches, keyAt(note.start), octave)
      spans.push({ start: note.start, end: note.end, pitches, ...(ornament ? { ornament } : {}) })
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
