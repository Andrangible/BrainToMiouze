import { Key, Note } from 'tonal'
import { keyTonic } from './key'
import type { KeySignature, Pitch, Step } from './types'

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

const SPOKEN = /^\s*([A-Ga-g])(n|♮|#{1,2}|♯|x|b{1,2}|♭)?(-?\d+)?\s*$/

/**
 * A pitch name written as the user says it, made explicit: a letter without accidental takes the
 * key signature ("B4" is "Bb4" with 3 flats), "n" is a natural ("Bn4" is "B4"), "#" and "b" are kept.
 * Names that do not look like a pitch are returned as they are (the parser explains the error).
 */
export function pitchInKey(name: string, fifths: number): string {
  const match = SPOKEN.exec(name)
  if (!match) return name
  const step = match[1].toUpperCase() as Step
  const accidental = match[2]
  const octave = match[3] ?? ''
  if (accidental === 'n' || accidental === '♮') return `${step}${octave}`
  if (accidental) return `${step}${accidental.replace('♯', '#').replace('x', '##').replace('♭', 'b')}${octave}`
  const alter = keyAlter(fifths, step)
  return `${step}${alter > 0 ? '#' : alter < 0 ? 'b' : ''}${octave}`
}

/** The inverse of `pitchInKey`, for the views read by the model: a natural against the key is "Bn4". */
export function formatPitchInKey(pitch: Pitch, fifths: number): string {
  if (pitch.alter === 0 && keyAlter(fifths, pitch.step) !== 0) return `${pitch.step}n${pitch.octave}`
  return formatPitch(pitch)
}

/** The pitch one diatonic step above, with the alteration given by the key signature. */
export function diatonicStepAbove(pitch: Pitch, fifths: number): Pitch {
  const index = STEPS.indexOf(pitch.step)
  const step = STEPS[(index + 1) % 7]
  return { step, alter: keyAlter(fifths, step), octave: index === 6 ? pitch.octave + 1 : pitch.octave }
}

export function transposeOctaves(pitch: Pitch, octaves: number): Pitch {
  return { ...pitch, octave: pitch.octave + octaves }
}

const SHARP_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']
const FLAT_NAMES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B']

/**
 * Chromatic notes outside the key, by semitones above the tonic: the degree they are written on and
 * its alteration (major: #1, b3, #4, #5, b7; minor: b2, the major third, #4).
 */
const CHROMATIC: Record<'major' | 'minor', Record<number, number>> = {
  major: { 1: 0, 3: 2, 6: 3, 8: 4, 10: 6 },
  minor: { 1: 1, 4: 2, 6: 3 },
}

/** Note names of a key: its scale, then for minor keys the raised 6th and 7th (melodic and harmonic). */
function keyNames(key: KeySignature): string[] {
  const tonic = keyTonic(key)
  if (key.mode === 'major') return [...Key.majorKey(tonic).scale]
  const minor = Key.minorKey(tonic)
  return [...minor.natural.scale, ...minor.harmonic.scale, ...minor.melodic.scale]
}

/**
 * Spells a MIDI note in a key: as a note of the key when it is one (Eb in C minor, B in C minor,
 * Cb in Gb major), otherwise on the usual chromatic degree (F# and Bb in C major, F# in C minor).
 */
export function spellMidi(midi: number, key: KeySignature): Pitch {
  const pc = ((midi % 12) + 12) % 12
  let name = keyNames(key).find((candidate) => pcOf(candidate) === pc)
  if (!name) {
    const tonic = keyTonic(key)
    const degree = CHROMATIC[key.mode][(pc - pcOf(tonic) + 12) % 12]
    if (degree !== undefined) {
      const step = STEPS[(STEPS.indexOf(tonic[0] as Step) + degree) % 7]
      const alter = ((pc - STEP_SEMITONES[step] + 18) % 12) - 6
      if (Math.abs(alter) <= 2) name = step + (alter > 0 ? '#'.repeat(alter) : 'b'.repeat(-alter))
      // A chromatic Cb, Fb, E#, B# or double accidental reads badly: B and E rather than Cb and Fb in Db
      // major (André's jazz take, 10 Dec. 2026), when the key has no such note of its own.
      if (name && (Math.abs(alter) > 1 || ODD_NAMES.has(name))) name = undefined
    }
  }
  name ??= (key.fifths < 0 ? FLAT_NAMES : SHARP_NAMES)[pc]
  return pitchOfName(name, midi)
}

const ODD_NAMES = new Set(['Cb', 'Fb', 'E#', 'B#'])

const pcOf = (name: string) => (((Note.chroma(name) ?? 0) % 12) + 12) % 12

/** A pitch class name ("Eb") at the octave that gives this MIDI number: Cb4 is 59, B#3 is 60. */
function pitchOfName(name: string, midi: number): Pitch {
  const note = Note.get(name)
  const step = note.letter as Step
  const alter = note.alt
  const octave = (midi - STEP_SEMITONES[step] - alter) / 12 - 1
  return { step, alter, octave }
}

/**
 * The pitch a semitone above (direction 1) or below (-1): a note of the key when it is one (D up is Eb
 * in C minor), otherwise a sharp going up and a flat going down (C up is C# in C major, D down is Db).
 */
export function chromaticNeighbor(pitch: Pitch, direction: 1 | -1, key: KeySignature): Pitch {
  const midi = midiNumber(pitch) + direction
  const pc = ((midi % 12) + 12) % 12
  const name =
    keyNames(key).find((candidate) => pcOf(candidate) === pc) ?? (direction > 0 ? SHARP_NAMES : FLAT_NAMES)[pc]
  return pitchOfName(name, midi)
}

/**
 * The other spelling of a note, for a toggle: a sharp becomes a flat and back (F♯ ↔ G♭), a white key its
 * spelling with one accidental (E ↔ F♭, B ↔ C♭, C ↔ B♯, F ↔ E♯); D, G and A, which have none, go round
 * their double accidentals (D → E𝄫 → C𝄪 → D). Any other double accidental comes back to a plainer name
 * (C𝄫 → B♭).
 */
export function enharmonicPitch(pitch: Pitch): Pitch {
  const midi = midiNumber(pitch)
  const pc = ((midi % 12) + 12) % 12
  const spellings = STEPS.flatMap((step) => {
    const alter = ((pc - STEP_SEMITONES[step] + 18) % 12) - 6
    return Math.abs(alter) <= 2 ? [{ step, alter }] : []
  })
  const single = spellings.filter((spelling) => Math.abs(spelling.alter) <= 1)
  const cycle = (single.length >= 2 ? single : spellings).sort((a, b) => b.alter - a.alter)
  const index = cycle.findIndex((spelling) => spelling.step === pitch.step && spelling.alter === pitch.alter)
  const next =
    index >= 0
      ? cycle[(index + 1) % cycle.length]
      : // Plainer, on the same side: C𝄫 is B♭, not A♯.
        [...cycle].sort(
          (a, b) =>
            Math.abs(a.alter) - Math.abs(b.alter) ||
            Math.sign(b.alter) * Math.sign(pitch.alter) - Math.sign(a.alter) * Math.sign(pitch.alter),
        )[0]
  return { step: next.step, alter: next.alter, octave: (midi - STEP_SEMITONES[next.step] - next.alter) / 12 - 1 }
}
