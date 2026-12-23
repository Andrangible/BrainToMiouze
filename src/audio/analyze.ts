/**
 * From a recording to a capture: resampled to 22 050 Hz, onsets by spectral flux, pitches by Basic
 * Pitch, or by Onsets & Frames for the piano (16 kHz, notes used as they come: no cleaning). A tapped
 * rhythm (few pitched notes for many onsets) becomes a rhythm capture. Deterministic: the same audio
 * always gives the same capture; the model never hears it.
 */
import type { CaptureData } from '../engine/model/types'
import { detectOnsets, loudOnsets } from './onsets'
import { cleanNotesReport } from './postprocess'
import { dropWeakOctaves } from './oaf/decode'
import { OAF_RATE } from './oaf/mel'
import { ANALYSIS_RATE, resample } from './resample'
import type { PitchNote } from './transcribe'

export interface Recording {
  samples: Float32Array
  sampleRate: number
  /** Count-in before the recording: tempo and time of the downbeat in the recording (seconds). */
  click?: { qpm: number; downbeat: number }
  /**
   * Latency included in the downbeat (debug log): measured on the count-in clicks heard by the
   * microphone, or as reported by the browser (headphones, clicks not heard).
   */
  latency?: {
    seconds: number
    source: 'clicks' | 'reported'
    reported: number
    /** Count-in: time the sound card took to play, and how far the beat marker was moved once it did. */
    output?: { waitedMs: number; correctionMs: number }
  }
  /** How the recording ended (debug log): by the monitor or « Terminer », and the room's level in dBFS. */
  end?: { by: 'silence' | 'held' | 'max' | 'button'; floor?: number }
  /**
   * The recording against the page's clock (debug log and takes recorded along a MIDI take): when its
   * first sample was received (`performance.now()` ms, less the block's length), the samples missing from
   * the worklet's frames and filled with silence, and how much shorter the recording is than the time
   * that went by (seconds): sound the browser lost on the way.
   */
  clock?: { startedAt: number; filled: number; short: number; muted?: number }
}

/** Pitch transcription of 22 050 Hz mono audio (Basic Pitch, or a stand-in in tests). */
export type Transcriber = (audio: Float32Array) => Promise<PitchNote[]>

/**
 * Piano transcription of 16 kHz mono audio (Onsets & Frames, src/audio/oaf/): notes with the model's
 * onset probability and an estimated key velocity (10 to 90).
 */
export type PianoTranscriber = (audio: Float32Array) => Promise<(PitchNote & { velocity: number })[]>

export type CaptureKind = 'notes' | 'rhythm' | 'auto'

export interface AnalyzeOptions {
  kind: CaptureKind
  transcriber: Transcriber
  /** Given: the notes come from it instead of `transcriber` (the piano). */
  piano?: PianoTranscriber
  monophonic?: boolean | 'auto'
}

/** Rumble and handling noise are below the lowest notes we write: a 2nd-order high-pass at this frequency. */
const HIGH_PASS_HZ = 40

/** In-place 2nd-order Butterworth high-pass filter (RBJ biquad). */
export function highPass(audio: Float32Array, rate: number, frequency: number): void {
  const w0 = (2 * Math.PI * frequency) / rate
  const alpha = Math.sin(w0) / Math.SQRT2
  const cos = Math.cos(w0)
  const a0 = 1 + alpha
  const [b0, b1, b2] = [(1 + cos) / 2 / a0, -(1 + cos) / a0, (1 + cos) / 2 / a0]
  const [a1, a2] = [(-2 * cos) / a0, (1 - alpha) / a0]
  let [x1, x2, y1, y2] = [0, 0, 0, 0]
  for (let i = 0; i < audio.length; i++) {
    const x = audio[i]
    const y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2
    ;[x2, x1, y2, y1] = [x1, x, y1, y]
    audio[i] = y
  }
}

/** Noise floor: the 10th percentile of the level of 50 ms frames, in dBFS. */
export function noiseFloor(audio: Float32Array, rate: number): number {
  const size = Math.floor(rate * 0.05)
  const levels: number[] = []
  for (let start = 0; start + size <= audio.length; start += size) {
    let energy = 0
    for (let i = start; i < start + size; i++) energy += audio[i] * audio[i]
    levels.push(10 * Math.log10(energy / size + 1e-12))
  }
  levels.sort((a, b) => a - b)
  return levels.length ? levels[Math.floor(levels.length / 10)] : -120
}

/** Mono audio at the analysis rate, without rumble, with its peak brought to 0.9 (quiet microphones). */
export function prepare(recording: Recording): Float32Array {
  const audio = Float32Array.from(resample(recording.samples, recording.sampleRate, ANALYSIS_RATE))
  highPass(audio, ANALYSIS_RATE, HIGH_PASS_HZ)
  let peak = 0
  for (const sample of audio) peak = Math.max(peak, Math.abs(sample))
  if (peak > 1e-4) for (let i = 0; i < audio.length; i++) audio[i] *= 0.9 / peak
  return audio
}

/** The pitches of the count-in clicks (1320 and 1760 Hz, `click` of input.ts): E6 and A6. */
const CLICK_PITCHES = [88, 93]

/**
 * A count-in click heard by Onsets & Frames (which has no cleaning): a short E6 or A6 that starts
 * before the downbeat (20 déc., Pixel 9 Pro: the last click, heard 0.6 s late, written as a note).
 */
