/**
 * Chord symbols from the radial menu: where the selection puts them (above which staff, over which
 * measures), what the form shows (one field per beat of each measure, filled with the symbols there),
 * and the French summary of what was written.
 */
import { chordText, type ChordStyle } from '../engine/model/chord'
import { detectChords, soundingNotes } from '../engine/harmony'
import { measureLength } from '../engine/model/duration'
import { compare, equals } from '../engine/model/fraction'
import type { Score, Staff } from '../engine/model/types'
import {
  beatText,
  chordStaff,
  type ChordEntry,
  type ChordGrid,
  type ChordsResult,
  gridStretches,
  setChordSymbols,
} from '../engine/ops/chordSymbols'
import { EngineError } from '../engine/ops/errors'
import { locate } from '../engine/query'
import { rangeStaves, type UISelection } from './selection'

/** The chord commands of the menu. */
export type ChordAction =
  /** The engine names the chords of the selection: by grid for measures, over the selected notes otherwise. */
  | { kind: 'chords-detect'; grid: ChordGrid; style: ChordStyle }
  /** The symbols of the form: they replace those of the selected measures. */
  | { kind: 'chords-set'; chords: ChordEntry[] }
  | { kind: 'chords-clear' }

/** Where the chords of a selection go: the staff that shows them, the measures (1-based), what they come from. */
export interface ChordTarget {
  staff: Staff
  from: number
  to: number
  /** The selected note ids, when the selection is of notes. */
  notes?: string[]
  /** The staves whose notes are named: those of a range of several staves, else every staff. */
  sources?: string[]
}

export function chordTarget(score: Score, selection: UISelection): ChordTarget | undefined {
  if (selection.kind === 'range') {
    const staves = rangeStaves(score, selection)
    if (staves.length === 0 || selection.to > score.measures.length) return undefined
    return {
      staff: chordStaff(score, staves[0]),
      from: selection.from,
      to: selection.to,
      ...(staves.length > 1 ? { sources: staves.map((staff) => staff.id) } : {}),
    }
  }
  const located = selection.ids.flatMap((id) => locate(score, id) ?? [])
  if (located.length === 0) return undefined
  const top = score.staves.find((staff) => located.some((item) => item.staff === staff))!
  const measures = located.map((item) => item.measureIndex + 1)
  return {
    staff: chordStaff(score, top),
    from: Math.min(...measures),
    to: Math.max(...measures),
    notes: selection.ids.filter((id) => locate(score, id)),
  }
}

/** One field of the form: a beat, the symbol there, and the chords its notes suggest. */
export interface ChordSlot {
  beat: string
  text: string
  /**
   * The chords the notes make, best first, in each style: from this beat to the next symbol (or the end
   * of the measure) when it has one, over this beat alone otherwise.
   */
  suggestions: Record<ChordStyle, string[]>
}

export interface ChordFormInfo {
  /** The staff that shows the symbols. */
  staff: string
  rows: { measure: number; slots: ChordSlot[] }[]
  /** The selected measures already have symbols (the menu offers to erase them). */
  any: boolean
  /** A selection of notes: the engine names one chord over them in each measure. */
  byNotes: boolean
}

/** The form shows this many measures at most, from the first selected. */
export const FORM_MEASURES = 16

