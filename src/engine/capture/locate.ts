/**
 * Where the notes of a short capture already are in the score: the user plays a few notes to point at
 * them (« les notes que je viens de jouer doivent être dans la même voix », André, 18 Dec. 2026), and
 * the model needs their ids, not a new copy of them. The capture's line (the top note of each onset)
 * is aligned with the attacks of each staff, all voices together, by dynamic programming: other notes
 * of the staff between them (chords, another voice) cost little, a played note not found costs more.
 */
import { add, type Fraction, sum, ZERO } from '../model/fraction'
import { eventLength } from '../model/duration'
import { midiNumber } from '../model/pitch'
import type { Capture, Score, Staff } from '../model/types'
import { soundingNotes } from '../ops/captures'
import { measureVoices } from '../voices'
import { groupOnsets } from './chords'

export interface CaptureMatch {
  staffId: string
  /** First and last measure of the notes found. */
  measures: [number, number]
  /** Ids of the note heads found, in the order played. */
  ids: string[]
  /** Voices (1-based) the notes found are in. */
  voices: number[]
  /** Played notes found, out of the capture's line. */
  found: number
  total: number
  /** Octaves from what was played to the score (1: the score an octave higher; 0: same octave). */
  octaves: number
}

interface Attack {
  id: string
  midi: number
  measure: number
  voice: number
}

/** A capture longer than this is music to write, not notes to point at. */
const MAX_LINE = 48
const MIN_LINE = 3
const FOUND = 2
const SKIPPED = 0.3
const MISSED = 1.5
/** Score attacks that may lie between two notes found. */
const WINDOW = 12
const MAX_MISSED = 2

/** The attacks of a staff, all voices, in time order (higher note first at one place); tied continuations left out. */
function staffAttacks(staff: Staff): Attack[] {
  const list: (Attack & { at: number })[] = []
  const tied = new Map<number, Set<number>>()
  let start: Fraction = ZERO
  const value = (a: Fraction) => a.n / a.d
  staff.measures.forEach((measure, index) => {
    measureVoices(measure).forEach((events, voice) => {
      let offset: Fraction = ZERO
      const held = tied.get(voice) ?? new Set<number>()
      const next = new Set<number>()
      for (const event of events) {
        if (event.kind === 'note') {
          for (const head of event.heads) {
            const midi = midiNumber(head.pitch)
            if (!held.has(midi)) {
              list.push({ id: head.id, midi, measure: index + 1, voice: voice + 1, at: value(add(start, offset)) })
            }
            if (head.tieToNext) next.add(midi)
          }
        }
        held.clear()
        for (const midi of next) held.add(midi)
        next.clear()
        offset = add(offset, eventLength(event))
      }
      tied.set(voice, held)
    })
    // Every voice fills the measure: voice 1 gives its length.
    start = add(start, sum(measure.events.map(eventLength)))
  })
  return list.sort((a, b) => a.at - b.at || b.midi - a.midi)
}

/** The best alignment of a line of pitches with a staff's attacks, or undefined. */
function align(line: number[], attacks: Attack[]): { score: number; picked: number[] } | undefined {
  const n = line.length
  const best: number[][] = line.map(() => new Array<number>(attacks.length).fill(-Infinity))
  const back: ([number, number] | undefined)[][] = line.map(() => new Array(attacks.length).fill(undefined))
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < attacks.length; j++) {
      if (attacks[j].midi !== line[i]) continue
      // Starting here: the played notes before it not found.
      let value = i <= MAX_MISSED ? -MISSED * i : -Infinity
      let from: [number, number] | undefined
      for (let p = Math.max(0, i - 1 - MAX_MISSED); p < i; p++) {
        for (let q = Math.max(0, j - 1 - WINDOW); q < j; q++) {
          const prior = best[p][q]
          if (prior === -Infinity) continue
          const candidate = prior - SKIPPED * (j - q - 1) - MISSED * (i - p - 1)
          if (candidate > value) {
            value = candidate
            from = [p, q]
          }
        }
      }
      if (value === -Infinity) continue
      best[i][j] = value + FOUND
      back[i][j] = from
    }
  }
  let end: [number, number] | undefined
  let top = -Infinity
  for (let i = Math.max(0, n - 1 - MAX_MISSED); i < n; i++) {
    for (let j = 0; j < attacks.length; j++) {
      const value = best[i][j] - MISSED * (n - 1 - i)
      if (value > top) {
        top = value
        end = [i, j]
      }
    }
  }
  if (!end) return undefined
  const picked: number[] = []
  for (let at: [number, number] | undefined = end; at; at = back[at[0]][at[1]]) picked.unshift(at[1])
  return { score: top, picked }
}

/** Where the line of a short capture is found in the score, best first (at most two); empty when nowhere. */
export function locateCapture(score: Score, capture: Capture): CaptureMatch[] {
  if (capture.kind === 'rhythm') return []
  const onsets = groupOnsets(soundingNotes(capture), 'all').filter((onset) => onset.midis.length > 0)
  if (onsets.length < MIN_LINE || onsets.length > MAX_LINE) return []
  const line = onsets.map((onset) => Math.max(...onset.midis))
  const matches: (CaptureMatch & { score: number })[] = []
  for (const staff of score.staves) {
    const attacks = staffAttacks(staff)
    if (attacks.length === 0) continue
    for (const octaves of [0, -1, 1]) {
      const result = align(
        line.map((midi) => midi + 12 * octaves),
        attacks,
      )
      if (!result) continue
      const found = result.picked.length
      if (found < Math.max(MIN_LINE, Math.ceil(line.length * 0.7))) continue
      const notes = result.picked.map((index) => attacks[index])
      matches.push({
        staffId: staff.id,
        measures: [notes[0].measure, notes[notes.length - 1].measure],
        ids: notes.map((note) => note.id),
        voices: [...new Set(notes.map((note) => note.voice))].sort(),
        found,
        total: line.length,
        octaves,
        // Another octave costs a little: the same octave wins a tie.
        score: result.score - (octaves === 0 ? 0 : 1),
      })
    }
  }
  return matches
    .sort((a, b) => b.score - a.score)
    .slice(0, 2)
    .map(({ score: _score, ...match }) => match)
}

/** One line of the capture view: where its notes already are. */
export function locateText(score: Score, capture: Capture): string | undefined {
  const matches = locateCapture(score, capture)
  if (matches.length === 0) return undefined
  const text = matches.map((match) => {
    const where =
      match.measures[0] === match.measures[1] ? `m${match.measures[0]}` : `m${match.measures[0]}–${match.measures[1]}`
    const octave =
      match.octaves === 0
        ? ''
        : `, ${Math.abs(match.octaves)} octave(s) ${match.octaves > 0 ? 'higher' : 'lower'} in the score`
    return (
      `${match.staffId} ${where}, ${match.found} of ${match.total} played notes, in voice(s) ${match.voices.join(', ')}${octave}: ` +
      match.ids.join(' ')
    )
  })
  return (
    `Already in the score (the user may have played them to point at these notes, e.g. a correction about them: ` +
    `then act on these ids, do not write the capture again): ${text.join('; or ')}`
  )
}
