import { formatPitchInKey, parsePitch } from '../model/pitch'
/**
 * Metrical spelling: contiguous spans of notes and rests, in ticks, become written note values
 * (`NoteInput`) cut at barlines and beats, with dots, ties and 3:2 tuplets, the way a musician would
 * write them: `e q e` syncopations, dotted quarters on the beat, half notes over whole beats.
 */
import { restValuesToFill } from '../measure'
import type { NoteValue } from '../model/types'
import type { NoteInput } from '../ops/insertNotes'
import { EIGHTH, fromTicks, QUARTER, SIXTEENTH, THIRTY_SECOND, TICKS, type Timeline } from './meter'
import { DOTTED_BEAT, DUPLET, isDuplet } from './compound'
import type { TupletWindow } from './quantize'

export interface Span {
  start: number
  end: number
  /** Pitch names with octave ("Eb4"): one for a note, several for a chord, none for a rest. */
  pitches?: string[]
  /** Written on the first note of the span. */
  ornament?: NoteInput['ornament']
  /** Grace notes before the first note of the span. */
  graces?: string[]
}

/** Written values by length in ticks (at most one dot). */
const UNDOTTED: [number, NoteValue][] = [
  [TICKS, 'whole'],
  [TICKS / 2, 'half'],
  [QUARTER, 'quarter'],
  [EIGHTH, 'eighth'],
  [SIXTEENTH, '16th'],
  [THIRTY_SECOND, '32nd'],
]
const VALUES = new Map<number, { duration: NoteValue; dots: number }>(
  UNDOTTED.flatMap(([ticks, duration]): [number, { duration: NoteValue; dots: number }][] => [
    ...(ticks > THIRTY_SECOND
      ? [[(ticks * 3) / 2, { duration, dots: 1 }] as [number, { duration: NoteValue; dots: number }]]
      : []),
    [ticks, { duration, dots: 0 }],
  ]),
)

/**
 * A length that is not one value (with 32nd notes: a sixteenth and a 32nd), cut at the boundary of the
 * longest of eighths, sixteenths and 32nds that falls inside it. `local`: position in the beat.
 */
function splitValues(local: number, length: number): number[] {
  if (VALUES.has(length)) return [length]
  for (const unit of [EIGHTH, SIXTEENTH, THIRTY_SECOND]) {
    const cut = Math.floor(local / unit) * unit + unit
    if (cut > local && cut < local + length) {
      return [...splitValues(local, cut - local), ...splitValues(cut, local + length - cut)]
    }
  }
  throw new Error(`Internal: no note value for ${length} ticks`)
}

interface Piece {
  start: number
  end: number
  span: number
  tuplet?: TupletWindow
}

interface Written {
  duration: NoteValue
  dots: number
  tuplet?: { actual: number; normal: number }
}

function value(length: number): { duration: NoteValue; dots: number } {
  const found = VALUES.get(length)
  if (!found) throw new Error(`Internal: no note value for ${length} ticks`)
  return found
}

/** Splits a piece inside a compound beat (6/8) into readable values, at eighth boundaries. */
function compoundValues(local: number, length: number): number[] {
  const beat = 3 * EIGHTH
  if (
    (length === beat && local === 0) ||
    (length === 2 * EIGHTH && local % EIGHTH === 0) ||
    (length === 3 * SIXTEENTH && local === 0)
  )
    return [length]
  if (length === EIGHTH || length === SIXTEENTH) return [length]
  if ((local % EIGHTH) + length <= EIGHTH) return splitValues(local % EIGHTH, length)
  const cut =
    local % EIGHTH !== 0 ? local + (EIGHTH - (local % EIGHTH)) : local + length - ((local + length) % EIGHTH || EIGHTH)
  return [...compoundValues(local, cut - local), ...compoundValues(cut % beat, local + length - cut)]
}

/**
 * Spells the pieces of one note (or one rest run) inside one measure. Pieces are already cut at beat
 * windows; full beats merge into longer values, and two classic syncopations are kept whole.
 */
