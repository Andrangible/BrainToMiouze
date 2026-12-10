import { formatPitchInKey, parsePitch } from '../model/pitch'
/**
 * Metrical spelling: contiguous spans of notes and rests, in ticks, become written note values
 * (`NoteInput`) cut at barlines and beats, with dots, ties and 3:2 tuplets, the way a musician would
 * write them: `e q e` syncopations, dotted quarters on the beat, half notes over whole beats.
 */
import { restValuesToFill } from '../measure'
import type { NoteValue } from '../model/types'
import type { NoteInput } from '../ops/insertNotes'
import { fromTicks, QUARTER, type Timeline } from './meter'
import type { TupletWindow } from './quantize'

export interface Span {
  start: number
  end: number
  /** Pitch names with octave ("Eb4"): one for a note, several for a chord, none for a rest. */
  pitches?: string[]
  /** Written on the first note of the span. */
  ornament?: NoteInput['ornament']
}

/** Written values by length in ticks (at most one dot). */
const VALUES = new Map<number, { duration: NoteValue; dots: number }>([
  [72, { duration: 'whole', dots: 1 }],
  [48, { duration: 'whole', dots: 0 }],
  [36, { duration: 'half', dots: 1 }],
  [24, { duration: 'half', dots: 0 }],
  [18, { duration: 'quarter', dots: 1 }],
  [12, { duration: 'quarter', dots: 0 }],
  [9, { duration: 'eighth', dots: 1 }],
  [6, { duration: 'eighth', dots: 0 }],
  [3, { duration: '16th', dots: 0 }],
])

interface Piece {
  start: number
  end: number
  span: number
  tuplet?: TupletWindow
}

interface Written {
  duration: NoteValue
  dots: number
  tuplet?: boolean
}

function value(length: number): { duration: NoteValue; dots: number } {
  const found = VALUES.get(length)
  if (!found) throw new Error(`Internal: no note value for ${length} ticks`)
  return found
}

/** Splits a piece inside a compound beat (6/8) into readable values, at eighth boundaries. */
function compoundValues(local: number, length: number): number[] {
  if ((length === 18 && local === 0) || (length === 12 && local % 6 === 0) || (length === 9 && local === 0))
    return [length]
  if (length === 6 || length === 3) return [length]
  const cut = local % 6 !== 0 ? local + (6 - (local % 6)) : local + length - ((local + length) % 6 || 6)
  return [...compoundValues(local, cut - local), ...compoundValues(cut % 18, local + length - cut)]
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
  if (simpleQuarter && first % window === 0 && last - first === 18 && !(fourFour && first === 12)) {
    return [value(18)]
  }
  if (simpleQuarter && last - first === 12 && first % window === 6 && !(fourFour && first + 6 === 24)) {
    return [value(12)]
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
    const parts = meter.compound ? compoundValues(local % window, length) : [length]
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

/**
 * Turns contiguous spans into note inputs. `tupletWindows` lists the windows written in triplets when
 * a span boundary falls inside them (eighth-note triplet grid, or auto windows chosen as ternary).
 */
export function spell(spans: Span[], timeline: Timeline, tupletWindows: TupletWindow[]): NoteInput[] {
  if (spans.length === 0) return []
  const regionStart = spans[0].start
  const regionEnd = spans[spans.length - 1].end
  const active = activeWindows(spans, tupletWindows)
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
      const length = ((piece.end - piece.start) * 3) / 2
      written = [{ ...value(length), tuplet: true }]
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
        ...(w.tuplet ? { tuplet: { actual: 3, normal: 2 } } : {}),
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
const WRITTEN: Record<NoteValue, number> = { whole: 48, half: 24, quarter: 12, eighth: 6, '16th': 3, '32nd': 1.5 }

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
    const body = input.rest ? 'r' : input.chord ? `<${input.chord.map(name).join(' ')}>` : name(input.pitch!)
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
      tick += (written * 2) / 3
      if (group.written === 3 * group.unit) {
        parts.push(`3[${group.texts.join(' ')}]`)
        group = undefined
      }
    } else {
      parts.push(text)
      tick += written
    }
  }
  return parts.join(' ')
}
