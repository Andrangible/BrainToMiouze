/**
 * Groups the notes of a capture into onsets: notes that start together form a chord. A staff has one
 * voice, so each onset lasts at most until the next one.
 */
import type { CaptureNote } from '../model/types'

/** Notes starting within this time of the first note of a group belong to the same chord (seconds). */
export const CHORD_WINDOW = 0.06

export type Voice = 'all' | 'top' | 'bottom'

export interface Onset {
  /** Start of the earliest note, in seconds. */
  time: number
  /** End of the latest kept note, clipped to the next onset (seconds). */
  end: number
  /** Sorted MIDI pitches; empty for unpitched sounds. */
  midis: number[]
  /** The capture notes kept in this onset, with their 1-based numbers in the capture. */
  notes: { note: CaptureNote; number: number }[]
  /** Confidence × duration of the loudest note, to choose which onset to drop on a collision. */
  weight: number
}

export function groupOnsets(notes: readonly CaptureNote[], voice: Voice = 'all'): Onset[] {
  const numbered = notes
    .map((note, index) => ({ note, number: index + 1 }))
    .sort((a, b) => a.note.start - b.note.start || (a.note.midi ?? 0) - (b.note.midi ?? 0))
  const groups: { note: CaptureNote; number: number }[][] = []
  for (const entry of numbered) {
    const group = groups.at(-1)
    // Anchored on the first note of the group, so that a fast run is not merged into one chord.
    if (group && entry.note.start - group[0].note.start <= CHORD_WINDOW) group.push(entry)
    else groups.push([entry])
  }
  const onsets = groups.map((group): Onset => {
    // One head per pitch: keep the most confident duplicate.
    const byMidi = new Map<number | undefined, { note: CaptureNote; number: number }>()
    for (const entry of group) {
      const existing = byMidi.get(entry.note.midi)
      if (!existing || entry.note.confidence > existing.note.confidence) byMidi.set(entry.note.midi, entry)
    }
    let kept = [...byMidi.values()].sort((a, b) => (a.note.midi ?? 0) - (b.note.midi ?? 0))
    if (voice === 'top') kept = kept.slice(-1)
    if (voice === 'bottom') kept = kept.slice(0, 1)
    return {
      time: group[0].note.start,
      end: Math.max(...kept.map((entry) => entry.note.start + entry.note.duration)),
      midis: kept.flatMap((entry) => (entry.note.midi === undefined ? [] : [entry.note.midi])),
      notes: kept,
      weight: Math.max(...kept.map((entry) => entry.note.confidence * entry.note.duration)),
    }
  })
  onsets.forEach((onset, index) => {
    const next = onsets[index + 1]
    if (next) onset.end = Math.min(onset.end, next.time)
  })
  return onsets
}
