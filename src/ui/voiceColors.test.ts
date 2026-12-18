import { describe, expect, it } from 'vitest'
import { buildTestScore } from '../engine/fixtures/testScore'
import { measureVoices } from '../engine/voices'
import { loadColorMode, nextColorMode, saveColorMode, voiceIds } from './voiceColors'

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

  it('cycles through three states, kept in the browser', () => {
    expect(nextColorMode('changes')).toBe('voices')
    expect(nextColorMode('voices')).toBe('plain')
    expect(nextColorMode('plain')).toBe('changes')
    const store = new Map<string, string>()
    const storage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => store.set(key, value),
    }
    expect(loadColorMode(storage)).toBe('changes')
    // The on/off toggle of the first version.
    store.set('btm.voiceColors', '1')
    expect(loadColorMode(storage)).toBe('voices')
    saveColorMode('plain', storage)
    expect(loadColorMode(storage)).toBe('plain')
    store.set('btm.scoreColors', 'rainbow')
    expect(loadColorMode(storage)).toBe('voices')
    expect(loadColorMode(undefined)).toBe('changes')
  })
})
