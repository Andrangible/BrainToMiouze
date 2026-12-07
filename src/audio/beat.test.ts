import { describe, expect, it } from 'vitest'
import { beatAt, heardTime, tappedTempo } from './beat'

describe('beatAt', () => {
  const clock = { start: 1000, beatMs: 500, beats: 4 }

  it('is undefined before the first click', () => {
    expect(beatAt(clock, 999)).toBeUndefined()
  })

  it('counts the beats of the count-in, then of the recording', () => {
    expect(beatAt(clock, 1000)).toEqual({ index: 0, beat: 1, countIn: true, flash: true })
    expect(beatAt(clock, 1200)).toEqual({ index: 0, beat: 1, countIn: true, flash: false })
    expect(beatAt(clock, 2600)).toMatchObject({ index: 3, beat: 4, countIn: true, flash: true })
    // The downbeat of the recording: the measure starts over, after the count-in.
    expect(beatAt(clock, 3000)).toMatchObject({ index: 4, beat: 1, countIn: false })
    expect(beatAt(clock, 4750)).toMatchObject({ index: 7, beat: 4, countIn: false })
  })

  it('keeps the flash shorter than half a beat at fast tempos', () => {
    const fast = { start: 0, beatMs: 200, beats: 3 }
    expect(beatAt(fast, 99)?.flash).toBe(true)
    expect(beatAt(fast, 101)?.flash).toBe(false)
  })
})

describe('tappedTempo', () => {
  it('needs two taps', () => {
    expect(tappedTempo([])).toBeUndefined()
    expect(tappedTempo([100])).toBeUndefined()
  })

  it('averages up to four intervals', () => {
    expect(tappedTempo([0, 500])).toBe(120)
    // The first, slower interval is beyond the last four.
    expect(tappedTempo([0, 1000, 1500, 2000, 2500, 3000])).toBe(120)
    expect(tappedTempo([0, 600, 1200, 1900])).toBeCloseTo(94.7, 1)
  })

  it('starts over after a pause', () => {
    expect(tappedTempo([0, 500, 4000, 4750])).toBe(80)
    expect(tappedTempo([0, 500, 4000])).toBeUndefined()
  })
})

describe('heardTime', () => {
  const fallback = { currentTime: 2, now: 10_000, outputLatency: 0.02 }

  it('follows the output timestamp when the output plays', () => {
    // 2.5 s on the audio clock is heard 500 ms after 2 s, itself heard at 10 300 ms (a late sound card).
    expect(heardTime(2.5, { contextTime: 2, performanceTime: 10_300 }, fallback)).toBe(10_800)
  })

  it('falls back on the context clock before the output starts', () => {
    expect(heardTime(2.5, { contextTime: 0, performanceTime: 0 }, fallback)).toBeCloseTo(10_520)
    expect(heardTime(2.5, undefined, fallback)).toBeCloseTo(10_520)
  })
})
