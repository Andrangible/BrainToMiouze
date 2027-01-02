import { describe, expect, it } from 'vitest'
import { addStroke, clearInk, emptyBook, eraseInk, placeStroke, redoInk, undoInk } from './book'
import type { InkPoint } from './pen'

const measures = [
  { id: 'm1', left: 0, right: 20 },
  { id: 'm2', left: 20, right: 50 },
]
const points = (...list: [number, number][]) => list.map(([x, y]): InkPoint => [x, y, 0, 0.5, 0, 0])
const stroke = (...list: [number, number][]) => placeStroke(points(...list), measures)!

describe('ink of a staff', () => {
  it('a stroke belongs to the measure its middle is in, from the start of it', () => {
    expect(stroke([18, 1], [26, 2])).toMatchObject({ measureId: 'm2' })
    expect(stroke([18, 1], [26, 2]).points.map(([x]) => x)).toEqual([-2, 6])
    expect(stroke([-3, 0]).measureId).toBe('m1')
    expect(stroke([60, 0]).measureId).toBe('m2')
    expect(placeStroke(points([1, 1]), [])).toBeUndefined()
    expect(placeStroke([], measures)).toBeUndefined()
  })

  it('undoes and redoes stroke by stroke', () => {
    const [a, b] = [stroke([1, 1]), stroke([2, 1])]
    const two = addStroke(addStroke(emptyBook, a), b)
    expect(undoInk(two).strokes).toEqual([a])
    expect(redoInk(undoInk(two)).strokes).toEqual([a, b])
    expect(undoInk(undoInk(undoInk(two))).strokes).toEqual([])
    // Writing after an undo leaves nothing to redo.
    expect(addStroke(undoInk(two), a).future).toEqual([])
    expect(undoInk(clearInk(two)).strokes).toEqual([a, b])
    expect(clearInk(emptyBook)).toBe(emptyBook)
  })

  it('the eraser removes the strokes it touches, between two points too; one undo brings a pass back', () => {
    const line = stroke([22, 0], [32, 0])
    const other = stroke([40, 3])
    const book = addStroke(addStroke(emptyBook, line), other)
    expect(eraseInk(book, 27, 1, measures, false)).toBe(book)
    const first = eraseInk(book, 27, 0.3, measures, false)
    expect(first.strokes).toEqual([other])
    const both = eraseInk(first, 40, 3, measures, true)
    expect(both.strokes).toEqual([])
    expect(undoInk(both).strokes).toEqual([line, other])
  })

  it('follows its measure; the ink of a measure that is gone is left alone', () => {
    const book = addStroke(emptyBook, stroke([22, 0]))
    const moved = [{ id: 'm2', left: 5, right: 30 }]
    expect(eraseInk(book, 7, 0, moved, false).strokes).toEqual([])
    expect(eraseInk(book, 2, 0, [{ id: 'm1', left: 0, right: 20 }], false)).toBe(book)
  })
})
