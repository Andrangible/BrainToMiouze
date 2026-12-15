import { describe, expect, it } from 'vitest'
import { createEmptyScore } from '../empty'
import { isMeasureFull } from '../measure'
import { formatPitch } from '../model/pitch'
import type { Event, NoteEvent, Score } from '../model/types'
import { addStaff } from './addStaff'
import { EngineError } from './errors'
import { insertNotes } from './insertNotes'
import { insertPattern } from './insertPattern'
import { setKeyTime } from './setKeyTime'

function setup(): Score {
  const score = createEmptyScore()
  addStaff(score, { instrument: 'flute' })
  addStaff(score, { instrument: 'cello' })
  return score
}

/** Compact description of a measure: "G5/whole~ r/quarter …". */
function show(score: Score, staffIndex: number, measure: number): string {
  return score.staves[staffIndex].measures[measure - 1].events
    .map((event: Event) => {
      if (event.kind === 'rest') return event.fullMeasure ? 'R' : `r/${event.value}`
      const pitches = event.heads.map((h) => formatPitch(h.pitch)).join('+')
      const tie = event.heads.some((h) => h.tieToNext) ? '~' : ''
      const tuplet = event.tuplet ? '(3)' : ''
      return `${pitches}/${event.value}${'.'.repeat(event.dots)}${tuplet}${tie}`
    })
    .join(' ')
}

function expectAllMeasuresFull(score: Score): void {
  for (const staff of score.staves) {
    expect(staff.measures).toHaveLength(score.measures.length)
    staff.measures.forEach((m, i) => expect(isMeasureFull(m.events, score.measures[i].time)).toBe(true))
  }
}

describe('addStaff', () => {
  it('adds staves with instrument defaults and fills existing measures', () => {
    const score = createEmptyScore()
    const result = addStaff(score, { instrument: 'viola' })
    expect(result.staff).toMatchObject({ name: 'Altos', clef: 'alto' })
    expect(result.staff.measures).toHaveLength(1)
    expect(addStaff(score, { instrument: 'violin', name: 'Violons I' }).staff.name).toBe('Violons I')
  })
})

describe('setKeyTime', () => {
  it('sets C minor and 4/4 (corpus 1)', () => {
    const score = setup()
    setKeyTime(score, { key: { tonic: 'C', mode: 'minor' }, time: { beats: 4, beatType: 4 } })
    expect(score.measures[0]).toEqual({ key: { fifths: -3, mode: 'minor' }, time: { beats: 4, beatType: 4 } })
  })

  it('applies up to the next change and to new measures', () => {
    const score = setup()
    insertNotes(score, {
      staff: 'p1',
      measure: 1,
      notes: [
        { pitch: 'C5', duration: 'whole' },
        { pitch: 'D5', duration: 'whole' },
        { pitch: 'E5', duration: 'whole' },
      ],
    })
    setKeyTime(score, { measure: 3, key: { tonic: 'G', mode: 'major' } })
    setKeyTime(score, { key: { tonic: 'Eb', mode: 'major' } })
    expect(score.measures.map((m) => m.key.fifths)).toEqual([-3, -3, 1])
    insertNotes(score, { staff: 'p1', measure: 4, notes: [{ pitch: 'C5', duration: 'whole' }] })
    expect(score.measures[3].key.fifths).toBe(1)
  })

  it('refits measures to a new time signature', () => {
    const score = setup()
    insertNotes(score, { staff: 'flute', measure: 1, notes: [{ pitch: 'C5', duration: 'half' }] })
    setKeyTime(score, { time: { beats: 3, beatType: 4 } })
    expect(show(score, 0, 1)).toBe('C5/half r/quarter')
    expect(show(score, 1, 1)).toBe('R')
    expect(() => setKeyTime(score, { time: { beats: 1, beatType: 4 } })).toThrow(/no longer fit/)
  })

  it('names the later measures that keep their own time, and says when nothing changed', () => {
    const score = setup()
    insertNotes(score, {
      staff: 'flute',
      measure: 1,
      notes: Array.from({ length: 6 }, () => ({ pitch: 'C5', duration: 'whole' })),
    })
    // Only the first quarter of each measure keeps a note, so that every measure fits 2/4.
    for (let m = 1; m <= 6; m++) {
      insertNotes(score, {
        staff: 'flute',
        measure: m,
        notes: [
          { pitch: 'C5', duration: 'quarter' },
          { rest: true, duration: 'half' },
          { rest: true, duration: 'quarter' },
        ],
      })
    }
    setKeyTime(score, { measure: 3, time: { beats: 3, beatType: 4 } })
    setKeyTime(score, { measure: 4, time: { beats: 2, beatType: 4 } })
    setKeyTime(score, { measure: 6, time: { beats: 3, beatType: 4 } })
    const first = setKeyTime(score, { time: { beats: 4, beatType: 4 } })
    expect(first.summary).toMatch(/^Nothing changed: from measure 1 the score already has this time/)
    expect(first.summary).toContain('Later measures keep their own time m3 3/4, m4–5 2/4, m6 3/4')
    expect(first.summary).toContain('delete its measures first')
    const set = setKeyTime(score, { measure: 3, time: { beats: 4, beatType: 4 } })
    expect(set.summary).toMatch(/^Set time 4\/4 from measure 3\. Later measures keep their own time m4–5 2\/4/)
    expect(setKeyTime(score, { measure: 6, key: { tonic: 'D', mode: 'major' } }).summary).toBe(
      'Set key D major (2 fifths) from measure 6',
    )
  })

  it('rejects invalid keys and times', () => {
    const score = setup()
    expect(() => setKeyTime(score, { key: { tonic: 'H', mode: 'major' } })).toThrow(EngineError)
    expect(() => setKeyTime(score, { key: { tonic: 'G#', mode: 'major' } })).toThrow(/enharmonic/)
    expect(() => setKeyTime(score, { time: { beats: 4, beatType: 3 } })).toThrow(/Invalid time/)
    expect(() => setKeyTime(score, {})).toThrow(/Give a key/)
  })
})

