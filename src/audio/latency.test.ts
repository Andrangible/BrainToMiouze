import { describe, expect, it } from 'vitest'
import { CLICK_HZ, MAX_LAG, measureClickLatency } from './latency'

const RATE = 48000

/** A count-in as the microphone hears it: the clicks of input.ts, `lag` seconds late, in room noise. */
function heard(
  lag: number | undefined,
  options: { beats?: number; qpm?: number; tap?: number; silentFirst?: boolean } = {},
) {
  const beats = options.beats ?? 4
  const beat = 60 / (options.qpm ?? 90)
  const first = 1000
  const clickStart = first + Math.round(0.15 * RATE)
  const clicks = Array.from({ length: beats }, (_, k) => clickStart + Math.round(k * beat * RATE))
  const samples = new Float32Array(clickStart - first + Math.round((beats * beat + MAX_LAG + 0.1) * RATE))
  let seed = 3
  for (let i = 0; i < samples.length; i++) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff
    samples[i] = 0.003 * ((seed / 0x7fffffff) * 2 - 1)
  }
  if (lag !== undefined) {
    clicks.forEach((frame, k) => {
      if (k === 0 && options.silentFirst) return
      const start = frame - first + Math.round(lag * RATE)
      const frequency = CLICK_HZ[k === 0 ? 0 : 1]
      for (let i = 0; i < 0.06 * RATE && start + i < samples.length; i++) {
        const t = i / RATE
        const envelope = t < 0.002 ? (0.4 * t) / 0.002 : 0.4 * Math.exp(-((t - 0.002) / 0.048) * Math.log(400))
        // Through a speaker and a microphone: much quieter.
        samples[start + i] += 0.05 * envelope * Math.sin(2 * Math.PI * frequency * t)
      }
    })
  }
  if (options.tap !== undefined) {
    // A knock on the table during the count-in, between two clicks.
    const start = Math.round(options.tap * RATE)
    for (let i = 0; i < 0.03 * RATE; i++) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff
      samples[start + i] += 0.3 * Math.exp(-i / (0.004 * RATE)) * ((seed / 0x7fffffff) * 2 - 1)
    }
  }
  return { samples, first, clicks }
}

describe('measureClickLatency', () => {
  it.each([0.02, 0.12, 0.25, 0.62])('measures a round trip of %s s on the count-in clicks', (lag) => {
    const { samples, first, clicks } = heard(lag)
    const measured = measureClickLatency(samples, RATE, first, clicks)
    expect(measured).toBeDefined()
    expect(Math.abs(measured! - lag)).toBeLessThan(0.004)
  })

  it('measures a round trip longer than a beat (Pixel 9 Pro, 0.6 s) at a fast tempo', () => {
    const { samples, first, clicks } = heard(0.62, { qpm: 140 })
    expect(Math.abs(measureClickLatency(samples, RATE, first, clicks)! - 0.62)).toBeLessThan(0.004)
  })

  it('does not take the second click for the first when the first is not played (sound card waking up)', () => {
    const { samples, first, clicks } = heard(0.12, { silentFirst: true })
    const measured = measureClickLatency(samples, RATE, first, clicks)
    expect(measured === undefined || Math.abs(measured - 0.12) < 0.004).toBe(true)
  })

  it('is not fooled by a knock during the count-in', () => {
    const { samples, first, clicks } = heard(0.12, { tap: 0.9 })
    expect(Math.abs(measureClickLatency(samples, RATE, first, clicks)! - 0.12)).toBeLessThan(0.004)
  })

  it('gives nothing when the clicks are not heard (headphones)', () => {
    const { samples, first, clicks } = heard(undefined)
    expect(measureClickLatency(samples, RATE, first, clicks)).toBeUndefined()
  })
})
