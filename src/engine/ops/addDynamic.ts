import { measureLength } from '../model/duration'
import { add, compare, equals, type Fraction, ZERO } from '../model/fraction'
import { newId } from '../model/ids'
import type { Anchor, DynamicMark, Score, Staff } from '../model/types'
import { measureOnsets } from '../voices'
import { EngineError, type OpResult } from './errors'
import { beatOffset, measureIndex } from './position'
import { findStaff } from './staves'

export const DYNAMIC_MARKS: readonly DynamicMark[] = ['ppp', 'pp', 'p', 'mp', 'mf', 'f', 'ff', 'fff', 'sfz', 'fp']

export interface AddDynamicParams {
  /** Staff id or name, or "all" for every staff. */
  staff: string
  /** 1-based measure and beat (default 1) of the dynamic, or of the start of the hairpin. */
  measure: number
  beat?: number
  mark?: DynamicMark
  hairpin?: {
    type: 'crescendo' | 'diminuendo'
    /** Where the hairpin ends (1-based measure, beat default 1). */
    endMeasure: number
    endBeat?: number
    /** Dynamic written where the hairpin ends, e.g. "f" for "crescendo jusqu'à forte". */
    endMark?: DynamicMark
  }
}

const beatText = (score: Score, index: number, offset: Fraction) => {
  const beatType = score.measures[index].time.beatType
  const value = (offset.n * beatType) / offset.d + 1
  return Number.isInteger(value) ? `${value}` : value.toFixed(2).replace(/0+$/, '')
}

/** Checks that a position is an event onset (or the end of the measure) on this staff. */
function anchorAt(score: Score, staff: Staff, measure: number, beat: number | undefined, allowEnd: boolean): Anchor {
  const index = measureIndex(score, measure)
  const len = measureLength(score.measures[index].time)
  // The end of the previous measure can be written as beat 1 of the next one; the end of the
  // last measure is accepted for a hairpin end.
  const offset =
    allowEnd && beat !== undefined && beat > score.measures[index].time.beats
      ? len
      : beatOffset(score, index, beat ?? 1)
  const starts = measureOnsets(staff.measures[index])
  const valid = allowEnd ? [...starts, len] : starts
  if (!valid.some((onset) => equals(onset, offset))) {
    const choices = starts.map((onset) => beatText(score, index, onset)).join(', ')
    throw new EngineError(
      `Beat ${beat ?? 1} of measure ${measure} falls inside a note of ${staff.name}: use a beat where a note or rest starts (${choices})`,
    )
  }
  return { measure: index, offset }
}

function setMark(score: Score, staff: Staff, anchor: Anchor, mark: DynamicMark): string {
  const measure = staff.measures[anchor.measure]
  measure.dynamics = measure.dynamics.filter((dynamic) => !equals(dynamic.offset, anchor.offset))
  const dynamic = { id: newId(score, 'd'), mark, offset: anchor.offset }
  measure.dynamics.push(dynamic)
  measure.dynamics.sort((a, b) => compare(a.offset, b.offset))
  return dynamic.id
}

/** Position from the start of the score, in whole notes. */
function position(score: Score, anchor: Anchor): Fraction {
  return score.measures
    .slice(0, anchor.measure)
    .reduce((total, info) => add(total, measureLength(info.time)), anchor.offset)
}

/** Writes a dynamic and/or a hairpin (crescendo, diminuendo) on one staff or on every staff. */
export function addDynamic(score: Score, params: AddDynamicParams): OpResult {
  if (!params.mark && !params.hairpin) throw new EngineError('Give a dynamic mark, a hairpin, or both')
  const staves = params.staff.trim().toLowerCase() === 'all' ? score.staves : [findStaff(score, params.staff)]
  if (staves.length === 0) throw new EngineError('The score has no staff yet')
  const changed: string[] = []
  const parts: string[] = []
  for (const staff of staves) {
    const start = anchorAt(score, staff, params.measure, params.beat, false)
    if (params.mark) {
      changed.push(setMark(score, staff, start, params.mark))
    }
    if (params.hairpin) {
      const end = anchorAt(score, staff, params.hairpin.endMeasure, params.hairpin.endBeat, true)
      if (compare(position(score, end), position(score, start)) <= 0) {
        throw new EngineError('The hairpin must end after it starts: give a later end measure or beat')
      }
      // A new hairpin replaces the hairpins it overlaps on this staff.
      score.spanners = score.spanners.filter((spanner) => {
        if (spanner.kind !== 'hairpin' || spanner.staffId !== staff.id) return true
        return (
          compare(position(score, spanner.end), position(score, start)) <= 0 ||
          compare(position(score, spanner.start), position(score, end)) >= 0
        )
      })
      const hairpin = {
        kind: 'hairpin' as const,
        id: newId(score, 's'),
        staffId: staff.id,
        type: params.hairpin.type,
        start,
        end,
      }
      score.spanners.push(hairpin)
      changed.push(hairpin.id)
      if (params.hairpin.endMark) {
        if (
          equals(end.offset, measureLength(score.measures[end.measure].time)) &&
          end.measure + 1 < score.measures.length
        ) {
          changed.push(setMark(score, staff, { measure: end.measure + 1, offset: ZERO }, params.hairpin.endMark))
        } else {
          changed.push(setMark(score, staff, end, params.hairpin.endMark))
        }
      }
    }
  }
  if (params.mark) parts.push(params.mark)
  if (params.hairpin) {
    parts.push(
      `${params.hairpin.type} to measure ${params.hairpin.endMeasure}${params.hairpin.endMark ? ` (${params.hairpin.endMark})` : ''}`,
    )
  }
  return {
    changedIds: changed,
    warnings: [],
    summary: `Added ${parts.join(' and ')} at measure ${params.measure}, beat ${params.beat ?? 1} on ${staves.map((s) => s.id).join(', ')}`,
  }
}
