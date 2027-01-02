/**
 * Reads handwritten notation from its strokes, by rules: each stroke is cut at its sharp turns, its
 * parts are named (stem, head, flag, beam…), then put together. All sizes are in staff spaces.
 */
import { areaOf, distance, type Extent, extentOf, type InkPosition, type Piece, splitStroke } from './geometry'

export type Accidental = 'sharp' | 'flat' | 'natural'

export interface InkEvent {
  x: number
  /** 1, 2, 4, 8 or 16. */
  value: number
  dotted: boolean
  /** Staff positions (0 on the bottom line, 8 on the top line), from low to high; empty for a rest. */
  positions: number[]
  accidental?: Accidental
}

/** A mark without its note: an accidental or a dot added to a printed note, a head without stem. */
export interface LooseMark {
  kind: Accidental | 'dot' | 'head'
  x: number
  position: number
}

export interface InkReading {
  events: InkEvent[]
  marks: LooseMark[]
  /** Scribbles (to erase) and loops (to select), by the extent they cover. */
  gestures: { kind: 'scribble' | 'loop'; extent: Extent }[]
  /** Ranks of the strokes that fit nothing. */
  unread: number[]
}

interface Stroke {
  rank: number
  points: InkPosition[]
  extent: Extent
  pieces: Piece[]
  length: number
}

interface Head {
  extent: Extent
  hollow: boolean
  rank: number
}

interface Stem {
  x: number
  top: number
  bottom: number
  rank: number
  heads: Head[]
  /** Flags and beams. */
  hooks: number
}

const between = (value: number, low: number, high: number) => value >= low && value <= high
const positionAt = (y: number) => Math.round((4 - y) * 2)

const isVertical = (piece: Piece) =>
  piece.length >= 1.3 && piece.straightness > 0.85 && between(Math.abs(piece.angle), 68, 112)
/** A stem stands straighter than a flag hangs. */
const isStem = (piece: Piece) =>
  isVertical(piece) && piece.straightness > 0.93 && between(Math.abs(piece.angle), 77, 110)
const isFlat = (piece: Piece, slope = 30) => {
  const angle = Math.abs(piece.angle)
  return piece.straightness > 0.8 && (angle <= slope || angle >= 180 - slope)
}

function isDot({ extent }: Stroke): boolean {
  return Math.max(extent.width, extent.height) < 0.45
}

function isHollow({ points, extent, length }: Stroke): boolean {
  return (
    between(extent.width, 0.45, 2) &&
    between(extent.height, 0.4, 1.5) &&
    areaOf(points) > 0.4 * extent.width * extent.height &&
    distance(points[0], points[points.length - 1]) < 0.6 * Math.max(extent.width, extent.height) &&
    length < 6
  )
}

/** A line that goes down to the right, as the flag of a stem that points up; a head goes the other way. */
function goesDown({ pieces, length }: Stroke): boolean {
  const piece = pieces.reduce((a, b) => (b.length > a.length ? b : a))
  const [from, to] = piece.start.x < piece.end.x ? [piece.start, piece.end] : [piece.end, piece.start]
  return piece.length > 0.6 && piece.length > 0.75 * length && to.y - from.y > 0.3 * (to.x - from.x)
}

/** A short line that goes up to the right, or a small patch. */
function isFilled(stroke: Stroke): boolean {
  const { width, height } = stroke.extent
  return between(width, 0.3, 1.5) && between(height, 0.2, 1.2) && !goesDown(stroke)
}

/** Back and forth along a level line. */
function isBlock({ extent, pieces, length }: Stroke): boolean {
  if (!between(extent.width, 0.5, 2.2) || extent.height > 0.5) return false
  const level = pieces.filter((piece) => isFlat(piece, 25)).reduce((sum, piece) => sum + piece.length, 0)
  return extent.height < 0.32 || level > 0.6 * length
}

