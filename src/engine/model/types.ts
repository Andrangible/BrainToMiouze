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
}

export interface RestEvent extends EventBase {
  kind: 'rest'
  /** Whole-measure rest, whatever the time signature. */
  fullMeasure?: boolean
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

export interface StaffMeasure {
  id: Id
  /** One voice; events always fill the measure exactly. */
  events: Event[]
  dynamics: Dynamic[]
}

export interface Staff {
  id: Id
  /** Key into the instrument table. */
  instrument: string
  /** Name of the staff; for a staff of a multi-staff part, the part name and the hand ("Piano main gauche"). */
  name: string
  abbreviation: string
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
export interface MeasureInfo {
  key: KeySignature
  time: TimeSignature
}

export interface Score {
  title: string
  /** Counter for stable id generation; saved with the score so ids never repeat. */
  nextId: number
  measures: MeasureInfo[]
  staves: Staff[]
  spanners: Spanner[]
}