describe('insertNotes', () => {
  it('writes notes and completes the measure with rests', () => {
    const score = setup()
    const result = insertNotes(score, {
      staff: 'Violoncelles',
      measure: 1,
      notes: ['C3', 'D3', 'Eb3'].map((pitch) => ({ pitch, duration: 'quarter' as const })),
    })
    expect(show(score, 1, 1)).toBe('C3/quarter D3/quarter Eb3/quarter r/quarter')
    expect(result.changedIds).toHaveLength(3)
    expectAllMeasuresFull(score)
  })

  it('splits notes across barlines with ties and extends every staff (corpus 3)', () => {
    const score = setup()
    insertNotes(score, {
      staff: 'p1',
      measure: 1,
      notes: [
        { pitch: 'G5', duration: 'whole', tie: true, ornament: { type: 'trill' } },
        { pitch: 'G5', duration: 'whole' },
      ],
    })
    expect(score.measures).toHaveLength(2)
    expect(show(score, 0, 1)).toBe('G5/whole~')
    expect(show(score, 0, 2)).toBe('G5/whole')
    expect(show(score, 1, 2)).toBe('R')
    const first = score.staves[0].measures[0].events[0] as NoteEvent
    expect(first.ornament).toEqual({ type: 'trill', lineEnd: score.staves[0].measures[1].events[0].id })

    insertNotes(score, {
      staff: 'p1',
      measure: 2,
      beat: 4,
      notes: [{ pitch: 'A5', duration: 'half', ornament: { type: 'trill' } }],
    })
    expect(show(score, 0, 2)).toBe('r/half r/quarter A5/quarter~')
    expect(show(score, 0, 3)).toBe('A5/quarter r/quarter r/half')
    const trill = score.staves[0].measures[1].events[2] as NoteEvent
    expect(trill.ornament?.type === 'trill' && trill.ornament.lineEnd).toBe(score.staves[0].measures[2].events[0].id)
    // The first trill line ended on a note that was overwritten.
    expect(first.ornament).toEqual({ type: 'trill' })
    expectAllMeasuresFull(score)
  })

  it('overwrites part of a measure and keeps the rest', () => {
    const score = setup()
    insertNotes(score, {
      staff: 'p1',
      measure: 1,
      notes: ['C5', 'D5', 'E5', 'F5'].map((pitch) => ({ pitch, duration: 'quarter' as const })),
    })
    insertNotes(score, { staff: 'p1', measure: 1, beat: 2, notes: [{ chord: ['G5', 'B5'], duration: 'eighth' }] })
    expect(show(score, 0, 1)).toBe('C5/quarter G5+B5/eighth r/eighth E5/quarter F5/quarter')
    insertNotes(score, { staff: 'p1', measure: 1, beat: 1.5, notes: [{ pitch: 'A5', duration: 'quarter' }] })
    expect(show(score, 0, 1)).toBe('r/eighth A5/quarter r/eighth E5/quarter F5/quarter')
  })

  it('collapses a measure of rests into a whole-measure rest', () => {
    const score = setup()
    insertNotes(score, { staff: 'p1', measure: 1, notes: [{ pitch: 'C5', duration: 'half' }] })
    insertNotes(score, { staff: 'p1', measure: 1, notes: [{ rest: true, duration: 'half' }] })
    expect(show(score, 0, 1)).toBe('R')
  })

  it('reads a tuplet 1:1 as no tuplet (Haiku wrote one, 10 Dec. 2026)', () => {
    const score = setup()
    insertNotes(score, {
      staff: 'Violoncelles',
      measure: 1,
      notes: [
        { pitch: 'C3', duration: 'half', tuplet: { actual: 1, normal: 1 } },
        { pitch: 'D3', duration: 'half', tuplet: { actual: 1, normal: 1 } },
      ],
    })
    expect(show(score, 1, 1)).toBe('C3/half D3/half')
  })

  it('groups tuplets and rejects incomplete or cut ones', () => {
    const score = setup()
    insertNotes(score, {
      staff: 'p1',
      measure: 1,
      notes: [
        { pitch: 'C5', duration: 'quarter', tuplet: { actual: 3, normal: 2 } },
        { pitch: 'D5', duration: 'eighth', tuplet: { actual: 3, normal: 2 } },
        { pitch: 'E5', duration: 'eighth', tuplet: { actual: 3, normal: 2 } },
        { pitch: 'F5', duration: 'eighth', tuplet: { actual: 3, normal: 2 } },
        { pitch: 'G5', duration: 'eighth', tuplet: { actual: 3, normal: 2 } },
      ],
    })
    const events = score.staves[0].measures[0].events
    expect(events[0].tuplet?.id).toBe(events[1].tuplet?.id)
    expect(events[2].tuplet?.id).not.toBe(events[1].tuplet?.id)
    expect(events[2].tuplet?.id).toBe(events[4].tuplet?.id)
    expect(() =>
      insertNotes(score, {
        staff: 'p1',
        measure: 1,
        notes: [{ pitch: 'C5', duration: 'eighth', tuplet: { actual: 3, normal: 2 } }],
      }),
    ).toThrow(/Incomplete/)
    // Overwriting part of a tuplet while keeping its other notes is refused.
    expect(() =>
      insertNotes(score, { staff: 'p1', measure: 1, beat: 1.25, notes: [{ pitch: 'C5', duration: '16th' }] }),
    ).toThrow(/cuts a tuplet/)
    expect(() =>
      insertNotes(score, {
        staff: 'p1',
        measure: 1,
        beat: 4,
        notes: Array.from({ length: 3 }, () => ({
          pitch: 'C5',
          duration: 'quarter' as const,
          tuplet: { actual: 3, normal: 2 },
        })),
      }),
    ).toThrow(/crosses the barline/)
  })

  it('places pitches without octave near the instrument center, then near the previous note', () => {
    const score = setup()
    insertNotes(score, {
      staff: 'cello',
      measure: 1,
      notes: [
        { pitch: 'G', duration: 'half' },
        { pitch: 'Eb', duration: 'half' },
      ],
    })
    // G2 is the G closest to C3; Eb then goes down by a third, not up by a sixth.
    expect(show(score, 1, 1)).toBe('G2/half Eb2/half')
    // « sol fa mib ré » goes down by step from the G closest to the center.
    insertNotes(score, {
      staff: 'cello',
      measure: 2,
      notes: ['G', 'F', 'Eb', 'D'].map((pitch) => ({ pitch, duration: 'quarter' as const })),
    })
    expect(show(score, 1, 2)).toBe('G2/quarter F2/quarter Eb2/quarter D2/quarter')
    insertNotes(score, {
      staff: 'flute',
      measure: 1,
      notes: [{ pitch: 'G', duration: 'whole', ornament: { type: 'trill', auxiliary: 'A' } }],
    })
    const trill = score.staves[0].measures[0].events[0] as NoteEvent
    expect(formatPitch(trill.heads[0].pitch)).toBe('G4')
    expect(trill.ornament?.type === 'trill' && formatPitch(trill.ornament.auxiliary!)).toBe('A4')
  })

  it('reports errors the LLM can act on, and range warnings', () => {
    const score = setup()
    expect(() =>
      insertNotes(score, { staff: 'oboe', measure: 1, notes: [{ pitch: 'C5', duration: 'whole' }] }),
    ).toThrow(/Unknown staff "oboe". Staves: p1 "Flûte" \(flute\), p\d+ "Violoncelles" \(cello\)/)
    expect(() => insertNotes(score, { staff: 'p1', measure: 3, notes: [{ pitch: 'C5', duration: 'whole' }] })).toThrow(
      /Measure 3 does not exist.*measure 2 to extend/,
    )
    expect(() =>
      insertNotes(score, { staff: 'p1', measure: 1, beat: 5, notes: [{ pitch: 'C5', duration: 'whole' }] }),
    ).toThrow(/beyond the end/)
    expect(() => insertNotes(score, { staff: 'p1', measure: 1, notes: [{ pitch: 'X9', duration: 'whole' }] })).toThrow(
      /Invalid pitch/,
    )
    expect(() => insertNotes(score, { staff: 'p1', measure: 1, notes: [{ duration: 'whole' }] })).toThrow(/no pitch/)
    const extreme = insertNotes(score, { staff: 'p1', measure: 1, notes: [{ pitch: 'C7', duration: 'whole' }] })
    expect(extreme.warnings).toEqual([expect.stringMatching(/C7 in the extreme register \(comfortable C4–A6\)/)])
    const outside = insertNotes(score, { staff: 'p1', measure: 1, notes: [{ pitch: 'E7', duration: 'whole' }] })
    expect(outside.warnings).toEqual([expect.stringMatching(/E7 out of range \(C4–D7\): not playable/)])
  })
})