/** The stem of a stroke: its longest vertical part. */
function verticalOf(stroke: Stroke): Piece | undefined {
  return stroke.pieces.filter(isVertical).sort((a, b) => b.length - a.length)[0]
}

export function recognizeInk(strokes: InkPosition[][]): InkReading {
  const all = strokes.map((points, rank): Stroke => {
    const pieces = splitStroke(points)
    return { rank, points, extent: extentOf(points), pieces, length: pieces.reduce((sum, p) => sum + p.length, 0) }
  })
  const reading: InkReading = { events: [], marks: [], gestures: [], unread: [] }
  const left = new Set(all)
  const take = (...taken: Stroke[]) => taken.forEach((stroke) => left.delete(stroke))
  const accidentals: { kind: Accidental; extent: Extent; y: number }[] = []

  // Gestures: much longer than what they cover, or larger than any symbol.
  for (const stroke of all) {
    const { extent, length, pieces } = stroke
    const long = pieces.filter((piece) => piece.length > 0.4)
    if (long.length >= 5 && extent.height > 1.3 && length > 2.2 * Math.hypot(extent.width, extent.height))
      reading.gestures.push({ kind: 'scribble', extent })
    else if (
      extent.width > 1.7 &&
      extent.height > 1.8 &&
      areaOf(stroke.points) > 0.45 * extent.width * extent.height &&
      !pieces.some(isStem)
    )
      reading.gestures.push({ kind: 'loop', extent })
    else continue
    take(stroke)
  }

  /** One vertical line and nothing else. */
  const bars = () =>
    [...left].filter((stroke) => {
      const vertical = verticalOf(stroke)
      return vertical && vertical.length > 0.85 * stroke.length
    })
  const dashes = () =>
    [...left].filter(({ extent }) => between(extent.width, 0.4, 2) && extent.height < 0.65 * extent.width)

  // Sharps: two close verticals crossed by two lines.
  for (const first of bars()) {
    if (!left.has(first)) continue
    for (const second of bars()) {
      if (second === first || !left.has(second)) continue
      if (!between(second.extent.cx - first.extent.cx, 0.15, 1.1)) continue
      const crossing = dashes().filter(
        ({ extent }) =>
          extent.left < first.extent.cx + 0.15 &&
          extent.right > second.extent.cx - 0.15 &&
          between(extent.cy, first.extent.top - 0.2, first.extent.bottom + 0.3),
      )
      if (crossing.length < 2) continue
      const used = [first, second, ...crossing.slice(0, 2)]
      const extent = extentOf(used.flatMap((stroke) => stroke.points))
      accidentals.push({ kind: 'sharp', extent, y: (crossing[0].extent.cy + crossing[1].extent.cy) / 2 })
      take(...used)
      break
    }
  }

  // Naturals: an L, then a 7 over it.
  for (const ell of [...left]) {
    const [down, across] = ell.pieces.filter((piece) => piece.length > 0.3)
    if (!down || !across || !isVertical(down) || !isFlat(across, 50) || across.length > 1.4) continue
    if (across.end.x < down.end.x) continue
    const seven = [...left].find((stroke) => {
      const [first, second] = stroke.pieces.filter((piece) => piece.length > 0.3)
      return (
        stroke !== ell &&
        first &&
        second &&
        isFlat(first, 50) &&
        first.length < 1.4 &&
        isVertical(second) &&
        Math.abs(first.start.x - down.end.x) < 0.5 &&
        between(first.start.y, ell.extent.top, ell.extent.bottom)
      )
    })
    if (!seven) continue
    const top = seven.pieces.find((piece) => piece.length > 0.3)!
    accidentals.push({
      kind: 'natural',
      extent: extentOf([...ell.points, ...seven.points]),
      y: (top.start.y + top.end.y + across.start.y + across.end.y) / 4,
    })
    take(ell, seven)
  }

  // Flats: a vertical, then a belly on the right of its foot that comes back to it.
  for (const stroke of [...left]) {
    const down = stroke.pieces.find((piece) => piece.length > 0.3)
    if (!down || !isVertical(down) || down.angle > 0) continue
    const rank = stroke.pieces.indexOf(down)
    let belly = stroke.pieces.slice(rank + 1).flatMap((piece) => piece.points)
    const used = [stroke]
    if (stroke.length - down.length < 0.5) {
      const other = [...left].find(
        (candidate) =>
          candidate !== stroke &&
          !isHollow(candidate) &&
          candidate.pieces.length <= 3 &&
          between(candidate.extent.height, 0.4, 1.4) &&
          between(candidate.extent.left - down.end.x, -0.4, 0.3) &&
          Math.abs(candidate.extent.bottom - down.end.y) < 0.5 &&
          Math.abs(candidate.points[candidate.points.length - 1].x - down.end.x) < 0.4 &&
          areaOf(candidate.points) > 0.25 * candidate.extent.width * candidate.extent.height,
      )
      if (!other) continue
      belly = other.points
      used.push(other)
    }
    const end = belly[belly.length - 1]
    const extent = extentOf(belly)
    if (!between(extent.width, 0.3, 1.5) || extent.height > 1.7) continue
    if (Math.abs(end.x - down.end.x) > 0.45 || Math.abs(end.y - down.end.y) > 0.6) continue
    accidentals.push({ kind: 'flat', extent: extentOf(used.flatMap((s) => s.points)), y: extent.cy })
    take(...used)
  }

  const rest = (x: number, value: number) => reading.events.push({ x, value, dotted: false, positions: [] })

  // Eighth and sixteenth rests: a 7, with a bar for the sixteenth.
  for (const stroke of [...left]) {
    if (!left.has(stroke)) continue
    const { extent } = stroke
    const main = stroke.pieces.filter((piece) => piece.length > 0.45)
    const [across, down] = main
    if (main.length !== 2 || !between(extent.height, 1.1, 3.6) || extent.width > 2) continue
    if (!isFlat(across, 40) || across.end.x < across.start.x || across.straightness < 0.9) continue
    if (down.length < 1.1 || down.straightness < 0.9 || !between(down.angle, -135, -70)) continue
    // A beam starts on a stem.
    if (bars().some((bar) => bar !== stroke && Math.abs(bar.extent.cx - across.start.x) < 0.8)) continue
    const inside = dashes().filter(
      (dash) =>
        dash !== stroke &&
        dash.extent.width < 1.3 &&
        between(dash.extent.cy, extent.top + 0.2, extent.bottom) &&
        dash.extent.left < extent.right &&
        dash.extent.right > down.end.x - 0.5,
    )
    rest(extent.cx, inside.length ? 16 : 8)
    take(stroke, ...inside)
  }

  // Stems, with the heads beside them.
  const stems: Stem[] = []
  const stemmed = new Map<Stroke, Piece[]>()
  for (const stroke of left) {
    const verticals = stroke.pieces.filter(isStem)
    if (!verticals.length) continue
    stemmed.set(
      stroke,
      stroke.pieces.filter((piece) => !verticals.includes(piece) && piece.length > 0.45),
    )
    for (const { start, end, points } of verticals)
      stems.push({
        x: extentOf(points).cx,
        top: Math.min(start.y, end.y),
        bottom: Math.max(start.y, end.y),
        rank: stroke.rank,
        heads: [],
        hooks: 0,
      })
  }
  const meets = (stem: Stem, extent: Extent, reach: number, beyond = 0.6) =>
    between(stem.x, extent.left - reach, extent.right + reach) &&
    extent.bottom > stem.top - beyond &&
    extent.top < stem.bottom + beyond
  const heads: Head[] = []
  const headStrokes = new Map<Head, Stroke>()
  for (const stroke of left) {
    if (stemmed.has(stroke)) continue
    const hollow = isHollow(stroke)
    const beam =
      stroke.extent.width > 0.9 &&
      stroke.pieces.some((piece) => isFlat(piece, 35) && piece.length > 0.9) &&
      stems.filter((stem) => meets(stem, stroke.extent, 0.25)).length >= 2
    if (beam || isBlock(stroke) || (!hollow && !isFilled(stroke))) continue
    const head = { extent: stroke.extent, hollow, rank: stroke.rank }
    heads.push(head)
    headStrokes.set(head, stroke)
  }
  for (const head of heads) {
    const { extent } = head
    const near = stems
      .map((stem) => {
        const gap = Math.max(extent.left - stem.x, stem.x - extent.right, 0)
        const over = Math.max(stem.top - extent.bottom, extent.top - stem.bottom, 0)
        // A head is at the foot of a stem on its left, or at the top of a stem on its right.
        const side = extent.cx < stem.x ? stem.bottom - extent.cy : extent.cy - stem.top
        return { stem, gap, over, side }
      })
      .filter(({ gap, over }) => gap < 0.65 && over < 0.7)
      .sort((a, b) => a.gap + a.over - (b.gap + b.over) || a.side - b.side)[0]
    near?.stem.heads.push(head)
  }

  // Flags and beams: what remains of the strokes of stems, and the strokes that are no heads.
  const arms: { piece: Piece; stroke: Stroke }[] = []
  for (const [stroke, pieces] of stemmed) for (const piece of pieces) arms.push({ piece, stroke })
  const headed = (stroke: Stroke) => heads.some((head) => headStrokes.get(head) === stroke)
  for (const stroke of left) {
    if (stemmed.has(stroke) || headed(stroke) || isDot(stroke)) continue
    const piece = stroke.pieces.reduce((a, b) => (b.length > a.length ? b : a))
    arms.push({ piece, stroke })
  }
  const used = new Set<Stroke>()
  for (const { piece, stroke } of arms) {
    const extent = extentOf(piece.points)
    const joined = stems.filter((stem) => meets(stem, extent, 0.5))
    // A beam may stop short of a stem, sideways or upwards.
    const beamed =
      extent.width > 1.8 ? stems.filter((stem) => stem.heads.length && meets(stem, extent, 1.1, 1.5)) : joined
    if (isFlat(piece, 35) && extent.width > 0.9 && beamed.length >= 2) beamed.forEach((stem) => stem.hooks++)
    else {
      const stem = joined.find((stem) => Math.abs(stem.x - extent.left) < 0.5 && stem.heads.length)
      if (!stem || piece.length > 4) continue
      stem.hooks++
    }
    used.add(stroke)
  }
  // The second flag of a stem that points down looks like a head, but it is at the other end.
  for (const stem of stems) {
    if (!stem.hooks || stem.heads.length < 2) continue
    const height = stem.bottom - stem.top
    const down = stem.heads.some((head) => head.extent.cx > stem.x && head.extent.cy < stem.top + 0.8)
    const up = stem.heads.some((head) => head.extent.cx < stem.x && head.extent.cy > stem.bottom - 0.8)
    stem.heads = stem.heads.filter((head) => {
      const flag =
        !head.hollow &&
        head.extent.right > stem.x + 0.3 &&
        ((down && head.extent.cy > stem.top + 0.4 * height) ||
          (up && head.extent.cx > stem.x && head.extent.cy < stem.top + 0.6 * height))
      if (flag) {
        stem.hooks++
        take(headStrokes.get(head)!)
      }
      return !flag
    })
  }
  const dots = [...left].filter(isDot)
  for (const stem of stems) {
    if (stem.heads.length) continue
    // A very short head.
    const dot = dots.find(
      ({ extent }) =>
        (Math.abs(extent.cy - stem.bottom) < 0.9 && between(stem.x - extent.cx, 0, 0.9)) ||
        (Math.abs(extent.cy - stem.top) < 0.9 && between(extent.cx - stem.x, 0, 0.9)),
    )
    if (!dot) continue
    stem.heads.push({ extent: dot.extent, hollow: false, rank: dot.rank })
    take(dot)
  }
  const stemsOf = (stroke: Stroke) => stems.filter((stem) => stem.rank === stroke.rank)
  for (const stem of stems) {
    if (!stem.heads.length) continue
    const hollow = stem.heads.some((head) => head.hollow)
    reading.events.push({
      x: Math.min(...stem.heads.map((head) => head.extent.cx)),
      value: hollow ? 2 : 4 * 2 ** Math.min(stem.hooks, 2),
      dotted: false,
      positions: stem.heads.map((head) => positionAt(head.extent.cy)).sort((a, b) => a - b),
    })
  }
  for (const stroke of [...left]) {
    const own = stemsOf(stroke)
    if (own.some((stem) => stem.heads.length) || used.has(stroke)) take(stroke)
    if (stems.some((stem) => stem.heads.some((head) => head.rank === stroke.rank))) take(stroke)
  }
  // Quarter rests: a wavy line; whole and half rests: a block.
  for (const stroke of [...left]) {
    const { extent, length } = stroke
    if (!between(extent.height, 1.5, 3.8) || extent.width > 1.9 || length < 1.25 * extent.height) continue
    rest(extent.cx, 4)
    take(stroke)
  }
  const blocks = [...left].filter(isBlock)
  for (const block of blocks) {
    if (!left.has(block)) continue
    const same = blocks.filter((other) => left.has(other) && Math.abs(other.extent.cx - block.extent.cx) < 1)
    const { cx, cy } = extentOf(same.flatMap((stroke) => stroke.points))
    // A whole rest hangs from the second line, a half rest sits on the middle one.
    if (!between(cy, 0.7, 2.3)) continue
    rest(cx, cy < 1.5 ? 1 : 2)
    take(...same)
  }

  for (const stroke of [...left]) {
    if (!isHollow(stroke) || stroke.extent.width < 0.5) continue
    const { cx, cy } = stroke.extent
    reading.events.push({ x: cx, value: 1, dotted: false, positions: [positionAt(cy)] })
    take(stroke)
  }
  reading.events.sort((a, b) => a.x - b.x)

  const notes = reading.events.filter((event) => event.positions.length)
  for (const stroke of [...left].filter(isDot)) {
    const { cx, cy } = stroke.extent
    // The pen touched again beside a head or along a stem.
    const again =
      heads.some(
        ({ extent }) =>
          between(cx, extent.left - 0.3, extent.right + 0.25) && between(cy, extent.top - 0.3, extent.bottom + 0.3),
      ) || stems.some((stem) => Math.abs(stem.x - cx) < 0.45 && between(cy, stem.top, stem.bottom))
    if (again) {
      take(stroke)
      continue
    }
    const note = notes.findLast((event) => between(cx - event.x, 0.5, 2.6))
    if (note && note.positions.some((position) => Math.abs(4 - position / 2 - cy) < 1)) note.dotted = true
    else reading.marks.push({ kind: 'dot', x: cx, position: positionAt(cy) })
    take(stroke)
  }
  for (const { kind, extent, y } of accidentals) {
    const note = notes.find((event) => between(event.x - extent.cx, 0.3, 2.8))
    if (note && note.positions.some((position) => Math.abs(4 - position / 2 - y) < 1.2)) note.accidental = kind
    else reading.marks.push({ kind, x: extent.cx, position: positionAt(y) })
  }
  for (const stroke of [...left].filter(isFilled)) {
    reading.marks.push({ kind: 'head', x: stroke.extent.cx, position: positionAt(stroke.extent.cy) })
    take(stroke)
  }
  reading.unread = [...left].map((stroke) => stroke.rank)
  return reading
}
