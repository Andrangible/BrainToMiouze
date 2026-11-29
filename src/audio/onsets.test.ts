import { describe, expect, it } from 'vitest'
import { performance } from '../engine/capture/performance'
import { detectOnsets, fft } from './onsets'
import { synthesize, type Timbre } from './synth'

const JITTER = [0, 25, -30, 15, -20, 30, -10, 20]

function check(text: string, timbre: Timbre, options: Parameters<typeof performance>[1] = {}) {
  const capture = performance(text, { jitter: JITTER, ...options })
  const audio = synthesize(capture, { timbre })
  const expected = [...new Set(capture.notes.map((note) => note.start))]
  const found = detectOnsets(audio, 22050).map((onset) => onset.time)
  return { expected, found }
}

describe('fft', () => {
  it('finds the frequency of a sine', () => {
    const re = new Float64Array(64)
    const im = new Float64Array(64)
    for (let i = 0; i < 64; i++) re[i] = Math.sin((2 * Math.PI * 5 * i) / 64)
    fft(re, im)
    const magnitudes = [...re].map((r, k) => Math.hypot(r, im[k]))
    expect(magnitudes.indexOf(Math.max(...magnitudes.slice(0, 32)))).toBe(5)
  })
})

describe('detectOnsets', () => {
  it.each([
    ['taps', 'xq xe xe xq xq xs xs xe xq', 'taps' as Timbre, { taps: true }],
    ['piano', 'C4q D4e E4e F4q G4q A4e B4e C5h', 'piano' as Timbre, {}],
    ['piano chords', '<C4 E4 G4>q <D4 F4 A4>q <E4 G4 C5>h', 'piano' as Timbre, {}],
    ['voice', 'G4q A4q B4q C5q D5h', 'voice' as Timbre, {}],
  ])('finds the onsets of %s', (_, text, timbre, options) => {
    const { expected, found } = check(text, timbre, options)
    expect(found, `found ${found.map((t) => t.toFixed(3)).join(' ')}`).toHaveLength(expected.length)
    found.forEach((time, i) => expect(Math.abs(time - expected[i])).toBeLessThan(0.035))
  })
})
