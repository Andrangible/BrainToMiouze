import type { KeySignature } from './types'

const MAJOR_TONICS = ['Cb', 'Gb', 'Db', 'Ab', 'Eb', 'Bb', 'F', 'C', 'G', 'D', 'A', 'E', 'B', 'F#', 'C#']
const MINOR_TONICS = ['Ab', 'Eb', 'Bb', 'F', 'C', 'G', 'D', 'A', 'E', 'B', 'F#', 'C#', 'G#', 'D#', 'A#']

/** Tonic of a key signature, e.g. "C" for {fifths: -3, mode: 'minor'}. */
export function keyTonic(key: KeySignature): string {
  return (key.mode === 'major' ? MAJOR_TONICS : MINOR_TONICS)[key.fifths + 7]
}

const SHARPS = ['F#', 'C#', 'G#', 'D#', 'A#', 'E#', 'B#']
const FLATS = ['Bb', 'Eb', 'Ab', 'Db', 'Gb', 'Cb', 'Fb']

/** The notes altered by a key signature, in signature order: ["Bb", "Eb", "Ab"] for 3 flats. */
export function keyAccidentals(fifths: number): string[] {
  return fifths >= 0 ? SHARPS.slice(0, fifths) : FLATS.slice(0, -fifths)
}

/** "C minor (-3: Bb Eb Ab)": with the altered notes, which plain note names take by default. */
export function keyName(key: KeySignature): string {
  const altered = keyAccidentals(key.fifths)
  return `${keyTonic(key)} ${key.mode} (${key.fifths > 0 ? '+' : ''}${key.fifths}${altered.length ? `: ${altered.join(' ')}` : ''})`
}
