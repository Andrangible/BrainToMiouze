/**
 * Cleaning of the model's notes into capture notes: noise heard as notes is removed (sounds without
 * an attack, far below the music, or in silence: room noise, mains hum, the resonance after the last
 * note), harmonics heard as notes too, a held note split in pieces is joined again, a melody keeps
 * one note at a time, and each note gets a confidence and, when its pitch was between two notes, the
 * other reading.
 */
import type { CaptureNote } from '../engine/model/types'
import type { DetectedOnset } from './onsets'
import type { PitchNote } from './transcribe'

/** Intervals at which a strong note's harmonics show up as quieter notes (octave, twelfth, double octave…). */
const HARMONICS = new Set([12, 19, 24, 28, 31])

export interface PostprocessOptions {
  /** Onsets found by spectral flux: a repeated note is kept separate only where one is heard. */
  onsets: Pick<DetectedOnset, 'time' | 'strength'>[]
  /** RMS level of the audio between two times, in dBFS: notes heard in silence are dropped. */
  level?: (start: number, end: number) => number
  /** Noise floor of the recording, in dBFS: a note must stand above it. */
  floor?: number
  /** One note at a time (voice, flute…); "auto" decides from how often notes overlap. */
  monophonic?: boolean | 'auto'
}

/** Below this level there is no sound to transcribe (the model can imagine notes in digital silence). */
const SILENCE_DB = -55
/** A note must also stand this far above the noise floor of the recording (dB). */
const FLOOR_MARGIN_DB = 10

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
          note.amplitude < harmonicRatio(note, base) * base.amplitude,
      ),
  )
}

/**
 * Loudest a harmonic can be, as a ratio of its base note. The octave of a piano note is nearly as strong
 * as the note; its twelfth and double octave are weaker: a note there at more than HIGH_HARMONIC of the
 * base, attacked by the model's onset head, was played (André's Chopin prelude, 12 Dec. 2026: the B4 of
 * the right hand over the left hand's B2, the C#5 over F#3; checked against the score, no harmonic kept).
 */
function harmonicRatio(note: PitchNote, base: PitchNote): number {
  return note.midi - base.midi >= 19 && (note.onset ?? 0) >= MODEL_ONSET ? HIGH_HARMONIC : 0.8
}

const HIGH_HARMONIC = 0.55

/** An attack heard by spectral flux this close to a note's start makes it a played note (seconds). */
const ONSET_TOLERANCE = 0.07
/** A rise of the level at the start of a note (dB over 150 ms) is an attack too (soft singing). */
const RISE_DB = 6
/** A note starting this soon after a played note ends is its legato continuation (seconds). */
const LEGATO_GAP = 0.12
/** Below this amplitude, a note without an attack is noise. */
const WEAK = 0.5
/** A note without an attack this far below the music (dB) is noise, however strong the model's guess. */
const BELOW_MUSIC_DB = 18
/** A weak note this far below the music (dB) is noise even with an attack (pedal, bench, knock). */
const FAR_BELOW_MUSIC_DB = 24

/** Level of the first half-second of a note: long notes decay, their start says how loud they were played. */
const noteLevel = (level: (start: number, end: number) => number, note: PitchNote) =>
  level(note.start, Math.min(end(note), note.start + 0.5))

const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted.length ? sorted[Math.floor(sorted.length / 2)] : -Infinity
}

/**
 * The model's onset activation of a note it surely heard struck: an attack, even where spectral flux hears
 * none among the strings ringing under the pedal (André's FP-7 take of 13 Dec. 2026, checked against
 * the MIDI of the same performance: 19 played notes from 0.75 up were lost as noise).
 */
const STRUCK = 0.75
/** Below C3 (MIDI), bass strings: they ring longer, and the model's onset head peaks lower on them. */
const BASS = 48
/**
 * Below this onset activation, the model found the note by its sustain alone: a string ringing under the
 * pedal, or a resonance, counted as played only because it starts with a chord or after a note (13 Dec.:
 * of the notes kept below 0.35 without a spectral-flux onset of their own, 29 rang and 2 were played,
 * both bass notes). A note with a spectral-flux onset of its own stays.
 */
const SUSTAIN_ONSET = 0.35
/** A struck bass note can start lower (0.23 on two B♭1s of 13 Dec., under the pedal). */
const BASS_SUSTAIN_ONSET = 0.2
const sustainOnly = (note: PitchNote) =>
  note.onset !== undefined && note.onset < (note.midi < BASS ? BASS_SUSTAIN_ONSET : SUSTAIN_ONSET)

/**
 * Removes noise heard as notes. A played note has an attack (a spectral-flux onset or a rise of the
 * level), or continues a played note legato, or sounds with a played note in a chord. Without one, a
 * weak note or a note far below the music is noise: room noise, mains hum, resonance after the last
 * note. A weak note far below the music is noise even with an attack (a pedal or a knock).
 */
