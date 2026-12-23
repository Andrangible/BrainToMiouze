/**
 * Internal score model: the single source of truth. Every other format (MusicXML, ABC view, MIDI)
 * is derived from it. Pitches are stored as sounding pitches, with explicit accidentals.
 */
import type { Fraction } from './fraction'

/** Stable identifier, unique in the whole score and valid as an XML ID (starts with a letter). */
export type Id = string

export type Step = 'C' | 'D' | 'E' | 'F' | 'G' | 'A' | 'B'

/** Scientific pitch notation: C4 is middle C. `alter` is in semitones (-2..2). */
export interface Pitch {
  step: Step
  alter: number
  octave: number
}

/** Note values, named as in MusicXML `<type>`. */
export type NoteValue = 'whole' | 'half' | 'quarter' | 'eighth' | '16th' | '32nd'

export interface KeySignature {
  /** Number of sharps (positive) or flats (negative). */
  fifths: number
  mode: 'major' | 'minor'
}

export interface TimeSignature {
  beats: number
  beatType: number
}

export type Clef = 'treble' | 'bass' | 'alto' | 'tenor'

export type Articulation = 'staccato' | 'staccatissimo' | 'accent' | 'marcato' | 'tenuto'

export type Ornament =
  | {
      type: 'trill'
      /** Upper auxiliary note when it differs from the key (shown as an accidental above the trill). */
      auxiliary?: Pitch
      /** Event where the wavy extension line ends (inclusive). No line when absent. */
      lineEnd?: Id
    }
  | { type: 'mordent' }
  | { type: 'inverted-mordent' }
  | { type: 'turn' }

/** Shared by all events of a tuplet group: `actual` notes in the time of `normal`. */
export interface TupletRef {
  id: Id
  actual: number
  normal: number
}

export interface NoteHead {
  id: Id
  pitch: Pitch
  /** Tied to the note head of the same pitch in the next event of the staff. */
  tieToNext: boolean
}

interface EventBase {
  id: Id
  value: NoteValue
  dots: number
  tuplet?: TupletRef
}

export interface NoteEvent extends EventBase {
  kind: 'note'
  /** One head for a single note, several for a chord. */
  heads: NoteHead[]
  articulations: Articulation[]
  ornament?: Ornament
  /** Single-note tremolo strokes (1 to 3). */
  tremolo?: number
  /**
   * Grace notes played just before the note, without a duration of their own: one is written as a
   * slashed eighth (acciaccatura), several as beamed sixteenths. Absent before 13 Dec. 2026.
   */
  graces?: GraceNote[]
}

/** A grace note: a real pitch, like a head. */
export interface GraceNote {
  pitch: Pitch
}

export interface RestEvent extends EventBase {
  kind: 'rest'
  /** Whole-measure rest, whatever the time signature. */
  fullMeasure?: boolean
  /** Hidden rest (MusicXML print-object="no"): it still fills its voice, but is not printed. */
  hidden?: boolean
}

export type Event = NoteEvent | RestEvent

export type DynamicMark = 'ppp' | 'pp' | 'p' | 'mp' | 'mf' | 'f' | 'ff' | 'fff' | 'sfz' | 'fp'

export interface Dynamic {
  id: Id
  mark: DynamicMark
  /** Position in the measure, from its start. Must coincide with an event onset or the measure end. */
  offset: Fraction
}

/** A point in a staff: measure index (0-based) and position inside it. */
export interface Anchor {
  measure: number
  offset: Fraction
}

export type Spanner =
  | { kind: 'slur'; id: Id; staffId: Id; start: Id; end: Id }
  | { kind: 'hairpin'; id: Id; staffId: Id; type: 'crescendo' | 'diminuendo'; start: Anchor; end: Anchor }

/** Chord kinds, named as in MusicXML `<kind>`. */
export type ChordKind =
  | 'major'
  | 'minor'
  | 'augmented'
  | 'diminished'
  | 'dominant'
  | 'major-seventh'
  | 'minor-seventh'
  | 'diminished-seventh'
  | 'augmented-seventh'
  | 'half-diminished'
  | 'major-minor'
  | 'major-sixth'
  | 'minor-sixth'
  | 'dominant-ninth'
  | 'major-ninth'
  | 'minor-ninth'
  | 'dominant-11th'
  | 'major-11th'
  | 'minor-11th'
  | 'dominant-13th'
  | 'major-13th'
  | 'minor-13th'
  | 'suspended-second'
  | 'suspended-fourth'
  | 'power'

/** A pitch class as a chord root or bass: a step and its alteration, without octave. */
export interface PitchClassName {
  step: Step
  alter: number
}

/** A degree added to, altered in or taken out of a chord kind (MusicXML `<degree>`): "♭9", "add 9", "no 3". */
export interface ChordDegree {
  /** Degree of the major scale above the root: 9 is the ninth. */
  value: number
  /** Semitones from the major-scale degree: -1 for ♭9. */
  alter: number
  type: 'add' | 'alter' | 'subtract'
}

