import { createScore } from './build'
import type { Score } from './model/types'

/** A new score: one empty measure in C major, 4/4, no staff yet. */
export function createEmptyScore(title = 'Sans titre'): Score {
  return createScore({ title, key: { fifths: 0, mode: 'major' }, time: { beats: 4, beatType: 4 }, measureCount: 1 })
}
