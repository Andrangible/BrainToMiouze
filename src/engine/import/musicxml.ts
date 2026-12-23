/**
 * MusicXML import (partwise, versions 3.0 to 4.0): the mirror of export/musicxml.ts. It reads a parsed
 * XML document through a few standard DOM properties (childNodes, nodeName, getAttribute, textContent),
 * shared by the browser's DOMParser and by xmldom in tests and scripts.
 *
 * What the model cannot hold (a fifth voice on a staff, grace notes, clef changes, lyrics, repeats…) is dropped
 * and reported as warnings, never as errors. Pitches are stored as sounding pitches; measures are
 * completed with rests; ids are new.
 */
import { restValuesToFill } from '../measure'
import { dottedLength, eventLength, measureLength, NOTE_VALUES } from '../model/duration'
import { add, compare, equals, type Fraction, frac, mul, sub, ZERO } from '../model/fraction'
import { newId } from '../model/ids'
import { getInstrument, type InstrumentKey } from '../model/instruments'
import { CHORD_KINDS, kindText, type ChordData } from '../model/chord'
import { diatonicStepAbove, midiNumber } from '../model/pitch'
import { MAX_VOICES, trimVoices } from '../voices'
import type {
  Anchor,
  Articulation,
  ChordDegree,
  ChordKind,
  Clef,
  DynamicMark,
  Event,
  KeySignature,
  BarStyle,
  MeasureInfo,
  NoteEvent,
  NoteValue,
  Pitch,
  RestEvent,
  Score,
  Spanner,
  Staff,
  StaffMeasure,
  Step,
  TimeSignature,
  TupletRef,
} from '../model/types'
import { validateScore } from '../validate'
import { matchInstrument } from './instrumentMatch'
import { ImportWarnings, W } from './warnings'

/** The part of the DOM the importer reads (browser DOMParser and xmldom both provide it). */
export interface XmlNode {
  nodeType: number
  nodeName: string
  childNodes: ArrayLike<XmlNode>
  textContent: string | null
  getAttribute?(name: string): string | null
}
export interface XmlDocument {
  documentElement: XmlNode | null
}

/** A file that cannot be imported at all; the message is for the user (French). */
export class MusicXmlImportError extends Error {}

export interface ImportResult {
  score: Score
  warnings: string[]
  /** Parts of the file, before multi-staff parts were split into staves. */
  parts: number
}

// --- DOM helpers ------------------------------------------------------------------------------

const ELEMENT = 1
const children = (node: XmlNode, name?: string): XmlNode[] =>
  Array.from(node.childNodes).filter((child) => child.nodeType === ELEMENT && (!name || child.nodeName === name))
const child = (node: XmlNode, name: string): XmlNode | undefined => children(node, name)[0]
const text = (node: XmlNode | undefined, name?: string): string | undefined => {
  const target = node && name ? child(node, name) : node
  const value = target?.textContent?.trim()
  return value ? value : undefined
}
const attr = (node: XmlNode, name: string): string | undefined => node.getAttribute?.(name) ?? undefined
const int = (value: string | undefined): number | undefined => {
  if (value === undefined) return undefined
  const number = Number(value)
  return Number.isFinite(number) ? Math.round(number) : undefined
}

// --- Raw reading: one pass over each part -----------------------------------------------------

interface RawHead {
  pitch: Pitch
  tieStart: boolean
}

interface SpanMark {
  type: 'start' | 'stop'
  number: number
}

interface RawEvent {
  /** `<voice>` of the file ("1" when absent). */
  voice: string
  /** Position in the measure from the file's durations, in whole notes (before a pickup shift). */
  onset: Fraction
  length: Fraction
  rest: boolean
  /** A rest with print-object="no". */
  hidden: boolean
  /** `<rest measure="yes">`, or a rest without `<type>`. */
  measureRest: boolean
  /** Written value; undefined when `<type>` is missing (derived from the duration later). */
  value?: NoteValue
  /** `<type>` that the model has no value for (breve, 64th…). */
  unsupportedType?: string
  dots: number
  tuplet?: { actual: number; normal: number }
  tupletStart: boolean
  tupletStop: boolean
  heads: RawHead[]
  articulations: Articulation[]
  trill: boolean
  /** Upper note of a trill, when an accidental mark gives it (sounding pitch). */
  auxiliary?: Pitch
  ornament?: 'mordent' | 'inverted-mordent' | 'turn'
  tremolo?: number
  /** Grace notes read before this note in its voice (sounding pitches). */
  graces?: Pitch[]
  slurs: SpanMark[]
  wavyLines: SpanMark[]
}

interface RawDirection {
  onset: Fraction
  /** A chord symbol (`<harmony>`), placed at its exact position rather than on an attack. */
  chord?: ChordData
  dynamic?: DynamicMark
  wedge?: { type: 'crescendo' | 'diminuendo' | 'stop'; number: number }
}

interface RawStaffMeasure {
  /** Events of every voice, in file order. */
  events: RawEvent[]
  directions: RawDirection[]
}

interface RawMeasure {
  staves: RawStaffMeasure[]
  /** Key and time written in this measure (concert key), when they change. */
  key?: KeySignature
  time?: TimeSignature
  implicit: boolean
  /** Its right barline, when double or final. */
  barline?: BarStyle
  /** Its time signature is written with print-object="no" (a cadenza). */
  timeHidden?: true
  /** End of the last note or rest of the measure, from the file's durations. */
  contentEnd: Fraction
}

interface Transposition {
  diatonic: number
  chromatic: number
  octaveChange: number
}

interface RawPart {
  id: string
  name: string
  abbreviation?: string
  nameHidden?: boolean
  instrumentNames: string[]
  sound?: string
  midiProgram?: number
  staffCount: number
  clefs: (Clef | undefined)[]
  measures: RawMeasure[]
  transposing: boolean
  unpitched: boolean
  midiNumbers: number[]
}

const NOTE_TYPES: Record<string, NoteValue> = {
  whole: 'whole',
  half: 'half',
  quarter: 'quarter',
  eighth: 'eighth',
  '16th': '16th',
  '32nd': '32nd',
}

const ARTICULATION_TAGS: Record<string, Articulation> = {
  staccato: 'staccato',
  staccatissimo: 'staccatissimo',
  spiccato: 'staccatissimo',
  accent: 'accent',
  'strong-accent': 'marcato',
  tenuto: 'tenuto',
}

const ACCIDENTAL_ALTERS: Record<string, number> = {
  sharp: 1,
  natural: 0,
  flat: -1,
  'double-sharp': 2,
  'sharp-sharp': 2,
  'flat-flat': -2,
}

