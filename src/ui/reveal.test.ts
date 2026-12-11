import { describe, expect, it } from 'vitest'
import { revealDelta } from './reveal'

describe('revealDelta', () => {
  const band = { top: 60, bottom: 400 }
  it('leaves a selection already between the bars', () => {
    expect(revealDelta({ top: 100, bottom: 200 }, band)).toBe(0)
  })
  it('scrolls down to a selection under the band, up to one above it', () => {
    expect(revealDelta({ top: 420, bottom: 480 }, band)).toBe(480 - 400 + 12)
    expect(revealDelta({ top: 0, bottom: 40 }, band)).toBe(0 - 60 - 12)
  })
  it('shows the top of a selection taller than the band', () => {
    expect(revealDelta({ top: 500, bottom: 1200 }, band)).toBe(500 - 60)
  })
  it('does nothing without room', () => {
    expect(revealDelta({ top: 500, bottom: 600 }, { top: 300, bottom: 300 })).toBe(0)
  })
})
