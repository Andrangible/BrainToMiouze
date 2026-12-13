/**
 * Groups the notes of a capture into onsets: notes that start together form a chord. A staff has one
 * voice, so each onset lasts at most until the next one.
 */
import type { CaptureNote } from '../model/types'

/** Notes starting within this time of the first note of a group belong to the same chord (seconds). */
export const CHORD_WINDOW = 0.06

/**
 * A rolled chord (arpeggiated from the bottom, as André plays the first chord of a phrase on the FP-7:
 * five notes over 106 ms) is one chord: each note comes within ROLL_GAP of the previous one, a third
 * or more from it, a pitch not yet in the group, while the group still sounds; the whole within ROLL_SPAN.
 * A trill (seconds) or a repeated note is never rolled.
 */
const ROLL_GAP = 0.08
const ROLL_SPAN = 0.16
const ROLL_INTERVAL = 3

type Entry = { note: CaptureNote; number: number }

function rolledInto(group: Entry[], entry: Entry): boolean {
  const previous = group.at(-1)!
  const start = entry.note.start
  if (start - group[0].note.start > ROLL_SPAN || start - previous.note.start > ROLL_GAP) return false
  if (entry.note.midi === undefined || previous.note.midi === undefined) return false
  if (Math.abs(entry.note.midi - previous.note.midi) < ROLL_INTERVAL) return false
  if (group.some((other) => other.note.midi === entry.note.midi)) return false
  return group.every((other) => other.note.start + other.note.duration > start + ROLL_HOLD)
}

/**
 * Two notes a second apart join a chord only when struck at the same time: a fast trill plays them
 * 50 to 60 ms apart.
 */
const SECOND_TOGETHER = 0.03

function together(group: Entry[], entry: Entry): boolean {
  const gap = entry.note.start - group[0].note.start
  if (gap > CHORD_WINDOW) return false
  const last = group.at(-1)!.note.midi
  const midi = entry.note.midi
  const second = last !== undefined && midi !== undefined && Math.abs(midi - last) >= 1 && Math.abs(midi - last) <= 2
  return !(second && entry.note.start - group.at(-1)!.note.start > SECOND_TOGETHER)
}

/** The notes of a rolled chord keep sounding together at least this long after the last one starts. */
const ROLL_HOLD = 0.1

/**
 * Ornaments played as notes, folded into one note so that the score shows the ornament rather than a
 * swarm of short notes (André's FP-7 takes, 10 Dec. 2026). Detected on single notes only, from the
 * time between attacks: durations are lengthened by the pedal.
 * - trill: at least TRILL_NOTES notes alternating between two pitches a second apart, attacks at most
 *   TRILL_MAX_IOI apart and TRILL_MEDIAN_IOI apart on median; written on the lower note.
 * - mordent: X Y X, Y a second from X, the first two quick, the third held; written on X.
 * - grace note: a quick note just before a held one, after a longer gap, at most a sixth from it;
 *   written as a grace note and reported.
 */
const TRILL_NOTES = 5
const TRILL_MAX_IOI = 0.25
const TRILL_MEDIAN_IOI = 0.15
const MORDENT_IOI = [0.15, 0.2]
const GRACE_MAX_IOI = 0.2
/** Without a count-in, the grace note must be quicker than this; with one, than this share of a sixteenth. */
const GRACE_FREE_IOI = 0.12
const GRACE_SIXTEENTH = 0.8
/** A grace note is at most this many semitones from a note of the onset it leans on. */
const GRACE_RANGE = 9

/** `from`: when its first note was played (seconds). */
export type CaptureOrnament = ({ type: 'trill'; upper: number } | { type: 'mordent' | 'inverted-mordent' }) & {
  from: number
}

interface Group {
  entries: Entry[]
  ornament?: CaptureOrnament
  /** Notes folded into the ornament, or grace notes left out before this onset. */
  folded?: Entry[]
  graces?: Entry[]
}

