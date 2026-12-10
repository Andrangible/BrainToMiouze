/**
 * Chord symbols from the radial menu: where the selection puts them (above which staff, over which
 * measures), what the form shows (one field per beat of each measure, filled with the symbols there),
 * and the French summary of what was written.
 */
import { chordText, type ChordStyle } from '../engine/model/chord'
import { detectChords, soundingNotes } from '../engine/harmony'
import { measureLength } from '../engine/model/duration'
import { compare, equals, type Fraction } from '../engine/model/fraction'
import type { Score, Staff } from '../engine/model/types'
import {
  beatText,
  CHORD_GRIDS,
  chordStaff,
  type ChordEntry,
  type ChordGrid,
  type ChordsResult,
  gridStretches,
  noteStretches,
  setChordSymbols,
} from '../engine/ops/chordSymbols'
import { EngineError } from '../engine/ops/errors'
import { locate } from '../engine/query'
import { rangeStaves, type UISelection } from './selection'

/** The chord commands of the menu. */
export type ChordAction =
  /** The engine names the chords of the selection: by grid for measures, over the selected notes otherwise. */
  | { kind: 'chords-detect'; grid: ChordGrid; style: ChordStyle }
  /**
   * The symbols of the form: they replace those of the selected measures. With `respell`, the notes under
   * them are then written as the chords spell them (enharmonics).
   */
  | { kind: 'chords-set'; chords: ChordEntry[]; respell?: boolean }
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
  /**
   * The chords the engine proposes when it looks for them, for each grid whose stretch starts here (for a
   * selection of notes: where the selected notes of the measure start, whatever the grid), best first.
   */
  found?: Partial<Record<ChordGrid, Record<ChordStyle, string[]>>>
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
    const length = measureLength(score.measures[index].time)
    const staves = target.sources ? score.staves.filter((staff) => target.sources!.includes(staff.id)) : score.staves
    const only = target.notes ? new Set(target.notes) : undefined
    const key = score.measures[index].key
    const readings = (start: Fraction, end: Fraction): Record<ChordStyle, string[]> => {
      const notes = soundingNotes(staves, index, start, end, only)
      const named = (style: ChordStyle) => detectChords(notes, key, style).map((found) => chordText(found))
      return { standard: named('standard'), jazz: named('jazz') }
    }
    // What the engine proposes when it looks for the chords: by grid, or over the selected notes.
    const found = new Map<string, NonNullable<ChordSlot['found']>>()
    const propose = (start: Fraction, grid: ChordGrid, list: Record<ChordStyle, string[]>) => {
      const at = `${start.n}/${start.d}`
      found.set(at, { ...found.get(at), [grid]: list })
    }
    const byNotes = target.notes && noteStretches(score, target.notes).get(index)
    if (byNotes) {
      const list = readings(byNotes[0], byNotes[1])
      for (const grid of CHORD_GRIDS) propose(byNotes[0], grid, list)
    } else if (!only) {
      for (const grid of CHORD_GRIDS) {
        for (const [start, end] of gridStretches(score, index, grid)) propose(start, grid, readings(start, end))
      }
    }
    // The beats, and the positions of symbols and proposals between them.
    const offsets = gridStretches(score, index, 'beat').map(([start]) => start)
    const extra = [...chords.map((chord) => chord.offset), ...(byNotes ? [byNotes[0]] : [])]
    for (const offset of extra) if (!offsets.some((other) => equals(other, offset))) offsets.push(offset)
    offsets.sort(compare)
    if (only && !byNotes) continue
    rows.push({
      measure,
      slots: offsets.map((offset, i) => {
        const chord = chords.find((candidate) => equals(candidate.offset, offset))
        const next = chord ? chords.find((candidate) => compare(candidate.offset, offset) > 0)?.offset : offsets[i + 1]
        const proposals = found.get(`${offset.n}/${offset.d}`)
        return {
          beat: beatText(score, index, offset),
          text: chord ? chordText(chord) : '',
          suggestions: readings(offset, next ?? length),
          ...(proposals ? { found: proposals } : {}),
        }
      }),
    })
  }
  for (let measure = target.from + FORM_MEASURES; measure <= target.to; measure++) {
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
    const result = setChordSymbols(score, {
      staff: target.staff.id,
      measures,
      chords: action.chords,
      ...(action.respell ? { respell: { staves: target.sources, notes: target.notes } } : {}),
    })
    const respelled = action.respell
      ? result.respelled > 0
        ? ` ; ${result.respelled} note${result.respelled > 1 ? 's' : ''} réécrite${result.respelled > 1 ? 's' : ''} selon les accords`
        : ' ; aucune note à réécrire'
      : ''
    return {
      result,
      command: action.respell ? 'Écrire les accords et réécrire les notes' : 'Écrire les accords',
      summary:
        (result.written.length > 0
          ? `Accords : ${listText(result)} (${target.staff.name})`
          : `Accords effacés (${where})`) + respelled,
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
