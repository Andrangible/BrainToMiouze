import { describe, expect, it } from 'vitest'
import { clampTempo, modelLabel, quickModels, recordingSettings, type StoredSettings, withModel } from './settings'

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

describe('quick models', () => {
  const claude = (model = ''): StoredSettings =>
    ({ active: 'claude', byKind: { claude: { apiKey: 'k', model } } }) as unknown as StoredSettings
  const names = (stored: StoredSettings) => quickModels(stored).map((m) => `${m.label}${m.current ? '*' : ''}`)

  it('offers the newest of each family of Claude, the default one in use', () => {
    expect(names(claude())).toEqual(['Haiku 5.5*', 'Sonnet 5.6', 'Opus 5.6'])
    expect(names(claude('claude-opus-5-5'))).toEqual(['Haiku 5.5', 'Sonnet 5.6', 'Opus 5.6', 'Opus 5.5*'])
  })

  it('adds the providers already set up, and switches to them and back without losing a key', () => {
    const stored = claude()
    stored.byKind.gemini = { apiKey: 'g', model: 'gemini-x' } as never
    stored.byKind.openai = { apiKey: '', model: '' } as never
    expect(names(stored)).toEqual(['Haiku 5.5*', 'Sonnet 5.6', 'Opus 5.6', 'gemini-x'])
    const gemini = withModel(stored, quickModels(stored)[3])
    expect(names(gemini)).toEqual(['Haiku 5.5', 'Sonnet 5.6', 'Opus 5.6', 'gemini-x*'])
    const sonnet = withModel(gemini, quickModels(gemini)[1])
    expect(names(sonnet)[1]).toBe('Sonnet 5.6*')
    expect(sonnet.byKind.claude?.apiKey).toBe('k')
    expect(sonnet.byKind.gemini?.apiKey).toBe('g')
  })

  it('names the models of Claude', () => {
    expect(modelLabel('claude-haiku-5-5')).toBe('Haiku 5.5')
    expect(modelLabel('claude-opus-5-20260101')).toBe('Opus 5')
    expect(modelLabel('gemini-3.5-flash')).toBe('gemini-3.5-flash')
  })
})
