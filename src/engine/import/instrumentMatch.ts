/**
 * Finds the instrument of the table for a part of an imported score: by MusicXML sound id, then by
 * General MIDI program, then by words of its name (French, English, Italian, German), and otherwise
 * by clef and register.
 */
import { type Instrument, INSTRUMENTS, type InstrumentKey } from '../model/instruments'
import type { Clef } from '../model/types'

export interface PartDescription {
  /** `<part-name>` and `<instrument-name>`. */
  names: string[]
  /** `<instrument-sound>`, e.g. "strings.cello". */
  sound?: string
  /** `<midi-program>`, 1-based. */
  midiProgram?: number
  /** Number of staves of the part. */
  staves: number
  /** Clef of the top staff. */
  clef: Clef
  /** Median MIDI number of the part's notes, when it has notes. */
  medianMidi?: number
}

export interface InstrumentMatch {
  key: InstrumentKey
  /** False when guessed from clef and register: the user is told. */
  known: boolean
}

const KEYS = Object.keys(INSTRUMENTS) as InstrumentKey[]
const table = INSTRUMENTS as Record<InstrumentKey, Instrument>

/** Words that name an instrument, checked in this order (violoncelle before violon, plucked double bass before bowed). */
const NAME_WORDS: [InstrumentKey, RegExp][] = [
  ['cello', /\b(violoncell[eoi]s?|cell[oi]s?|vc|vcl|vlc)\b/],
  [
    'jazz_bass',
    /\b((contrebasses?|contrabass|kontrabass|double ?bass) (jazz|pizz|pizzicato)|(jazz|pizz|pizzicato) (contrebasses?|contrabass|kontrabass|(double ?)?bass)|(acoustic|upright) bass)\b/,
  ],
  ['contrabass', /\b(contrebasses?|contrabass(es|i|o)?|contrabbass[oi]|kontrabass|double ?bass(es)?|cb|kb)\b/],
  ['viola', /\b(violas?|altos?|viole|bratschen?|vla|vle)\b/],
  ['violin', /\b(violons?|violins?|violin[oi]|violinen?|violine|geigen?|vn|vl|vln)\b/],
  ['flute', /\b(flutes?|flauti?|flote|floten|piccolo|ottavino|fl)\b/],
  ['oboe', /\b(hautbois|oboes?|oboi|oboen|cor anglais|english horn|corno inglese|englischhorn|ob)\b/],
  ['bassoon', /\b(bassons?|bassoons?|fagott[oi]?|fagotte|contrebasson|contrabassoon|bn|fg)\b/],
  [
    'piano',
    /\b(piano|pianoforte|klavier|keyboard|clavier|grand piano|fortepiano|harpsichord|clavecin|cembalo|pno|pf)\b/,
  ],
]

/** General MIDI programs (1-based) of the table's instruments and their families. */
function byMidiProgram(program: number): InstrumentKey | undefined {
  if (program >= 1 && program <= 8) return 'piano'
  const exact = KEYS.find((key) => table[key].midiProgram === program)
  if (exact) return exact
  if (program === 73) return 'flute' // piccolo
  if (program === 70) return 'oboe' // English horn
  return undefined
}

function bySound(sound: string): InstrumentKey | undefined {
  const id = sound.trim().toLowerCase()
  const exact = KEYS.find((key) => table[key].sound === id || id.startsWith(`${table[key].sound}.`))
  if (exact) return exact
  if (id.startsWith('keyboard.piano') || id === 'keyboard.harpsichord') return 'piano'
  if (id === 'wind.flutes.flute.piccolo' || id.startsWith('wind.flutes.piccolo')) return 'flute'
  if (id === 'strings.double-bass' || id === 'strings.bass') return 'contrabass'
  if (id.startsWith('wind.reed.english-horn')) return 'oboe'
  return undefined
}

export const normalizeName = (text: string): string =>
  text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()

/** Instruments the table does not have: their names must not match "alto" (saxophone) or "basse" (voice). */
const OTHER_INSTRUMENTS =
  /\b(sax\w*|clarinet\w*|clarinett\w*|klarinett\w*|trumpets?|trompettes?|tromb\w*|tubas?|horns?|cors?|corn[oi]|guitar\w*|harp\w*|voice|voix|soprano|mezzo|tenor|tenore|baritone?|baryton|choir|choeur|chorus|organ|orgue|orgel|timpani|timbales|percussion\w*|drums?|marimba|xylophone|vibraphone|celesta|accordion|accordeon)\b/
const ENGLISH_HORN = /\b(cor anglais|english horn|corno inglese|englischhorn)\b/

function byName(names: string[]): InstrumentKey | undefined {
  const text = names.map(normalizeName).join(' | ')
  if (ENGLISH_HORN.test(text)) return 'oboe'
  if (OTHER_INSTRUMENTS.test(text)) return undefined
  return NAME_WORDS.find(([, words]) => words.test(text))?.[0]
}

/** The instrument a name says ("Violons 1", a MIDI track's name); undefined when it names none of the table. */
export const knownInstrument = (name: string): InstrumentKey | undefined => byName([name])

/** Sound ids of families the table does not have (voices, brass, clarinets…): the name is not trusted then. */
const otherFamily = (sound?: string): boolean =>
  !!sound && /^(voice|brass|pluck|drum|metal|wood|pitched-percussion|synth|effect)\b|clarinet|saxophone/.test(sound)

/** Guess from clef and register, for an instrument the table does not have (clarinet, horn, voice…). */
function byClef(clef: Clef, medianMidi?: number): InstrumentKey {
  if (clef === 'alto') return 'viola'
  if (clef === 'bass') return medianMidi !== undefined && medianMidi < 40 ? 'contrabass' : 'cello'
  if (clef === 'tenor') return 'cello'
  return medianMidi !== undefined && medianMidi >= 72 ? 'flute' : 'violin'
}

export function matchInstrument(part: PartDescription): InstrumentMatch {
  const known =
    (part.sound && bySound(part.sound)) ||
    (!otherFamily(part.sound) &&
      ((part.midiProgram !== undefined && byMidiProgram(part.midiProgram)) || byName(part.names)))
  if (known) return { key: known, known: true }
  if (part.staves > 1) return { key: 'piano', known: false }
  return { key: byClef(part.clef, part.medianMidi), known: false }
}
