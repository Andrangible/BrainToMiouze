import { describe, expect, it } from 'vitest'
import {
  isLasso,
  pickByStroke,
  pointInPolygon,
  segmentHitsBox,
  strokePath,
  strokeTouches,
  type Target,
} from './strokes'

const box = (left: number, top: number, size = 10) => ({ left, top, right: left + size, bottom: top + size })

/** A circle of points around (cx, cy). */
function circle(cx: number, cy: number, r: number, steps = 24, turn = 1): { x: number; y: number }[] {
  return Array.from({ length: steps + 1 }, (_, i) => {
    const angle = (i / steps) * 2 * Math.PI * turn
    return { x: cx + r * Math.cos(angle), y: cy + r * Math.sin(angle) }
  })
}

describe('stroke geometry', () => {
  it('finds a segment crossing, missing or reaching a box', () => {
    const b = box(100, 100)
    expect(segmentHitsBox({ x: 0, y: 105 }, { x: 200, y: 105 }, b)).toBe(true)
    expect(segmentHitsBox({ x: 0, y: 80 }, { x: 200, y: 80 }, b)).toBe(false)
    // 20 px above the box: reached by a wide line only.
    expect(segmentHitsBox({ x: 0, y: 80 }, { x: 200, y: 80 }, b, 20)).toBe(true)
    // A segment that stops before the box.
    expect(segmentHitsBox({ x: 0, y: 105 }, { x: 90, y: 105 }, b)).toBe(false)
    // Vertical and diagonal segments.
    expect(segmentHitsBox({ x: 105, y: 0 }, { x: 105, y: 300 }, b)).toBe(true)
    expect(segmentHitsBox({ x: 90, y: 90 }, { x: 120, y: 120 }, b)).toBe(true)
    expect(segmentHitsBox({ x: 90, y: 140 }, { x: 140, y: 90 }, b)).toBe(false)
    // A single point.
    expect(strokeTouches([{ x: 104, y: 104 }], b)).toBe(true)
    expect(strokeTouches([{ x: 50, y: 50 }], b, 5)).toBe(false)
  })

  it('tells a point inside a polygon', () => {
    const square = [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 100 },
      { x: 0, y: 100 },
    ]
    expect(pointInPolygon({ x: 50, y: 50 }, square)).toBe(true)
    expect(pointInPolygon({ x: 150, y: 50 }, square)).toBe(false)
  })

  it('tells a lasso from a marker stroke', () => {
    expect(isLasso(circle(100, 100, 60))).toBe(true)
    // Not quite closed: still a lasso.
    expect(isLasso(circle(100, 100, 60, 24, 0.92))).toBe(true)
    // Half a circle, a straight line, a scribble back and forth, a tiny loop.
    expect(isLasso(circle(100, 100, 60, 24, 0.5))).toBe(false)
    expect(isLasso([0, 1, 2, 3, 4].map((i) => ({ x: i * 50, y: 10 })))).toBe(false)
    expect(isLasso([0, 1, 2, 3, 2, 1, 0].map((i) => ({ x: i * 50, y: 10 + (i % 2) })))).toBe(false)
    expect(isLasso(circle(10, 10, 5))).toBe(false)
  })

  it('selects what a marker touches, or what a lasso encloses', () => {
    const targets: Target[] = [
      { id: 'n1', box: box(100, 100) },
      { id: 'n2', box: box(140, 100) },
      { id: 'n3', box: box(180, 140) },
      { id: 'e4', box: box(400, 100) },
    ]
    // A marker line through the first two notes.
    expect(
      pickByStroke(
        [
          { x: 90, y: 104 },
          { x: 160, y: 106 },
        ],
        targets,
      ),
    ).toEqual({ mode: 'marker', ids: ['n1', 'n2'] })
    // A lasso around the three notes.
    expect(pickByStroke(circle(145, 125, 70), targets)).toEqual({ mode: 'lasso', ids: ['n1', 'n2', 'n3'] })
    // A lasso around nothing selects what its line crosses.
    expect(pickByStroke(circle(300, 300, 40), targets).ids).toEqual([])
    expect(pickByStroke(circle(240, 145, 50), targets, 4)).toEqual({ mode: 'marker', ids: ['n3'] })
  })

  it('draws the stroke as an SVG path', () => {
    expect(
      strokePath([
        { x: 1, y: 2 },
        { x: 3.25, y: 4 },
      ]),
    ).toBe('M1.0 2.0L3.3 4.0')
  })
})
