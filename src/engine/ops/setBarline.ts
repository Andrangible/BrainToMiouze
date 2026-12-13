/**
 * set_barline: a double or final barline at the end of a measure, or a plain one again (André, 13 Dec.
 * 2026: « marquer les deux parties avec une double barre de mesure »). It belongs to the whole score,
 * like the key and the time.
 */
import type { BarStyle, Score } from '../model/types'
import type { OpResult } from './errors'
import { measureIndex } from './position'

export interface SetBarlineParams {
  /** 1-based measure whose end gets the barline. */
  measure: number
  style: BarStyle | 'regular'
}

export function setBarline(score: Score, params: SetBarlineParams): OpResult {
  const index = measureIndex(score, params.measure)
  const info = score.measures[index]
  if (params.style === 'regular') delete info.barline
  else info.barline = params.style
  const last = index === score.measures.length - 1
  const name = params.style === 'regular' ? 'a plain barline' : `a ${params.style} barline`
  return {
    changedIds: [],
    warnings:
      last && params.style !== 'final'
        ? ['The last measure is printed with a final barline anyway; this one shows once measures follow']
        : [],
    summary: `OK. ${name[0].toUpperCase()}${name.slice(1)} at the end of measure ${params.measure}.`,
  }
}