/** What the chord form shows: a field per beat of each selected measure, and the symbols already there. */
export function chordFormInfo(score: Score, selection: UISelection): ChordFormInfo | undefined {
  const target = chordTarget(score, selection)
  if (!target) return undefined
  const rows: ChordFormInfo['rows'] = []
  let any = false
  for (let measure = target.from; measure <= Math.min(target.to, target.from + FORM_MEASURES - 1); measure++) {
    const index = measure - 1
    const chords = target.staff.measures[index].chords ?? []
    any ||= chords.length > 0
    // The beats, and the positions of symbols between them.
    const offsets = gridStretches(score, index, 'beat').map(([start]) => start)
    for (const chord of chords) if (!offsets.some((offset) => equals(offset, chord.offset))) offsets.push(chord.offset)
    offsets.sort(compare)
    const length = measureLength(score.measures[index].time)
    const staves = target.sources ? score.staves.filter((staff) => target.sources!.includes(staff.id)) : score.staves
    const only = target.notes ? new Set(target.notes) : undefined
    rows.push({
      measure,
      slots: offsets.map((offset, i) => {
        const chord = chords.find((candidate) => equals(candidate.offset, offset))
        const next = chord ? chords.find((candidate) => compare(candidate.offset, offset) > 0)?.offset : offsets[i + 1]
        const notes = soundingNotes(staves, index, offset, next ?? length, only)
        const key = score.measures[index].key
        const suggest = (style: ChordStyle) => detectChords(notes, key, style).map((found) => chordText(found))
        return {
          beat: beatText(score, index, offset),
          text: chord ? chordText(chord) : '',
          suggestions: { standard: suggest('standard'), jazz: suggest('jazz') },
        }
      }),
    })
  }
  for (let measure = rows.length + target.from; measure <= target.to; measure++) {
    any ||= !!target.staff.measures[measure - 1].chords
  }
  return { staff: target.staff.name, rows, any, byNotes: !!target.notes }
}

/** "A7 (m. 2), C- (m. 2, temps 3)", and the other readings of chords named by the engine: "Am7 (m. 1, ou C6/A)". */
function listText(result: ChordsResult): string {
  return result.written
    .map(
      (chord) =>
        `${chord.text} (m. ${chord.measure}${chord.beat === '1' ? '' : `, temps ${chord.beat}`}` +
        `${chord.alternatives ? `, ou ${chord.alternatives.join(', ou ')}` : ''})`,
    )
    .join(', ')
}

/** Runs a chord command on the score (a copy); the summary is in French. */
export function applyChords(
  score: Score,
  action: ChordAction,
  selection: UISelection,
): { result: ChordsResult; command: string; summary: string } {
  const target = chordTarget(score, selection)
  if (!target) throw new EngineError('La sélection n’existe plus.')
  const measures = { from: target.from, to: target.to }
  const where = `${target.staff.name}, ${target.from === target.to ? `mesure ${target.from}` : `mesures ${target.from}–${target.to}`}`
  if (action.kind === 'chords-clear') {
    const result = setChordSymbols(score, { staff: target.staff.id, measures, chords: [] })
    return {
      result,
      command: 'Effacer les accords',
      summary: result.removed > 0 ? `Accords effacés (${where})` : `Aucun accord à effacer (${where})`,
    }
  }
  if (action.kind === 'chords-set') {
    const result = setChordSymbols(score, { staff: target.staff.id, measures, chords: action.chords })
    return {
      result,
      command: 'Écrire les accords',
      summary:
        result.written.length > 0
          ? `Accords : ${listText(result)} (${target.staff.name})`
          : `Accords effacés (${where})`,
    }
  }
  const result = setChordSymbols(score, {
    staff: target.staff.id,
    measures,
    detect: { grid: action.grid, notes: target.notes, staves: target.sources, style: action.style },
  })
  const every = target.notes ? '' : ` ${GRID_NAMES[action.grid]}`
  const unclear =
    result.unclear.length > 0
      ? ` ; pas d’accord clair : ${result.unclear.map((u) => `m. ${u.measure}${u.beat === '1' ? '' : ` temps ${u.beat}`}`).join(', ')}`
      : ''
  const from = target.notes ? 'des notes choisies' : target.sources ? 'des portées choisies' : 'de toutes les portées'
  return {
    result,
    command: `Trouver les accords${every}`,
    summary:
      (result.written.length > 0
        ? `Accords trouvés ${from} : ${listText(result)}`
        : `Aucun accord clair ${from} (${where})`) + unclear,
  }
}

export const GRID_NAMES: Record<ChordGrid, string> = {
  measure: 'par mesure',
  half: 'par demi-mesure',
  beat: 'à chaque temps',
}
