import { describe, expect, it } from 'vitest'
import { addInstrument, createScore, note, writeMeasure } from '../build'
import { addCapture } from '../ops/captures'
import { locateCapture, locateText } from './locate'
import { performance } from './performance'

function score() {
  const result = createScore({
    title: 'Où',
    key: { fifths: 0, mode: 'major' },
    time: { beats: 4, beatType: 4 },
    measureCount: 2,
  })
  const [right, left] = addInstrument(result, 'piano')
  writeMeasure(result, right, 1, [
    note('E5', 'quarter'),
    note('D5', 'quarter'),
    note('C5', 'quarter'),
    note('D5', 'quarter'),
  ])
  writeMeasure(result, right, 2, [note('E5', 'quarter'), note('E5', 'quarter'), note('E5', 'half')])
  writeMeasure(result, left, 1, [note(['C3', 'G3'], 'whole')])
  return { score: result, right }
}

const headIds = (staff: ReturnType<typeof score>['right'], measure: number, indexes: number[]) =>
  indexes.map((index) => {
    const event = staff.measures[measure - 1].events[index]
    return event.kind === 'note' ? event.heads[0].id : ''
  })

describe('locateCapture', () => {
  it('finds the notes played to point at them, with their ids', () => {
    const { score: result, right } = score()
    const capture = addCapture(result, performance('D5e C5e D5e E5e'))
    const [match] = locateCapture(result, capture)
    expect(match).toMatchObject({ staffId: right.id, measures: [1, 2], found: 4, total: 4, octaves: 0, voices: [1] })
    expect(match.ids).toEqual([...headIds(right, 1, [1, 2, 3]), ...headIds(right, 2, [0])])
    expect(locateText(result, capture)).toMatch(
      /^Already in the score .*: p1 m1–2, 4 of 4 played notes, in voice\(s\) 1: /,
    )
  })

  it('finds them an octave away and says so', () => {
    const { score: result } = score()
    const capture = addCapture(result, performance('D4e C4e D4e E4e'))
    expect(locateCapture(result, capture)[0]).toMatchObject({ found: 4, octaves: 1 })
    expect(locateText(result, capture)).toContain('1 octave(s) higher in the score')
  })

  it('says nothing for notes that are not there, or a capture too short', () => {
    const { score: result } = score()
    expect(locateText(result, addCapture(result, performance('F#4e Bb4e Ab4e G#4e')))).toBeUndefined()
    expect(locateText(result, addCapture(result, performance('D5e C5e')))).toBeUndefined()
  })
})
