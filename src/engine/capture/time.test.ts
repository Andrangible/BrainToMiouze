import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { captureView } from '../captureView'
import { createEmptyScore } from '../empty'
import type { CaptureData, Score } from '../model/types'
import { addStaff } from '../ops/addStaff'
import { addCapture, soundingNotes } from '../ops/captures'
import { insertCapture } from '../ops/insertCapture'
import { setKeyTime } from '../ops/setKeyTime'
import { validateScore } from '../validate'
import { QUARTER } from './meter'
import { groupOnsets } from './chords'
import { performance } from './performance'
import { trackMeasures } from './beats'
import { estimateTimeOf, readingLabel, type TimeEstimate } from './time'

/** Human timing, in ms, irregular over 25 notes. */
const JITTER = [0, 25, -30, 15, -20, 30, -10, 20, -25, 5, 20, -15, 10, -5, 30, -20, 0, 15, -30, 25, -10, 10, 20, -25, 5]
const repeat = (text: string, times: number) => Array(times).fill(text).join(' ')

function estimate(data: CaptureData): TimeEstimate | undefined {
  return estimateTimeOf(groupOnsets(soundingNotes({ id: 'c1', ...data })))
}

const labels = (result: TimeEstimate | undefined) => result?.readings.map(readingLabel)

describe('likely time of a take', () => {
  it('reads a waltz in 3/4, its beats as the pulse', () => {
    const waltz = performance(repeat('C3q <E4 G4>q <E4 G4>q G2q <D4 F4>q <D4 F4>q', 6), { qpm: 140, jitter: JITTER })
    const result = estimate(waltz)!
    expect(result.clear).toBe(true)
    expect(result.readings[0]).toMatchObject({ beats: 3, beatType: 4, pulses: 3 })
    expect(Math.round(result.readings[0].qpm / 10)).toBe(14)
  })

  it('reads eighths grouped by two as 3/4, by three as 6/8', () => {
    const waltz = performance(repeat('C3e G3e <E4 C5>e G3e <E4 C5>e G3e G2e G3e <D4 B4>e G3e <D4 B4>e G3e', 6), {
      qpm: 80,
      jitter: JITTER,
    })
    expect(labels(estimate(waltz))?.[0]).toBe('3/4 (quarter ≈ 80)')
    const sixEight = performance(repeat('<C3 E4>e G4e C5e <G3 B4>e G4e D4e', 8), { qpm: 60, jitter: JITTER })
    expect(estimate(sixEight)?.clear).toBe(true)
    expect(labels(estimate(sixEight))?.[0]).toBe('6/8 (dotted quarter ≈ 40)')
  })

  it('reads a barcarolle whose pulse is the dotted quarter in 6/8', () => {
    const barcarolle = performance(repeat('<C3 E4>q G3e <E4 C4>q G3e <G2 D4>q G3e <F4 B3>q G3e', 6), {
      qpm: 70,
      jitter: JITTER,
    })
    expect(estimate(barcarolle)).toMatchObject({ clear: true, readings: [{ beats: 6, beatType: 8, pulses: 2 }] })
  })

  it('reads 4/4 from a bass every measure and from Alberti eighths', () => {
    const melody = performance(repeat('<C3 E4>q D4e E4e <G3 F4>q E4q <A2 C4>h <E3 G4>h', 6), {
      qpm: 90,
      jitter: JITTER,
    })
    expect(labels(estimate(melody))).toEqual(['4/4 (quarter ≈ 90)'])
    const alberti = performance(repeat('C3e G3e E3e G3e C3e G3e E3e G3e G2e G3e D3e G3e G2e G3e D3e G3e', 4), {
      qpm: 100,
      jitter: JITTER,
    })
    expect(estimate(alberti)).toMatchObject({ clear: true, readings: [{ beats: 4, beatType: 4 }] })
  })

  it('is unclear when phrases of three and four beats alternate, and offers both lengths of 3/4', () => {
    const mixed = performance(repeat('<C3 E4>q G4q E4q <G2 D4>q F4q D4q B3q', 6), { qpm: 100, jitter: JITTER })
    const result = estimate(mixed)!
    expect(result.clear).toBe(false)
    expect(labels(result)).toEqual([
      '3/4 (quarter ≈ 100)',
      '3/4 (quarter ≈ 50)',
      '6/8 (dotted quarter ≈ 33)',
      '4/4 (quarter ≈ 100)',
    ])
  })

  it('says nothing about a short take', () => {
    expect(estimate(performance('C4q D4q E4q F4q G4q A4q B4q C5q', { qpm: 90 }))).toBeUndefined()
  })
})