function withoutNoise(notes: PitchNote[], options: PostprocessOptions): { kept: PitchNote[]; ignored: number } {
  const level = options.level
  const sorted = [...notes].sort((a, b) => a.start - b.start || a.midi - b.midi)
  const audible = level ? sorted.filter((note) => noteLevel(level, note) > SILENCE_DB) : sorted
  const onset = (note: PitchNote) => options.onsets.some((o) => Math.abs(o.time - note.start) <= ONSET_TOLERANCE)
  const rise = (note: PitchNote) =>
    !!level && level(note.start, note.start + 0.15) - level(Math.max(0, note.start - 0.15), note.start) >= RISE_DB
  const struck = (note: PitchNote) => (note.onset ?? 0) >= STRUCK
  const attacked = new Set(audible.filter((note) => onset(note) || rise(note) || struck(note)))
  // The level of the music: played notes the model is sure of.
  const sure = audible.filter((note) => attacked.has(note) && note.amplitude >= WEAK)
  const music = level ? median((sure.length ? sure : audible).map((note) => noteLevel(level, note))) : -Infinity
  // Above the room's noise, but never closer than 20 dB to the music: a recording without silence
  // has a high "floor" made of soft music, not of noise.
  const silence = Math.min((options.floor ?? -Infinity) + FLOOR_MARGIN_DB, music - 20)
  const heard = level ? audible.filter((note) => noteLevel(level, note) > silence) : audible
  const quiet = (note: PitchNote, margin: number) => !!level && noteLevel(level, note) < music - margin

  const kept: PitchNote[] = []
  for (const note of heard) {
    const played =
      attacked.has(note) ||
      kept.some((other) => Math.abs(other.start - note.start) <= 0.06 && attacked.has(other)) ||
      kept.some((other) => other.start < note.start && Math.abs(note.start - end(other)) <= LEGATO_GAP)
    const noise = played
      ? (note.amplitude < WEAK && quiet(note, FAR_BELOW_MUSIC_DB)) || (sustainOnly(note) && !onset(note))
      : note.amplitude < WEAK || quiet(note, BELOW_MUSIC_DB)
    if (!noise) kept.push(note)
  }
  return { kept, ignored: notes.length - kept.length }
}

/**
 * The model's onset activation that marks a struck note: a repeated piano note under the pedal, which
 * spectral flux does not hear among the other strings ringing (0.93 to 0.97 on André's B4s, 12 Dec.;
 * struck notes from 0.6 up). A sustain the model finds again around another attack peaks lower (0.50 to
 * 0.59: three D3s in half a second).
 */
const MODEL_ONSET = 0.6

/**
 * A note of the same pitch as a note still sounding is struck again only if the model's onset activation
 * reaches this: under the pedal, the string keeps ringing, and spectral flux hears the other notes
 * struck meanwhile (13 Dec. 2026: of the repeats found while the previous note sounded, from C3 up, the
 * played ones were from 0.75 up but for 3, the ringing ones mostly between 0.5 and 0.7).
 */
const RESTRUCK = 0.7
/**
 * Below C3, where a string rings long and loud under the next attacks, the model's onset head peaks lower
 * on a bass note struck again (0.5 to 0.7 on 13 Dec.: C2, F2, A2, all played; no ringing bass above 0.5).
 */
const BASS_RESTRUCK = 0.5

/**
 * Joins a held note split in pieces (a sung note that wavers), unless the next piece was attacked:
 * an onset heard by spectral flux, or by the model on that very pitch.
 */
function joinFragments(notes: PitchNote[], onsets: Pick<DetectedOnset, 'time'>[]): PitchNote[] {
  const sorted = [...notes].sort((a, b) => a.midi - b.midi || a.start - b.start)
  const joined: PitchNote[] = []
  for (const note of sorted) {
    const previous = joined.at(-1)
    const attacked =
      (note.onset ?? 0) >= MODEL_ONSET || onsets.some((onset) => Math.abs(onset.time - note.start) <= 0.05)
    // Still sounding: a new attack must be the model's own, on this pitch (see RESTRUCK).
    const sounding =
      previous?.midi === note.midi && note.start - end(previous) <= 0.1 && note.start - previous.start > 0.08
    const restruck = note.onset === undefined || note.onset >= (note.midi < BASS ? BASS_RESTRUCK : RESTRUCK)
    if (
      previous &&
      previous.midi === note.midi &&
      ((note.start - end(previous) <= 0.08 && !attacked) || (sounding && !restruck))
    ) {
      previous.duration = Math.max(end(previous), end(note)) - previous.start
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

export interface CleanedNotes {
  notes: CaptureNote[]
  /** Sounds dropped as noise (not counting harmonics and joined fragments). */
  ignored: number
}

export function cleanNotesReport(notes: PitchNote[], options: PostprocessOptions): CleanedNotes {
  const { kept, ignored } = withoutNoise(withoutHarmonics(notes), options)
  let result = joinFragments(kept, options.onsets)
  const mono =
    options.monophonic === 'auto' || options.monophonic === undefined ? isMonophonic(result) : options.monophonic
  if (mono) result = monophonic(result)
  return { notes: result.map(toCaptureNote), ignored }
}

export function cleanNotes(notes: PitchNote[], options: PostprocessOptions): CaptureNote[] {
  return cleanNotesReport(notes, options).notes
}
