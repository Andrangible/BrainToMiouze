import { describe, expect, it } from 'vitest'
import { isWiderThan, pageWidthFor } from '../render/verovio'
import { canStep, clampZoom, effectiveZoom, loadZoom, MAX_SCALE, MIN_SCALE, saveZoom, scaleFor, stepZoom } from './zoom'

const PHONE = 378 // score width on a Pixel 7
const DESKTOP = 900

describe('score zoom', () => {
  it('scales the device default and stays within the limits', () => {
    expect(scaleFor(PHONE, 1)).toBe(55)
    expect(scaleFor(DESKTOP, 1)).toBe(40)
    expect(scaleFor(PHONE, 0.1)).toBe(MIN_SCALE)
    expect(scaleFor(DESKTOP, 10)).toBe(MAX_SCALE)
    expect(effectiveZoom(PHONE, 10)).toBe(2)
    expect(clampZoom(DESKTOP, 0.1)).toBe(MIN_SCALE / 40)
  })

  it('steps through browser-like levels, up to the limits', () => {
    expect(stepZoom(DESKTOP, 1, 1)).toBe(1.1)
    expect(stepZoom(DESKTOP, 1, -1)).toBe(0.9)
    expect(stepZoom(DESKTOP, 1.05, 1)).toBe(1.1)
    // Rounded scales: 0.9 of the phone default is scale 50, shown as 91 %; the next step down is 80 %.
    expect(stepZoom(PHONE, 0.9, -1)).toBe(0.8)
    expect(canStep(PHONE, 0.9, -1)).toBe(true)
    // Every step down from the default changes the scale, down to the limit.
    for (const width of [PHONE, DESKTOP]) {
      let zoom = 1
      while (canStep(width, zoom, -1)) {
        const next = stepZoom(width, zoom, -1)
        expect(scaleFor(width, next)).toBeLessThan(scaleFor(width, zoom))
        zoom = next
      }
      expect(scaleFor(width, zoom)).toBe(MIN_SCALE)
    }
    // A phone zooms out to MIN_SCALE (27 %): about a whole page across the screen.
    expect(stepZoom(PHONE, 0.33, -1)).toBe(MIN_SCALE / 55)
    expect(canStep(PHONE, MIN_SCALE / 55, -1)).toBe(false)
    expect(canStep(PHONE, 2, 1)).toBe(false)
    expect(canStep(PHONE, 2, -1)).toBe(true)
  })

  it('zoomed out, a phone page is about as wide as a printed page', () => {
    // A4 is 2100 Verovio units wide.
    expect(pageWidthFor(390, MIN_SCALE)).toBeGreaterThan(2100)
  })

  it('reflows measures down to the narrowest page, then makes the score wider than the screen', () => {
    expect(pageWidthFor(DESKTOP, 40)).toBe(2250)
    expect(pageWidthFor(DESKTOP, 110)).toBe(818)
    expect(isWiderThan(DESKTOP, 110)).toBe(false)
    // A phone's default page is its narrowest: zooming in magnifies it.
    expect(isWiderThan(PHONE, 55)).toBe(false)
    expect(pageWidthFor(PHONE, 110)).toBe(pageWidthFor(PHONE, 55))
    expect(isWiderThan(PHONE, 70)).toBe(true)
  })

  it('is kept in the browser, and survives unusable storage', () => {
    const data = new Map<string, string>()
    const storage = {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (k: string, v: string) => data.set(k, v),
    }
    expect(loadZoom(storage)).toBe(1)
    saveZoom(1.25, storage)
    expect(loadZoom(storage)).toBe(1.25)
    data.set('braintomiouze.zoom', 'nonsense')
    expect(loadZoom(storage)).toBe(1)
    const broken = {
      getItem: () => {
        throw new Error('blocked')
      },
      setItem: () => {
        throw new Error('blocked')
      },
    }
    expect(loadZoom(broken)).toBe(1)
    expect(() => saveZoom(2, broken)).not.toThrow()
  })
})
