/**
 * Dynamics and hairpins sit on event onsets of any voice (or the end of a measure). When a region is rewritten,
 * an onset that carried one may disappear: the direction then moves to the nearest onset, so that the
 * score stays valid instead of failing with an internal error.
 */
import { measureLength } from '../model/duration'
import { compare, equals, type Fraction } from '../model/fraction'
import type { Anchor, Dynamic, Score, Staff } from '../model/types'
import { measureOnsets } from '../voices'

function positions(score: Score, staff: Staff, index: number): { starts: Fraction[]; end: Fraction } {
  return { starts: measureOnsets(staff.measures[index]), end: measureLength(score.measures[index].time) }
}

/** The latest onset at or before `offset`. */
function onsetBefore(starts: Fraction[], offset: Fraction): Fraction {
  return starts.filter((start) => compare(start, offset) <= 0).at(-1) ?? starts[0]
}

/** The earliest onset or measure end at or after `offset`. */
function onsetAfter(starts: Fraction[], end: Fraction, offset: Fraction): Fraction {
  return [...starts, end].find((start) => compare(start, offset) >= 0) ?? end
}

const isValid = (starts: Fraction[], end: Fraction, offset: Fraction) =>
  equals(offset, end) || starts.some((start) => equals(start, offset))

const anchorCompare = (a: Anchor, b: Anchor) => a.measure - b.measure || compare(a.offset, b.offset)

/**
 * Re-anchors the dynamics and hairpins of measures `from`–`to` (0-based, inclusive) of a staff after
 * its events changed. A dynamic moves back to the onset before it (dropped if another dynamic is
 * already there); a hairpin start and end move back too (the end moves forward rather than leave the
 * hairpin empty); a hairpin left empty is removed.
 */
export function reanchorDirections(score: Score, staff: Staff, from: number, to: number): void {
  for (let index = from; index <= to; index++) {
    const measure = staff.measures[index]
    if (!measure || measure.dynamics.length === 0) continue
    const { starts, end } = positions(score, staff, index)
    const valid = measure.dynamics.filter((dynamic) => isValid(starts, end, dynamic.offset))
    const moved = measure.dynamics.filter((dynamic) => !isValid(starts, end, dynamic.offset))
    const kept: Dynamic[] = [...valid]
    for (const dynamic of moved) {
      const offset = onsetBefore(starts, dynamic.offset)
      if (kept.some((other) => equals(other.offset, offset))) continue
      kept.push({ ...dynamic, offset })
    }
    measure.dynamics = kept.sort((a, b) => compare(a.offset, b.offset))
  }

  const inRange = (anchor: Anchor) => anchor.measure >= from && anchor.measure <= to
  score.spanners = score.spanners.filter((spanner) => {
    if (spanner.kind !== 'hairpin' || spanner.staffId !== staff.id) return true
    if (inRange(spanner.start)) {
      const { starts, end } = positions(score, staff, spanner.start.measure)
      if (!isValid(starts, end, spanner.start.offset)) {
        spanner.start = { measure: spanner.start.measure, offset: onsetBefore(starts, spanner.start.offset) }
      }
    }
    if (inRange(spanner.end)) {
      const { starts, end } = positions(score, staff, spanner.end.measure)
      if (!isValid(starts, end, spanner.end.offset)) {
        // Back to the onset before, like the dynamic it usually leads to, unless the hairpin would vanish.
        const back = { measure: spanner.end.measure, offset: onsetBefore(starts, spanner.end.offset) }
        spanner.end =
          anchorCompare(spanner.start, back) < 0
            ? back
            : { measure: spanner.end.measure, offset: onsetAfter(starts, end, spanner.end.offset) }
      }
    }
    return anchorCompare(spanner.start, spanner.end) < 0
  })
}
