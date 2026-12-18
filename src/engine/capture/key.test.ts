import { describe, expect, it } from 'vitest'
import type { Capture } from '../model/types'
import { estimateKey, keyLabel, spellingKey } from './key'

/** A capture of notes a quarter at 75 apart, each held 0.7 of its place. */
function capture(midis: number[]): Capture {
  const step = 0.8
  return {
    id: 'c1',
    kind: 'notes',
    duration: midis.length * step,
    notes: midis.map((midi, i) => ({ midi, start: i * step, duration: step * 0.7, confidence: 1 })),
  }
}

describe('estimateKey', () => {
  it('reads "Vive le vent" in C major, not E minor, whose scale has no F natural', () => {
    // André's take of 18 Dec. 2026: mostly E, then F, D, G and C.
    const tune = [
      64, 64, 64, 64, 64, 64, 64, 67, 60, 62, 64, 65, 65, 65, 65, 65, 64, 64, 64, 64, 62, 62, 64, 62, 67, 64, 64, 64,
      64, 64, 64, 64, 67, 60, 62, 64, 65, 65, 65, 65, 65, 64, 64, 64, 64, 67, 67, 65, 62, 60,
    ]
    const take = capture(tune)
    expect(keyLabel(estimateKey(take)!.key)).toBe('C major')
    expect(spellingKey(take, { fifths: 0, mode: 'major' })).toEqual({ fifths: 0, mode: 'major' })
  })

  it('still finds a key with black keys', () => {
    // Ab major scale up and down, with the tonic held at both ends.
    const take = capture([68, 68, 70, 72, 73, 75, 77, 79, 80, 79, 77, 75, 73, 72, 70, 68, 68])
    expect(keyLabel(estimateKey(take)!.key)).toBe('Ab major')
  })
})
