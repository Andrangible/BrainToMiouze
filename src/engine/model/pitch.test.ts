import { describe, expect, it } from 'vitest'
import { diatonicStepAbove, formatPitch, keyAlter, midiNumber, parsePitch } from './pitch'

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
