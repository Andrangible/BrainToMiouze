/**
 * Chord symbols above a staff: written as given ("A7" at beat 1 of measure 2, "C-" at beat 3), or named
 * by the engine from the notes (`harmony.ts`), one per measure, per half measure or per beat. The symbols
 * already in the measures acted on are replaced; an empty list removes them.
 */
import { chordSpelling, detectChords, soundingNotes } from '../harmony'
import { chordText, parseChordSymbol, sameChord, type ChordData, type ChordStyle } from '../model/chord'
import { beatLength, eventLength, measureLength } from '../model/duration'
import { add, compare, equals, type Fraction, frac, mul, ZERO } from '../model/fraction'
import { newId } from '../model/ids'
import { midiNumber } from '../model/pitch'
import type { ChordSymbol, Id, Pitch, PitchClassName, Score, Staff } from '../model/types'
import { locate } from '../query'
import { onsets } from '../measure'
import { measureVoices } from '../voices'
import { EngineError, type OpResult } from './errors'
import { beatOffset, measureIndex } from './position'
import { findStaff } from './staves'

/** How often the engine names a chord: once a measure, every half measure, or every beat. */
export type ChordGrid = 'measure' | 'half' | 'beat'
export const CHORD_GRIDS: readonly ChordGrid[] = ['measure', 'half', 'beat']

export interface ChordEntry {
  /** 1-based measure. */
  measure: number
  /** 1-based beat, in units of the lower number of the time signature (default 1). */
  beat?: number
  /** "A7", "C-", "Bbmaj7/D", "sib7"… */
  symbol: string
}

export interface SetChordsParams {
  /** Staff id or name: the chords go above it (above the right hand for a piano). */
  staff: string
  /** 1-based inclusive measures acted on: their chord symbols are replaced. */
  measures: { from: number; to: number }
  /** The symbols to write; none (and no `detect`) removes the symbols of the measures. */
  chords?: ChordEntry[]
  /** Names the chords from the notes instead. */
  detect?: {
    grid: ChordGrid
    /** Note ids: only those notes, and one chord over them in each measure (the grid is then not used). */
    notes?: Id[]
    /** Staves whose notes count (default: every staff). */
    staves?: Id[]
    style?: ChordStyle
  }
  /**
   * Then writes the notes under each symbol as the chord spells them (F♯ rather than G♭ under D7): those
   * of these staves or note ids, else those of the detection, else of every staff.
   */
  respell?: { staves?: Id[]; notes?: Id[] }
}

/** A chord symbol written, for the summaries. */
export interface WrittenChord {
  measure: number
  beat: string
  text: string
  /** Named by the engine: other chords the notes could be, nearly as likely ("C6/A" for "Am7"). */
  alternatives?: string[]
}

export interface ChordsResult extends OpResult {
  /** The staff that holds the chords. */
  staffId: Id
  written: WrittenChord[]
  /** Stretches (measure, beat) where the notes make no clear chord. */
  unclear: { measure: number; beat: string }[]
  /** Symbols of the measures removed before writing (some may be written again). */
  removed: number
  /** Note heads written under another name to follow the chords (`respell`). */
  respelled: number
}

/** The staff that shows chord symbols for this one: a piano shows them above its right hand. */
export function chordStaff(score: Score, staff: Staff): Staff {
  if (!staff.part || staff.part.index === 0) return staff
  return score.staves.find((other) => other.id === staff.part!.id) ?? staff
}

/** 1-based beat of a position, in units of the lower number of the time signature: "1", "2.5". */
export function beatText(score: Score, index: number, offset: Fraction): string {
  const value = (offset.n * score.measures[index].time.beatType) / offset.d + 1
  return Number.isInteger(value) ? `${value}` : value.toFixed(2).replace(/0+$/, '')
}

/** The stretches of a measure for a grid: [start, end) from its start. */
export function gridStretches(score: Score, index: number, grid: ChordGrid): [Fraction, Fraction][] {
  const time = score.measures[index].time
  const length = measureLength(time)
  const beat = beatLength(time)
  const beats = Math.round((length.n * beat.d) / (length.d * beat.n))
  const step =
    grid === 'measure' ? length : grid === 'beat' || beats % 2 !== 0 || beats < 2 ? beat : mul(beat, frac(beats / 2))
  const stretches: [Fraction, Fraction][] = []
  for (let start = ZERO; compare(start, length) < 0; start = add(start, step)) {
    const end = add(start, step)
    stretches.push([start, compare(end, length) > 0 ? length : end])
  }
  return stretches
}

