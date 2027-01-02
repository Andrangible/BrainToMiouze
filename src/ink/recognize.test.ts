import { describe, expect, it } from 'vitest'
import type { InkPosition } from './geometry'
import { recognizeInk } from './recognize'

// Strokes drawn by hand here, in staff spaces: x to the right, y down from the top line.

const line = (...points: [number, number][]): InkPosition[] => points.map(([x, y]) => ({ x, y }))
const yOf = (position: number) => 4 - position / 2
const slash = (x: number, position: number) => line([x + 0.4, yOf(position) - 0.35], [x - 0.4, yOf(position) + 0.35])
const oval = (x: number, position: number) =>
  Array.from({ length: 25 }, (_, index) => {
    const angle = (index / 24) * 2 * Math.PI - 1
    return { x: x + 0.55 * Math.cos(angle), y: yOf(position) + 0.4 * Math.sin(angle) }
  })
const up = (x: number, position: number) => line([x + 0.45, yOf(position) - 3.2], [x + 0.45, yOf(position)])
const down = (x: number, position: number) => line([x - 0.45, yOf(position)], [x - 0.45, yOf(position) + 3.2])
/** A flag on a stem that points up, `lower` spaces under its top. */
const flag = (x: number, position: number, lower = 0) => {
  const top = yOf(position) - 3.2 + lower
  return line([x + 0.45, top], [x + 1, top + 0.5], [x + 1.3, top + 1.2])
}
const read = (...strokes: InkPosition[][]) => recognizeInk(strokes)
const event = (value: number, positions: number[], more = {}) =>
  expect.objectContaining({ value, positions, dotted: false, ...more })

describe('handwriting read by rules', () => {
  it('notes, by their head, stem and flags', () => {
    expect(read(oval(5, 3)).events).toEqual([event(1, [3])])
    expect(read(oval(5, 2), up(5, 2)).events).toEqual([event(2, [2])])
    expect(read(slash(5, 5), down(5, 5)).events).toEqual([event(4, [5])])
    expect(read(slash(5, 1), up(5, 1), flag(5, 1)).events).toEqual([event(8, [1])])
    expect(read(slash(5, 1), up(5, 1), flag(5, 1), flag(5, 1, 0.8)).events).toEqual([event(16, [1])])
  })

  it('a stem and its flag in one stroke', () => {
    const stem = line([4.55, 1.5], [4.55, 4.5], [5.2, 4], [5.5, 3.2])
    expect(read(slash(5, 5), stem).events).toEqual([event(8, [5])])
  })

  it('beamed notes, in any order of strokes', () => {
    const beam = line([5.45, yOf(1) - 3.2], [8.45, yOf(1) - 3.2])
    const strokes = [slash(5, 1), slash(8, 1), up(5, 1), up(8, 1), beam]
    expect(read(...strokes).events).toEqual([event(8, [1]), event(8, [1])])
    expect(read(...strokes.reverse()).events).toEqual([event(8, [1]), event(8, [1])])
  })

  it('a chord', () => {
    expect(read(slash(5, 0), slash(5, 2), line([5.45, -0.5], [5.45, 4])).events).toEqual([event(4, [0, 2])])
  })

  it('rests', () => {
    expect(read(line([5, 1.2], [6.2, 1.2])).events).toEqual([event(1, [])])
    expect(read(line([5, 1.8], [6.2, 1.8])).events).toEqual([event(2, [])])
    expect(read(line([5.5, 0.8], [5, 1.3], [5.1, 1.7], [5.6, 2.1], [5.5, 2.7], [4.9, 3])).events).toEqual([
      event(4, []),
    ])
    const seven = line([5, 1.2], [6, 1.2], [5.5, 3.1])
    expect(read(seven).events).toEqual([event(8, [])])
    expect(read(seven, line([5.1, 2], [5.75, 1.9])).events).toEqual([event(16, [])])
  })

  it('accidentals and dots, on their note or alone', () => {
    const sharp = [
      line([3, 1.6], [3, 3.4]),
      line([3.4, 1.6], [3.4, 3.4]),
      line([2.6, 2.3], [3.8, 2.2]),
      line([2.6, 2.8], [3.8, 2.7]),
    ]
    const flat = line([3, 0.6], [3, 2.9], [3.4, 2.2], [3.7, 2.4], [3.5, 2.7], [3, 2.9])
    const natural = [line([3, 1.5], [3, 2.9], [3.6, 2.7]), line([3, 2.2], [3.6, 2], [3.6, 3.6])]
    const note = [slash(5, 3), up(5, 3)]
    expect(read(...sharp, ...note).events).toEqual([event(4, [3], { accidental: 'sharp' })])
    expect(read(flat, ...note).events).toEqual([event(4, [3], { accidental: 'flat' })])
    expect(read(...natural, ...note).events).toEqual([event(4, [3], { accidental: 'natural' })])
    expect(read(flat).marks).toEqual([expect.objectContaining({ kind: 'flat' })])
    const dot = line([6.2, 2.3], [6.25, 2.35], [6.2, 2.4])
    expect(read(...note, dot).events).toEqual([event(4, [3], { dotted: true })])
    expect(read(dot).marks).toEqual([expect.objectContaining({ kind: 'dot' })])
  })

  it('gestures: a scribble, a loop', () => {
    const scribble = line([5, 3], [6, 1], [5.2, 3], [6.2, 1], [5.4, 3], [6.4, 1], [5.6, 3])
    expect(read(scribble)).toMatchObject({ events: [], gestures: [{ kind: 'scribble' }], unread: [] })
    const loop = oval(5, 4).map(({ x, y }) => ({ x: 5 + (x - 5) * 3, y: 2 + (y - 2) * 4 }))
    expect(read(loop)).toMatchObject({ events: [], gestures: [{ kind: 'loop' }], unread: [] })
  })

  it('strokes that fit nothing stay unread', () => {
    expect(read(line([5, -3], [9, 6])).unread).toEqual([0])
    expect(read()).toEqual({ events: [], marks: [], gestures: [], unread: [] })
  })
})
