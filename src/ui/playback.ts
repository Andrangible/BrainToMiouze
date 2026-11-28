/** Playback helpers for the UI: the tempo chosen by the listener, where to start, what sounds when. */
import { type Cue, clampTempo, DEFAULT_TEMPO, toSeconds } from '../engine/export/midi'
import type { Score } from '../engine/model/types'
import { locate } from '../engine/query'
import type { UISelection } from '../session/session'

const TEMPO_KEY = 'braintomiouze.tempo'

export function loadTempo(): number {
  try {
    const stored = Number(localStorage.getItem(TEMPO_KEY))
    if (stored) return clampTempo(stored)
  } catch {
    // Storage unavailable: default tempo.
  }
  return DEFAULT_TEMPO
}

export function saveTempo(tempo: number): void {
  try {
    localStorage.setItem(TEMPO_KEY, String(tempo))
  } catch {
    // Not persisted.
  }
}

/** Measure (0-based) where playback starts: the selected measure or note, else the beginning. */
export function startMeasure(score: Score, selection: UISelection | undefined): number {
  if (selection?.kind === 'range') return Math.max(0, selection.from - 1)
  if (selection?.kind === 'notes') {
    const measures = selection.ids.flatMap((id) => locate(score, id)?.measureIndex ?? [])
    if (measures.length > 0) return Math.min(...measures)
  }
  return 0
}

export interface TimedCue {
  ids: string[]
  start: number
  end: number
}

export function timedCues(cues: Cue[], tempo: number): TimedCue[] {
  return cues.map((cue) => ({ ids: cue.ids, start: toSeconds(cue.start, tempo), end: toSeconds(cue.end, tempo) }))
}

/** Note heads sounding at a time in seconds. */
export function soundingIds(cues: TimedCue[], time: number): string[] {
  return cues.filter((cue) => cue.start <= time && time < cue.end).flatMap((cue) => cue.ids)
}
