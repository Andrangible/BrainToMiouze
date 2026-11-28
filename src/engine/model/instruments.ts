import type { Clef } from './types'

export interface Instrument {
  /** Name shown on the score (French, as used in commands). */
  name: string
  abbreviation: string
  /** English name for MusicXML `<instrument-name>`. */
  englishName: string
  clef: Clef
  /** Absolute sounding range, in scientific pitch notation: outside it, a warning "out of range". */
  range: { low: string; high: string }
  /** Comfortable sounding range: outside it (but in range), a warning "extreme register". */
  comfortable: { low: string; high: string }
  /** Position in the orchestral score order (woodwinds, then strings), used to place new staves. */
  order: number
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
    range: { low: 'C4', high: 'D7' },
    comfortable: { low: 'C4', high: 'A6' },
    order: 10,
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
    comfortable: { low: 'C4', high: 'E6' },
    order: 20,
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
    comfortable: { low: 'Bb1', high: 'C5' },
    order: 40,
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
    comfortable: { low: 'G3', high: 'A6' },
    order: 60,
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
    comfortable: { low: 'C3', high: 'C6' },
    order: 70,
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
    comfortable: { low: 'C2', high: 'E5' },
    order: 80,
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
    comfortable: { low: 'E1', high: 'D4' },
    order: 90,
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
