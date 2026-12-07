import { describe, expect, it } from 'vitest'
import { performance } from '../engine/capture/performance'
import { detectOnsets, fft, loudOnsets } from './onsets'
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

describe('loudOnsets', () => {
  it('keeps the taps and drops the rustles 25 dB under them', () => {
    // André's tapped rhythms: a light knock or a bounce of the finger between the taps, heard as taps.
    const taps = performance('xe xq xe xq xq xq', { taps: true, start: 0.3 })
    const rustles = performance('re xs rq re xs', { taps: true, start: 0.3 })
    const audio = synthesize(taps, { timbre: 'taps', tail: 1 })
    const quiet = synthesize(rustles, { timbre: 'taps', tail: 1, seed: 7, noiseDb: -120 })
    for (let i = 0; i < quiet.length && i < audio.length; i++) audio[i] += 0.05 * quiet[i]
    const all = detectOnsets(audio, 22050)
    expect(all.length).toBeGreaterThan(taps.notes.length)
    const kept = loudOnsets(all).map((onset) => onset.time)
    expect(kept).toHaveLength(taps.notes.length)
    kept.forEach((time, i) => expect(Math.abs(time - taps.notes[i].start)).toBeLessThan(0.035))
  })

  it('keeps accents and soft taps of the same rhythm', () => {
    const audio = synthesize(performance('xq xq xq xq', { taps: true }), { timbre: 'taps' })
    // Every other tap 9 dB softer.
    const beat = Math.round((60 / 90) * 22050)
    for (const start of [0.5 * 22050 + beat, 0.5 * 22050 + 3 * beat])
      for (let i = 0; i < 0.1 * 22050; i++) audio[Math.round(start) + i] *= 0.35
    expect(loudOnsets(detectOnsets(audio, 22050))).toHaveLength(4)
  })
})
