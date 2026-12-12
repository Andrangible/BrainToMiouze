import { describe, expect, it } from 'vitest'
import { cleanNotes, cleanNotesReport } from './postprocess'
import { resample } from './resample'
import type { PitchNote } from './transcribe'
import { decodeWav, encodeWav } from './wav'

const note = (midi: number, start: number, duration: number, amplitude = 0.7, bends?: number[]): PitchNote => ({
  midi,
  start,
  duration,
  amplitude,
  ...(bends ? { bends } : {}),
})

describe('wav', () => {
  it('writes and reads 16-bit mono', () => {
    const samples = Float32Array.from({ length: 100 }, (_, i) => Math.sin(i / 5) * 0.5)
    const decoded = decodeWav(encodeWav(samples, 22050))
    expect(decoded.sampleRate).toBe(22050)
    expect(decoded.samples).toHaveLength(100)
    decoded.samples.forEach((value, i) => expect(Math.abs(value - samples[i])).toBeLessThan(1e-4))
  })
})

describe('resample', () => {
  it('keeps a tone and its length', () => {
    const tone = Float32Array.from({ length: 48000 }, (_, i) => Math.sin((2 * Math.PI * 440 * i) / 48000))
    const out = resample(tone, 48000, 22050)
    expect(out).toHaveLength(22050)
    // Zero crossings: 880 per second for 440 Hz.
    let crossings = 0
    for (let i = 1000; i < 21050; i++) if (out[i - 1] < 0 !== out[i] < 0) crossings += 1
    expect(Math.abs(crossings - (880 * 20050) / 22050)).toBeLessThan(3)
  })

  it('removes frequencies above the new Nyquist limit', () => {
    const high = Float32Array.from({ length: 48000 }, (_, i) => Math.sin((2 * Math.PI * 15000 * i) / 48000))
    const out = resample(high, 48000, 22050)
    const rms = Math.sqrt(out.slice(500, -500).reduce((total, v) => total + v * v, 0) / (out.length - 1000))
    expect(rms).toBeLessThan(0.05)
  })
})

describe('cleanNotes, noise after the music', () => {
  // André's take (29 Nov. 2026): four piano notes, about 1.5 s, then three lower notes nobody played.
  const piano = [
    note(60, 0.5, 0.6, 0.74),
    note(64, 1.16, 0.6, 0.73),
    note(67, 1.83, 0.6, 0.74),
    note(72, 2.5, 0.7, 0.73),
  ]
  const tail = [note(31, 4.1, 0.3, 0.38), note(31, 4.4, 0.4, 0.34), note(36, 4.8, 0.5, 0.45)]
  const onsets = [0.5, 1.16, 1.83, 2.5].map((time) => ({ time, strength: 1 }))
  // Music around -12 dBFS, the end of the take at the level of the room.
  const level = (start: number) => (start < 3.3 ? -12 : -42)

  it('drops sounds without an attack after the last note, and counts them', () => {
    const { notes, ignored } = cleanNotesReport([...piano, ...tail], { onsets, level, floor: -48 })
    expect(notes.map((n) => n.midi)).toEqual([60, 64, 67, 72])
    expect(ignored).toBe(3)
  })

  it('drops them as room noise, too far below the music, even when the model is sure of them', () => {
    const sure = tail.map((n) => ({ ...n, amplitude: 0.7 }))
    expect(cleanNotes([...piano, ...sure], { onsets, level, floor: -60 }).map((n) => n.midi)).toEqual([60, 64, 67, 72])
  })

  it('keeps notes with an attack, a sung legato line, and soft notes that rise from silence', () => {
    // A sung line: only the first note has a spectral onset, the next ones follow legato.
    const sung = [note(67, 0.5, 0.6, 0.6), note(69, 1.1, 0.6, 0.45), note(70, 1.7, 0.6, 0.48)]
    expect(cleanNotes(sung, { onsets: [{ time: 0.5, strength: 1 }], level: () => -15 })).toHaveLength(3)
    // A soft hummed note after a silence: no onset, but the level rises.
    const rising = (start: number, end: number) => (end <= 3 ? -50 : start >= 3 ? -20 : -35)
    expect(cleanNotes([note(60, 3, 0.8, 0.45)], { onsets: [], level: rising, floor: -60 })).toHaveLength(1)
  })

  it('never takes soft music for the noise floor', () => {
    // A take without silence: the quietest frames are soft music, not noise.
    const soft = [note(60, 0, 0.5, 0.7), note(62, 0.5, 0.5, 0.6), note(64, 1, 0.5, 0.6)]
    const levels = (start: number) => (start < 0.5 ? -10 : -26)
    const kept = cleanNotes(soft, {
      onsets: [0, 0.5, 1].map((time) => ({ time, strength: 1 })),
      level: levels,
      floor: -28,
    })
    expect(kept).toHaveLength(3)
  })
})

