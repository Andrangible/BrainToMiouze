import { describe, expect, it } from 'vitest'
import { buildTestScore } from '../fixtures/testScore'
import { EngineError } from './errors'
import { resolveSelection } from './selection'

describe('resolveSelection', () => {
  it('accepts note ids copied from the score view with their pitch', () => {
    const score = buildTestScore()
    const head = score.staves[0].measures[0].events.find((event) => event.kind === 'note')!
    const id = head.kind === 'note' ? head.heads[0].id : ''
    for (const written of [id, `#${id}`, `G5#${id}`]) {
      expect(resolveSelection(score, { notes: [written] }).events[0].event.id).toBe(head.id)
    }
    expect(() => resolveSelection(score, { notes: ['n99999'] })).toThrow(EngineError)
  })
})