function spellBinary(pieces: Piece[], measureStart: number, timeline: Timeline, index: number): Written[] {
  const meter = timeline.meter(index)
  const window = meter.window
  const first = pieces[0].start - measureStart
  const last = pieces[pieces.length - 1].end - measureStart
  const fourFour = meter.time.beats === 4 && meter.time.beatType === 4
  const simpleQuarter = !meter.compound && window === QUARTER
  // A dotted quarter on a beat (not hiding the middle of 4/4), and the e q e syncopation.
  const dottedQuarter = (3 * QUARTER) / 2
  if (simpleQuarter && first % window === 0 && last - first === dottedQuarter && !(fourFour && first === QUARTER)) {
    return [value(dottedQuarter)]
  }
  if (
    simpleQuarter &&
    last - first === QUARTER &&
    first % window === EIGHTH &&
    !(fourFour && first + EIGHTH === 2 * QUARTER)
  ) {
    return [value(QUARTER)]
  }
  const written: Written[] = []
  let i = 0
  while (i < pieces.length) {
    const local = pieces[i].start - measureStart
    const length = pieces[i].end - pieces[i].start
    if (local % window === 0 && length === window) {
      // A run of whole beats: one value if there is one, else the longest values from the start.
      let j = i
      while (j + 1 < pieces.length && pieces[j + 1].end - pieces[j + 1].start === window) j += 1
      let remaining = pieces[j].end - pieces[i].start
      while (remaining > 0) {
        const fit = [...VALUES.keys()].find((ticks) => ticks <= remaining && ticks % window === 0)!
        written.push(value(fit))
        remaining -= fit
      }
      i = j + 1
      continue
    }
    const parts = meter.compound ? compoundValues(local % window, length) : splitValues(local % window, length)
    for (const part of parts) written.push(value(part))
    i += 1
  }
  return written
}

/** Rests of one measure run: aligned rests, or a dotted quarter rest per whole beat in compound meters. */
function spellRests(pieces: Piece[], measureStart: number, timeline: Timeline, index: number): Written[] {
  const meter = timeline.meter(index)
  const written: Written[] = []
  let cursor = pieces[0].start
  const end = pieces[pieces.length - 1].end
  while (cursor < end) {
    const local = cursor - measureStart
    if (meter.compound && local % meter.window === 0 && end - cursor >= meter.window) {
      written.push(value(meter.window))
      cursor += meter.window
      continue
    }
    const beatEnd = meter.compound ? Math.min(end, cursor + meter.window - (local % meter.window)) : end
    for (const duration of restValuesToFill(fromTicks(local), fromTicks(beatEnd - measureStart))) {
      written.push({ duration, dots: 0 })
    }
    cursor = beatEnd
  }
  return written
}

/** The tuplet windows that hold a boundary between two spans, and must be written as triplets. */
function activeWindows(spans: Span[], windows: TupletWindow[]): TupletWindow[] {
  const boundaries = new Set(spans.flatMap((span) => [span.start, span.end]))
  return windows.filter((window) =>
    [...boundaries].some((tick) => tick > window.start && tick < window.start + window.length),
  )
}

/** The dotted beats of compound time cut only at their middle: written as duplets. */
function dupletWindows(spans: Span[], timeline: Timeline): TupletWindow[] {
  const boundaries = new Set(spans.flatMap((span) => [span.start, span.end]))
  const [from, to] = [spans[0].start, spans[spans.length - 1].end]
  const windows: TupletWindow[] = []
  for (const tick of boundaries) {
    if (tick >= to) continue
    const { start, length, index } = timeline.windowAt(tick)
    if (tick !== start + DUPLET || length !== DOTTED_BEAT || !timeline.meter(index).compound) continue
    // Whole beats only: a tuplet is written complete.
    if (start >= from && start + length <= to && isDuplet(boundaries, start))
      windows.push({ start, length, unit: DUPLET })
  }
  return windows
}

/**
 * Turns contiguous spans into note inputs. `tupletWindows` lists the windows written in triplets when
 * a span boundary falls inside them (eighth-note triplet grid, or auto windows chosen as ternary).
 */