const DYNAMICS: Record<string, DynamicMark> = {
  ppp: 'ppp',
  pp: 'pp',
  p: 'p',
  mp: 'mp',
  mf: 'mf',
  f: 'f',
  ff: 'ff',
  fff: 'fff',
  sfz: 'sfz',
  fp: 'fp',
}
const APPROXIMATE_DYNAMICS: Record<string, DynamicMark> = {
  pppp: 'ppp',
  ppppp: 'ppp',
  pppppp: 'ppp',
  ffff: 'fff',
  fffff: 'fff',
  ffffff: 'fff',
  sf: 'sfz',
  sffz: 'sfz',
  fz: 'sfz',
  rf: 'sfz',
  rfz: 'sfz',
  sfzp: 'fp',
  sfp: 'fp',
  sfpp: 'fp',
}

const STEPS: readonly Step[] = ['C', 'D', 'E', 'F', 'G', 'A', 'B']

const TEXT_DIRECTIONS = new Set(['words', 'metronome', 'rehearsal', 'segno', 'coda'])
const UNSUPPORTED_DIRECTIONS: Record<string, string> = {
  dashes: 'Tirets (cresc. écrit en toutes lettres)',
  bracket: 'Crochets',
  'octave-shift': 'Lignes d’octave (8va), hauteurs réelles gardées',
  pedal: 'Pédale',
}

/** Written pitch → sounding pitch, following `<transpose>` (diatonic steps, semitones, octaves). */
function toSounding(written: Pitch, t: Transposition): Pitch {
  if (t.diatonic === 0 && t.chromatic === 0 && t.octaveChange === 0) return written
  const index = STEPS.indexOf(written.step) + t.diatonic
  const octave = written.octave + t.octaveChange + Math.floor(index / 7)
  const step = STEPS[((index % 7) + 7) % 7]
  const target = midiNumber(written) + t.chromatic + 12 * t.octaveChange
  const natural = midiNumber({ step, alter: 0, octave })
  return { step, alter: target - natural, octave }
}

/** Fifths added to a written key signature to get the sounding one. */
function keyShift(t: Transposition): number {
  let shift = (((t.chromatic * 7) % 12) + 12) % 12
  if (shift > 6) shift -= 12
  return shift
}

function clefOf(node: XmlNode): { clef?: Clef; octave: boolean } {
  const sign = text(node, 'sign')
  const line = int(text(node, 'line'))
  const octave = (int(text(node, 'clef-octave-change')) ?? 0) !== 0
  if (sign === 'G' && (line === undefined || line === 2)) return { clef: 'treble', octave }
  if (sign === 'F' && (line === undefined || line === 4)) return { clef: 'bass', octave }
  if (sign === 'C' && line === 3) return { clef: 'alto', octave }
  if (sign === 'C' && line === 4) return { clef: 'tenor', octave }
  return { octave }
}

function readTime(node: XmlNode, warnings: ImportWarnings, measure: number): TimeSignature | undefined {
  if (child(node, 'senza-misura')) {
    warnings.add('senza-misura', W.time('Mesure libre (senza misura) lue en 4/4'), measure)
    return { beats: 4, beatType: 4 }
  }
  const beats = children(node, 'beats').map((b) => b.textContent ?? '')
  const types = children(node, 'beat-type').map((b) => int(b.textContent ?? '') ?? 4)
  if (beats.length === 0) return undefined
  // "3+2" adds up; several signatures (composite) add up when they share the beat type.
  const counts = beats.map((b) =>
    b
      .split('+')
      .map((x) => int(x) ?? 0)
      .reduce((a, c) => a + c, 0),
  )
  if (types.every((type) => type === types[0])) {
    if (beats.length > 1) warnings.add('composite-time', W.time('Chiffrage composé lu comme sa somme'), measure)
    return {
      beats: Math.max(
        1,
        counts.reduce((a, c) => a + c, 0),
      ),
      beatType: types[0],
    }
  }
  warnings.add('composite-time', W.time('Chiffrage composé : seul le premier est gardé'), measure)
  return { beats: Math.max(1, counts[0]), beatType: types[0] }
}

