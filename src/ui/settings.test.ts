import { describe, expect, it } from 'vitest'
import { clampTempo, recordingSettings, type StoredSettings } from './settings'

describe('recording tempo', () => {
  const stored = (recording?: object): StoredSettings => ({ active: 'claude', byKind: {}, recording }) as StoredSettings

  it('defaults to quarter = 90 for settings saved before the tempo', () => {
    expect(recordingSettings(stored({ countIn: true })).tempo).toBe(90)
    expect(recordingSettings(stored()).tempo).toBe(90)
  })

  it('keeps the tempo within range, in whole beats', () => {
    expect(recordingSettings(stored({ tempo: 400 })).tempo).toBe(208)
    expect(clampTempo(12)).toBe(40)
    expect(clampTempo(96.6)).toBe(97)
    expect(clampTempo(Number.NaN)).toBe(90)
  })
})
