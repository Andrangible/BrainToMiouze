/**
 * Cleaning of the model's notes into capture notes: harmonics heard as notes are removed, a held
 * note split in pieces is joined again, a melody keeps one note at a time, and each note gets a
 * confidence and, when its pitch was between two notes, the other reading.
 */
import type { CaptureNote } from '../engine/model/types'
import type { DetectedOnset } from './onsets'
import type { PitchNote } from './transcribe'

/** Intervals at which a strong note's harmonics show up as quieter notes (octave, twelfth, double octave…). */
const HARMONICS = new Set([12, 19, 24, 28, 31])

export interface PostprocessOptions {
  /** Onsets found by spectral flux: a repeated note is kept separate only where one is heard. */
  onsets: DetectedOnset[]
  /** RMS level of the audio between two times, in dBFS: notes heard in silence are dropped. */
  level?: (start: number, end: number) => number
  /** One note at a time (voice, flute…); "auto" decides from how often notes overlap. */
  monophonic?: boolean | 'auto'
}

const end = (note: PitchNote) => note.start + note.duration
const overlap = (a: PitchNote, b: PitchNote) => Math.max(0, Math.min(end(a), end(b)) - Math.max(a.start, b.start))

function withoutHarmonics(notes: PitchNote[]): PitchNote[] {
  return notes.filter(
    (note) =>
      !notes.some(
        (base) =>
          HARMONICS.has(note.midi - base.midi) &&
          Math.abs(note.start - base.start) <= 0.06 &&
          overlap(note, base) >= 0.5 * note.duration &&
          note.amplitude < 0.8 * base.amplitude,
      ),
  )
}

/**
 * Weak, short notes that start inside louder notes without an attack of their own: artefacts of the
 * model (subharmonics, resonance), not played notes.
 */
function withoutGhosts(notes: PitchNote[], onsets: DetectedOnset[]): PitchNote[] {
  return notes.filter((note) => {
    if (note.amplitude >= 0.45 || note.duration >= 0.3) return true
    if (onsets.some((onset) => Math.abs(onset.time - note.start) <= 0.06)) return true
    return !notes.some(
      (other) =>
        other !== note &&
        other.start < note.start - 0.03 &&
        end(other) > note.start + 0.05 &&
        other.amplitude > note.amplitude,
    )
  })
}

function joinFragments(notes: PitchNote[], onsets: DetectedOnset[]): PitchNote[] {
  const sorted = [...notes].sort((a, b) => a.midi - b.midi || a.start - b.start)
  const joined: PitchNote[] = []
  for (const note of sorted) {
    const previous = joined.at(-1)
    const attacked = onsets.some((onset) => Math.abs(onset.time - note.start) <= 0.05)
    if (previous && previous.midi === note.midi && note.start - end(previous) <= 0.08 && !attacked) {
      previous.duration = end(note) - previous.start
      previous.amplitude = Math.max(previous.amplitude, note.amplitude)
      previous.bends = [...(previous.bends ?? []), ...(note.bends ?? [])]
      continue
    }
    joined.push({ ...note })
  }
  return joined.sort((a, b) => a.start - b.start || a.midi - b.midi)
}

/**
 * A melody, rather than chords: few notes are held together with an earlier one (a legato tail of
 * the previous note does not count).
 */
function isMonophonic(notes: PitchNote[]): boolean {
  const together = notes.filter((note) =>
    notes.some(
      (other) =>
        other !== note &&
        other.start <= note.start &&
        overlap(note, other) >= 0.5 * Math.min(note.duration, other.duration),
    ),
  )
  return together.length <= 0.3 * notes.length
}

/** One note at a time: simultaneous starts keep the strongest, a new note cuts the one before. */
function monophonic(notes: PitchNote[]): PitchNote[] {
  const result: PitchNote[] = []
  for (const note of notes) {
    const previous = result.at(-1)
    if (previous && note.start - previous.start <= 0.06) {
      if (note.amplitude * note.duration > previous.amplitude * previous.duration)
        result[result.length - 1] = { ...note }
      continue
    }
    if (previous && end(previous) > note.start) previous.duration = note.start - previous.start
    result.push({ ...note })
  }
  return result
}

const round = (value: number, digits = 3) => Math.round(value * 10 ** digits) / 10 ** digits

/** Confidence from the model's amplitude, and the other reading when the pitch leant to a neighbour. */
function toCaptureNote(note: PitchNote): CaptureNote {
  let confidence = Math.max(0, Math.min(1, (note.amplitude - 0.2) / 0.4))
  let alt: number | undefined
  if (note.bends?.length) {
    // Bends are in thirds of a semitone, frame by frame. The middle half of the note says where it
    // sat: its start and end lean toward the notes around it. Off by close to half a semitone is ambiguous.
    const middle = note.bends.slice(Math.floor(note.bends.length / 4), Math.ceil((note.bends.length * 3) / 4))
    const sorted = [...(middle.length ? middle : note.bends)].sort((a, b) => a - b)
    const offset = sorted[Math.floor(sorted.length / 2)] / 3
    if (Math.abs(offset) >= 0.4) {
      alt = note.midi + Math.sign(offset)
      confidence = Math.min(confidence, 0.45)
    }
  }
  return {
    midi: note.midi,
    start: round(note.start),
    duration: round(note.duration),
    confidence: round(confidence, 2),
    ...(alt !== undefined ? { alt } : {}),
  }
}

/** Below this level there is no sound to transcribe (the model can imagine notes in digital silence). */
const SILENCE_DB = -55

export function cleanNotes(notes: PitchNote[], options: PostprocessOptions): CaptureNote[] {
  const level = options.level
  const audible = level ? notes.filter((note) => level(note.start, end(note)) > SILENCE_DB) : notes
  let result = joinFragments(withoutGhosts(withoutHarmonics(audible), options.onsets), options.onsets)
  const mono =
    options.monophonic === 'auto' || options.monophonic === undefined ? isMonophonic(result) : options.monophonic
  if (mono) result = monophonic(result)
  return result.map(toCaptureNote)
}
