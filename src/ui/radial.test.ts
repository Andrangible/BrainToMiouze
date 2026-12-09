import { describe, expect, it } from 'vitest'
import { DEFAULT_PREFS, initialNudgeValue, loadRadialPrefs, radialItems } from './radial'

const storage = (value: unknown) => ({ getItem: () => JSON.stringify(value) })

describe('radial menu', () => {
  it('offers insert or overwrite in every sub-menu that changes a length', () => {
    for (const level of ['note', 'rest', 'duration', 'nudge'] as const) {
      const mode = radialItems(level, DEFAULT_PREFS).find((item) => item.key === 'mode')
      expect(mode?.toggle).toBeDefined()
    }
    const note = radialItems('note', DEFAULT_PREFS)
    expect(note.find((item) => item.key === 'quarter')?.action).toMatchObject({ kind: 'insert', mode: 'insert' })
    const toggled = note.find((item) => item.key === 'mode')!.toggle!
    expect(toggled.modes).toEqual({ insert: 'overwrite', duration: 'overwrite', nudge: 'overwrite' })
    expect(radialItems('note', toggled).find((item) => item.key === 'half')?.action).toMatchObject({
      mode: 'overwrite',
    })
    // Each sub-menu keeps its own mode.
    expect(radialItems('duration', toggled).find((item) => item.key === 'dot')?.action).toEqual({
      kind: 'dot',
      mode: 'overwrite',
    })
  })

  it('nudges by the value of the first selected note, which a tap cycles through the note values', () => {
    let value = initialNudgeValue({ rests: false, first: 'eighth' })
    expect(initialNudgeValue(undefined)).toBe('quarter')
    const seen: string[] = []
    for (let i = 0; i < 6; i++) {
      const items = radialItems('nudge', DEFAULT_PREFS, { rests: false }, value)
      seen.push(value)
      expect(items.find((item) => item.key === 'nudge-later')?.action).toEqual({
        kind: 'nudge',
        direction: 1,
        value,
        mode: 'overwrite',
      })
      value = items.find((item) => item.key === 'nudge-value')!.cycle!
    }
    expect(seen).toEqual(['eighth', '16th', 'whole', 'half', 'quarter', 'eighth'])
    // Without a value given, the first value of the selection.
    expect(radialItems('nudge', DEFAULT_PREFS, { rests: true, first: 'half' })[1].action).toMatchObject({
      value: 'half',
    })
  })

  it('has no way back in the ring: the center of a sub-menu is its parent', () => {
    for (const level of ['pitch', 'note', 'rest', 'duration', 'nudge'] as const) {
      expect(radialItems(level, DEFAULT_PREFS).map((item) => item.key)).not.toContain('back')
    }
  })

  it('loads the saved choices, and ignores what it does not know', () => {
    expect(loadRadialPrefs(storage({ where: 'before', modes: { duration: 'insert' }, nudgeValue: 'eighth' }))).toEqual({
      ...DEFAULT_PREFS,
      where: 'before',
      modes: { ...DEFAULT_PREFS.modes, duration: 'insert' },
    })
    expect(loadRadialPrefs(storage({ modes: { insert: 'sideways' }, value: 7 }))).toEqual(DEFAULT_PREFS)
    expect(loadRadialPrefs({ getItem: () => '{oops' })).toEqual(DEFAULT_PREFS)
  })
})
