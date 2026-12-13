/**
 * A take reduced to what the cleaning of the model's notes reads (`cleanNotesReport`): the notes Basic
 * Pitch heard, the spectral-flux onsets, the level of the audio in 10 ms frames and the noise floor. Kept
 * as a JSON fixture, it lets the cleaning be tuned and tested without the sound and without running the
 * model (three minutes for a 90 s take). Written by `analyze-take.ts --fixture`.
 *
 * Also: matching of transcribed notes against a reference (the MIDI of the same performance), to measure
 * recall and precision and sort the errors.
 */
import type { PitchNote } from './transcribe'

/** Length of a level frame, in seconds. */
export const LEVEL_FRAME = 0.01

export interface TakeFixture {
  about: string
  /** Seconds. */
  duration: number
  /** Noise floor in dBFS (`noiseFloor`). */
  floor: number
  /** Mean energy of each 10 ms frame, in dBFS, one decimal. */
  levels: number[]
  /** Spectral-flux onsets: [time, strength]. */
  onsets: [number, number][]
  /** Basic Pitch's notes: [midi, start, duration, amplitude, model's onset activation]. */
  notes: [number, number, number, number, number][]
}

const round = (value: number, digits: number) => Math.round(value * 10 ** digits) / 10 ** digits

/** Mean energy of each frame of the audio, in dBFS. */
export function frameLevels(audio: Float32Array, rate: number): number[] {
  const size = Math.round(rate * LEVEL_FRAME)
  const levels: number[] = []
  for (let start = 0; start < audio.length; start += size) {
    const stop = Math.min(audio.length, start + size)
    let energy = 0
    for (let i = start; i < stop; i++) energy += audio[i] * audio[i]
    levels.push(round(10 * Math.log10(energy / Math.max(1, stop - start) + 1e-12), 1))
  }
  return levels
}

/** The level between two times, from the frames (the same as measured on the audio, to the frame). */
export function levelFromFrames(levels: number[]): (start: number, end: number) => number {
  return (start, end) => {
    const from = Math.max(0, Math.floor(start / LEVEL_FRAME))
    const to = Math.min(levels.length, Math.max(from + 1, Math.ceil(end / LEVEL_FRAME)))
    let energy = 0
    for (let i = from; i < to; i++) energy += 10 ** (levels[i] / 10)
    return 10 * Math.log10(energy / Math.max(1, to - from) + 1e-12)
  }
}

export function toFixture(
  about: string,
  duration: number,
  floor: number,
  levels: number[],
  onsets: { time: number; strength: number }[],
  notes: PitchNote[],
): TakeFixture {
  return {
    about,
    duration,
    floor: round(floor, 1),
    levels,
    onsets: onsets.map((onset) => [round(onset.time, 3), round(onset.strength, 2)]),
    notes: notes.map((note) => [
      note.midi,
      round(note.start, 3),
      round(note.duration, 3),
      round(note.amplitude, 2),
      round(note.onset ?? 0, 2),
    ]),
  }
}

export function fixtureNotes(fixture: TakeFixture): PitchNote[] {
  return fixture.notes.map(([midi, start, duration, amplitude, onset]) => ({ midi, start, duration, amplitude, onset }))
}

/** A note to compare: pitch and start (seconds), and its length if known. */
export interface TimedNote {
  midi: number
  start: number
  duration: number
}

/** A transcribed note matches a reference note of the same pitch starting this close (seconds). */
export const MATCH_TOLERANCE = 0.07

/**
 * Pairs of [reference index, transcribed index]: each reference note takes the closest free transcribed
 * note of its pitch within the tolerance, the transcribed times shifted by `offset` (seconds the audio
 * started before the reference).
 */
export function matchNotes(reference: TimedNote[], transcribed: TimedNote[], offset: number): [number, number][] {
  const byPitch = new Map<number, number[]>()
  transcribed.forEach((note, index) => byPitch.set(note.midi, [...(byPitch.get(note.midi) ?? []), index]))
  const used = new Set<number>()
  const pairs: [number, number][] = []
  reference.forEach((note, i) => {
    let best: [number, number] | undefined
    for (const j of byPitch.get(note.midi) ?? []) {
      if (used.has(j)) continue
      const gap = Math.abs(transcribed[j].start - offset - note.start)
      if (gap <= MATCH_TOLERANCE && (!best || gap < best[0])) best = [gap, j]
    }
    if (best) {
      used.add(best[1])
      pairs.push([i, best[1]])
    }
  })
  return pairs
}