/** A chord symbol above a staff ("A7", "C-", "B♭maj7/D"), at a position of a measure. */
export interface ChordSymbol {
  id: Id
  /** Position in the measure, from its start: any position before the measure end (no note needed there). */
  offset: Fraction
  root: PitchClassName
  kind: ChordKind
  /** What is printed after the root, as written ("7", "-", "maj7", "7(♭9)"): kind and degrees say what it means. */
  text: string
  degrees?: ChordDegree[]
  /** Bass note of a slash chord ("C/E"). */
  bass?: PitchClassName
}

export interface StaffMeasure {
  id: Id
  /** Voice 1, the main voice; its events always fill the measure exactly. */
  events: Event[]
  /**
   * Voices 2 to 4 (index 0 is voice 2), each filling the measure exactly like voice 1. Absent when
   * the measure has one voice; a voice with only rests is removed unless a later voice follows it.
   * A voice continues in the next measure under the same number (ties, slurs).
   */
  extraVoices?: Event[][]
  /** Directions of the staff: they sit on an onset of any voice or on the measure end. */
  dynamics: Dynamic[]
  /** Chord symbols printed above the staff, by position; absent when there is none. */
  chords?: ChordSymbol[]
}

export interface Staff {
  id: Id
  /** Key into the instrument table. */
  instrument: string
  /** Name of the staff; for a staff of a multi-staff part, the part name and the hand ("Piano main gauche"). */
  name: string
  abbreviation: string
  /** The name (and its abbreviation) is not printed at the left of the systems; same on every staff of a part. */
  nameHidden?: true
  /** Printed even when the score has no other instrument (whose name is left out by default). */
  nameShown?: true
  clef: Clef
  measures: StaffMeasure[]
  /** Set on the staves of a multi-staff instrument (piano), which form one part with a brace. */
  part?: StaffPart
}

export interface StaffPart {
  /** Shared by the staves of the part: the id of its top staff. */
  id: Id
  /** Position of the staff in the part, 0 for the top staff. */
  index: number
  /** Name printed on the score for the whole part ("Piano"). */
  name: string
}

/** Measure-wide data shared by all staves. */
/** A barline other than the plain one, at the end of a measure (the last measure always ends with a final one). */
export type BarStyle = 'double' | 'final'

export interface MeasureInfo {
  key: KeySignature
  time: TimeSignature
  /** The barline at the end of the measure, when not a plain one (absent before 13 Dec. 2026). */
  barline?: BarStyle
  /**
   * The time signature is not printed in this measure (a cadenza: one measure as long as its notes).
   * Absent before 13 Dec. 2026.
   */
  timeHidden?: true
}

/**
 * One sound of an audio capture, as transcribed in the browser. Times are physical measurements in
 * seconds from the start of the recording (floats rounded to the millisecond), not musical durations.
 */
export interface CaptureNote {
  /** Sounding pitch as a MIDI number; absent for unpitched sounds (tapped rhythm). */
  midi?: number
  start: number
  duration: number
  /** 0 to 1: how sure the transcription is of this note. */
  confidence: number
  /** Second most likely MIDI pitch, when the transcription hesitated. */
  alt?: number
  /** Key velocity, 1 to 127: played on a MIDI keyboard, read from a .mid file, or estimated by Onsets & Frames (10 to 90). */
  velocity?: number
}

/**
 * Where a MIDI capture comes from, and what MIDI tells beyond the notes. Its notes are exact (confidence
 * 1, no other reading); their `duration` is the time the key was held down, the pedal comes apart.
 */
export interface CaptureMidi {
  /** Played on a MIDI keyboard (Web MIDI), or read from a .mid file. */
  from: 'keyboard' | 'file'
  /** File name, or track name in the file. */
  name?: string
  /** Sustain pedal (CC64) held down: [start, end] in seconds, sorted. */
  pedal?: [number, number][]
  /** Meter written in the file, when its notes sit on its beats (a file written in a notation program). */
  time?: { beats: number; beatType: number }
}

/**
 * A recording turned into notes: sung, played or tapped into the microphone, or played on a MIDI
 * keyboard. The engine quantizes it when it is written on a staff; the audio itself is never stored
 * in the score.
 */
export interface Capture {
  /** "c1", "c2"…: numbered on their own, so that the user can name them. */
  id: Id
  /** Pitched notes, or a rhythm without pitches. */
  kind: 'notes' | 'rhythm'
  /** Length of the recording, in seconds. */
  duration: number
  /**
   * Count-in before the recording: its tempo in quarter notes per minute, and the time of the
   * downbeat that follows it. Without it, the engine estimates the tempo.
   */
  click?: { qpm: number; downbeat: number }
  notes: CaptureNote[]
  /** Sounds the transcription dropped as noise (room noise, hum, resonance after the last note). */
  ignored?: number
  /** A MIDI take or file; absent for a microphone recording. */
  midi?: CaptureMidi
  /** An audio file opened as a capture (« Ouvrir un fichier… »): its name; absent for a recording. */
  file?: string
}

/** A capture before it gets its id. */
export type CaptureData = Omit<Capture, 'id'>

export interface Score {
  title: string
  /** Counter for stable id generation; saved with the score so ids never repeat. */
  nextId: number
  measures: MeasureInfo[]
  staves: Staff[]
  spanners: Spanner[]
  /** Captures (microphone and MIDI), oldest first. Absent in scores saved before milestone 5. */
  captures?: Capture[]
}