describe('cleanNotes', () => {
  it('removes harmonics heard as quieter notes, but keeps real octaves', () => {
    const notes = [
      note(60, 0, 1, 0.7),
      note(72, 0.01, 0.8, 0.4),
      note(79, 0, 0.6, 0.35),
      note(48, 1, 1, 0.6),
      note(60, 1, 1, 0.65),
    ]
    const onsets = [0, 1].map((time) => ({ time, strength: 1 }))
    expect(cleanNotes(notes, { onsets, monophonic: false }).map((n) => n.midi)).toEqual([60, 48, 60])
  })

  it('removes weak short notes heard inside louder ones, without an attack', () => {
    const chord = [note(41, 1.86, 1.2, 0.9), note(44, 1.87, 1.2, 0.9), note(29, 2.06, 0.17, 0.32)]
    expect(cleanNotes(chord, { onsets: [{ time: 1.86, strength: 1 }], monophonic: false }).map((n) => n.midi)).toEqual([
      41, 44,
    ])
    const attacked = cleanNotes(chord, {
      onsets: [
        { time: 1.86, strength: 1 },
        { time: 2.06, strength: 1 },
      ],
      monophonic: false,
    })
    expect(attacked).toHaveLength(3)
  })

  it('drops notes heard in silence', () => {
    const level = (start: number) => (start < 3 ? -20 : -120)
    expect(
      cleanNotes([note(67, 0.5, 0.3), note(43, 4.17, 0.34, 0.45)], { onsets: [], level }).map((n) => n.midi),
    ).toEqual([67])
  })

  it('joins a held note split in pieces, unless a new attack is heard', () => {
    const pieces = [note(67, 0, 0.5), note(67, 0.53, 0.5)]
    expect(cleanNotes(pieces, { onsets: [{ time: 0, strength: 1 }] })).toEqual([
      { midi: 67, start: 0, duration: 1.03, confidence: 1 },
    ])
    expect(
      cleanNotes(pieces, {
        onsets: [
          { time: 0, strength: 1 },
          { time: 0.52, strength: 1 },
        ],
      }),
    ).toHaveLength(2)
  })

  it('keeps a repeated note struck under the pedal, which spectral flux does not hear', () => {
    // André's Chopin prelude (12 Dec. 2026): the right hand's B4 struck every eighth among ringing
    // strings, a peak of 0.93 to 0.97 of the model's onsets; joined, it became one note of 4.8 s.
    const struck = (start: number, onset: number) => ({ ...note(71, start, 0.72), onset })
    const bell = [struck(4.61, 0.95), struck(5.33, 0.96), struck(5.96, 0.96), struck(6.62, 0.93)]
    const onsets = [{ time: 4.61, strength: 1 }]
    expect(cleanNotes(bell, { onsets, monophonic: false }).map((n) => n.start)).toEqual([4.61, 5.33, 5.96, 6.62])
    // A sustain re-detected by the model, without a clear onset of its own, stays joined.
    const held = [struck(4.61, 0.95), struck(5.33, 0.51)]
    expect(cleanNotes(held, { onsets, monophonic: false })).toEqual([
      { midi: 71, start: 4.61, duration: 1.44, confidence: 1 },
    ])
  })

  it('keeps one note at a time in a melody', () => {
    const melody = [note(67, 0, 0.6), note(69, 0.5, 0.5), note(70, 1, 0.5), note(58, 1.01, 0.2, 0.3)]
    const clean = cleanNotes(melody, { onsets: [] })
    expect(clean.map((n) => [n.midi, n.start, n.duration])).toEqual([
      [67, 0, 0.5],
      [69, 0.5, 0.5],
      [70, 1, 0.5],
    ])
  })

  it('gives the other reading when the pitch was between two notes', () => {
    const [sharp] = cleanNotes([note(66, 0, 0.5, 0.7, [1, 2, 1, 2])], { onsets: [] })
    expect(sharp).toMatchObject({ midi: 66, alt: 67, confidence: 0.45 })
    const [quiet] = cleanNotes([note(66, 0, 0.5, 0.3)], { onsets: [{ time: 0, strength: 1 }] })
    expect(quiet.confidence).toBe(0.25)
  })
})
