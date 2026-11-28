import type { KeySignature } from './types'

const MAJOR_TONICS = ['Cb', 'Gb', 'Db', 'Ab', 'Eb', 'Bb', 'F', 'C', 'G', 'D', 'A', 'E', 'B', 'F#', 'C#']
const MINOR_TONICS = ['Ab', 'Eb', 'Bb', 'F', 'C', 'G', 'D', 'A', 'E', 'B', 'F#', 'C#', 'G#', 'D#', 'A#']

/** Tonic of a key signature, e.g. "C" for {fifths: -3, mode: 'minor'}. */
export function keyTonic(key: KeySignature): string {
  return (key.mode === 'major' ? MAJOR_TONICS : MINOR_TONICS)[key.fifths + 7]
}

/** "C minor (-3)". */
export function keyName(key: KeySignature): string {
  return `${keyTonic(key)} ${key.mode} (${key.fifths > 0 ? '+' : ''}${key.fifths})`
}