function countInClick(note: { midi: number; start: number; duration: number }, click?: Recording['click']): boolean {
  return !!click && CLICK_PITCHES.includes(note.midi) && note.start < click.downbeat - 0.03 && note.duration < 0.25
}

/** Edge noises: at most this many notes, each at most this long (seconds), this far (seconds) from the music. */
const STRAY_NOTES = 3
const STRAY_LENGTH = 0.15
const STRAY_GAP = 0.3
/** A note of Onsets & Frames this short (seconds: one frame) with a weak attack is a click, not a note. */
const FLICK_LENGTH = 0.05
const FLICK_ONSET = 0.7

/**
 * Sounds before the music starts and after it ends, heard by Onsets & Frames as notes (21 Dec., Surface:
 * D♯4 and D♯5 before the first bass, A♯6 F♯6 C7 two seconds after the last chord, each 30 to 130 ms,
 * quieter than the music): a group of a few short notes at either end, separated from the rest by a
 * silence, no louder than the music. They also moved the downbeat, which is the first note without a count-in.
 */
export function dropStrayEdges<T extends { start: number; duration: number; velocity?: number }>(notes: T[]): T[] {
  let kept = [...notes].sort((a, b) => a.start - b.start)
  // Groups of notes that overlap or follow each other closer than the gap.
  const groups = () => {
    const result: T[][] = []
    let end = -Infinity
    for (const note of kept) {
      if (note.start - end >= STRAY_GAP || result.length === 0) result.push([])
      result[result.length - 1].push(note)
      end = Math.max(end, note.start + note.duration)
    }
    return result
  }
  const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]
  const stray = (group: T[], rest: T[]) => {
    if (group.length > STRAY_NOTES || rest.length < 4 * group.length) return false
    if (group.some((note) => note.duration > STRAY_LENGTH)) return false
    const loud = rest.flatMap((note) => (note.velocity === undefined ? [] : [note.velocity]))
    return loud.length === 0 || group.every((note) => note.velocity === undefined || note.velocity <= median(loud))
  }
  for (const edge of ['first', 'last'] as const) {
    for (;;) {
      const all = groups()
      if (all.length < 2) break
      const group = edge === 'first' ? all[0] : all[all.length - 1]
      const rest = kept.filter((note) => !group.includes(note))
      if (!stray(group, rest)) break
      kept = rest
    }
  }
  return kept
}

/** The notes of Onsets & Frames, which has no cleaning, without the count-in clicks and stray sounds heard. */
export function pianoNotes(
  heard: (Pick<PitchNote, 'midi' | 'start' | 'duration' | 'onset'> & { velocity: number })[],
  click?: Recording['click'],
): CaptureData['notes'] {
  const kept = heard.filter(
    (note) => !countInClick(note, click) && !(note.duration < FLICK_LENGTH && (note.onset ?? 1) < FLICK_ONSET),
  )
  return dropStrayEdges(dropWeakOctaves(kept)).map((note) => ({
    midi: note.midi,
    start: note.start,
    duration: note.duration,
    // Never under 0.5, where the engine reports a note as uncertain: four weak onsets in five are right.
    confidence: Math.round(Math.max(0.5, Math.min(1, note.onset ?? 1)) * 100) / 100,
    velocity: Math.max(1, Math.min(127, note.velocity)),
  }))
}

export async function analyzeRecording(recording: Recording, options: AnalyzeOptions): Promise<CaptureData> {
  const audio = prepare(recording)
  const duration = Math.round((recording.samples.length / recording.sampleRate) * 1000) / 1000
  const base = { duration, ...(recording.click ? { click: recording.click } : {}) }
  const onsets = detectOnsets(audio, ANALYSIS_RATE)
  // A rhythm keeps only the real taps; the notes use every onset as evidence of an attack.
  const taps = loudOnsets(onsets)
  const rhythm = (): CaptureData => ({
    kind: 'rhythm',
    ...base,
    notes: taps.map((onset) => ({
      start: Math.round(onset.time * 1000) / 1000,
      duration: 0.05,
      confidence: Math.round(Math.max(0.5, onset.strength) * 100) / 100,
    })),
  })
  if (options.kind === 'rhythm') return rhythm()
  if (options.piano) {
    // The network was trained on raw recordings: no high-pass, no gain.
    const heard = await options.piano(resample(recording.samples, recording.sampleRate, OAF_RATE))
    const notes = pianoNotes(heard, recording.click)
    if (options.kind === 'auto' && taps.length >= 2 && notes.length < 0.5 * taps.length) return rhythm()
    return { kind: 'notes', ...base, notes }
  }
  const level = (start: number, end: number) => {
    const from = Math.max(0, Math.floor(start * ANALYSIS_RATE))
    const to = Math.min(audio.length, Math.ceil(end * ANALYSIS_RATE))
    let energy = 0
    for (let i = from; i < to; i++) energy += audio[i] * audio[i]
    return 10 * Math.log10(energy / Math.max(1, to - from) + 1e-12)
  }
  const { notes, ignored } = cleanNotesReport(await options.transcriber(audio), {
    onsets,
    level,
    floor: noiseFloor(audio, ANALYSIS_RATE),
    monophonic: options.monophonic,
  })
  if (options.kind === 'auto' && taps.length >= 2 && notes.length < 0.5 * taps.length) return rhythm()
  return { kind: 'notes', ...base, notes, ...(ignored > 0 ? { ignored } : {}) }
}
