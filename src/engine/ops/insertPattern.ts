import { measureLength } from '../model/duration'
import { div, type Fraction, frac } from '../model/fraction'
import { formatPitchInKey, midiNumber } from '../model/pitch'
import type { Event, NoteValue, Pitch, Score } from '../model/types'
import { EngineError, type OpResult } from './errors'
import { changedIdsOf } from './insertNotes'
import { newId } from '../model/ids'
import { centerMidi, rangeWarnings, resolveAscending } from './pitches'
import { measureIndex, voiceIndex, voiceText } from './position'
import { findStaff } from './staves'
import { writeEvents } from './timeline'

export const RHYTHMS = [
  'whole',
  'half',
  'quarter',
  'eighth',
  'sixteenth',
  'thirty_second',
  'quarter_triplet',
  'eighth_triplet',
  'sixteenth_triplet',
] as const
export type Rhythm = (typeof RHYTHMS)[number]

export const PATTERNS = ['up', 'down', 'up_down', 'as_given'] as const
export type Pattern = (typeof PATTERNS)[number]

export interface InsertPatternParams {
  staff: string
  /** 1-based measure range, inclusive. */
  measures: { from: number; to: number }
  /** Pitch names, with or without octave ("C", "Eb", "G" or "C3", "Eb3", "G3"). */
  pitches: string[]
  pattern?: Pattern
  rhythm: Rhythm
  /** Octave of the first pitch when names have no octave (default: the instrument's central register). */
  octave?: number
  /** 1-based voice of the staff (default 1); the other voices stay. */
  voice?: number
}

const RHYTHM_SPECS: Record<Rhythm, { value: NoteValue; triplet: boolean }> = {
  whole: { value: 'whole', triplet: false },
  half: { value: 'half', triplet: false },
  quarter: { value: 'quarter', triplet: false },
  eighth: { value: 'eighth', triplet: false },
  sixteenth: { value: '16th', triplet: false },
  thirty_second: { value: '32nd', triplet: false },
  quarter_triplet: { value: 'quarter', triplet: true },
  eighth_triplet: { value: 'eighth', triplet: true },
  sixteenth_triplet: { value: '16th', triplet: true },
}

const VALUE_LENGTH: Record<NoteValue, Fraction> = {
  whole: frac(1),
  half: frac(1, 2),
  quarter: frac(1, 4),
  eighth: frac(1, 8),
  '16th': frac(1, 16),
  '32nd': frac(1, 32),
}

function order(pitches: Pitch[], pattern: Pattern): Pitch[] {
  const up = [...pitches].sort((a, b) => midiNumber(a) - midiNumber(b))
  switch (pattern) {
    case 'up':
      return up
    case 'down':
      return [...up].reverse()
    case 'up_down':
      return up.length < 3 ? up : [...up, ...up.slice(1, -1).reverse()]
    case 'as_given':
      return pitches
  }
}

/** Repeats a pitch pattern in a rhythm over a range of measures, filling each measure completely. */
export function insertPattern(score: Score, params: InsertPatternParams): OpResult {
  const staff = findStaff(score, params.staff)
  const voice = voiceIndex(params.voice)
  const { from, to } = params.measures
  const start = measureIndex(score, from, { allowAppend: true })
  if (!Number.isInteger(to) || to < from) throw new EngineError(`Invalid measure range ${from}–${to}`)
  if (to - from > 63) throw new EngineError('Patterns are limited to 64 measures per call')
  if (params.pitches.length === 0) throw new EngineError('Give at least one pitch')
  const spec = RHYTHM_SPECS[params.rhythm]
  if (!spec) throw new EngineError(`Unknown rhythm "${params.rhythm}". Rhythms: ${RHYTHMS.join(', ')}`)

  const startMidi = params.octave !== undefined ? 12 * (params.octave + 1) : centerMidi(staff)
  const sequence = order(resolveAscending(params.pitches, startMidi), params.pattern ?? 'as_given')
  const written = VALUE_LENGTH[spec.value]
  const sounding = spec.triplet ? div(written, frac(3, 2)) : written
  const group = spec.triplet ? frac(written.n * 2, written.d) : written

  const events: Event[] = []
  let step = 0
  for (let number = from; number <= to; number++) {
    const info = score.measures[Math.min(number - 1, score.measures.length - 1)]
    const len = measureLength(info.time)
    const count = div(len, sounding)
    const groups = div(len, group)
    if (count.d !== 1 || groups.d !== 1) {
      throw new EngineError(
        `${params.rhythm} does not fill measure ${number} (${info.time.beats}/${info.time.beatType}) exactly: choose another rhythm`,
      )
    }
    let tuplet = spec.triplet ? { id: newId(score, 't'), actual: 3, normal: 2 } : undefined
    for (let i = 0; i < count.n; i++) {
      if (spec.triplet && i > 0 && i % 3 === 0) tuplet = { id: newId(score, 't'), actual: 3, normal: 2 }
      const pitch = sequence[step % sequence.length]
      step += 1
      events.push({
        kind: 'note',
        id: newId(score, 'e'),
        value: spec.value,
        dots: 0,
        ...(tuplet ? { tuplet } : {}),
        heads: [{ id: newId(score, 'n'), pitch: { ...pitch }, tieToNext: false }],
        articulations: [],
      })
    }
  }

  const { placed } = writeEvents(score, staff, start, frac(0), events, voice)
  return {
    changedIds: changedIdsOf(placed),
    warnings: rangeWarnings(staff, placed),
    summary:
      `Wrote ${events.length} notes (${sequence.map((pitch) => formatPitchInKey(pitch, score.measures[from - 1].key.fifths)).join(' ')}, ${params.rhythm}) on ${staff.id} ` +
      `"${staff.name}"${voiceText(voice)}, measures ${from}–${to}`,
  }
}
