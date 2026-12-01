import { describe, expect, it } from 'vitest'
import { createEmptyScore } from './empty'
import { buildTestScore } from './fixtures/testScore'
import { addStaff } from './ops/addStaff'
import { setKeyTime } from './ops/setKeyTime'
import { keyName, lastWrittenMeasure, scoreView, viewRange } from './scoreView'
import { ensureMeasureCount } from './ops/timeline'

describe('scoreView', () => {
  it('describes an empty score', () => {
    expect(scoreView(createEmptyScore())).toBe(
      'Score "Sans titre": 1 measure(s), 0 staff/staves.\nKey and time: m1: C major (0), 4/4\nStaves: none yet (add staves before writing notes).',
    )
  })

  it('names keys', () => {
    expect(keyName({ fifths: -3, mode: 'minor' })).toBe('C minor (-3: Bb Eb Ab)')
    expect(keyName({ fifths: 2, mode: 'major' })).toBe('D major (+2: F# C#)')
  })

  it('shows the test score compactly', () => {
    expect(scoreView(buildTestScore())).toMatchSnapshot()
  })

  it('limits the range and can show ids', () => {
    const view = scoreView(buildTestScore(), { from: 2, to: 2, withIds: true })
    expect(view).toContain('Showing measures 2–2 of 4.')
    expect(view).toMatch(/p1 m2: G5w#n\d+ \|/)
    expect(view).not.toContain('m3:')
  })

  it('groups key and time runs', () => {
    const score = createEmptyScore()
    addStaff(score, { instrument: 'flute' })
    score.measures.push(
      { ...score.measures[0] },
      { key: { fifths: -3, mode: 'minor' }, time: { beats: 3, beatType: 4 } },
    )
    for (const staff of score.staves) staff.measures.push(staff.measures[0], staff.measures[0])
    setKeyTime(score, { key: { tonic: 'G', mode: 'major' } })
    expect(scoreView(score)).toContain('Key and time: m1–2: G major (+1: F#), 4/4; m3: C minor (-3: Bb Eb Ab), 3/4')
  })

  it('limits long scores to the last measures and the focus', () => {
    const score = createEmptyScore()
    addStaff(score, { instrument: 'flute' })
    expect(viewRange(score)).toEqual({ from: 1, to: 1 })
    ensureMeasureCount(score, 40)
    expect(viewRange(score)).toEqual({ from: 25, to: 40 })
    expect(viewRange(score, { from: 3, to: 4 })).toEqual({ from: 3, to: 40 })
    expect(lastWrittenMeasure(score.staves[0])).toBe(0)
  })
})
