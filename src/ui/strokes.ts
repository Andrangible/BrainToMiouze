/**
 * Selecting by drawing on the score: a marker stroke selects the notes and rests it touches; a stroke
 * that comes back near its start (a lasso) selects those whose centre is inside it. Pure geometry, in
 * screen pixels, so that it can be tested without a browser.
 */

export interface Point {
  x: number
  y: number
}

export interface Box {
  left: number
  top: number
  right: number
  bottom: number
}

export interface Target {
  id: string
  box: Box
}

/** Half the width of the marker's line, in CSS pixels: what the stroke reaches on each side. */
export const MARKER_RADIUS = 8
/** A finger covers more than a pen or a mouse. */
export const TOUCH_MARKER_RADIUS = 14
/** A pointer moved less than this is a tap or a click, not a stroke. */
export const STROKE_START_DISTANCE = 8

/** Whether the segment ab passes within `radius` of the box (Liang–Barsky clip on the grown box). */
export function segmentHitsBox(a: Point, b: Point, box: Box, radius = 0): boolean {
  const left = box.left - radius
  const right = box.right + radius
  const top = box.top - radius
  const bottom = box.bottom + radius
  const dx = b.x - a.x
  const dy = b.y - a.y
  let t0 = 0
  let t1 = 1
  for (const [p, q] of [
    [-dx, a.x - left],
    [dx, right - a.x],
    [-dy, a.y - top],
    [dy, bottom - a.y],
  ]) {
    if (p === 0) {
      if (q < 0) return false
      continue
    }
    const t = q / p
    if (p < 0) t0 = Math.max(t0, t)
    else t1 = Math.min(t1, t)
    if (t0 > t1) return false
  }
  return true
}

/** Whether a stroke (a polyline, or a single point) passes within `radius` of the box. */
export function strokeTouches(points: Point[], box: Box, radius = 0): boolean {
  if (points.length === 1) return segmentHitsBox(points[0], points[0], box, radius)
  for (let index = 1; index < points.length; index++) {
    if (segmentHitsBox(points[index - 1], points[index], box, radius)) return true
  }
  return false
}

/** Even-odd rule: whether the point is inside the polygon (closed between its last and first points). */
export function pointInPolygon(point: Point, polygon: Point[]): boolean {
  let inside = false
  for (let index = 0, previous = polygon.length - 1; index < polygon.length; previous = index++) {
    const a = polygon[index]
    const b = polygon[previous]
    if (a.y > point.y !== b.y > point.y && point.x < ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y) + a.x) {
      inside = !inside
    }
  }
  return inside
}

function polygonArea(points: Point[]): number {
  let area = 0
  for (let index = 0, previous = points.length - 1; index < points.length; previous = index++) {
    area += (points[previous].x + points[index].x) * (points[previous].y - points[index].y)
  }
  return Math.abs(area) / 2
}

/**
 * A lasso: a stroke that comes back near its start and encloses some room (a scribble back and forth
 * comes back too, but encloses nothing). Otherwise the stroke is a marker.
 */
export function isLasso(points: Point[]): boolean {
  if (points.length < 4) return false
  const xs = points.map((p) => p.x)
  const ys = points.map((p) => p.y)
  const width = Math.max(...xs) - Math.min(...xs)
  const height = Math.max(...ys) - Math.min(...ys)
  const diagonal = Math.hypot(width, height)
  if (diagonal < 30) return false
  const first = points[0]
  const last = points[points.length - 1]
  const gap = Math.hypot(last.x - first.x, last.y - first.y)
  if (gap > Math.max(30, diagonal * 0.3)) return false
  return polygonArea(points) >= 0.2 * width * height
}

const centre = (box: Box): Point => ({ x: (box.left + box.right) / 2, y: (box.top + box.bottom) / 2 })

/**
 * The targets a stroke selects, in the order given: inside a lasso by their centre, or touched by a
 * marker line of the given radius. A lasso that encloses nothing selects what its line touches.
 */
export function pickByStroke(
  points: Point[],
  targets: Target[],
  radius = MARKER_RADIUS,
): { mode: 'lasso' | 'marker'; ids: string[] } {
  if (isLasso(points)) {
    const ids = targets.filter((target) => pointInPolygon(centre(target.box), points)).map((target) => target.id)
    if (ids.length > 0) return { mode: 'lasso', ids }
  }
  return { mode: 'marker', ids: targets.filter((target) => strokeTouches(points, target.box, radius)).map((t) => t.id) }
}

/** SVG path of a stroke, for the line shown while drawing. */
export function strokePath(points: Point[]): string {
  return points.map((point, index) => `${index === 0 ? 'M' : 'L'}${point.x.toFixed(1)} ${point.y.toFixed(1)}`).join('')
}
