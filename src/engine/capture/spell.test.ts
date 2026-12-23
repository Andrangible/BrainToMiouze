import { describe, expect, it } from 'vitest'
import { addStaff, createScore } from '../build'
import type { TimeSignature } from '../model/types'
import { buildEvents } from '../ops/insertNotes'
import { writeEvents } from '../ops/timeline'
import { validateScore } from '../validate'
import { EIGHTH_TRIPLET, fromTicks, QUARTER, SIXTEENTH, THIRTY_SECOND, Timeline, TICKS } from './meter'
import type { TupletWindow } from './quantize'
import { inputsText, type Span, spell } from './spell'

function timeline(beats: number, beatType: number): Timeline {
  const time: TimeSignature = { beats, beatType }
  return new Timeline(createScore({ title: 't', key: { fifths: 0, mode: 'major' }, time, measureCount: 1 }))
}

/** The examples are written in 48ths of a whole note (a sixteenth is 3), and a "t" suffix counts 32nds. */
const S = TICKS / 48

/** "C[0,18) D[18,24) r[24,48)" → spans, in 48ths ("C[0,3t)": 3 32nds). */
function spans(text: string): Span[] {
  const tick = (value: string) => (value.endsWith('t') ? Number(value.slice(0, -1)) * THIRTY_SECOND : Number(value) * S)
  return text.split(' ').map((part) => {
    const match = /^([A-G][#b]?\d|r)\[(\d+t?),(\d+t?)\)$/.exec(part)!
    const [, name, start, end] = match
    return { start: tick(start), end: tick(end), ...(name === 'r' ? {} : { pitches: [name] }) }
  })
}

function spelled(text: string, time: [number, number] = [4, 4], windows: number[] = [], unit = 4, length = 12): string {
  const line = timeline(...time)
  const list = spans(text)
  const tuplets = windows.map((start) => ({ start: start * S, length: length * S, unit: unit * S }))
  return inputsText(spell(list, line, tuplets), line, list[0].start)
}

describe('spell, 4/4', () => {
  it.each([
    ['C4[0,18)', 'C4q.'],
    ['C4[0,30)', 'C4h~ C4e'],
    ['C4[0,33)', 'C4h~ C4e.'],
    ['D4[0,6) C4[6,18) E4[18,24)', 'D4e C4q E4e'],
    ['C4[18,30)', 'C4e~ C4e'],
    ['C4[12,36)', 'C4h'],
    ['C4[12,30)', 'C4q~ C4e'],
    ['C4[12,48)', 'C4h.'],
    ['C4[0,48)', 'C4w'],
    ['D4[0,3) C4[3,9) E4[9,12)', 'D4s C4e E4s'],
    ['D4[0,3) C4[3,12)', 'D4s C4e.'],
    ['C4[36,60)', 'C4q~ | C4q'],
    ['C4[0,12) r[12,24) D4[24,36) r[36,48)', 'C4q zq D4q zq'],
    ['r[0,3) C4[3,12)', 'zs C4e.'],
    ['C4[6,24)', 'C4e~ C4q'],
    // 32nd notes (a "t" counts 32nds).
    ['D4[0t,1t) C4[1t,2t) E4[2t,4t) F4[4t,8t)', 'D4t C4t E4s F4e'],
    ['D4[0t,1t) C4[1t,4t)', 'D4t C4s.'],
    ['C4[0t,5t) D4[5t,8t)', 'C4e~ C4t D4s.'],
    ['C4[0t,3t) D4[3t,8t)', 'C4s. D4t~ D4e'],
  ])('%s → %s', (input, expected) => expect(spelled(input)).toBe(expected))
})

describe('spell, other meters', () => {
  it('3/4 and 2/4', () => {
    expect(spelled('C4[6,30)', [3, 4])).toBe('C4e~ C4q~ C4e')
    expect(spelled('C4[12,36)', [3, 4])).toBe('C4h')
    expect(spelled('C4[0,36)', [3, 4])).toBe('C4h.')
    expect(spelled('C4[6,18)', [3, 4])).toBe('C4q')
    expect(spelled('D4[0,6) C4[6,18) E4[18,24)', [2, 4])).toBe('D4e C4q E4e')
  })

  it('6/8', () => {
    expect(spelled('C4[0,18)', [6, 8])).toBe('C4q.')
    expect(spelled('C4[0,36)', [6, 8])).toBe('C4h.')
    expect(spelled('C4[0,9) D4[9,12) E4[12,18)', [6, 8])).toBe('C4e. D4s E4e')
    expect(spelled('C4[6,24)', [6, 8])).toBe('C4q~ C4e')
    expect(spelled('C4[0,12) D4[12,18)', [6, 8])).toBe('C4q D4e')
    expect(spelled('r[0,18) C4[18,36)', [6, 8])).toBe('zq. C4q.')
    expect(spelled('C4[0,15) r[15,18)', [6, 8])).toBe('C4q~ C4s zs')
  })

  it('6/8: a beat cut at its middle only is a duplet', () => {
    expect(spelled('C4[0,9) D4[9,18)', [6, 8])).toBe('2:3[C4e D4e]')
    expect(spelled('r[0,9) D4[9,18)', [6, 8])).toBe('2:3[ze D4e]')
    expect(spelled('F4[0,18) C4[18,27) D4[27,36)', [6, 8])).toBe('F4q. 2:3[C4e D4e]')
    // Another cut in the beat: sixteenths.
    expect(spelled('C4[0,9) D4[9,12) E4[12,18)', [6, 8])).toBe('C4e. D4s E4e')
  })
})

describe('spell, triplets', () => {
  it('writes ternary windows with a boundary inside as 3:2 groups', () => {
    expect(spelled('C4[12,16) D4[16,24)', [4, 4], [12])).toBe('3[C4e D4q]')
    expect(spelled('r[12,16) C4[16,24)', [4, 4], [12])).toBe('3[ze C4q]')
    expect(spelled('C4[0,4) D4[4,8) E4[8,12) F4[12,24)', [4, 4], [0, 12])).toBe('3[C4e D4e E4e] F4q')
    expect(spelled('C4[0,8) D4[8,16) E4[16,24)', [4, 4], [0], 8, 24)).toBe('3[C4q D4q E4q]')
    expect(spelled('C4[0,16) D4[16,24)', [4, 4], [0], 8, 24)).toBe('3[C4h D4q]')
    expect(spelled('C4[0,2) D4[2,4) E4[4,6) F4[6,12)', [4, 4], [0, 6], 2, 6)).toBe('3[C4s D4s E4s] F4e')
  })

  it('writes a window filled by one note without a tuplet', () => {
    expect(spelled('C4[0,12) D4[12,16) E4[16,24)', [4, 4], [0, 12])).toBe('C4q 3[D4e E4q]')
  })

  it('ties a note across a triplet window', () => {
    expect(spelled('r[0,8) C4[8,24)', [4, 4], [0, 12])).toBe('3[zq C4e~] C4q')
  })
})

describe('spell, random spans', () => {
  /** Deterministic pseudo-random numbers (mulberry32). */
  function random(seed: number): () => number {
    return () => {
      seed = (seed + 0x6d2b79f5) | 0
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
  }

  it.each([
    [4, 4],
    [3, 4],
    [2, 4],
    [6, 8],
    [3, 8],
  ])('always gives complete measures and tuplets in %i/%i', (beats, beatType) => {
    for (let seed = 1; seed <= 60; seed++) {
      const rand = random(seed * 31 + beats)
      const score = createScore({
        title: 't',
        key: { fifths: 0, mode: 'major' },
        time: { beats, beatType },
        measureCount: 3,
      })
      addStaff(score, 'flute')
      const line = new Timeline(score)
      const meter = line.meter(0)
      const total = 3 * meter.length
      // Boundaries: sixteenths in binary windows, triplet eighths in some quarter windows.
      const cuts = new Set<number>([0, total])
      const tuplets: TupletWindow[] = []
      for (let start = 0; start < total; start += meter.window) {
        const ternary = !meter.compound && meter.window === QUARTER && rand() < 0.3
        if (ternary) tuplets.push({ start, length: QUARTER, unit: EIGHTH_TRIPLET })
        // Sixteenths, and 32nds in some windows.
        const step = ternary ? EIGHTH_TRIPLET : rand() < 0.2 ? THIRTY_SECOND : SIXTEENTH
        for (let tick = start; tick < start + meter.window; tick += step) if (rand() < 0.45) cuts.add(tick)
      }
      const points = [...cuts].sort((a, b) => a - b)
      const list: Span[] = []
      for (let i = 0; i + 1 < points.length; i++) {
        const rest = rand() < 0.3
        list.push({
          start: points[i],
          end: points[i + 1],
          ...(rest ? {} : { pitches: rand() < 0.2 ? ['C5', 'E5'] : ['G5'] }),
        })
      }
      const notes = spell(list, line, tuplets)
      const events = buildEvents(score, score.staves[0], notes, 'test')
      const { placed } = writeEvents(score, score.staves[0], 0, fromTicks(0), events)
      expect(placed).toHaveLength(events.length)
      expect(validateScore(score), `seed ${seed}: ${inputsText(notes, line, 0)}`).toEqual([])
    }
  })
})