/** The stretch of each measure that the selected notes cover: from the first attack to the last end. */
export function noteStretches(score: Score, ids: Id[]): Map<number, [Fraction, Fraction]> {
  const stretches = new Map<number, [Fraction, Fraction]>()
  for (const id of ids) {
    const found = locate(score, id)
    if (!found) throw new EngineError(`Unknown note id "${id}"`)
    const events = measureVoices(found.staff.measures[found.measureIndex])[found.voice]
    const start = onsets(events)[events.indexOf(found.event)]
    const end = add(start, eventLength(found.event))
    const current = stretches.get(found.measureIndex)
    stretches.set(found.measureIndex, [
      current && compare(current[0], start) < 0 ? current[0] : start,
      current && compare(current[1], end) > 0 ? current[1] : end,
    ])
  }
  return stretches
}

function place(score: Score, staff: Staff, index: number, offset: Fraction, chord: ChordData): ChordSymbol {
  const measure = staff.measures[index]
  const symbol: ChordSymbol = { id: newId(score, 'h'), offset, ...chord }
  measure.chords = [...(measure.chords ?? []).filter((other) => !equals(other.offset, offset)), symbol].sort((a, b) =>
    compare(a.offset, b.offset),
  )
  return symbol
}

/** Removes the symbols of a measure in [start, end) (the whole measure by default); returns how many. */
function clear(staff: Staff, index: number, start: Fraction = ZERO, end?: Fraction): number {
  const measure = staff.measures[index]
  const before = measure.chords?.length ?? 0
  const kept = (measure.chords ?? []).filter(
    (chord) => compare(chord.offset, start) < 0 || (end !== undefined && compare(chord.offset, end) >= 0),
  )
  if (kept.length > 0) measure.chords = kept
  else delete measure.chords
  return before - kept.length
}

/** Writes, names or removes the chord symbols of a range of measures. */
export function setChordSymbols(score: Score, params: SetChordsParams): ChordsResult {
  const staff = chordStaff(score, findStaff(score, params.staff))
  const from = measureIndex(score, params.measures.from)
  const to = measureIndex(score, params.measures.to)
  if (to < from) throw new EngineError(`Measures ${params.measures.from}–${params.measures.to}: the range is reversed`)
  if (params.chords && params.chords.length > 0 && params.detect) {
    throw new EngineError('Give chords to write, or detect, not both')
  }
  const written: WrittenChord[] = []
  const unclear: ChordsResult['unclear'] = []
  const changedIds: Id[] = []
  let removed = 0
  const record = (index: number, symbol: ChordSymbol, alternatives: string[] = []) => {
    changedIds.push(symbol.id)
    written.push({
      measure: index + 1,
      beat: beatText(score, index, symbol.offset),
      text: chordText(symbol),
      ...(alternatives.length > 0 ? { alternatives } : {}),
    })
  }

  if (params.detect) {
    const { grid, notes, style } = params.detect
    const only = notes && notes.length > 0 ? new Set(notes) : undefined
    const sources = params.detect.staves?.length ? params.detect.staves.map((id) => findStaff(score, id)) : score.staves
    // The stretches named, in order: those of the grid, or the part of each measure the notes cover.
    const byNotes = only ? noteStretches(score, notes!) : undefined
    const stretches: { index: number; start: Fraction; end: Fraction }[] = []
    for (let index = from; index <= to; index++) {
      if (byNotes) {
        const stretch = byNotes.get(index)
        if (stretch) stretches.push({ index, start: stretch[0], end: stretch[1] })
      } else {
        for (const [start, end] of gridStretches(score, index, grid)) stretches.push({ index, start, end })
      }
    }
    if (stretches.length === 0) throw new EngineError('No selected note in these measures')
    if (byNotes) for (const { index, start, end } of stretches) removed += clear(staff, index, start, end)
    else for (let index = from; index <= to; index++) removed += clear(staff, index)
    let previous: ChordData | undefined
    for (const { index, start, end } of stretches) {
      const [chord, ...others] = detectChords(
        soundingNotes(only ? score.staves : sources, index, start, end, only),
        score.measures[index].key,
        style,
      )
      if (!chord) {
        unclear.push({ measure: index + 1, beat: beatText(score, index, start) })
        previous = undefined
        continue
      }
      const { fit: _, ...data } = chord
      // A chord that goes on is not written again.
      if (previous && sameChord(previous, data)) continue
      previous = data
      record(
        index,
        place(score, staff, index, start, data),
        others.map((other) => chordText(other)),
      )
    }
  } else {
    const entries = params.chords ?? []
    const placed = entries.map((entry) => {
      const index = measureIndex(score, entry.measure)
      if (index < from || index > to) {
        throw new EngineError(
          `Chord ${entry.symbol} at measure ${entry.measure} is outside measures ${params.measures.from}–${params.measures.to}`,
        )
      }
      return { index, offset: beatOffset(score, index, entry.beat ?? 1), chord: parseChordSymbol(entry.symbol) }
    })
    placed.forEach((a, i) => {
      if (placed.some((b, j) => j < i && b.index === a.index && equals(b.offset, a.offset))) {
        throw new EngineError(`Two chords at beat ${entries[i].beat ?? 1} of measure ${entries[i].measure}`)
      }
    })
    for (let index = from; index <= to; index++) removed += clear(staff, index)
    for (const { index, offset, chord } of placed) record(index, place(score, staff, index, offset, chord))
  }

  let respelled = 0
  if (params.respell) {
    const notes = params.respell.notes ?? params.detect?.notes
    const staves = params.respell.staves ?? params.detect?.staves
    const only = notes?.length ? new Set(notes) : undefined
    const sources = staves?.length ? staves.map((id) => findStaff(score, id)) : score.staves
    const heads = respellToChords(staff, from, to, sources, only)
    respelled = heads.length
    changedIds.push(...heads)
  }

  const range = from === to ? `m${from + 1}` : `m${from + 1}–${to + 1}`
  const list = written
    .map(
      (chord) =>
        `m${chord.measure} beat ${chord.beat} ${chord.text}` +
        (chord.alternatives ? ` (or ${chord.alternatives.join(', ')})` : ''),
    )
    .join(', ')
  const parts = [
    written.length > 0
      ? `Chord symbols above ${staff.name} (${staff.id}): ${list}`
      : `No chord symbol written (${range})`,
    ...(unclear.length > 0
      ? [`no clear chord at ${unclear.map((u) => `m${u.measure} beat ${u.beat}`).join(', ')}`]
      : []),
    ...(removed > 0 ? [`${removed} older symbol(s) replaced`] : []),
    ...(params.respell ? [`${respelled} note(s) respelled to follow the chords`] : []),
  ]
  return {
    changedIds,
    warnings: [],
    summary: parts.join('; '),
    staffId: staff.id,
    written,
    unclear,
    removed,
    respelled,
  }
}

