import type { Clef } from './types'

export interface Instrument {
  /** Name shown on the score (French, as used in commands). */
  name: string
  abbreviation: string
  /** English name for MusicXML `<instrument-name>`. */
  englishName: string
  clef: Clef
  /** Sounding range, in scientific pitch notation. */
  range: { low: string; high: string }
  /** Default register for unspecified octaves (sounding). */
  center: string
  /** Written pitch = sounding pitch + this many octaves (double bass: 1). */
  writtenOctaveShift: number
  /** MusicXML standard sound id. */
  sound: string
  /** General MIDI program, 1-based. */
  midiProgram: number
}

export const INSTRUMENTS = {
  flute: {
    name: 'Flûte',
    abbreviation: 'Fl.',
    englishName: 'Flute',
    clef: 'treble',
    range: { low: 'C4', high: 'C7' },
    center: 'C5',
    writtenOctaveShift: 0,
    sound: 'wind.flutes.flute',
    midiProgram: 74,
  },
  oboe: {
    name: 'Hautbois',
    abbreviation: 'Hb.',
    englishName: 'Oboe',
    clef: 'treble',
    range: { low: 'Bb3', high: 'A6' },
    center: 'A4',
    writtenOctaveShift: 0,
    sound: 'wind.reed.oboe',
    midiProgram: 69,
  },
  bassoon: {
    name: 'Basson',
    abbreviation: 'Bn.',
    englishName: 'Bassoon',
    clef: 'bass',
    range: { low: 'Bb1', high: 'Eb5' },
    center: 'C3',
    writtenOctaveShift: 0,
    sound: 'wind.reed.bassoon',
    midiProgram: 71,
  },
  violin: {
    name: 'Violons',
    abbreviation: 'Vn.',
    englishName: 'Violins',
    clef: 'treble',
    range: { low: 'G3', high: 'E7' },
    center: 'A4',
    writtenOctaveShift: 0,
    sound: 'strings.violin',
    midiProgram: 41,
  },
  viola: {
    name: 'Altos',
    abbreviation: 'A.',
    englishName: 'Violas',
    clef: 'alto',
    range: { low: 'C3', high: 'E6' },
    center: 'C4',
    writtenOctaveShift: 0,
    sound: 'strings.viola',
    midiProgram: 42,
  },
  cello: {
    name: 'Violoncelles',
    abbreviation: 'Vc.',
    englishName: 'Cellos',
    clef: 'bass',
    range: { low: 'C2', high: 'A5' },
    center: 'C3',
    writtenOctaveShift: 0,
    sound: 'strings.cello',
    midiProgram: 43,
  },
  contrabass: {
    name: 'Contrebasses',
    abbreviation: 'Cb.',
    englishName: 'Contrabasses',
    clef: 'bass',
    range: { low: 'E1', high: 'G4' },
    center: 'C2',
    writtenOctaveShift: 1,
    sound: 'strings.contrabass',
    midiProgram: 44,
  },
} as const satisfies Record<string, Instrument>

export type InstrumentKey = keyof typeof INSTRUMENTS

export function getInstrument(key: string): Instrument {
  const instrument = (INSTRUMENTS as Record<string, Instrument>)[key]
  if (!instrument) {
    throw new Error(`Unknown instrument "${key}". Known: ${Object.keys(INSTRUMENTS).join(', ')}`)
  }
  return instrument
}
