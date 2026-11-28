import type { Score } from '../model/types'

export const DEFAULT_TITLE = 'Sans titre'

/** The score with a new title (trimmed; empty gives the default title). A metadata change, not a command. */
export function renameScore(score: Score, title: string): Score {
  return { ...score, title: title.replace(/\s+/g, ' ').trim() || DEFAULT_TITLE }
}