export function spell(spans: Span[], timeline: Timeline, tupletWindows: TupletWindow[]): NoteInput[] {
  if (spans.length === 0) return []
  const regionStart = spans[0].start
  const regionEnd = spans[spans.length - 1].end
  const active = [...activeWindows(spans, tupletWindows), ...dupletWindows(spans, timeline)]
  const insideActive = (tick: number) => active.some((w) => tick > w.start && tick < w.start + w.length)
  for (const window of active) {
    for (const span of spans) {
      for (const tick of [span.start, span.end]) {
        if (tick > window.start && tick < window.start + window.length && (tick - window.start) % window.unit !== 0) {
          throw new Error(`Internal: ${tick} is not a triplet position of the window at ${window.start}`)
        }
      }
    }
  }

  // Cut points: barlines, beat windows (except inside triplet windows) and triplet windows.
  const cuts = new Set<number>()
  let { index } = timeline.locate(regionStart)
  while (timeline.start(index) < regionEnd) {
    const start = timeline.start(index)
    const meter = timeline.meter(index)
    for (let local = 0; local <= meter.length; local += meter.window) {
      if (!insideActive(start + local)) cuts.add(start + local)
    }
    index += 1
  }
  for (const window of active) {
    cuts.add(window.start)
    cuts.add(window.start + window.length)
  }
  const sortedCuts = [...cuts].sort((a, b) => a - b)

  const pieces: Piece[] = []
  spans.forEach((span, spanIndex) => {
    const points = [span.start, ...sortedCuts.filter((tick) => tick > span.start && tick < span.end), span.end]
    for (let i = 0; i + 1 < points.length; i++) {
      const tuplet = active.find((w) => points[i] >= w.start && points[i + 1] <= w.start + w.length)
      pieces.push({ start: points[i], end: points[i + 1], span: spanIndex, ...(tuplet ? { tuplet } : {}) })
    }
  })

  const notes: NoteInput[] = []
  let i = 0
  while (i < pieces.length) {
    const piece = pieces[i]
    const span = spans[piece.span]
    const isRest = !span.pitches || span.pitches.length === 0
    const { index: measure } = timeline.locate(piece.start)
    const measureStart = timeline.start(measure)
    let written: Written[]
    let count = 1
    if (piece.tuplet) {
      const tuplet = piece.tuplet.unit === DUPLET ? { actual: 2, normal: 3 } : { actual: 3, normal: 2 }
      const length = ((piece.end - piece.start) * tuplet.actual) / tuplet.normal
      written = [{ ...value(length), tuplet }]
    } else {
      // Consecutive binary pieces of the same note (or of rests) in the same measure.
      while (
        i + count < pieces.length &&
        !pieces[i + count].tuplet &&
        pieces[i + count].start < measureStart + timeline.meter(measure).length &&
        (isRest ? !spans[pieces[i + count].span].pitches?.length : pieces[i + count].span === piece.span)
      ) {
        count += 1
      }
      const group = pieces.slice(i, i + count)
      written = isRest
        ? spellRests(group, measureStart, timeline, measure)
        : spellBinary(group, measureStart, timeline, measure)
    }
    const lastOfSpan = pieces[i + count - 1].end === span.end
    written.forEach((w, k) => {
      const base = {
        duration: w.duration,
        ...(w.dots ? { dots: w.dots } : {}),
        ...(w.tuplet ? { tuplet: w.tuplet } : {}),
      }
      if (isRest) {
        notes.push({ rest: true, ...base })
        return
      }
      const pitches = span.pitches!
      const tie = !(k === written.length - 1 && lastOfSpan)
      const first = k === 0 && pieces[i].start === span.start
      notes.push({
        ...(first && span.ornament ? { ornament: span.ornament } : {}),
        ...(first && span.graces?.length ? { graces: [...span.graces] } : {}),
        ...(pitches.length > 1 ? { chord: [...pitches] } : { pitch: pitches[0] }),
        ...base,
        ...(tie ? { tie: true } : {}),
      })
    })
    i += count
  }
  return notes
}

const LETTERS: Record<NoteValue, string> = {
  whole: 'w',
  half: 'h',
  quarter: 'q',
  eighth: 'e',
  '16th': 's',
  '32nd': 't',
}
const WRITTEN: Record<NoteValue, number> = {
  whole: TICKS,
  half: TICKS / 2,
  quarter: QUARTER,
  eighth: EIGHTH,
  '16th': SIXTEENTH,
  '32nd': THIRTY_SECOND,
}

/**
 * Note inputs as text, in the notation of the score view ("C4q. D4e | 3[E4e F4q]"), with barlines
 * from `start` (ticks). Used for the capture preview shown to the model and in tests.
 */
export function inputsText(notes: NoteInput[], timeline: Timeline, start: number, fifths?: number): string {
  // For the model: naturals against the key written "Bn4", as the tools read them.
  const name = (pitch: string) =>
    fifths === undefined || pitch === 'x' ? pitch : formatPitchInKey(parsePitch(pitch), fifths)
  const parts: string[] = []
  let tick = start
  let group: { texts: string[]; written: number; unit: number } | undefined
  for (const input of notes) {
    if (tick > start && timeline.locate(tick).local === 0 && !group) parts.push('|')
    const written = WRITTEN[input.duration] * (input.dots ? 1.5 : 1)
    const head = input.rest ? 'z' : input.chord ? `<${input.chord.map(name).join(' ')}>` : name(input.pitch!)
    const body = input.graces?.length ? `gr(${input.graces.map(name).join(' ')})${head}` : head
    const ornament = input.ornament
    const mark = !ornament
      ? ''
      : ornament.type === 'trill'
        ? ornament.auxiliary
          ? `tr(${name(ornament.auxiliary)})`
          : 'tr'
        : `+${ornament.type}`
    const text = `${body}${LETTERS[input.duration]}${input.dots ? '.' : ''}${input.tie ? '~' : ''}${mark}`
    if (input.tuplet) {
      group ??= { texts: [], written: 0, unit: written }
      group.texts.push(text)
      group.written += written
      group.unit = Math.min(group.unit, written)
      const { actual, normal } = input.tuplet
      tick += (written * normal) / actual
      if (group.written === actual * group.unit) {
        parts.push(`${actual === 3 ? '3' : `${actual}:${normal}`}[${group.texts.join(' ')}]`)
        group = undefined
      }
    } else {
      parts.push(text)
      tick += written
    }
  }
  return parts.join(' ')
}
