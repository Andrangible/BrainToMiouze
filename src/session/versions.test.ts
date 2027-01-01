import { describe, expect, it } from 'vitest'
import { buildTestScore } from '../engine/fixtures/testScore'
import { runManualCommand } from './manual'
import { newSession, recordCapture, renameSession, type SessionState, undo } from './session'
import { differingMeasures, keptAside, sharedTakes, versionChanges } from './versions'

const erase = (state: SessionState, measure: number) =>
  runManualCommand(
    state,
    { kind: 'delete' },
    { kind: 'range', staffId: state.score.staves[0].id, from: measure, to: measure },
  ).state
const take = (state: SessionState, seconds: number) =>
  recordCapture(state, {
    kind: 'notes',
    duration: seconds,
    notes: [{ midi: 60, start: 0, duration: seconds, confidence: 1 }],
  })

describe('two versions of a project', () => {
  const shared = erase(newSession(renameSession(newSession(buildTestScore()), 'Sursis').score), 1)

  it('tells what each one did since they were the same, and where', () => {
    const here = erase(erase(shared, 2), 3)
    const online = erase(shared, 4)
    const changes = versionChanges(here, online)
    expect(changes.commands).toHaveLength(2)
    expect(changes.measures).toEqual({ from: 2, to: 3 })
    expect(versionChanges(online, here).measures).toEqual({ from: 4, to: 4 })
    expect(differingMeasures(here, online)).toEqual({ from: 2, to: 4 })
    expect(versionChanges(shared, here)).toMatchObject({ commands: [], measures: undefined })
  })

  it('gives no measures rather than wrong ones after an undo of a shared command', () => {
    const changes = versionChanges(undo(shared), shared)
    expect(changes.commands).toEqual(['Annuler'])
    expect(changes.measures).toBeUndefined()
  })

  it('names the version kept aside, in its undo steps too', () => {
    const aside = keptAside(shared, 'Pixel 9 Pro', '1 janv. 10:05')
    expect(aside.score.title).toBe('Sursis (Pixel 9 Pro, 1 janv. 10:05)')
    expect(undo(aside).score.title).toBe(aside.score.title)
  })

  it('a take with the same numbers on the other device is not a shared one', () => {
    const before = take(shared, 2)
    expect(sharedTakes(take(before, 3), take(before, 5))).toEqual(['2:c1'])
  })
})