/** Reads one part into raw measures. */
function readPart(
  partNode: XmlNode,
  info: {
    name: string
    abbreviation?: string
    nameHidden?: boolean
    instrumentNames: string[]
    sound?: string
    midiProgram?: number
  },
  warnings: ImportWarnings,
): RawPart {
  const part: RawPart = {
    id: attr(partNode, 'id') ?? '',
    name: info.name,
    abbreviation: info.abbreviation,
    nameHidden: info.nameHidden,
    instrumentNames: info.instrumentNames,
    sound: info.sound,
    midiProgram: info.midiProgram,
    staffCount: 1,
    clefs: [],
    measures: [],
    transposing: false,
    unpitched: false,
    midiNumbers: [],
  }
  const label = info.name
  let divisions = 1
  let transposition: Transposition = { diatonic: 0, chromatic: 0, octaveChange: 0 }
  let writtenFifths = 0
  const toWhole = (duration: number): Fraction => frac(Math.max(0, duration), 4 * divisions)

  children(partNode, 'measure').forEach((measureNode, index) => {
    const measureNumber = index + 1
    const measure: RawMeasure = {
      staves: [],
      implicit: attr(measureNode, 'implicit') === 'yes',
      contentEnd: ZERO,
    }
    const staffMeasure = (staff: number): RawStaffMeasure => {
      while (measure.staves.length < staff) measure.staves.push({ events: [], directions: [] })
      return measure.staves[staff - 1]
    }
    let position = ZERO
    /** Last event per staff and voice, for `<chord/>` notes. */
    const last = new Map<string, RawEvent | null>()
    /** Grace notes waiting for their note, by staff and voice. */
    const graces = new Map<string, Pitch[]>()
    let attributesSeen = false

    for (const node of children(measureNode)) {
      switch (node.nodeName) {
        case 'attributes': {
          const d = int(text(node, 'divisions'))
          if (d && d > 0) divisions = d
          const staves = int(text(node, 'staves'))
          if (staves && staves > part.staffCount) part.staffCount = staves
          const transposeNode = child(node, 'transpose')
          if (transposeNode) {
            transposition = {
              diatonic: int(text(transposeNode, 'diatonic')) ?? 0,
              chromatic: int(text(transposeNode, 'chromatic')) ?? 0,
              octaveChange: int(text(transposeNode, 'octave-change')) ?? 0,
            }
            if (transposition.chromatic % 12 !== 0) part.transposing = true
          }
          const keyNode = child(node, 'key')
          const fifths = keyNode ? int(text(keyNode, 'fifths')) : undefined
          if (keyNode && fifths !== undefined) {
            writtenFifths = fifths
            const modeText = text(keyNode, 'mode') ?? 'major'
            const mode = modeText === 'minor' ? 'minor' : 'major'
            if (modeText !== 'major' && modeText !== 'minor' && modeText !== 'none') {
              warnings.add(`mode-${modeText}`, W.keyMode(modeText), measureNumber)
            }
            let concert = fifths + keyShift(transposition)
            if (concert > 7) concert -= 12
            if (concert < -7) concert += 12
            measure.key = { fifths: concert, mode }
          }
          const timeNode = child(node, 'time')
          if (timeNode) {
            const time = readTime(timeNode, warnings, measureNumber)
            if (time) measure.time = time
            if (time && attr(timeNode, 'print-object') === 'no') measure.timeHidden = true
          }
          for (const clefNode of children(node, 'clef')) {
            const staff = int(attr(clefNode, 'number')) ?? 1
            const { clef, octave } = clefOf(clefNode)
            if (part.clefs[staff - 1] === undefined && index === 0 && !attributesSeen) {
              part.clefs[staff - 1] = clef ?? part.clefs[staff - 1]
              if (!clef) warnings.add(`clef-${part.id}-${staff}`, W.unknownClef(label))
              if (octave) warnings.add(`octave-clef-${part.id}-${staff}`, W.octaveClef(label))
            } else if (attr(clefNode, 'print-object') !== 'no') {
              warnings.add(`clef-change-${part.id}`, W.clefChange(label), measureNumber)
            }
          }
          attributesSeen = true
          break
        }
        case 'backup': {
          position = sub(position, toWhole(int(text(node, 'duration')) ?? 0))
          if (compare(position, ZERO) < 0) position = ZERO
          break
        }
        case 'forward': {
          position = add(position, toWhole(int(text(node, 'duration')) ?? 0))
          if (compare(position, measure.contentEnd) > 0) measure.contentEnd = position
          break
        }
        case 'note': {
          const staff = int(text(node, 'staff')) ?? 1
          if (staff > part.staffCount) part.staffCount = staff
          const voice = text(node, 'voice') ?? '1'
          const isChord = !!child(node, 'chord')
          const key = `${staff}/${voice}`
          if (child(node, 'grace')) {
            // The lowest note of a grace chord is kept; a grace rest or cue is left out.
            const pitch = child(node, 'rest')
              ? undefined
              : readPitch(node, transposition, part, warnings, measureNumber)
            if (pitch && !isChord) graces.set(key, [...(graces.get(key) ?? []), pitch])
            else if (!pitch) warnings.add(`grace-${part.id}`, W.grace(label), measureNumber)
            break
          }
          const duration = toWhole(int(text(node, 'duration')) ?? 0)
          const onset = isChord ? (last.get(key)?.onset ?? position) : position
          if (!isChord) {
            position = add(position, duration)
            if (compare(position, measure.contentEnd) > 0) measure.contentEnd = position
          }
          if (child(node, 'cue')) {
            warnings.add(`cue-${part.id}`, W.cue(label), measureNumber)
            break
          }
          const restNode = child(node, 'rest')
          const pitch = readPitch(node, transposition, part, warnings, measureNumber)
          const ties = [...children(node, 'tie'), ...children(node, 'notations').flatMap((n) => children(n, 'tied'))]
          const tieStart = ties.some((tie) => attr(tie, 'type') === 'start')
          if (isChord) {
            const previous = last.get(key)
            if (!previous || previous.rest || !pitch) break
            if (!previous.heads.some((head) => midiNumber(head.pitch) === midiNumber(pitch))) {
              previous.heads.push({ pitch, tieStart })
              part.midiNumbers.push(midiNumber(pitch))
            }
            break
          }
          const event = readEvent(
            node,
            voice,
            onset,
            duration,
            pitch,
            tieStart,
            !!restNode,
            transposition,
            writtenFifths,
          )
          if (event.heads.length === 0 && !event.rest) break
          const pending = graces.get(key)
          if (pending) {
            graces.delete(key)
            if (event.rest) warnings.add(`grace-${part.id}`, W.grace(label), measureNumber, pending.length)
            else event.graces = pending
          }
          for (const head of event.heads) part.midiNumbers.push(midiNumber(head.pitch))
          readNotations(node, event, part, warnings, measureNumber)
          const target = staffMeasure(staff)
          // Two notes at the same time in one voice (some exporters): only the first is kept.
          const previous = target.events.findLast((other) => other.voice === voice)
          if (previous && compare(onset, add(previous.onset, previous.length)) < 0) {
            warnings.add(`overlap-${part.id}`, W.chordedVoices(label), measureNumber)
            break
          }
          target.events.push(event)
          last.set(key, event)
          if (child(node, 'lyric')) warnings.add('lyrics', W.lyrics(), undefined, children(node, 'lyric').length)
          break
        }
        case 'direction': {
          const staff = int(text(node, 'staff')) ?? 1
          const offset = int(text(node, 'offset'))
          const onset = offset ? add(position, frac(offset, 4 * divisions)) : position
          const clamped = compare(onset, ZERO) < 0 ? ZERO : onset
          for (const type of children(node, 'direction-type')) {
            for (const item of children(type)) {
              if (item.nodeName === 'dynamics') {
                for (const markNode of children(item)) {
                  const name = markNode.nodeName === 'other-dynamics' ? (text(markNode) ?? '?') : markNode.nodeName
                  const exact = DYNAMICS[name]
                  const approximate = APPROXIMATE_DYNAMICS[name]
                  if (approximate) {
                    warnings.add(`dynamic-${name}`, W.approximatedDynamic(name, approximate), measureNumber)
                  } else if (!exact) {
                    warnings.add(`dynamic-${name}`, W.unknownDynamic(name), measureNumber)
                  }
                  const mark = exact ?? approximate
                  if (mark) staffMeasure(staff).directions.push({ onset: clamped, dynamic: mark })
                }
              } else if (item.nodeName === 'wedge') {
                const type = attr(item, 'type')
                if (type === 'crescendo' || type === 'diminuendo' || type === 'stop') {
                  const number = int(attr(item, 'number')) ?? 1
                  staffMeasure(staff).directions.push({ onset: clamped, wedge: { type, number } })
                }
              } else if (TEXT_DIRECTIONS.has(item.nodeName)) {
                warnings.add('text', W.ignoredText())
              } else if (UNSUPPORTED_DIRECTIONS[item.nodeName]) {
                const label = UNSUPPORTED_DIRECTIONS[item.nodeName]
                warnings.add(`direction-${item.nodeName}`, W.unsupportedNotation(label), measureNumber)
              }
            }
          }
          break
        }
        case 'harmony': {
          const offset = int(text(node, 'offset'))
          const onset = offset ? add(position, frac(offset, 4 * divisions)) : position
          const chord = readHarmony(node)
          // Chord symbols sit above the top staff of a part.
          if (chord) staffMeasure(1).directions.push({ onset: compare(onset, ZERO) < 0 ? ZERO : onset, chord })
          else
            warnings.add(
              'harmony',
              W.unsupportedNotation('Accord en chiffres romains ou de type inconnu'),
              measureNumber,
            )
          break
        }
        case 'barline': {
          if (child(node, 'repeat') || child(node, 'ending')) warnings.add('repeats', W.repeats(), measureNumber)
          const style = text(node, 'bar-style')
          if ((attr(node, 'location') ?? 'right') === 'right') {
            if (style === 'light-light') measure.barline = 'double'
            else if (style === 'light-heavy') measure.barline = 'final'
          }
          break
        }
        default:
          break
      }
    }
    // Grace notes after the last note of their voice (before the barline) have no note to lean on.
    for (const pending of graces.values())
      warnings.add(`grace-${part.id}`, W.grace(label), measureNumber, pending.length)
    part.measures.push(measure)
  })
  part.clefs.length = Math.max(part.clefs.length, part.staffCount)
  return part
}

