import { Key } from 'tonal'
import { restValuesToFill } from '../measure'
import { eventLength, measureLength } from '../model/duration'
import { add, compare, type Fraction, ZERO } from '../model/fraction'
import { newId } from '../model/ids'
import type { Event, KeySignature, Score, TimeSignature } from '../model/types'
import { measureVoices, setVoiceEvents, tidyRests, trimVoices } from '../voices'
import { EngineError, type OpResult } from './errors'
import { measureIndex } from './position'
import { dropChordsPast } from './chordSymbols'
import { ensureMeasureCount, fullMeasureRest } from './timeline'

export interface SetKeyTimeParams {
  /** 1-based measure where the change starts (default 1). */
  measure?: number
  key?: { tonic: string; mode: 'major' | 'minor' }
  time?: { beats: number; beatType: number }
}

const BEAT_TYPES = [1, 2, 4, 8, 16, 32]

export function keyFromTonic(tonic: string, mode: 'major' | 'minor'): KeySignature {
  const key = mode === 'major' ? Key.majorKey(tonic.trim()) : Key.minorKey(tonic.trim())
  if (!key.tonic) throw new EngineError(`Unknown tonic "${tonic}": use a note name such as "C", "Eb" or "F#"`)
  if (Math.abs(key.alteration) > 7) {
    throw new EngineError(`${tonic} ${mode} needs ${Math.abs(key.alteration)} accidentals: use the enharmonic key`)
  }
  return { fifths: key.alteration, mode }
}

const sameKey = (a: KeySignature, b: KeySignature) => a.fifths === b.fifths && a.mode === b.mode
const sameTime = (a: TimeSignature, b: TimeSignature) => a.beats === b.beats && a.beatType === b.beatType

/** Refits a measure to a new length: trailing rests are recomputed; written notes must still fit. */
function refit(score: Score, events: Event[], newLength: Fraction, where: string): Event[] {
  if (events.length === 1 && events[0].kind === 'rest' && events[0].fullMeasure) return events
  // Keep everything up to the end of the last note (or tuplet member).
  let keepCount = 0
  let position = ZERO
  let contentEnd = ZERO
  events.forEach((event, index) => {
    position = add(position, eventLength(event))
    if (event.kind === 'note' || event.tuplet) {
      keepCount = index + 1
      contentEnd = position
    }
  })
  if (keepCount === 0) return [fullMeasureRest(score)]
  if (compare(contentEnd, newLength) > 0) {
    throw new EngineError(`${where} has notes that no longer fit in the new time signature: shorten them first`)
  }
  const rests = restValuesToFill(contentEnd, newLength).map((value): Event => ({
    kind: 'rest',
    id: newId(score, 'e'),
    value,
    dots: 0,
  }))
  return [...events.slice(0, keepCount), ...rests]
}

/** Sets the key and/or time signature from a measure up to the next change (or the end). */
export function setKeyTime(score: Score, params: SetKeyTimeParams): OpResult {
  if (!params.key && !params.time) throw new EngineError('Give a key, a time signature, or both')
  // The measure after the last one is added: the next part of a take after free measures or a cadenza
  // gets its time before it is written.
  const start = measureIndex(score, params.measure ?? 1, { allowAppend: true })
  const parts: string[] = []
  const added = start === score.measures.length
  if (added) ensureMeasureCount(score, start + 1)
  const before = JSON.stringify(score.measures.map((info) => [info.key, info.time, info.timeHidden]))

  if (params.key) {
    const key = keyFromTonic(params.key.tonic, params.key.mode)
    const previous = score.measures[start].key
    for (let i = start; i < score.measures.length && sameKey(score.measures[i].key, previous); i++) {
      score.measures[i].key = { ...key }
    }
    parts.push(`key ${params.key.tonic} ${params.key.mode} (${key.fifths} fifths)`)
  }

  if (params.time) {
    const { beats, beatType } = params.time
    if (!Number.isInteger(beats) || beats < 1 || beats > 32 || !BEAT_TYPES.includes(beatType)) {
      throw new EngineError(`Invalid time signature ${beats}/${beatType}`)
    }
    const time = { beats, beatType }
    const previous = score.measures[start].time
    for (let i = start; i < score.measures.length && sameTime(score.measures[i].time, previous); i++) {
      for (const staff of score.staves) {
        const measure = staff.measures[i]
        measureVoices(measure).forEach((events, voice) => {
          const where = `Measure ${i + 1}${voice > 0 ? ` (voice ${voice + 1})` : ''} of ${staff.name}`
          setVoiceEvents(measure, voice, refit(score, events, measureLength(time), where))
          tidyRests(measure, voice, measureLength(time))
        })
        trimVoices(measure)
        dropChordsPast(staff, i, measureLength(time))
      }
      score.measures[i].time = { ...time }
      delete score.measures[i].timeHidden
    }
    parts.push(`time ${beats}/${beatType}`)
  }

  const after = JSON.stringify(score.measures.map((info) => [info.key, info.time, info.timeHidden]))
  const unchanged = !added && before === after
  const later = laterChanges(score, start, params)
  return {
    changedIds: [],
    warnings: [],
    summary:
      (unchanged
        ? `Nothing changed: from measure ${start + 1} the score already has this ${parts.map((part) => part.split(' ')[0]).join(' and ')}`
        : `Set ${parts.join(' and ')} from measure ${start + 1}${added ? ` (measure ${start + 1} added, empty)` : ''}`) +
      later,
  }
}

/**
 * The later measures that keep another time or key: set_key_time stops at the next change, which a model
 * calling it again and again at measure 1 did not see (15 Dec. 2026: free measures written by mistake).
 */
function laterChanges(score: Score, start: number, params: SetKeyTimeParams): string {
  const notes: string[] = []
  const runs = (differs: (i: number) => boolean, label: (i: number) => string) => {
    const found: string[] = []
    for (let i = start + 1; i < score.measures.length; i++) {
      if (!differs(i)) continue
      let end = i
      while (end + 1 < score.measures.length && differs(end + 1) && label(end + 1) === label(i)) end++
      found.push(`m${i + 1}${end > i ? `–${end + 1}` : ''} ${label(i)}`)
      i = end
    }
    return found
  }
  const first = score.measures[start]
  if (params.time) {
    const found = runs(
      (i) => !sameTime(score.measures[i].time, first.time),
      (i) => `${score.measures[i].time.beats}/${score.measures[i].time.beatType}`,
    )
    if (found.length) notes.push(`time ${found.join(', ')}`)
  }
  if (params.key) {
    const found = runs(
      (i) => !sameKey(score.measures[i].key, first.key),
      (i) => `${score.measures[i].key.fifths} fifths ${score.measures[i].key.mode}`,
    )
    if (found.length) notes.push(`key ${found.join(', ')}`)
  }
  if (notes.length === 0) return ''
  return (
    `. Later measures keep their own ${notes.join('; ')}: set_key_time changes the measures up to the next ` +
    `change only. Call it at each of those measures to change them; to write a capture again in one time, ` +
    `delete its measures first (delete, what "measures"), then set the time and write it again`
  )
}