describe('insertPattern', () => {
  it('writes eighth-note triplet arpeggios in the central register (corpus 2)', () => {
    const score = setup()
    setKeyTime(score, { key: { tonic: 'C', mode: 'minor' }, time: { beats: 4, beatType: 4 } })
    const result = insertPattern(score, {
      staff: 'violoncelles',
      measures: { from: 1, to: 2 },
      pitches: ['C', 'Eb', 'G'],
      pattern: 'up',
      rhythm: 'eighth_triplet',
    })
    expect(score.measures).toHaveLength(2)
    expect(show(score, 1, 1)).toBe(Array(4).fill('C3/eighth(3) Eb3/eighth(3) G3/eighth(3)').join(' '))
    expect(show(score, 1, 2)).toBe(show(score, 1, 1))
    const tuplets = score.staves[1].measures[0].events.map((e) => e.tuplet!.id)
    expect(new Set(tuplets).size).toBe(4)
    expect(result.changedIds).toHaveLength(24)
    expect(show(score, 0, 2)).toBe('R')
    expectAllMeasuresFull(score)
  })

  it('orders pitches and honours the octave', () => {
    const score = setup()
    insertPattern(score, {
      staff: 'p1',
      measures: { from: 1, to: 1 },
      pitches: ['G', 'C', 'E'],
      pattern: 'up_down',
      rhythm: 'eighth',
      octave: 5,
    })
    expect(show(score, 0, 1)).toBe('G5/eighth C6/eighth E6/eighth C6/eighth G5/eighth C6/eighth E6/eighth C6/eighth')
    insertPattern(score, {
      staff: 'p1',
      measures: { from: 1, to: 1 },
      pitches: ['C5', 'E5', 'G5'],
      pattern: 'down',
      rhythm: 'half',
    })
    expect(show(score, 0, 1)).toBe('G5/half E5/half')
  })

  it('refuses rhythms that do not fill the measure', () => {
    const score = setup()
    setKeyTime(score, { time: { beats: 3, beatType: 4 } })
    expect(() =>
      insertPattern(score, { staff: 'p1', measures: { from: 1, to: 1 }, pitches: ['C'], rhythm: 'quarter_triplet' }),
    ).toThrow(/does not fill measure 1/)
    expect(() =>
      insertPattern(score, { staff: 'p1', measures: { from: 2, to: 1 }, pitches: ['C'], rhythm: 'quarter' }),
    ).toThrow(/Invalid measure range/)
  })
})
