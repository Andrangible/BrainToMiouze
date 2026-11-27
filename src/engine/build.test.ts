import { describe, expect, it } from 'vitest'
import { addDynamic, addStaff, createScore, note, triplet, writeMeasure } from './build'
import { buildTestScore } from './fixtures/testScore'
import { isMeasureFull } from './measure'
import { frac } from './model/fraction'

function allIds(score: ReturnType<typeof buildTestScore>): string[] {
  const ids: string[] = []
  for (const staff of score.staves) {
    ids.push(staff.id)
    for (const measure of staff.measures) {
      ids.push(measure.id, ...measure.dynamics.map((d) => d.id))
      for (const event of measure.events) {
        ids.push(event.id)
        if (event.kind === 'note') ids.push(...event.heads.map((h) => h.id))
      }
    }
  }
  ids.push(...score.spanners.map((s) => s.id))
  return ids
}

describe('build', () => {
  it('creates staves full of whole-measure rests', () => {
    const score = createScore({
      title: 'T',
      key: { fifths: 0, mode: 'major' },
      time: { beats: 3, beatType: 4 },
      measureCount: 2,
    })
    const staff = addStaff(score, 'cello')
    expect(staff).toMatchObject({ name: 'Violoncelles', clef: 'bass' })
    expect(staff.measures.map((m) => m.events[0])).toMatchObject([{ fullMeasure: true }, { fullMeasure: true }])
  })

  it('gives tuplet events a shared reference', () => {
    const score = createScore({
      title: 'T',
      key: { fifths: 0, mode: 'major' },
      time: { beats: 1, beatType: 4 },
      measureCount: 1,
    })
    const staff = addStaff(score, 'flute')
    const events = writeMeasure(score, staff, 1, [
      triplet([note('C5', 'eighth'), note('D5', 'eighth'), note('E5', 'eighth')]),
    ])
    expect(new Set(events.map((e) => e.tuplet?.id)).size).toBe(1)
    expect(staff.measures[0].events).toHaveLength(3)
  })

  it('refuses dynamics between onsets and unknown instruments', () => {
    const score = createScore({
      title: 'T',
      key: { fifths: 0, mode: 'major' },
      time: { beats: 4, beatType: 4 },
      measureCount: 1,
    })
    const staff = addStaff(score, 'flute')
    writeMeasure(score, staff, 1, [note('C5', 'half'), note('D5', 'half')])
    expect(() => addDynamic(score, staff, 1, frac(1, 4), 'p')).toThrow(/onset/)
    expect(addDynamic(score, staff, 1, frac(1, 2), 'p').mark).toBe('p')
    expect(() => addStaff(score, 'kazoo')).toThrow(/Unknown instrument/)
  })

  it('builds a test score with unique, deterministic ids and full measures', () => {
    const score = buildTestScore()
    const ids = allIds(score)
    expect(new Set(ids).size).toBe(ids.length)
    expect(ids.every((id) => /^[a-z][0-9]+$/.test(id))).toBe(true)
    expect(allIds(buildTestScore())).toEqual(ids)
    for (const staff of score.staves) {
      staff.measures.forEach((measure, i) => expect(isMeasureFull(measure.events, score.measures[i].time)).toBe(true))
    }
  })
})
