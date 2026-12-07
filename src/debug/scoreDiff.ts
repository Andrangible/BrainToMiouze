/**
 * What changed between two scores, as the model reads them: the lines of the score view for the
 * measures that differ. Kept in the debug log when a command is undone, since its snapshot is lost
 * at the next command and the export would no longer show what it had written.
 */
import type { Score } from '../engine/model/types'
import { scoreView } from '../engine/scoreView'

export interface ScoreDiff {
  /** First and last measures that differ (1-based). */
  from: number
  to: number
  /** Staff lines of the score view over these measures, before and after. */
  before: string[]
  after: string[]
}

/** The measures that differ on any staff, or undefined when the music is the same. */
export function changedMeasures(a: Score, b: Score): { from: number; to: number } | undefined {
  const total = Math.max(a.measures.length, b.measures.length)
  const changed: number[] = []
  for (let index = 0; index < total; index++) {
    const same =
      JSON.stringify(a.measures[index]) === JSON.stringify(b.measures[index]) &&
      a.staves.length === b.staves.length &&
      a.staves.every((staff, k) => {
        const other = b.staves[k]
        return other?.id === staff.id && JSON.stringify(staff.measures[index]) === JSON.stringify(other.measures[index])
      })
    if (!same) changed.push(index + 1)
  }
  return changed.length > 0 ? { from: changed[0], to: changed.at(-1)! } : undefined
}

function staffLines(score: Score, from: number, to: number): string[] {
  if (from > score.measures.length) return []
  return scoreView(score, { from, to: Math.min(to, score.measures.length) })
    .split('\n')
    .filter((line) => /^p\d+ m/.test(line))
}

export function scoreDiff(before: Score, after: Score): ScoreDiff | undefined {
  const range = changedMeasures(before, after)
  if (!range) return undefined
  return { ...range, before: staffLines(before, range.from, range.to), after: staffLines(after, range.from, range.to) }
}
