import { Interval, Note } from 'tonal'
import { keyTonic } from '../model/key'
import { formatPitch, parsePitch } from '../model/pitch'
import type { KeySignature, Pitch, PitchClassName, Score } from '../model/types'
import { EngineError, type OpResult } from './errors'
import { changedIdsOf } from './insertNotes'
import { rangeWarnings } from './pitches'
import { describeSelection, resolveSelection, type SelectionInput } from './selection'
import { keyFromTonic } from './setKeyTime'

export interface TransposeParams {
  selection: SelectionInput
  /** Interval in Tonal notation: "3m" (minor third up), "-2M" (major second down), "8P" (octave). */
  interval: string
  /** Transpose the key signature too. Default: yes when the whole score is selected. */
  key?: boolean
}

function parseInterval(name: string): string {
  const trimmed = name.trim()
  const interval = Interval.get(trimmed)
  if (interval.empty) {
    throw new EngineError(
      `Unknown interval "${name}": use "3m" (minor third up), "-2M" (major second down), "5P", "8P"…`,
    )
  }
  return interval.name
}

/** Transposes a pitch by an interval, with Tonal's spelling; beyond a double accidental, the enharmonic. */
export function transposePitch(pitch: Pitch, interval: string): Pitch {
  const result = Note.transpose(formatPitch(pitch), interval)
  if (!result) throw new EngineError(`Cannot transpose ${formatPitch(pitch)} by ${interval}`)
  const transposed = parsePitch(result)
  if (Math.abs(transposed.alter) <= 2) return transposed
  return parsePitch(Note.enharmonic(result))
}

/** Transposes the selected notes (and the key signature when the whole score is selected). */
export function transpose(score: Score, params: TransposeParams): OpResult {
  const interval = parseInterval(params.interval)
  const selection = resolveSelection(score, params.selection)
  const withKey = params.key ?? selection.wholeScore
  const warnings: string[] = []

  // Key signatures first, so that note spellings can follow the new key.
  // When the target key would need more than 7 accidentals, the enharmonic key is used, and the
  // notes of that measure move by a diminished second (G# major → Ab major: G# → Ab, E → Fb).
  const newKeys = new Map<number, KeySignature>()
  const enharmonicShift = new Map<number, string>()
  if (withKey) {
    for (let index = selection.from; index <= selection.to; index++) {
      const key = score.measures[index].key
      const tonic = Note.pitchClass(Note.transpose(keyTonic(key), interval))
      try {
        newKeys.set(index, keyFromTonic(tonic, key.mode))
      } catch {
        newKeys.set(index, keyFromTonic(Note.enharmonic(tonic), key.mode))
        enharmonicShift.set(index, Note.get(tonic).alt > 0 ? '2d' : '-2d')
      }
    }
  }

  const done = new Set<string>()
  const touched = []
  for (const { staff, measure, event, head } of selection.events) {
    if (event.kind !== 'note') continue
    const shift = enharmonicShift.get(measure)
    const move = (pitch: Pitch) => {
      const moved = transposePitch(pitch, interval)
      return shift ? transposePitch(moved, shift) : moved
    }
    const heads = head ? [head] : event.heads
    for (const target of heads) {
      if (done.has(target.id)) continue
      done.add(target.id)
      target.pitch = move(target.pitch)
    }
    if (event.ornament?.type === 'trill' && event.ornament.auxiliary) {
      event.ornament.auxiliary = move(event.ornament.auxiliary)
    }
    // Grace notes follow their note (once, with its first head).
    if (event.graces && (!head || head === event.heads[0]) && !done.has(`${event.id}:graces`)) {
      done.add(`${event.id}:graces`)
      event.graces = event.graces.map((grace) => ({ pitch: move(grace.pitch) }))
    }
    touched.push({ staff, event })
  }
  for (const [index, key] of newKeys) score.measures[index].key = key

  // Chord symbols of the measures follow a transposition of whole measures (not of chosen notes).
  let chords = 0
  if (!selection.byNotes) {
    for (const staff of selection.staves) {
      for (let index = selection.from; index <= selection.to; index++) {
        for (const chord of staff.measures[index].chords ?? []) {
          const shift = enharmonicShift.get(index)
          const move = (name: PitchClassName): PitchClassName => {
            let pitch = transposePitch({ ...name, octave: 4 }, interval)
            if (shift) pitch = transposePitch(pitch, shift)
            return { step: pitch.step, alter: pitch.alter }
          }
          chord.root = move(chord.root)
          if (chord.bass) chord.bass = move(chord.bass)
          chords += 1
        }
      }
    }
  }

  for (const staff of selection.staves) {
    warnings.push(
      ...rangeWarnings(
        staff,
        touched.filter((entry) => entry.staff === staff).map((entry) => entry.event),
      ),
    )
  }
  const keyText =
    newKeys.size > 0
      ? `, key signature too${enharmonicShift.size > 0 ? ' (enharmonic key, fewer accidentals)' : ''}`
      : ''
  return {
    changedIds: changedIdsOf(touched.map((entry) => entry.event)),
    warnings,
    summary: `Transposed ${done.size} note(s) by ${interval} (${describeSelection(selection)})${keyText}${chords > 0 ? `, ${chords} chord symbol(s) too` : ''}`,
  }
}