/** A chord symbol of the file; undefined for what the model has no place for (Roman numerals, unknown kinds). */
function readHarmony(node: XmlNode): ChordData | undefined {
  const root = child(node, 'root')
  const kindNode = child(node, 'kind')
  const step = text(root, 'root-step')
  const kind = text(kindNode) as ChordKind | undefined
  if (!root || !kindNode || !step || !/^[A-G]$/.test(step) || !kind || !CHORD_KINDS.includes(kind)) return undefined
  const degrees: ChordDegree[] = children(node, 'degree').flatMap((degree) => {
    const value = int(text(degree, 'degree-value'))
    const type = text(degree, 'degree-type')
    if (value === undefined || (type !== 'add' && type !== 'alter' && type !== 'subtract')) return []
    return [{ value, alter: int(text(degree, 'degree-alter')) ?? 0, type }]
  })
  // Without a text of its own, the kind is written as usual, the degrees after it: "7(♭9)".
  const written = kindNode.getAttribute?.('text')
  const degreeText = degrees
    .map(
      (d) =>
        `${d.type === 'subtract' ? 'no' : d.type === 'add' ? 'add' : ''}${d.alter < 0 ? '♭' : d.alter > 0 ? '♯' : ''}${d.value}`,
    )
    .join(',')
  const chord: ChordData = {
    root: { step: step as Step, alter: int(text(root, 'root-alter')) ?? 0 },
    kind,
    text: written ?? kindText(kind) + (degreeText ? `(${degreeText})` : ''),
  }
  if (degrees.length > 0) chord.degrees = degrees
  const bass = child(node, 'bass')
  const bassStep = text(bass, 'bass-step')
  if (bassStep && /^[A-G]$/.test(bassStep)) {
    chord.bass = { step: bassStep as Step, alter: int(text(bass, 'bass-alter')) ?? 0 }
  }
  return chord
}

function readPitch(
  node: XmlNode,
  transposition: Transposition,
  part: RawPart,
  warnings: ImportWarnings,
  measure: number,
): Pitch | undefined {
  const pitchNode = child(node, 'pitch')
  const unpitched = child(node, 'unpitched')
  if (!pitchNode && !unpitched) return undefined
  const source = pitchNode ?? unpitched!
  const step = text(source, pitchNode ? 'step' : 'display-step') as Step | undefined
  const octave = int(text(source, pitchNode ? 'octave' : 'display-octave'))
  if (!step || !STEPS.includes(step) || octave === undefined) return undefined
  const rawAlter = pitchNode ? Number(text(pitchNode, 'alter') ?? '0') : 0
  let alter = Math.round(Number.isFinite(rawAlter) ? rawAlter : 0)
  if (alter !== rawAlter) warnings.add('microtone', W.microtone(), measure)
  alter = Math.max(-2, Math.min(2, alter))
  if (unpitched && !part.unpitched) {
    part.unpitched = true
    warnings.add(`percussion-${part.id}`, W.percussion(part.name))
  }
  return toSounding({ step, alter, octave }, transposition)
}

function readEvent(
  node: XmlNode,
  voice: string,
  onset: Fraction,
  length: Fraction,
  pitch: Pitch | undefined,
  tieStart: boolean,
  rest: boolean,
  transposition: Transposition,
  writtenFifths: number,
): RawEvent {
  const restNode = child(node, 'rest')
  const typeText = text(node, 'type')
  const modification = child(node, 'time-modification')
  const actual = modification ? int(text(modification, 'actual-notes')) : undefined
  const normal = modification ? int(text(modification, 'normal-notes')) : undefined
  const event: RawEvent = {
    voice,
    onset,
    length,
    rest,
    hidden: rest && attr(node, 'print-object') === 'no',
    measureRest: !!restNode && (attr(restNode, 'measure') === 'yes' || !typeText),
    value: typeText ? NOTE_TYPES[typeText] : undefined,
    unsupportedType: typeText && !NOTE_TYPES[typeText] ? typeText : undefined,
    dots: children(node, 'dot').length,
    tuplet: actual && normal && actual > 0 && normal > 0 && actual !== normal ? { actual, normal } : undefined,
    tupletStart: false,
    tupletStop: false,
    heads: !rest && pitch ? [{ pitch, tieStart }] : [],
    articulations: [],
    trill: false,
    slurs: [],
    wavyLines: [],
  }
  // The trill's upper note: one diatonic step above the written note, altered by the accidental mark.
  const ornaments = children(node, 'notations').flatMap((n) => children(n, 'ornaments'))
  const mark = ornaments.flatMap((o) => children(o, 'accidental-mark'))[0]
  const pitchNode = child(node, 'pitch')
  if (mark && pitchNode && ornaments.some((o) => child(o, 'trill-mark'))) {
    const alter = ACCIDENTAL_ALTERS[text(mark) ?? '']
    const written: Pitch = {
      step: text(pitchNode, 'step') as Step,
      alter: int(text(pitchNode, 'alter')) ?? 0,
      octave: int(text(pitchNode, 'octave')) ?? 4,
    }
    if (alter !== undefined) {
      const above = diatonicStepAbove(written, writtenFifths)
      event.auxiliary = toSounding({ ...above, alter }, transposition)
    }
  }
  return event
}

