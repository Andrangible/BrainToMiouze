import { describe, expect, it } from 'vitest'
import { buildTestScore } from '../engine/fixtures/testScore'
import { measureVoices } from '../engine/voices'
import { loadVoiceColors, saveVoiceColors, voiceIds } from './voiceColors'

describe('voices in colors', () => {
  it('lists the note heads and rests of voices 2 to 4, not those of voice 1', () => {
    const score = buildTestScore()
    const ids = voiceIds(score)
    const voice2 = score.staves.flatMap((staff) => staff.measures.flatMap((measure) => measureVoices(measure)[1] ?? []))
    expect(voice2.length).toBeGreaterThan(0)
    const expected = voice2.flatMap((event) => (event.kind === 'rest' ? [event.id] : event.heads.map((h) => h.id)))
    expect(ids[2]).toEqual(expected)
    expect(Object.keys(ids)).toEqual(['2'])
    const voice1 = score.staves[0].measures[0].events[0]
    const voice1Id = voice1.kind === 'rest' ? voice1.id : voice1.heads[0].id
    expect(ids[2]).not.toContain(voice1Id)
  })

  it('keeps the choice in the browser', () => {
    const store = new Map<string, string>()
    const storage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (k: string, v: string) => store.set(k, v),
    }
    expect(loadVoiceColors(storage)).toBe(false)
    saveVoiceColors(true, storage)
    expect(loadVoiceColors(storage)).toBe(true)
    saveVoiceColors(false, storage)
    expect(loadVoiceColors(storage)).toBe(false)
    expect(loadVoiceColors(undefined)).toBe(false)
  })
})