/**
 * Seconds the transcription is ahead of the reference: the shift that matches the most notes, then the
 * one that brings the matched notes closest.
 */
export function findOffset(
  reference: TimedNote[],
  transcribed: TimedNote[],
  range: [number, number] = [-5, 10],
): number {
  let best = { hits: -1, gap: Infinity, offset: 0 }
  const tryOffset = (offset: number) => {
    const pairs = matchNotes(reference, transcribed, offset)
    const gap = pairs.reduce((sum, [i, j]) => sum + Math.abs(transcribed[j].start - offset - reference[i].start), 0)
    if (pairs.length > best.hits || (pairs.length === best.hits && gap < best.gap))
      best = { hits: pairs.length, gap, offset }
  }
  for (let offset = range[0]; offset <= range[1]; offset += 0.02) tryOffset(round(offset, 3))
  const coarse = best.offset
  for (let shift = -0.02; shift <= 0.02; shift += 0.002) tryOffset(round(coarse + shift, 3))
  return best.offset
}

export interface TakeComparison {
  offset: number
  matched: number
  recall: number
  precision: number
  /** Reference notes not transcribed, by kind. */
  missed: Record<string, TimedNote[]>
  /** Transcribed notes not in the reference, by kind. */
  extra: Record<string, TimedNote[]>
}

const HARMONIC_INTERVALS = new Set([12, 19, 24, 28, 31])

/** Why a transcribed note is not in the reference: what sounded then explains most of them. */
function extraKind(note: TimedNote, reference: TimedNote[], offset: number): string {
  const time = note.start - offset
  const sounding = reference.filter(
    (ref) => ref.start - 0.08 <= time && time <= ref.start + Math.max(ref.duration, 0.3),
  )
  if (sounding.some((ref) => HARMONIC_INTERVALS.has(note.midi - ref.midi))) return 'harmonic'
  if (sounding.some((ref) => ref.midi - note.midi === 12)) return 'octave below'
  if (reference.some((ref) => ref.midi === note.midi && ref.start < time && time < ref.start + 8)) return 'repeat'
  if (sounding.some((ref) => Math.abs(ref.midi - note.midi) <= 2)) return 'neighbour'
  return 'other'
}

/** Why a reference note was not transcribed: found at another octave or a semitone away, or not at all. */
function missedKind(note: TimedNote, transcribed: TimedNote[], offset: number): string {
  const near = transcribed.filter((t) => Math.abs(t.start - offset - note.start) <= MATCH_TOLERANCE)
  if (near.some((t) => Math.abs(t.midi - note.midi) % 12 === 0)) return 'wrong octave'
  if (near.some((t) => Math.abs(t.midi - note.midi) === 1)) return 'semitone'
  return note.midi < 48 ? 'not heard (bass)' : 'not heard'
}

function group(notes: TimedNote[], kind: (note: TimedNote) => string): Record<string, TimedNote[]> {
  const groups: Record<string, TimedNote[]> = {}
  for (const note of notes) (groups[kind(note)] ??= []).push(note)
  return groups
}

export function compareTake(reference: TimedNote[], transcribed: TimedNote[], offset?: number): TakeComparison {
  const shift = offset ?? findOffset(reference, transcribed)
  const pairs = matchNotes(reference, transcribed, shift)
  const hitRef = new Set(pairs.map(([i]) => i))
  const hitEst = new Set(pairs.map(([, j]) => j))
  return {
    offset: shift,
    matched: pairs.length,
    recall: pairs.length / Math.max(1, reference.length),
    precision: pairs.length / Math.max(1, transcribed.length),
    missed: group(
      reference.filter((_, i) => !hitRef.has(i)),
      (note) => missedKind(note, transcribed, shift),
    ),
    extra: group(
      transcribed.filter((_, j) => !hitEst.has(j)),
      (note) => extraKind(note, reference, shift),
    ),
  }
}