function readNotations(node: XmlNode, event: RawEvent, part: RawPart, warnings: ImportWarnings, measure: number): void {
  const unsupported = (name: string, label: string) =>
    warnings.add(`notation-${name}`, W.unsupportedNotation(label), measure)
  for (const notations of children(node, 'notations')) {
    for (const item of children(notations)) {
      switch (item.nodeName) {
        case 'tuplet': {
          if ((int(attr(item, 'number')) ?? 1) > 1) break
          if (attr(item, 'type') === 'start') event.tupletStart = true
          if (attr(item, 'type') === 'stop') event.tupletStop = true
          break
        }
        case 'slur': {
          const type = attr(item, 'type')
          if (type === 'start' || type === 'stop') event.slurs.push({ type, number: int(attr(item, 'number')) ?? 1 })
          break
        }
        case 'articulations': {
          for (const a of children(item)) {
            const articulation = ARTICULATION_TAGS[a.nodeName]
            if (articulation && !event.articulations.includes(articulation)) event.articulations.push(articulation)
            else if (a.nodeName === 'detached-legato') {
              for (const value of ['tenuto', 'staccato'] as const)
                if (!event.articulations.includes(value)) event.articulations.push(value)
            } else if (!articulation) unsupported(a.nodeName, `Articulation « ${a.nodeName} »`)
          }
          break
        }
        case 'ornaments': {
          for (const o of children(item)) {
            switch (o.nodeName) {
              case 'trill-mark':
                event.trill = true
                break
              case 'mordent':
              case 'inverted-mordent':
              case 'turn':
                event.ornament = o.nodeName
                break
              case 'wavy-line': {
                const type = attr(o, 'type')
                if (type === 'start' || type === 'stop')
                  event.wavyLines.push({ type, number: int(attr(o, 'number')) ?? 1 })
                break
              }
              case 'tremolo': {
                const type = attr(o, 'type') ?? 'single'
                const strokes = int(text(o)) ?? 3
                if (type === 'single') event.tremolo = Math.max(1, Math.min(3, strokes))
                else unsupported('tremolo-double', 'Trémolo entre deux notes')
                break
              }
              case 'accidental-mark':
                break
              default:
                unsupported(o.nodeName, `Ornement « ${o.nodeName} »`)
            }
          }
          break
        }
        case 'fermata':
          unsupported('fermata', 'Point d’orgue')
          break
        case 'arpeggiate':
          unsupported('arpeggiate', 'Arpège')
          break
        case 'glissando':
        case 'slide':
          unsupported('glissando', 'Glissando')
          break
        case 'technical':
          unsupported('technical', 'Indication technique (doigté, coup d’archet…)')
          break
        default:
          break
      }
    }
  }
  if (event.trill && event.ornament) event.ornament = undefined
  if (part.unpitched) event.auxiliary = undefined
}

// --- Building the model -----------------------------------------------------------------------

class LayoutError extends Error {}

interface Laid {
  events: Event[]
  /** Raw event → model event, for slurs and trill lines. */
  byRaw: Map<RawEvent, Event>
  /** (file position, model position) of every event start, for directions. */
  points: { d: Fraction; t: Fraction }[]
}

const minFraction = (a: Fraction, b: Fraction) => (compare(a, b) <= 0 ? a : b)

/** Value and dots whose length (with the tuplet) is `length`, for notes without `<type>`. */
function deriveValue(
  length: Fraction,
  tuplet?: { actual: number; normal: number },
): { value: NoteValue; dots: number } {
  for (const value of NOTE_VALUES) {
    for (let dots = 0; dots <= 2; dots++) {
      const ref = tuplet ? { id: '', ...tuplet } : undefined
      if (equals(eventLength({ value, dots, tuplet: ref }), length)) return { value, dots }
    }
  }
  throw new LayoutError('durée non prise en charge')
}

function restsBetween(score: Score, start: Fraction, end: Fraction, hidden: boolean): RestEvent[] {
  if (compare(start, end) >= 0) return []
  const mark = hidden ? { hidden: true } : {}
  try {
    return restValuesToFill(start, end).map((value) => ({
      kind: 'rest',
      id: newId(score, 'e'),
      value,
      dots: 0,
      ...mark,
    }))
  } catch {
    throw new LayoutError('silences impossibles à placer')
  }
}

/**
 * Lays one voice of one staff in one measure out on the model's grid. With hideGaps (voices 2 to 4), the
 * rests that fill the gaps of the file are hidden: MuseScore leaves out the rests deleted from a voice.
 */