const STEP_SEMITONES = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 } as const

/** The same sound under another name: B♯3 for C4. */
function renamed(pitch: Pitch, name: PitchClassName): Pitch {
  const octave = (midiNumber(pitch) - STEP_SEMITONES[name.step] - name.alter) / 12 - 1
  return { step: name.step, alter: name.alter, octave }
}

/**
 * Writes the notes of measures `from`–`to` (0-based) of these staves as the chord symbols of `chordStaff`
 * spell them: a note struck under a symbol (or under the last symbol before it) whose pitch class is a
 * tone of the chord takes the chord's name for it. The other notes stay as they are; a tied note keeps
 * the name of the note it is tied from, past the last measure too. Returns the ids of the heads renamed.
 */
export function respellToChords(
  chordStaff: Staff,
  from: number,
  to: number,
  sources: readonly Staff[],
  only?: ReadonlySet<Id>,
): Id[] {
  const changed: Id[] = []
  for (const staff of sources) {
    // The symbol in force: the last one before the measures acted on, then each one met.
    let current: ChordSymbol | undefined
    for (let index = from - 1; index >= 0 && !current; index--) current = chordStaff.measures[index].chords?.at(-1)
    // By voice: the heads tied over to the next event, by their sound, with the name they now have.
    const tied = new Map<number, Map<number, Pitch>>()
    for (let index = from; index < staff.measures.length; index++) {
      if (index > to && [...tied.values()].every((heads) => heads.size === 0)) break
      const chords = chordStaff.measures[index].chords ?? []
      measureVoices(staff.measures[index]).forEach((events, voice) => {
        const starts = onsets(events)
        let held = tied.get(voice) ?? new Map<number, Pitch>()
        events.forEach((event, i) => {
          if (event.kind !== 'note') {
            held = new Map()
            return
          }
          const symbol =
            index <= to ? ([...chords].reverse().find((c) => compare(c.offset, starts[i]) <= 0) ?? current) : undefined
          const names = symbol ? chordSpelling(symbol) : undefined
          const next = new Map<number, Pitch>()
          for (const head of event.heads) {
            const midi = midiNumber(head.pitch)
            const selected = !only || only.has(head.id) || only.has(event.id)
            const name = selected ? names?.get(((midi % 12) + 12) % 12) : undefined
            // A tied note keeps the name of the note it is tied from.
            const pitch = held.get(midi) ?? (name && renamed(head.pitch, name))
            if (pitch && (pitch.step !== head.pitch.step || pitch.alter !== head.pitch.alter)) {
              head.pitch = pitch
              changed.push(head.id)
            }
            if (head.tieToNext) next.set(midi, head.pitch)
          }
          held = next
        })
        tied.set(voice, held)
      })
      if (index <= to && chords.length > 0) current = chords.at(-1)
    }
  }
  return changed
}

/** Drops the chord symbols at or past the end of a measure that got shorter (new time signature). */
export function dropChordsPast(staff: Staff, index: number, length: Fraction): void {
  const measure = staff.measures[index]
  if (!measure.chords) return
  const kept = measure.chords.filter((chord) => compare(chord.offset, length) < 0)
  if (kept.length > 0) measure.chords = kept
  else delete measure.chords
}
