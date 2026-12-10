import type { Id, Score } from './types'

/**
 * Id prefixes by element kind. Ids stay short (they are shown to the LLM) and unique in the score.
 * p: staff (part), m: staff measure, e: event, n: note head, t: tuplet, s: spanner, d: dynamic, h: chord symbol (harmony).
 */
export type IdPrefix = 'p' | 'm' | 'e' | 'n' | 't' | 's' | 'd' | 'h'

/** Returns a new id and advances the score counter. Ids are deterministic for a given history. */
export function newId(score: Pick<Score, 'nextId'>, prefix: IdPrefix): Id {
  const id = `${prefix}${score.nextId}`
  score.nextId += 1
  return id
}