function layOut(
  score: Score,
  raw: RawEvent[],
  capacity: Fraction,
  shift: Fraction,
  onOverfull: (count: number) => void,
  hideGaps = false,
): Laid {
  const gapMark = hideGaps ? { hidden: true } : {}
  const events: Event[] = []
  const byRaw = new Map<RawEvent, Event>()
  const points: Laid['points'] = []
  let cursorD = ZERO
  let cursorT = ZERO
  let tuplet: { ref: TupletRef; written: Fraction; unit: Fraction } | undefined
  const tupletComplete = () => !tuplet || equals(tuplet.written, mul(tuplet.unit, frac(tuplet.ref.actual)))

  // A whole-measure rest.
  if (raw.length === 1 && raw[0].rest) {
    const only = raw[0]
    const full =
      only.measureRest ||
      (equals(only.length, capacity) && (!only.value || !equals(dottedLength(only.value, only.dots), capacity)))
    if (full && equals(shift, ZERO)) {
      const mark = only.hidden ? { hidden: true } : {}
      const rest: RestEvent = {
        kind: 'rest',
        id: newId(score, 'e'),
        value: 'whole',
        dots: 0,
        fullMeasure: true,
        ...mark,
      }
      return { events: [rest], byRaw: new Map([[only, rest]]), points: [{ d: ZERO, t: ZERO }] }
    }
  }

  for (let i = 0; i < raw.length; i++) {
    const r = raw[i]
    if (r.unsupportedType) throw new LayoutError(`valeur « ${r.unsupportedType} » non prise en charge`)
    const onsetD = add(r.onset, shift)
    if (compare(onsetD, cursorD) < 0) continue // overlap inside the voice: already reported or harmless
    if (compare(onsetD, cursorD) > 0) {
      if (!tupletComplete()) throw new LayoutError('n-olet incomplet')
      tuplet = undefined
      const gap = sub(onsetD, cursorD)
      const end = minFraction(add(cursorT, gap), capacity)
      let t = cursorT
      for (const rest of restsBetween(score, cursorT, end, hideGaps)) {
        points.push({ d: add(cursorD, sub(t, cursorT)), t })
        events.push(rest)
        t = add(t, eventLength(rest))
      }
      cursorT = end
    }
    const ratio = r.tuplet
    const { value, dots } = r.value ? { value: r.value, dots: r.dots } : deriveValue(r.length, ratio)
    // Tuplet groups: from a start mark, or a change of ratio, until the group is complete.
    let ref: TupletRef | undefined
    if (ratio) {
      const sameRatio = tuplet && tuplet.ref.actual === ratio.actual && tuplet.ref.normal === ratio.normal
      if (!tuplet || !sameRatio || tupletComplete()) {
        if (!tupletComplete()) throw new LayoutError('n-olet incomplet')
        tuplet = { ref: { id: newId(score, 't'), ...ratio }, written: ZERO, unit: dottedLength(value, dots) }
      }
      const written = dottedLength(value, dots)
      tuplet.written = add(tuplet.written, written)
      tuplet.unit = minFraction(tuplet.unit, written)
      ref = tuplet.ref
    } else {
      if (!tupletComplete()) throw new LayoutError('n-olet incomplet')
      tuplet = undefined
    }
    const length = eventLength({ value, dots, tuplet: ref })
    if (compare(add(cursorT, length), capacity) > 0) {
      if (ref && events.some((e) => e.tuplet?.id === ref.id))
        throw new LayoutError('n-olet coupé par la barre de mesure')
      onOverfull(raw.length - i)
      tuplet = undefined
      break
    }
    const base = { id: newId(score, 'e'), value, dots, ...(ref ? { tuplet: { ...ref } } : {}) }
    const event: Event = r.rest
      ? { ...base, kind: 'rest', ...(r.hidden ? { hidden: true } : {}) }
      : {
          ...base,
          kind: 'note',
          heads: r.heads.map((head) => ({ id: newId(score, 'n'), pitch: head.pitch, tieToNext: head.tieStart })),
          articulations: [...r.articulations],
          ...(r.trill
            ? { ornament: { type: 'trill' as const, ...(r.auxiliary ? { auxiliary: r.auxiliary } : {}) } }
            : r.ornament
              ? { ornament: { type: r.ornament } }
              : {}),
          ...(r.tremolo ? { tremolo: r.tremolo } : {}),
          ...(r.graces ? { graces: r.graces.map((pitch) => ({ pitch })) } : {}),
        }
    points.push({ d: onsetD, t: cursorT })
    events.push(event)
    byRaw.set(r, event)
    cursorT = add(cursorT, length)
    cursorD = add(onsetD, r.length)
  }
  if (!tupletComplete()) throw new LayoutError('n-olet incomplet')
  if (events.length === 0) {
    const rest: RestEvent = {
      kind: 'rest',
      id: newId(score, 'e'),
      value: 'whole',
      dots: 0,
      fullMeasure: true,
      ...gapMark,
    }
    return { events: [rest], byRaw, points: [{ d: ZERO, t: ZERO }] }
  }
  let t = cursorT
  for (const rest of restsBetween(score, cursorT, capacity, hideGaps)) {
    points.push({ d: add(cursorD, sub(t, cursorT)), t })
    events.push(rest)
    t = add(t, eventLength(rest))
  }
  return { events, byRaw, points }
}

/** Model position for a direction at file position `d`: the start of an event, or the measure end. */
function snap(points: Laid['points'], d: Fraction, capacity: Fraction): { offset: Fraction; exact: boolean } {
  if (compare(d, capacity) >= 0) return { offset: capacity, exact: equals(d, capacity) }
  let best = points[0] ?? { d: ZERO, t: ZERO }
  for (const point of points) if (compare(point.d, d) <= 0) best = point
  return { offset: best.t, exact: equals(best.d, d) }
}

const DEFAULT_KEY: KeySignature = { fifths: 0, mode: 'major' }
const DEFAULT_TIME: TimeSignature = { beats: 4, beatType: 4 }

/** Keys and times of the score: those of the first part, carried forward. */
function measureInfos(parts: RawPart[], count: number, warnings: ImportWarnings): MeasureInfo[] {
  const infos: MeasureInfo[] = []
  let key = DEFAULT_KEY
  let time = DEFAULT_TIME
  const others = parts.slice(1).map(() => ({ key: DEFAULT_KEY, time: DEFAULT_TIME }))
  for (let i = 0; i < count; i++) {
    const first = parts[0].measures[i]
    key = first?.key ?? key
    time = first?.time ?? time
    // A final barline on the last measure is the default one.
    const barline = first?.barline === 'final' && i === count - 1 ? undefined : first?.barline
    infos.push({
      key: { ...key },
      time: { ...time },
      ...(barline ? { barline } : {}),
      ...(first?.timeHidden ? { timeHidden: true as const } : {}),
    })
    parts.slice(1).forEach((part, p) => {
      const m = part.measures[i]
      others[p] = { key: m?.key ?? others[p].key, time: m?.time ?? others[p].time }
      const o = others[p]
      if (
        (m?.key && (o.key.fifths !== key.fifths || o.key.mode !== key.mode) && !part.unpitched) ||
        o.time.beats !== time.beats ||
        o.time.beatType !== time.beatType
      ) {
        warnings.add('key-mismatch', W.keyMismatch(), i + 1)
      }
    })
  }
  return infos
}

function median(values: number[]): number | undefined {
  if (values.length === 0) return undefined
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)]
}

/** Unique printed names: a repeated name gets a number, as addStaff does. */
function uniqueName(taken: Set<string>, base: string): string {
  let name = base
  for (let n = 2; taken.has(name); n++) name = `${base} ${n}`
  taken.add(name)
  return name
}

