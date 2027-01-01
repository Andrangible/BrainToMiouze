import type { Clef, Staff } from './types'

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
  /** General MIDI sound for control listening (FluidR3 soundfont names, as used by smplr). */
  soundfont: string
  /**
   * Staves of a multi-staff instrument, top to bottom: clef, default register and the word added
   * to the staff name. `clef` and `center` above are those of the top staff.
   */
  staves?: readonly { clef: Clef; center: string; hand: string }[]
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
    soundfont: 'flute',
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
    soundfont: 'oboe',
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
    soundfont: 'bassoon',
  },
  piano: {
    name: 'Piano',
    abbreviation: 'Pno.',
    englishName: 'Piano',
    clef: 'treble',
    range: { low: 'A0', high: 'C8' },
    comfortable: { low: 'A0', high: 'C8' },
    order: 50,
    center: 'C5',
    writtenOctaveShift: 0,
    sound: 'keyboard.piano',
    midiProgram: 1,
    soundfont: 'acoustic_grand_piano',
    staves: [
      { clef: 'treble', center: 'C5', hand: 'main droite' },
      { clef: 'bass', center: 'C3', hand: 'main gauche' },
    ],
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
    soundfont: 'violin',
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
    soundfont: 'viola',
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
    soundfont: 'cello',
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
    soundfont: 'contrabass',
  },
  /** The double bass of a jazz rhythm section: same notes as `contrabass`, always plucked. */
  jazz_bass: {
    name: 'Contrebasse jazz',
    abbreviation: 'Cb.',
    englishName: 'Jazz Double Bass',
    clef: 'bass',
    range: { low: 'E1', high: 'G4' },
    comfortable: { low: 'E1', high: 'D4' },
    order: 91,
    center: 'C2',
    writtenOctaveShift: 1,
    sound: 'pluck.bass.acoustic',
    midiProgram: 33,
    soundfont: 'acoustic_bass',
  },
} as const satisfies Record<string, Instrument>

export type InstrumentKey = keyof typeof INSTRUMENTS

/**
 * Clef, default register and hand of a staff, for one-staff and multi-staff instruments alike. A
 * multi-staff instrument written on one staff (a piano on one staff) takes the register of the staff
 * with its clef, without a hand.
 */
export function staffLayout(staff: Staff): { clef: Clef; center: string; hand?: string } {
  const instrument = getInstrument(staff.instrument)
  if (staff.part) {
    const layout = instrument.staves?.[staff.part.index]
    if (layout) return layout
  }
  const sameClef = instrument.staves?.find((layout) => layout.clef === staff.clef)
  return { clef: staff.clef, center: sameClef?.center ?? instrument.center }
}

/** A multi-staff instrument written on a single staff (a piano on one staff). */
export function isOneStaffOfMany(staff: Staff): boolean {
  return !staff.part && (getInstrument(staff.instrument).staves?.length ?? 1) > 1
}

export function getInstrument(key: string): Instrument {
  const instrument = (INSTRUMENTS as Record<string, Instrument>)[key]
  if (!instrument) {
    throw new Error(`Unknown instrument "${key}". Known: ${Object.keys(INSTRUMENTS).join(', ')}`)
  }
  return instrument
}