function foldOrnaments(groups: Entry[][], qpm?: number): Group[] {
  const single = (k: number) => groups[k]?.length === 1 && groups[k][0].note.midi !== undefined
  const midi = (k: number) => groups[k][0].note.midi!
  const time = (k: number) => groups[k][0].note.start
  const ioi = (k: number) => (k + 1 < groups.length ? time(k + 1) - time(k) : Infinity)
  const second = (a: number, b: number) => Math.abs(a - b) >= 1 && Math.abs(a - b) <= 2
  const graceLimit = Math.min(GRACE_MAX_IOI, qpm ? (GRACE_SIXTEENTH * 15) / qpm : GRACE_FREE_IOI)
  const result: Group[] = []
  let k = 0
  while (k < groups.length) {
    if (single(k)) {
      // Trill: the longest alternation of two pitches a second apart.
      let end = k
      while (
        single(end + 1) &&
        ioi(end) <= TRILL_MAX_IOI &&
        second(midi(end), midi(end + 1)) &&
        (end === k || midi(end + 1) === midi(end - 1))
      ) {
        end += 1
      }
      const count = end - k + 1
      const gaps = Array.from({ length: count - 1 }, (_, i) => ioi(k + i)).sort((a, b) => a - b)
      if (count >= TRILL_NOTES && gaps[Math.floor(gaps.length / 2)] <= TRILL_MEDIAN_IOI) {
        const entries = groups.slice(k, end + 1).map((group) => group[0])
        const lower = Math.min(midi(k), midi(k + 1))
        const main = entries.find((entry) => entry.note.midi === lower)!
        const last = entries[entries.length - 1].note
        result.push({
          entries: [
            { ...main, note: { ...main.note, start: time(k), duration: last.start + last.duration - time(k) } },
          ],
          ornament: { type: 'trill', upper: Math.max(midi(k), midi(k + 1)), from: time(k) },
          folded: entries.filter((entry) => entry !== main),
        })
        k = end + 1
        continue
      }
      // Mordent: X Y X, the third held.
      if (
        single(k + 1) &&
        single(k + 2) &&
        midi(k + 2) === midi(k) &&
        second(midi(k), midi(k + 1)) &&
        ioi(k) <= MORDENT_IOI[0] &&
        ioi(k + 1) <= MORDENT_IOI[1] &&
        ioi(k + 2) >= 2 * ioi(k + 1)
      ) {
        // Played around the beat: placed on its middle note, as a mordent starts on the beat.
        const first = groups[k][0]
        const start = time(k + 1)
        const last = groups[k + 2][0].note
        result.push({
          entries: [{ ...first, note: { ...first.note, start, duration: last.start + last.duration - start } }],
          ornament: { type: midi(k + 1) < midi(k) ? 'mordent' : 'inverted-mordent', from: time(k) },
          folded: [groups[k + 1][0], groups[k + 2][0]],
        })
        k += 3
        continue
      }
      // Grace note: quick, after a longer gap, before a held note.
      const before = k > 0 ? time(k) - time(k - 1) : Infinity
      if (
        k + 1 < groups.length &&
        ioi(k) <= graceLimit &&
        before >= 2.5 * ioi(k) &&
        ioi(k + 1) >= 2 * ioi(k) &&
        groups[k + 1][0].note.midi !== undefined &&
        // Near its note: a quick bass under a melody note is a note of the other hand, not a grace note.
        groups[k + 1].some((entry) => {
          const grace = groups[k][0].note.midi
          return (
            entry.note.midi !== undefined && grace !== undefined && Math.abs(entry.note.midi - grace) <= GRACE_RANGE
          )
        })
      ) {
        result.push({ entries: groups[k + 1], graces: [groups[k][0]] })
        k += 2
        continue
      }
    }
    result.push({ entries: groups[k] })
    k += 1
  }
  return result
}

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
  /** An ornament played as notes (trill, mordent), now this single note. */
  ornament?: CaptureOrnament
  /** The other notes of the ornament. */
  folded?: { note: CaptureNote; number: number }[]
  /** Grace notes played just before, left out. */
  graces?: { note: CaptureNote; number: number }[]
}

export function groupOnsets(notes: readonly CaptureNote[], voice: Voice = 'all', qpm?: number): Onset[] {
  const numbered = notes
    .map((note, index) => ({ note, number: index + 1 }))
    .sort((a, b) => a.note.start - b.note.start || (a.note.midi ?? 0) - (b.note.midi ?? 0))
  const groups: Entry[][] = []
  for (const entry of numbered) {
    const group = groups.at(-1)
    // Anchored on the first note of the group, so that a fast run is not merged into one chord.
    if (group && (together(group, entry) || rolledInto(group, entry))) group.push(entry)
    else groups.push([entry])
  }
  const onsets = foldOrnaments(groups, qpm).map(({ entries: group, ornament, folded, graces }): Onset => {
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
      ...(ornament ? { ornament } : {}),
      ...(folded ? { folded } : {}),
      ...(graces ? { graces } : {}),
    }
  })
  onsets.forEach((onset, index) => {
    const next = onsets[index + 1]
    if (next) onset.end = Math.min(onset.end, next.time)
  })
  return onsets
}