describe('time of a written capture', () => {
  function pianoScore(time?: [number, number]): Score {
    const score = createEmptyScore()
    addStaff(score, { instrument: 'piano' })
    if (time) setKeyTime(score, { time: { beats: time[0], beatType: time[1] } })
    return score
  }

  it('shows the likely time, and the default reading in it on a score without notes', () => {
    const score = pianoScore()
    addCapture(
      score,
      performance(repeat('C3q <E4 G4>q <E4 G4>q G2q <D4 F4>q <D4 F4>q', 6), { qpm: 140, jitter: JITTER }),
    )
    const view = captureView(score)
    expect(view).toContain('likely time 3/4 (quarter ≈ 140), or 6/8 (dotted quarter ≈ 47)')
    expect(view).toContain('Default reading (grid auto, 3/4,')
  })

  it('reads the pulse of a 6/8 as dotted quarters when the score is in 6/8', () => {
    const score = pianoScore([6, 8])
    addCapture(
      score,
      performance(repeat('<C3 E4>q G3e <E4 C4>q G3e <G2 D4>q G3e <F4 B3>q G3e', 6), { qpm: 70, jitter: JITTER }),
    )
    insertCapture(score, { capture: 'c1', staff: score.staves[0].id, measure: 1, grid: 'auto', keep: 'both' })
    expect(validateScore(score)).toEqual([])
    // Six times two measures (12 with a pulse of quarter notes: measures of three dotted quarters).
    expect(score.measures).toHaveLength(12)
  })

  it('takes the length of the measures from a given tempo, still following the beats', () => {
    // A waltz at quarter = 140, read at 70: one measure of 3/4 for two of the waltz.
    const score = pianoScore([3, 4])
    addCapture(
      score,
      performance(repeat('C3q <E4 G4>q <E4 G4>q G2q <D4 F4>q <D4 F4>q', 6), { qpm: 140, jitter: JITTER }),
    )
    const result = insertCapture(score, {
      capture: 'c1',
      staff: score.staves[0].id,
      measure: 1,
      grid: 'auto',
      keep: 'both',
      tempo: 70,
    })
    expect(score.measures).toHaveLength(6)
    expect(result.summary).toMatch(/quarter (= (69|7\d) \(given\)|≈ (69|7\d) \(pulse level from the given 70\))/)
  })

  it('asks about André’s Chopin prelude (12 Dec. 2026), and writes its 3/4 on the score’s barlines', () => {
    const take = JSON.parse(
      readFileSync(new URL('../../audio/fixtures/prelude-take-notes.json', import.meta.url), 'utf8'),
    ) as {
      duration: number
      notes: [number, number, number, number][]
    }
    const data: CaptureData = {
      kind: 'notes',
      duration: take.duration,
      notes: take.notes.map(([midi, start, duration, confidence]) => ({ midi, start, duration, confidence })),
    }
    const result = estimate(data)!
    expect(result.clear).toBe(false)
    // The take: about 44 quarters a minute (eight measures in 33 s).
    const slow = result.readings.find((reading) => reading.beats === 3 && reading.qpm < 60)!
    expect(slow.qpm).toBeGreaterThan(40)
    expect(slow.qpm).toBeLessThan(50)
    expect(result.readings.some((reading) => reading.beats === 4)).toBe(true)

    // The barlines of the score (corpus-dictee/Prelude_Bmi.pdf), in seconds of the take, the first note
    // on the downbeat: the left hand's dotted rhythms and arpeggios once made seven pulses to a measure.
    const truth = [7.38, 11.9, 15.8, 19.67, 23.5, 27.3, 31.25, 36.14]
    const onsets = groupOnsets(soundingNotes({ id: 'c1', ...data }))
    const track = trackMeasures(onsets, {
      start: onsets[0].time,
      toBarline: 3 * QUARTER,
      measure: 3 * QUARTER,
      beat: QUARTER,
      qpm: slow.qpm,
    })!
    expect(track.downbeats).toHaveLength(truth.length)
    track.downbeats.forEach((time, i) => expect(Math.abs(time - truth[i])).toBeLessThan(0.1))

    const score = pianoScore([3, 4])
    addCapture(score, data)
    insertCapture(score, {
      capture: 'c1',
      staff: score.staves[0].id,
      measure: 1,
      grid: 'auto',
      keep: 'both',
      chords: 'split',
      tempo: slow.qpm,
    })
    expect(validateScore(score)).toEqual([])
    // Eight measures and the first chord of the ninth.
    expect(score.measures).toHaveLength(9)
  })
})
