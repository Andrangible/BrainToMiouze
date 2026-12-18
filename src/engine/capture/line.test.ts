import { describe, expect, it } from 'vitest'
import { bassLine, DEFAULT_LINE_WEIGHTS, type LineOnset, melodyLine } from './line'

/** Onsets a quarter (24 ticks) apart: [midis, release tick of each, velocities]. */
function onsets(list: [number[], number?, number[]?][]): LineOnset[] {
  return list.map(([midis, release, velocities], i) => ({
    start: i * 24,
    notes: midis.map((midi, k) => ({
      midi,
      release: release ?? i * 24 + 22,
      ...(velocities ? { velocity: velocities[k] } : {}),
    })),
  }))
}

describe('melodyLine', () => {
  it('takes the top notes of chords played one after the other', () => {
    expect(melodyLine(onsets([[[60, 64, 67]], [[62, 65, 69]], [[64, 67, 72]]]))).toEqual([67, 69, 72])
  })

  it('leaves out a chord held under the melody that follows it', () => {
    // F4 B4 E♭5 held for three beats, then F5 E♭5 above it (« Sursis » m. 12).
    const line = melodyLine(onsets([[[65, 71, 75], 70], [[77]], [[75]]]))
    expect(line).toEqual([undefined, 77, 75])
  })

  it('keeps a melody in octaves played legato', () => {
    expect(melodyLine(onsets([[[58, 70], 24], [[60, 72], 48], [[65, 77]]]))).toEqual([70, 72, 77])
  })

  it('leaves out the notes played under a melody note still held', () => {
    // C5 held for four beats over E4 F4 G4 A4.
    const line = melodyLine(onsets([[[64, 72], 94], [[65]], [[67]], [[69]]]))
    expect(line).toEqual([72, undefined, undefined, undefined])
  })

  it('keeps in the line a note the previous one overlaps, legato', () => {
    // C5 E♭5 D5 C5: E♭5 held past D5 but released before C5 (« Test O & F », 18 Dec.).
    expect(melodyLine(onsets([[[72]], [[75], 58], [[74]], [[72]]]))).toEqual([72, 75, 74, 72])
  })

  it('does not leave a note above the line in the lower voice', () => {
    // A high note after a leap: still the melody.
    expect(melodyLine(onsets([[[70]], [[72]], [[80]], [[58, 70]]]))).toEqual([70, 72, 80, 70])
  })

  it('prefers the louder note when the cues disagree, by its weight', () => {
    // E4 louder than G4 above it: the top note wins by default, the louder one with more weight on velocity.
    const list = onsets([
      [[60, 64, 67], undefined, [50, 70, 60]],
      [[62, 65, 69], undefined, [50, 70, 60]],
    ])
    expect(melodyLine(list)).toEqual([67, 69])
    expect(melodyLine(list, { ...DEFAULT_LINE_WEIGHTS, softer: 2 })).toEqual([64, 65])
  })
})

describe('bassLine', () => {
  it('takes the bottom notes of chords', () => {
    expect(bassLine(onsets([[[36, 48, 55]], [[41, 53, 57]], [[43, 50, 55]]]))).toEqual([36, 41, 43])
  })

  it('leaves out the figuration struck over a bass that still sounds', () => {
    // G♭2 under the pedal, then D♭3 G♭3 G♭3 (« Sursis » m. 2).
    expect(bassLine(onsets([[[42], 96], [[49]], [[54]], [[54]]]))).toEqual([42, undefined, undefined, undefined])
  })

  it('follows a single line whose notes no longer sound', () => {
    expect(bassLine(onsets([[[36]], [[43]], [[51]]]))).toEqual([36, 43, 51])
  })

  it('keeps a note struck below the line', () => {
    // C3 held, then E♭2 under it: the bass goes down there.
    expect(bassLine(onsets([[[48], 96], [[55]], [[39]]]))).toEqual([48, undefined, 39])
  })
})
