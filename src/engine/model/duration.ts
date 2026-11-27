import { type Fraction, frac, mul, sum } from './fraction'
import type { Event, NoteValue, TimeSignature } from './types'

/** Note values from longest to shortest. */
export const NOTE_VALUES: readonly NoteValue[] = ['whole', 'half', 'quarter', 'eighth', '16th', '32nd']

const VALUE_DENOMINATOR: Record<NoteValue, number> = {
  whole: 1,
  half: 2,
  quarter: 4,
  eighth: 8,
  '16th': 16,
  '32nd': 32,
}

/** Written length of a note value, ignoring dots and tuplets. */
export function valueLength(value: NoteValue): Fraction {
  return frac(1, VALUE_DENOMINATOR[value])
}

/** Written length with dots: each dot adds half of the previous addition. */
export function dottedLength(value: NoteValue, dots = 0): Fraction {
  const base = valueLength(value)
  return mul(base, frac(2 ** (dots + 1) - 1, 2 ** dots))
}

/** Number of beams (or flags) for a note value. */
export function beamCount(value: NoteValue): number {
  return Math.max(0, NOTE_VALUES.indexOf(value) - 2)
}

/** Sounding length of an event, as a fraction of a whole note. */
export function eventLength(event: Pick<Event, 'value' | 'dots' | 'tuplet'>): Fraction {
  const written = dottedLength(event.value, event.dots)
  return event.tuplet ? mul(written, frac(event.tuplet.normal, event.tuplet.actual)) : written
}

export function measureLength(time: TimeSignature): Fraction {
  return frac(time.beats, time.beatType)
}

export function eventsLength(events: readonly Pick<Event, 'value' | 'dots' | 'tuplet'>[]): Fraction {
  return sum(events.map(eventLength))
}

/** Length of the beaming unit: one beat, or a dotted beat in compound meters (6/8, 9/8, 12/8). */
export function beatLength(time: TimeSignature): Fraction {
  const compound = time.beatType >= 8 && time.beats % 3 === 0 && time.beats > 3
  return compound ? frac(3, time.beatType) : frac(1, time.beatType)
}