export function fromMusicXml(doc: XmlDocument, options: { fileName?: string } = {}): ImportResult {
  const root = doc.documentElement
  if (!root || root.nodeName === 'parsererror' || children(root, 'parsererror').length > 0) {
    throw new MusicXmlImportError('Fichier XML illisible.')
  }
  if (root.nodeName === 'score-timewise') {
    throw new MusicXmlImportError(
      'Ce fichier MusicXML est au format « timewise », pas encore pris en charge : réexportez-le depuis MuseScore.',
    )
  }
  if (root.nodeName !== 'score-partwise') {
    throw new MusicXmlImportError('Ce fichier XML n’est pas une partition MusicXML.')
  }
  const warnings = new ImportWarnings()

  const partList = child(root, 'part-list')
  const scoreParts = new Map<string, XmlNode>()
  for (const node of partList ? children(partList, 'score-part') : []) scoreParts.set(attr(node, 'id') ?? '', node)

  const parts = children(root, 'part').map((partNode, index) => {
    const info = scoreParts.get(attr(partNode, 'id') ?? '')
    const instrument = info ? child(info, 'score-instrument') : undefined
    const midi = info ? child(info, 'midi-instrument') : undefined
    const partName = (info && text(info, 'part-name')) || (instrument && text(instrument, 'instrument-name'))
    return readPart(
      partNode,
      {
        name: partName && partName.toLowerCase() !== 'mvtpart' ? partName : `Partie ${index + 1}`,
        abbreviation: info ? text(info, 'part-abbreviation') : undefined,
        nameHidden: (() => {
          const nameNode = info && child(info, 'part-name')
          return nameNode ? attr(nameNode, 'print-object') === 'no' : false
        })(),
        instrumentNames: [partName, instrument && text(instrument, 'instrument-name')].filter((n): n is string => !!n),
        sound: instrument ? text(instrument, 'instrument-sound') : undefined,
        midiProgram: midi ? int(text(midi, 'midi-program')) : undefined,
      },
      warnings,
    )
  })
  if (parts.length === 0) throw new MusicXmlImportError('Ce fichier MusicXML ne contient aucune partie.')

  const measureCount = Math.max(1, ...parts.map((part) => part.measures.length))
  const work = child(root, 'work')
  const title =
    (work && text(work, 'work-title')) ||
    text(root, 'movement-title') ||
    options.fileName?.replace(/\.(musicxml|xml|mxl)$/i, '').trim() ||
    'Sans titre'
  const score: Score = {
    title,
    nextId: 1,
    measures: measureInfos(parts, measureCount, warnings),
    staves: [],
    spanners: [],
  }

  // A pickup: the first measure is shorter than its time signature; its notes end at the barline.
  const firstContent = parts.reduce<Fraction>((max, part) => {
    const end = part.measures[0]?.contentEnd ?? ZERO
    return compare(end, max) > 0 ? end : max
  }, ZERO)
  const firstCapacity = measureLength(score.measures[0].time)
  const pickupShift =
    compare(firstContent, ZERO) > 0 && compare(firstContent, firstCapacity) < 0 && measureCount > 1
      ? sub(firstCapacity, firstContent)
      : ZERO
  if (compare(pickupShift, ZERO) > 0) warnings.add('pickup', W.pickup())

  const takenNames = new Set<string>()
  for (const part of parts) {
    const match = matchInstrument({
      names: part.instrumentNames.length > 0 ? part.instrumentNames : [part.name],
      sound: part.sound,
      midiProgram: part.midiProgram,
      staves: part.staffCount,
      clef: part.clefs[0] ?? 'treble',
      medianMidi: median(part.midiNumbers),
    })
    let key: InstrumentKey = match.key
    if (part.staffCount > 1 && key !== 'piano') {
      warnings.add(`as-piano-${part.id}`, W.asPiano(part.name))
      key = 'piano'
    } else if (part.staffCount > 1 && !match.known) {
      warnings.add(`as-piano-${part.id}`, W.asPiano(part.name))
    } else if (!match.known) {
      warnings.add(`unknown-${part.id}`, W.unknownInstrument(part.name, getInstrument(key).name))
    }
    if (part.staffCount > 2) warnings.add(`extra-staves-${part.id}`, W.extraStaves(part.name, part.staffCount))
    if (part.transposing) warnings.add(`transposing-${part.id}`, W.transposing(part.name))
    const instrument = getInstrument(key)
    // A piano written on one staff stays on one staff, with the clef of the file.
    const layouts: readonly { clef: Clef; hand?: string }[] =
      instrument.staves && part.staffCount > 1 ? instrument.staves : [{ clef: instrument.clef }]

    const name = uniqueName(takenNames, part.name)
    const staves: Staff[] = layouts.map((layout, index) => ({
      id: newId(score, 'p'),
      instrument: key,
      name: layout.hand ? `${name} ${layout.hand}` : name,
      abbreviation: part.abbreviation ?? instrument.abbreviation,
      // The only instrument of a score has no printed name by default: nothing to keep.
      ...(part.nameHidden && parts.length > 1 ? { nameHidden: true as const } : {}),
      clef: part.clefs[index] ?? layout.clef,
      measures: [],
    }))
    if (staves.length > 1) staves.forEach((staff, index) => (staff.part = { id: staves[0].id, index, name }))
    staves.forEach((staff, index) => buildStaff(score, staff, part, index, pickupShift, warnings))
    score.staves.push(...staves)
  }

  const problems = validateScore(score)
  if (problems.length > 0) {
    throw new Error(`MusicXML import produced an invalid score (importer bug): ${problems.slice(0, 5).join('; ')}`)
  }
  return { score, warnings: warnings.list(), parts: parts.length }
}

