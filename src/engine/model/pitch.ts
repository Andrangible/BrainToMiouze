import { Note } from 'tonal'
import type { Pitch, Step } from './types'

const STEPS: readonly Step[] = ['C', 'D', 'E', 'F', 'G', 'A', 'B']

/** Order in which sharps (then flats, reversed) enter a key signature. */
const SHARP_ORDER: readonly Step[] = ['F', 'C', 'G', 'D', 'A', 'E', 'B']

/** Parses scientific pitch notation such as "C4", "Eb3", "F#5", "Bbb2". */
export function parsePitch(name: string): Pitch {
  const note = Note.get(name)
  if (note.empty || note.oct === undefined || note.oct === null) {
    throw new Error(`Invalid pitch "${name}": expected a letter, accidentals and an octave, e.g. "Eb3"`)
  }
  return { step: note.letter as Step, alter: note.alt, octave: note.oct }
}

export function formatPitch(pitch: Pitch): string {
  const acc = pitch.alter > 0 ? '#'.repeat(pitch.alter) : 'b'.repeat(-pitch.alter)
  return `${pitch.step}${acc}${pitch.octave}`
}

const STEP_SEMITONES: Record<Step, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }

export function midiNumber(pitch: Pitch): number {
  return 12 * (pitch.octave + 1) + STEP_SEMITONES[pitch.step] + pitch.alter
}

export function samePitch(a: Pitch, b: Pitch): boolean {
  return a.step === b.step && a.alter === b.alter && a.octave === b.octave
}

/** Alteration that the key signature gives to a step. */
export function keyAlter(fifths: number, step: Step): number {
  if (fifths > 0) return SHARP_ORDER.slice(0, fifths).includes(step) ? 1 : 0
  if (fifths < 0) return [...SHARP_ORDER].reverse().slice(0, -fifths).includes(step) ? -1 : 0
  return 0
}

/** The pitch one diatonic step above, with the alteration given by the key signature. */
export function diatonicStepAbove(pitch: Pitch, fifths: number): Pitch {
  const index = STEPS.indexOf(pitch.step)
  const step = STEPS[(index + 1) % 7]
  return { step, alter: keyAlter(fifths, step), octave: index === 6 ? pitch.octave + 1 : pitch.octave }
}

/** The pitch one diatonic step below, with the alteration given by the key signature. */
export function diatonicStepBelow(pitch: Pitch, fifths: number): Pitch {
  const index = STEPS.indexOf(pitch.step)
  const step = STEPS[(index + 6) % 7]
  return { step, alter: keyAlter(fifths, step), octave: index === 0 ? pitch.octave - 1 : pitch.octave }
}

export function transposeOctaves(pitch: Pitch, octaves: number): Pitch {
  return { ...pitch, octave: pitch.octave + octaves }
}
