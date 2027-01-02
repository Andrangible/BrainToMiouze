/**
 * The ink written on a staff, before it is recognized. Each stroke belongs to a measure, by id, with x
 * from the start of that measure: it stays on its measure when the score changes around it. Pure.
 */
import type { Id } from '../engine/model/types'
import type { InkPoint } from './pen'

export interface Stroke {
  measureId: Id
  /** x from the start of the measure, in staff spaces. */
  points: InkPoint[]
}

/** The strokes, with what « Annuler » and « Rétablir » bring back. Never modified: each change gives another one. */
export interface InkBook {
  strokes: readonly Stroke[]
  past: readonly (readonly Stroke[])[]
  future: readonly (readonly Stroke[])[]
}

/** A measure of the strip: where it starts and ends, in staff spaces. */
export interface StripMeasure {
  id: Id
  left: number
  right: number
}

const UNDO_LIMIT = 200
/** Reach of the eraser, in staff spaces. */
const ERASER_RADIUS = 0.5

export const emptyBook: InkBook = { strokes: [], past: [], future: [] }

const change = (book: InkBook, strokes: readonly Stroke[]): InkBook => ({
  strokes,
  past: [...book.past, book.strokes].slice(-UNDO_LIMIT),
  future: [],
})

/** The measure of a stroke (points from the start of the strip): the one its middle is in, or the nearest. */
export function placeStroke(points: InkPoint[], measures: StripMeasure[]): Stroke | undefined {
  if (!points.length || !measures.length) return undefined
  let [low, high] = [Infinity, -Infinity]
  for (const [x] of points) {
    low = Math.min(low, x)
    high = Math.max(high, x)
  }
  const middle = (low + high) / 2
  const measure = measures.find(({ right }) => middle < right) ?? measures.at(-1)!
  return {
    measureId: measure.id,
    points: points.map(([x, ...rest]) => [Number((x - measure.left).toFixed(3)), ...rest]),
  }
}

export const addStroke = (book: InkBook, stroke: Stroke): InkBook => change(book, [...book.strokes, stroke])

export const clearInk = (book: InkBook): InkBook => (book.strokes.length ? change(book, []) : book)

const segmentDistance = (x: number, y: number, [ax, ay]: InkPoint, [bx, by]: InkPoint) => {
  const length = (bx - ax) ** 2 + (by - ay) ** 2
  const along = length ? Math.min(1, Math.max(0, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / length)) : 0
  return Math.hypot(ax + along * (bx - ax) - x, ay + along * (by - ay) - y)
}

/**
 * Removes the strokes under the eraser, at a point of the strip. `same`: the eraser has not been lifted
 * since it last removed something, and « Annuler » brings all of it back at once.
 */
export function eraseInk(book: InkBook, x: number, y: number, measures: StripMeasure[], same: boolean): InkBook {
  const lefts = new Map(measures.map(({ id, left }) => [id, left]))
  const kept = book.strokes.filter(({ measureId, points }) => {
    const left = lefts.get(measureId)
    if (left === undefined) return true
    return !points.some((point, i) => segmentDistance(x - left, y, points[Math.max(0, i - 1)], point) < ERASER_RADIUS)
  })
  if (kept.length === book.strokes.length) return book
  return same ? { ...book, strokes: kept, future: [] } : change(book, kept)
}

export function undoInk(book: InkBook): InkBook {
  const last = book.past.at(-1)
  return last ? { strokes: last, past: book.past.slice(0, -1), future: [...book.future, book.strokes] } : book
}

export function redoInk(book: InkBook): InkBook {
  const next = book.future.at(-1)
  return next ? { strokes: next, past: [...book.past, book.strokes], future: book.future.slice(0, -1) } : book
}