/** Builds the measures, dynamics, slurs, hairpins and trill lines of one staff of a part. */
function buildStaff(
  score: Score,
  staff: Staff,
  part: RawPart,
  staffIndex: number,
  pickupShift: Fraction,
  warnings: ImportWarnings,
): void {
  const label = staff.name
  const laidMeasures: Laid[] = []
  const rawMeasures: RawStaffMeasure[] = []

  // Voices of the file on this staff, by number: the first four become voices 1 to 4 of the model.
  // A voice with rests only (some exporters fill every voice) takes no place.
  const fileVoices = new Map<string, boolean>()
  for (const rawMeasure of part.measures) {
    for (const r of rawMeasure?.staves[staffIndex]?.events ?? []) {
      fileVoices.set(r.voice, (fileVoices.get(r.voice) ?? false) || !r.rest)
    }
  }
  const voiceNumber = (voice: string) => int(voice) ?? Number.MAX_SAFE_INTEGER
  const ranked = [...fileVoices.keys()]
    .filter((voice) => fileVoices.get(voice))
    .sort((a, b) => voiceNumber(a) - voiceNumber(b) || a.localeCompare(b))
  if (ranked.length === 0) ranked.push(...fileVoices.keys())
  const modelVoice = new Map(ranked.slice(0, MAX_VOICES).map((voice, index) => [voice, index]))

  score.measures.forEach((info, index) => {
    const capacity = measureLength(info.time)
    const rawMeasure = part.measures[index]
    const raw = rawMeasure?.staves[staffIndex] ?? { events: [], directions: [] }
    const shift = index === 0 ? pickupShift : ZERO
    if (
      rawMeasure &&
      staffIndex === 0 &&
      index > 0 &&
      compare(rawMeasure.contentEnd, ZERO) > 0 &&
      compare(rawMeasure.contentEnd, capacity) < 0
    ) {
      warnings.add('incomplete', W.incomplete(), index + 1)
    }
    const byVoice: RawEvent[][] = []
    for (const r of raw.events) {
      const voice = modelVoice.get(r.voice)
      if (voice === undefined) {
        if (!r.rest) warnings.add(`voice-${staff.id}`, W.otherVoices(label, MAX_VOICES), index + 1)
        continue
      }
      while (byVoice.length <= voice) byVoice.push([])
      byVoice[voice].push(r)
    }
    if (byVoice.length === 0) byVoice.push([])
    const laid: Laid = { events: [], byRaw: new Map(), points: [] }
    const voices = byVoice.map((events, voice) => {
      let voiceLaid: Laid
      try {
        voiceLaid = layOut(
          score,
          events,
          capacity,
          shift,
          (count) => warnings.add(`overfull-${staff.id}`, W.overfull(label), index + 1, count),
          voice > 0,
        )
      } catch (error) {
        if (!(error instanceof LayoutError)) throw error
        const where = byVoice.length > 1 ? ` (voix ${voice + 1})` : ''
        warnings.add(`unreadable-${staff.id}-${error.message}`, W.unreadable(label + where, error.message), index + 1)
        const rest: RestEvent = { kind: 'rest', id: newId(score, 'e'), value: 'whole', dots: 0, fullMeasure: true }
        voiceLaid = { events: [rest], byRaw: new Map(), points: [{ d: ZERO, t: ZERO }] }
      }
      for (const [r, event] of voiceLaid.byRaw) laid.byRaw.set(r, event)
      laid.points.push(...voiceLaid.points)
      return voiceLaid.events
    })
    laid.points.sort((a, b) => compare(a.d, b.d))
    laid.events = voices[0]
    const measure: StaffMeasure = { id: newId(score, 'm'), events: voices[0], dynamics: [] }
    if (voices.length > 1) measure.extraVoices = voices.slice(1)
    trimVoices(measure)
    staff.measures.push(measure)
    laidMeasures.push(laid)
    rawMeasures.push({
      events: raw.events,
      directions: raw.directions.map((d) => ({ ...d, onset: add(d.onset, shift) })),
    })
  })

  // Directions: dynamics on the measure, hairpins as spanners.
  const openWedges = new Map<number, { type: 'crescendo' | 'diminuendo'; start: Anchor; measure: number }>()
  const spanners: Spanner[] = []
  rawMeasures.forEach((raw, index) => {
    const capacity = measureLength(score.measures[index].time)
    for (const direction of raw.directions) {
      if (direction.chord) {
        // Anywhere in the measure: the place in the file, carried along with the attack before it.
        const points = laidMeasures[index].points
        let point = points[0] ?? { d: ZERO, t: ZERO }
        for (const candidate of points) if (compare(candidate.d, direction.onset) <= 0) point = candidate
        const offset = add(point.t, sub(direction.onset, point.d))
        if (compare(offset, capacity) >= 0 || compare(offset, ZERO) < 0) continue
        const measure = staff.measures[index]
        const chord = { id: newId(score, 'h'), offset, ...direction.chord }
        measure.chords = [...(measure.chords ?? []).filter((other) => !equals(other.offset, offset)), chord].sort(
          (a, b) => compare(a.offset, b.offset),
        )
        continue
      }
      const { offset, exact } = snap(laidMeasures[index].points, direction.onset, capacity)
      if (!exact) warnings.add(`snapped-${staff.id}`, W.dynamicSnapped(label), index + 1)
      if (direction.dynamic) {
        staff.measures[index].dynamics.push({ id: newId(score, 'd'), mark: direction.dynamic, offset })
      } else if (direction.wedge) {
        const { type, number } = direction.wedge
        const anchor: Anchor = { measure: index, offset }
        if (type !== 'stop') {
          openWedges.set(number, { type, start: anchor, measure: index })
          continue
        }
        const open = openWedges.get(number)
        openWedges.delete(number)
        if (!open || (open.start.measure === anchor.measure && equals(open.start.offset, anchor.offset))) continue
        spanners.push({
          kind: 'hairpin',
          id: newId(score, 's'),
          staffId: staff.id,
          type: open.type,
          start: open.start,
          end: anchor,
        })
      }
    }
  })
  for (const open of openWedges.values()) warnings.add(`open-wedge-${staff.id}`, W.openWedge(label), open.measure + 1)

  // Slurs and trill lines, in the order of the staff.
  const openSlurs = new Map<number, Event | null>()
  const openTrills = new Map<number, NoteEvent | null>()
  let droppedSlurs = 0
  let droppedAt: number | undefined
  rawMeasures.forEach((raw, index) => {
    for (const r of raw.events) {
      const event = laidMeasures[index].byRaw.get(r) ?? null
      for (const mark of [...r.slurs].sort((a, b) => Number(a.type === 'start') - Number(b.type === 'start'))) {
        if (mark.type === 'start') {
          if (openSlurs.get(mark.number)) {
            droppedSlurs++
            droppedAt = index + 1
          }
          openSlurs.set(mark.number, event)
          continue
        }
        const start = openSlurs.get(mark.number)
        openSlurs.delete(mark.number)
        if (start && event && start !== event) {
          spanners.push({ kind: 'slur', id: newId(score, 's'), staffId: staff.id, start: start.id, end: event.id })
        } else if (start !== event) {
          droppedSlurs++
          droppedAt = index + 1
        }
      }
      for (const mark of r.wavyLines) {
        if (mark.type === 'start') {
          openTrills.set(mark.number, event?.kind === 'note' && event.ornament?.type === 'trill' ? event : null)
        }
      }
      for (const mark of r.wavyLines) {
        if (mark.type !== 'stop') continue
        const trill = openTrills.get(mark.number)
        openTrills.delete(mark.number)
        if (trill && event && trill.ornament?.type === 'trill') trill.ornament.lineEnd = event.id
      }
    }
  })
  if (droppedSlurs > 0) warnings.add(`slurs-${staff.id}`, W.slurDropped(label), droppedAt, droppedSlurs)
  // Keep the spanners of the staff in score order (by start), as the engine writes them.
  score.spanners.push(...spanners)
}
