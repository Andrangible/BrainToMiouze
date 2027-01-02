/** Geometry of pen strokes, in staff spaces (y down from the top line). Pure. */

export interface InkPosition {
  x: number
  y: number
}

/** A nearly smooth part of a stroke, between two sharp turns. */
export interface Piece {
  points: InkPosition[]
  start: InkPosition
  end: InkPosition
  length: number
  /** 1 for a straight line, towards 0 for one that comes back. */
  straightness: number
  /** Direction from start to end, in degrees: 0 to the right, 90 up, -90 down. */
  angle: number
}

export interface Extent {
  left: number
  right: number
  top: number
  bottom: number
  width: number
  height: number
  cx: number
  cy: number
}

export const distance = (a: InkPosition, b: InkPosition) => Math.hypot(a.x - b.x, a.y - b.y)

export function extentOf(points: InkPosition[]): Extent {
  const xs = points.map((p) => p.x)
  const ys = points.map((p) => p.y)
  const [left, right, top, bottom] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)]
  return {
    left,
    right,
    top,
    bottom,
    width: right - left,
    height: bottom - top,
    cx: (left + right) / 2,
    cy: (top + bottom) / 2,
  }
}

/** Points at a constant step along the line: the speed of the pen no longer matters. */
export function resample(points: InkPosition[], step = 0.12): InkPosition[] {
  const result = [points[0]]
  for (const point of points.slice(1)) {
    let last = result[result.length - 1]
    let gap = distance(last, point)
    while (gap >= step) {
      last = { x: last.x + ((point.x - last.x) * step) / gap, y: last.y + ((point.y - last.y) * step) / gap }
      result.push(last)
      gap = distance(last, point)
    }
  }
  const end = points[points.length - 1]
  if (distance(result[result.length - 1], end) > 1e-3) result.push(end)
  return result
}

function pieceOf(points: InkPosition[]): Piece {
  let length = 0
  for (let index = 1; index < points.length; index++) length += distance(points[index - 1], points[index])
  const start = points[0]
  const end = points[points.length - 1]
  return {
    points,
    start,
    end,
    length,
    straightness: length ? distance(start, end) / length : 0,
    angle: (Math.atan2(start.y - end.y, end.x - start.x) * 180) / Math.PI,
  }
}

const SHARP_TURN = 65
/** Points looked at on each side of a turn. */
const REACH = 3

/** Cuts a stroke at its sharp turns. */
export function splitStroke(stroke: InkPosition[]): Piece[] {
  const points = resample(stroke)
  const last = points.length - 1
  const turns = points.map((point, index) => {
    if (index < 2 || index > last - 2) return 0
    const before = points[Math.max(0, index - REACH)]
    const after = points[Math.min(last, index + REACH)]
    const turn = Math.atan2(after.y - point.y, after.x - point.x) - Math.atan2(point.y - before.y, point.x - before.x)
    return (Math.abs(((turn + 3 * Math.PI) % (2 * Math.PI)) - Math.PI) * 180) / Math.PI
  })
  const cuts = [0]
  for (let index = 1; index < last; index++) {
    const around = turns.slice(Math.max(0, index - REACH), index + REACH + 1)
    if (turns[index] > SHARP_TURN && turns[index] === Math.max(...around) && index - cuts[cuts.length - 1] >= 2)
      cuts.push(index)
  }
  cuts.push(last)
  return cuts.slice(1).map((cut, index) => pieceOf(points.slice(cuts[index], cut + 1)))
}

/** Area enclosed by a stroke, closed between its ends. */
export function areaOf(points: InkPosition[]): number {
  let area = 0
  points.forEach((point, index) => {
    const next = points[(index + 1) % points.length]
    area += point.x * next.y - next.x * point.y
  })
  return Math.abs(area) / 2
}
