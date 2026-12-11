import { describe, expect, it } from 'vitest'
import {
  diatonicStepAbove,
  enharmonicPitch,
  formatPitch,
  formatPitchInKey,
  keyAlter,
  midiNumber,
  parsePitch,
  pitchInKey,
  spellMidi,
} from './pitch'

describe('pitch', () => {
  it('parses and formats scientific pitch notation', () => {
    expect(parsePitch('Eb3')).toEqual({ step: 'E', alter: -1, octave: 3 })
    expect(parsePitch('F#5')).toEqual({ step: 'F', alter: 1, octave: 5 })
    expect(parsePitch('Bbb2')).toEqual({ step: 'B', alter: -2, octave: 2 })
    expect(formatPitch(parsePitch('C##4'))).toBe('C##4')
    expect(() => parsePitch('Eb')).toThrow(/octave/)
    expect(() => parsePitch('H3')).toThrow()
  })

  it('computes MIDI numbers', () => {
    expect(midiNumber(parsePitch('C4'))).toBe(60)
    expect(midiNumber(parsePitch('Eb3'))).toBe(51)
    expect(midiNumber(parsePitch('B#3'))).toBe(60)
  })

  it('reads key signatures', () => {
    // C minor: B, E, A flat.
    expect(['B', 'E', 'A', 'D'].map((step) => keyAlter(-3, step as never))).toEqual([-1, -1, -1, 0])
    // D major: F and C sharp.
    expect(['F', 'C', 'G'].map((step) => keyAlter(2, step as never))).toEqual([1, 1, 0])
  })

  it('finds the upper diatonic neighbour in the key', () => {
    expect(formatPitch(diatonicStepAbove(parsePitch('G5'), -3))).toBe('Ab5')
    expect(formatPitch(diatonicStepAbove(parsePitch('B4'), 0))).toBe('C5')
  })
})

describe('spellMidi', () => {
  const key = (fifths: number, mode: 'major' | 'minor' = 'major') => ({ fifths, mode })

  it('spells notes as the key does', () => {
    expect(formatPitch(spellMidi(63, key(-3, 'minor')))).toBe('Eb4')
    expect(formatPitch(spellMidi(71, key(-3, 'minor')))).toBe('B4')
    expect(formatPitch(spellMidi(69, key(-3, 'minor')))).toBe('A4')
    expect(formatPitch(spellMidi(66, key(-3, 'minor')))).toBe('F#4')
    expect(formatPitch(spellMidi(61, key(-1, 'minor')))).toBe('C#4')
    expect(formatPitch(spellMidi(65, key(6)))).toBe('E#4')
    expect(formatPitch(spellMidi(59, key(-6)))).toBe('Cb4')
    expect(formatPitch(spellMidi(60, key(7)))).toBe('B#3')
    expect(formatPitch(spellMidi(68, key(0)))).toBe('G#4')
    expect(formatPitch(spellMidi(66, key(0)))).toBe('F#4')
    expect(formatPitch(spellMidi(61, key(-1)))).toBe('C#4')
    expect(formatPitch(spellMidi(70, key(0)))).toBe('Bb4')
    expect(formatPitch(spellMidi(63, key(0)))).toBe('Eb4')
    expect(formatPitch(spellMidi(65, key(1)))).toBe('F4')
    expect(formatPitch(spellMidi(61, key(-3, 'minor')))).toBe('Db4')
    // Chromatic notes in Db major: B and E rather than Cb and Fb, which the key does not have.
    expect(formatPitch(spellMidi(71, key(-5)))).toBe('B4')
    expect(formatPitch(spellMidi(64, key(-5)))).toBe('E4')
    expect(formatPitch(spellMidi(64, key(-3, 'minor')))).toBe('E4')
  })

  it('keeps the MIDI number in every key', () => {
    for (let fifths = -7; fifths <= 7; fifths++) {
      for (const mode of ['major', 'minor'] as const) {
        for (let midi = 21; midi <= 108; midi++) expect(midiNumber(spellMidi(midi, { fifths, mode }))).toBe(midi)
      }
    }
  })
})

describe('pitches as the user says them', () => {
  it('give plain letters the accidental of the key, and keep naturals and explicit accidentals', () => {
    expect(['B4', 'A', 'E3', 'G4', 'C'].map((name) => pitchInKey(name, -3))).toEqual(['Bb4', 'Ab', 'Eb3', 'G4', 'C'])
    expect(['Bn4', 'B♮4', 'An', 'F#4', 'Gb', 'Bb4', 'b3'].map((name) => pitchInKey(name, -3))).toEqual([
      'B4',
      'B4',
      'A',
      'F#4',
      'Gb',
      'Bb4',
      'Bb3',
    ])
    expect(['F4', 'C', 'Fn5'].map((name) => pitchInKey(name, 2))).toEqual(['F#4', 'C#', 'F5'])
    expect(pitchInKey('H4', 0)).toBe('H4')
  })

  it('write naturals against the key with "n", so that a name read back means the same note', () => {
    const view = (name: string, fifths: number) => formatPitchInKey(parsePitch(name), fifths)
    expect(['B4', 'Bb4', 'G4', 'F#4'].map((name) => view(name, -3))).toEqual(['Bn4', 'Bb4', 'G4', 'F#4'])
    expect(view('F4', 1)).toBe('Fn4')
    expect(view('B4', 0)).toBe('B4')
    for (const name of ['B4', 'Bb4', 'E2', 'Ab5', 'F#4', 'C4'])
      expect(pitchInKey(formatPitchInKey(parsePitch(name), -3), -3)).toBe(name)
  })

  it('gives the other name of a note, for the enharmonic toggle', () => {
    const toggle = (name: string) => formatPitch(enharmonicPitch(parsePitch(name)))
    // A black key: sharp and flat, both ways.
    expect(toggle('F#4')).toBe('Gb4')
    expect(toggle('Gb4')).toBe('F#4')
    // White keys with a one-accidental name, across the octave number when needed.
    expect(toggle('B3')).toBe('Cb4')
    expect(toggle('Cb4')).toBe('B3')
    expect(toggle('C4')).toBe('B#3')
    expect(toggle('B#3')).toBe('C4')
    expect(toggle('E4')).toBe('Fb4')
    expect(toggle('F4')).toBe('E#4')
    // D, G and A go round their double accidentals.
    expect(toggle('D4')).toBe('Ebb4')
    expect(toggle('Ebb4')).toBe('C##4')
    expect(toggle('C##4')).toBe('D4')
    expect(toggle('Bbb3')).toBe('G##3')
    expect(toggle('G##3')).toBe('A3')
    // Any other double accidental comes back to a plainer name, on its side.
    expect(toggle('Cbb4')).toBe('Bb3')
    expect(toggle('E##4')).toBe('F#4')
    for (const name of ['F#4', 'B3', 'C4', 'D4', 'Bbb3', 'Ebb4']) {
      expect(midiNumber(enharmonicPitch(parsePitch(name)))).toBe(midiNumber(parsePitch(name)))
    }
  })
})
