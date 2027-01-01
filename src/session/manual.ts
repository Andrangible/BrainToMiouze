/**
 * Manual commands: changes made from the radial menu or the keyboard, without the model. Each one is
 * a step of the history and of undo, like a command sent to the agent, with a short French summary;
 * the model sees them in its history (« encore », « annule ça »).
 */
import { EngineError, type OpResult } from '../engine/ops/errors'
import { copyFragment, cutFragment, type Fragment, pasteFragment } from '../engine/ops/clipboard'
import { deleteSelection } from '../engine/ops/delete'
import {
  changeDuration,
  changeStaff,
  changeVoice,
  type ChangeVoiceResult,
  insertEvent,
  makeTuplet,
  mergeStems,
  movePitches,
  respellEnharmonic,
  nudge,
  otherHand,
  removeTuplet,
  selectionDurations,
  selectionTied,
  selectionTuplet,
  restsToHide,
  selectionVoices,
  setRestsHidden,
  splitStems,
  type TimeEffects,
  toggleTie,
  tupletName,
  type WriteMode,
} from '../engine/ops/manual'
import type { SelectionInput } from '../engine/ops/selection'
import type { NoteValue, Score } from '../engine/model/types'
import { locate } from '../engine/query'
import { validateScore } from '../engine/validate'
import { applyChords, type ChordAction, chordFormInfo, type ChordFormInfo, GRID_NAMES } from './chords'
import { describeSelection, rangeStaves, selectionLabel, type UISelection } from './selection'
import { frenchPitch, pushEntry, type SessionEntry, type SessionState, UNDO_LIMIT } from './session'

export type InsertWhere = 'before' | 'after'
export type { WriteMode }

/**
 * A command of the radial menu or the keyboard. `mode`: what happens around a change of length —
 * insert (what follows moves) or overwrite (neighbours are written over, rests fill the gaps).
 */
export type ManualAction =
  | { kind: 'pitch'; by: 'semitone' | 'octave'; direction: 1 | -1 }
  /** The other name of each note: F♯ ↔ G♭. */
  | { kind: 'enharmonic' }
  | { kind: 'delete' }
  | { kind: 'insert'; rest: boolean; value: NoteValue; where: InsertWhere; mode?: WriteMode }
  | { kind: 'duration'; value: NoteValue; mode?: WriteMode }
  | { kind: 'dot'; mode?: WriteMode }
  | { kind: 'nudge'; direction: 1 | -1; value: NoteValue; mode?: WriteMode }
  | { kind: 'tuplet'; actual: number; normal: number; mode?: WriteMode }
  | { kind: 'untuplet'; mode?: WriteMode }
  | { kind: 'tie' }
  /** Moves the selected notes (or single heads of chords) to voice 1 to 4. */
  | { kind: 'voice'; voice: number }
  /** Splits chords: the lower notes go to the next voice. */
  | { kind: 'split' }
  /** Merges notes of the same value at the same place in several voices into chords. */
  | { kind: 'merge' }
  /**
   * Moves the selected notes to the other hand of the piano, in the first voice where they fit;
   * `direction` (keyboard): only to the staff below (1) or above (-1).
   */
  | { kind: 'hand'; direction?: 1 | -1 }
  /** Hides the rests of the selection, or shows them again when they are all hidden. */
  | { kind: 'hide' }
  /** Keeps the selection in the clipboard; the score does not change, and the history gets no entry. */
  | { kind: 'copy' }
  /** Copies the selection, then erases it. */
  | { kind: 'cut' }
  /** Writes the clipboard from the start of the selection. */
  | { kind: 'paste'; mode?: WriteMode }
  /** Chord symbols above the staff: named by the engine, written from the form, or erased. */
  | ChordAction

/** The commands that change lengths, with an insert or overwrite mode. */
type ModeKind = 'insert' | 'duration' | 'dot' | 'nudge' | 'tuplet' | 'untuplet' | 'paste'

/** The mode of each command when none is given: insert for an insertion, overwrite otherwise. */
export function defaultMode(kind: ModeKind): WriteMode {
  return kind === 'insert' ? 'insert' : 'overwrite'
}

/** " (en écrasant)", " (en insérant)": the mode, named only when it is not the default. */
function modeSuffix(action: { kind: ModeKind; mode?: WriteMode }): string {
  const mode = action.mode ?? defaultMode(action.kind)
  if (mode === defaultMode(action.kind)) return ''
  return mode === 'insert' ? ' (en insérant)' : ' (en écrasant)'
}

/** "Décaler d’une noire plus tard", "Décaler d’un demi-soupir plus tôt" (the value as a note). */
function nudgeText(value: NoteValue, direction: 1 | -1): string {
  return `Décaler d’${withArticle(value, false)} plus ${direction > 0 ? 'tard' : 'tôt'}`
}

/** Length of each value in 32nd notes: the unit of a run of nudges. */
const THIRTY_SECONDS: Record<NoteValue, number> = { whole: 32, half: 16, quarter: 8, eighth: 4, '16th': 2, '32nd': 1 }

const PLURAL_NOTE_NAMES: Record<NoteValue, string> = {
  whole: 'rondes',
  half: 'blanches',
  quarter: 'noires',
  eighth: 'croches',
  '16th': 'doubles croches',
  '32nd': 'triples croches',
}

/**
 * The net move of a run of nudges (in 32nd notes, positive: later), in the largest value it counts:
 * "Décaler d’une noire plus tard", "Décalé de 3 croches plus tôt", "Revenu à la place de départ".
 */
export function nudgeMoveText(net: number, form: 'command' | 'summary'): string {
  if (net === 0) return form === 'command' ? 'Revenir à la place de départ' : 'Revenu à la place de départ'
  const size = Math.abs(net)
  const value = (Object.keys(THIRTY_SECONDS) as NoteValue[]).find((key) => size % THIRTY_SECONDS[key] === 0)!
  const count = size / THIRTY_SECONDS[value]
  const amount = count === 1 ? `d’${withArticle(value, false)}` : `de ${count} ${PLURAL_NOTE_NAMES[value]}`
  return `${form === 'command' ? 'Décaler' : 'Décalé'} ${amount} plus ${net > 0 ? 'tard' : 'tôt'}`
}

/** "triolet 3:2", "n-olet 11:8"; in the plural "2 triolets 3:2". */
export function tupletText(actual: number, normal: number, count = 1): string {
  const name = tupletName(actual, normal)
  const named = !name.startsWith('n-olet')
  const word = named ? name : 'n-olet'
  return `${count > 1 ? `${count} ${word}s` : word} ${actual}:${normal}`
}

/** What a change of length did around it, in words. */
function effectsText(results: TimeEffects[], overwritten: 'suivait' | 'précédait' = 'suivait'): string[] {
  return [
    results.some((result) => result.overwrote) ? `ce qui ${overwritten} est écrasé` : '',
    results.some((result) => result.pushed) ? 'la suite est décalée jusqu’au silence suivant' : '',
    results.some((result) => result.pulled) ? 'la suite est avancée jusqu’au silence suivant' : '',
    results.some((result) => result.leftRests) ? 'des silences complètent la place' : '',
  ].filter(Boolean)
}

/** Note values offered by the menu, longest first. */
export const INSERT_VALUES: readonly NoteValue[] = ['whole', 'half', 'quarter', 'eighth', '16th']

const NOTE_NAMES: Record<NoteValue, string> = {
  whole: 'ronde',
  half: 'blanche',
  quarter: 'noire',
  eighth: 'croche',
  '16th': 'double croche',
  '32nd': 'triple croche',
}

const REST_NAMES: Record<NoteValue, string> = {
  whole: 'pause',
  half: 'demi-pause',
  quarter: 'soupir',
  eighth: 'demi-soupir',
  '16th': 'quart de soupir',
  '32nd': 'huitième de soupir',
}

/** "noire", "soupir": the name of a value, for a note or a rest. */
export function valueName(value: NoteValue, rest: boolean): string {
  return (rest ? REST_NAMES : NOTE_NAMES)[value]
}

/** "une noire", "un soupir". */
function withArticle(value: NoteValue, rest: boolean): string {
  const name = valueName(value, rest)
  const masculine = rest && (value === 'quarter' || value === 'eighth' || value === '16th' || value === '32nd')
  return `${masculine ? 'un' : 'une'} ${name}`
}

/** "d’un demi-ton", "de 3 demi-tons", "d’une octave", "de 2 octaves". */
function amount(count: number, unit: 'demi-ton' | 'octave'): string {
  if (count === 1) return unit === 'octave' ? 'd’une octave' : 'd’un demi-ton'
  return `de ${count} ${unit}s`
}

/**
 * A net pitch move in words: "Monter d’un demi-ton" (infinitive, the command) or "Monté de 3 demi-tons"
 * (past participle, the summary); "+1 octave −2 demi-tons" when both kinds of move remain.
 */
export function pitchMoveText(semitones: number, octaves: number, form: 'command' | 'summary'): string {
  if (semitones === 0 && octaves === 0) {
    return form === 'command' ? 'Revenir à la hauteur de départ' : 'Revenu à la hauteur de départ'
  }
  if (semitones !== 0 && octaves !== 0) {
    const signed = (count: number, unit: string) =>
      `${count > 0 ? '+' : '−'}${Math.abs(count)} ${unit}${Math.abs(count) > 1 ? 's' : ''}`
    return `${form === 'command' ? 'Hauteur' : 'Déplacé'} : ${signed(octaves, 'octave')} ${signed(semitones, 'demi-ton')}`
  }
  const count = octaves !== 0 ? octaves : semitones
  const verb = count > 0 ? (form === 'command' ? 'Monter' : 'Monté') : form === 'command' ? 'Descendre' : 'Descendu'
  return `${verb} ${amount(Math.abs(count), octaves !== 0 ? 'octave' : 'demi-ton')}`
}

/** Semitones and octaves of one pitch step. */
const stepOf = (action: Extract<ManualAction, { kind: 'pitch' }>) => ({
  semitones: action.by === 'semitone' ? action.direction : 0,
  octaves: action.by === 'octave' ? action.direction : 0,
})

/** French name of the command, as shown in the history (`rests`: the selection has only rests). */
export function manualLabel(action: ManualAction, rests = false): string {
  switch (action.kind) {
    case 'pitch': {
      const { semitones, octaves } = stepOf(action)
      return pitchMoveText(semitones, octaves, 'command')
    }
    case 'enharmonic':
      return 'Enharmonie'
    case 'delete':
      return 'Effacer la sélection'
    case 'insert':
      return `Insérer ${withArticle(action.value, action.rest)} ${action.where === 'before' ? 'avant' : 'après'}${modeSuffix(action)}`
    case 'duration':
      return `Durée : ${valueName(action.value, rests)}${modeSuffix(action)}`
    case 'dot':
      return `Ajouter ou retirer le point${modeSuffix(action)}`
    case 'nudge':
      return `${nudgeText(action.value, action.direction)}${modeSuffix(action)}`
    case 'tuplet':
      return `${capitalized(tupletText(action.actual, action.normal))}${modeSuffix(action)}`
    case 'untuplet':
      return `Retirer le n-olet${modeSuffix(action)}`
    case 'tie':
      return 'Lier ou délier'
    case 'voice':
      return `Passer en voix ${action.voice}`
    case 'split':
      return 'Séparer les hampes'
    case 'merge':
      return 'Fusionner les hampes'
    case 'hand':
      return 'Passer à l’autre main'
    case 'hide':
      return 'Cacher ou montrer les silences'
    case 'copy':
      return 'Copier'
    case 'cut':
      return 'Couper'
    case 'paste':
      return `Coller${modeSuffix(action)}`
    case 'chords-detect':
      return `Trouver les accords ${GRID_NAMES[action.grid]}`
    case 'chords-set':
      return 'Écrire les accords'
    case 'chords-clear':
      return 'Effacer les accords'
  }
}

const capitalized = (text: string) => `${text[0].toUpperCase()}${text.slice(1)}`

/** The selection as the engine reads it: one input for notes, one per staff for a range. */
function selectionInputs(score: Score, selection: UISelection): SelectionInput[] {
  if (selection.kind === 'notes') {
    const ids = selection.ids.filter((id) => locate(score, id))
    return ids.length > 0 ? [{ notes: ids }] : []
  }
  if (selection.to > score.measures.length) return []
  return rangeStaves(score, selection).map((staff) => ({
    staff: staff.id,
    measures: { from: selection.from, to: selection.to },
  }))
}

/** "Flûte, mesure 2", "Flûte et Altos, mesures 1–3": where the changed elements are. */
function whereText(score: Score, ids: string[]): string {
  const located = ids.flatMap((id) => locate(score, id) ?? [])
  if (located.length === 0) return ''
  const staves = score.staves.filter((staff) => located.some((item) => item.staff === staff))
  const names = staves.map((staff) => staff.name)
  const staffText = names.length > 1 ? `${names.slice(0, -1).join(', ')} et ${names.at(-1)}` : names[0]
  const numbers = located.map((item) => item.measureIndex + 1)
  const [from, to] = [Math.min(...numbers), Math.max(...numbers)]
  return `${staffText}, ${from === to ? `mesure ${from}` : `mesures ${from}–${to}`}`
}

const plural = (count: number, word: string) => `${count} ${word}${count > 1 ? 's' : ''}`

/** What the clipboard holds: "4 notes", "1 silence", "2 mesures (Flûte et Altos)". */
export function fragmentText(fragment: Fragment): string {
  if (fragment.measures === undefined) {
    return fragment.notes > 0 ? plural(fragment.notes, 'note') : plural(fragment.rests, 'silence')
  }
  const names = fragment.staves.map((staff) => staff.name)
  const staves =
    names.length > 3
      ? `${names.length} portées`
      : names.length > 1
        ? `${names.slice(0, -1).join(', ')} et ${names.at(-1)}`
        : names[0]
  return `${plural(fragment.measures, 'mesure')} (${staves})`
}

interface Applied {
  /** What a cut put in the clipboard. */
  clipboard?: Fragment
  /** The name of the command, when the result tells it better (a dot added or removed). */
  command?: string
  results: OpResult[]
  /** Selection after the command: the inserted notes, the rests left by an erase, or the same. */
  selection?: UISelection
  summary: string
}

/** What the sub-menus show of the selection (see `selectionDurationInfo`). */
export interface SelectionInfo {
  /** Only rests: the values are named and drawn as rests. */
  rests: boolean
  /** The value all the notes and rests share. */
  value?: NoteValue
  dotted?: boolean
  /** The value of the first one (without its dot): how far a nudge goes at first. */
  first?: NoteValue
  /** The ratio of the first tuplet the selection touches. */
  tuplet?: { actual: number; normal: number }
  /** Tied already (the tie button unties), or not; absent: nothing to tie. */
  tied?: boolean
  /** The voices (1-based) of the selected notes. */
  voices?: number[]
  /** The rests that hiding acts on are all hidden (the button shows them), or not; absent: no rest. */
  hiddenRests?: boolean
  /** The chord form of the selection: a field per beat, and the symbols already there. */
  chords?: ChordFormInfo
  /** The other hand of the piano the selected notes are on; absent: not all on one hand of a piano. */
  otherHand?: 'droite' | 'gauche'
  /** What the clipboard holds (`fragmentText`), given by the app; absent: nothing to paste. */
  clipboard?: string
}

/**
 * What the duration, nudge and tuplet sub-menus show of the selection: rests or notes, the value
 * they all share, the value of the first one, its tuplet, its ties.
 */
export function selectionDurationInfo(score: Score, selection: UISelection): SelectionInfo {
  const inputs = selectionInputs(score, selection)
  try {
    const durations = inputs.flatMap((input) => selectionDurations(score, input).durations)
    const [first] = durations
    const shared = first && durations.every((d) => d.value === first.value && d.dots === first.dots)
    const tuplet = inputs.map((input) => selectionTuplet(score, input)).find(Boolean)
    const ties = inputs.map((input) => selectionTied(score, input)).filter((tied) => tied !== undefined)
    const voices = [...new Set(inputs.flatMap((input) => selectionVoices(score, input)))].sort()
    const hiddenRests = restsHidden(score, inputs)
    const chords = chordFormInfo(score, selection)
    const hands = inputs.map((input) => otherHand(score, input))
    const hand = hands.length === 1 ? hands[0] : undefined
    return {
      rests: onlyRests(score, inputs),
      ...(shared ? { value: first.value, dotted: first.dots > 0 } : {}),
      ...(first ? { first: first.value } : {}),
      ...(tuplet ? { tuplet } : {}),
      ...(ties.length > 0 ? { tied: ties.every(Boolean) } : {}),
      ...(voices.length > 0 ? { voices } : {}),
      ...(hiddenRests !== undefined ? { hiddenRests } : {}),
      ...(chords ? { chords } : {}),
      ...(hand ? { otherHand: hand.part?.index === 0 ? 'droite' : 'gauche' } : {}),
    }
  } catch {
    return { rests: false }
  }
}

/** Whether the rests that hiding acts on are all hidden; undefined when there is none. */
function restsHidden(score: Score, inputs: SelectionInput[]): boolean | undefined {
  const rests = inputs.flatMap((input) => restsToHide(score, input))
  return rests.length > 0 ? rests.every((rest) => rest.hidden) : undefined
}

/** Whether the selection has only rests (the names of the values are then those of rests). */
function onlyRests(score: Score, inputs: SelectionInput[]): boolean {
  try {
    return inputs.length > 0 && inputs.every((input) => selectionDurations(score, input).rests)
  } catch {
    return false
  }
}

function apply(
  score: Score,
  action: ManualAction,
  selection: UISelection,
  inputs: SelectionInput[],
  rests: boolean,
  clipboard?: Fragment,
): Applied {
  switch (action.kind) {
    case 'pitch': {
      const results = inputs.map((selection) => movePitches(score, { selection, ...action }))
      const ids = results.flatMap((result) => result.changedIds)
      const moved = results.flatMap((result) => result.pitches)
      const pitches =
        moved.length <= 6 ? ` → ${moved.map(frenchPitch).join(' ')}` : ` : ${plural(moved.length, 'note')}`
      return { results, selection, summary: `${pitches} (${whereText(score, ids)})` }
    }
    case 'enharmonic': {
      const results = inputs.map((selection) => respellEnharmonic(score, { selection }))
      const ids = results.flatMap((result) => result.changedIds)
      const written = results.flatMap((result) => result.pitches)
      const pitches =
        written.length <= 6 ? ` → ${written.map(frenchPitch).join(' ')}` : ` : ${plural(written.length, 'note')}`
      return { results, selection, summary: `Enharmonie${pitches} (${whereText(score, ids)})` }
    }
    case 'delete': {
      const where = selection.kind === 'notes' ? whereText(score, selection.ids) : selectionLabel(score, selection)
      const results = inputs.map((selection) => deleteSelection(score, { selection, what: 'notes' }))
      const rests = results.flatMap((result) => result.changedIds).filter((id) => locate(score, id))
      return {
        results,
        selection:
          selection.kind === 'range' ? selection : rests.length > 0 ? { kind: 'notes', ids: rests } : undefined,
        summary: `Effacé${where ? ` (${where})` : ''} : silences à la place`,
      }
    }
    case 'insert': {
      const mode = action.mode ?? defaultMode('insert')
      const results = inputs.map((selection) => insertEvent(score, { selection, ...action, mode }))
      const inserted = results.flatMap((result) => result.inserted)
      const pitches = results.flatMap((result) => result.pitches).map(frenchPitch)
      const verb = mode === 'insert' ? 'inséré' : 'écrit'
      const what = action.rest
        ? `${capitalized(valueName(action.value, true))} ${verb}`
        : `${capitalized(valueName(action.value, false))} ${pitches.join(', ')} ${verb}e`
      const after =
        mode === 'insert'
          ? 'la suite est décalée jusqu’au silence suivant'
          : results.some((result) => result.overwrote)
            ? `ce qui ${action.where === 'before' ? 'précédait' : 'suivait'} est écrasé`
            : ''
      return {
        results,
        selection: { kind: 'notes', ids: inserted },
        summary:
          `${what} ${action.where === 'before' ? 'avant' : 'après'} (${whereText(score, inserted)})` +
          (after ? ` ; ${after}` : ''),
      }
    }
    case 'duration':
    case 'dot': {
      const results = inputs.map((input) =>
        changeDuration(score, {
          selection: input,
          change: action.kind === 'dot' ? { dot: true } : { value: action.value },
          mode: action.mode ?? defaultMode(action.kind),
        }),
      )
      const selected = results.flatMap((result) => result.selected)
      const where = whereText(score, selected)
      const dotted = results.some((result) => result.dotted)
      const what =
        action.kind === 'dot' ? (dotted ? 'Point ajouté' : 'Point retiré') : `Durée : ${valueName(action.value, rests)}`
      const after = effectsText(results)
      return {
        command:
          action.kind === 'dot'
            ? `${dotted ? 'Ajouter le point' : 'Retirer le point'}${modeSuffix(action)}`
            : manualLabel(action, rests),
        results,
        selection: selection.kind === 'range' ? selection : { kind: 'notes', ids: selected },
        summary: `${what}${where ? ` (${where})` : ''}${after.length > 0 ? ` ; ${after.join(', ')}` : ''}`,
      }
    }
    case 'nudge': {
      const mode = action.mode ?? defaultMode('nudge')
      const results = inputs.map((input) => nudge(score, { selection: input, ...action, mode }))
      const moved = results.flatMap((result) => result.moved)
      // The same notes stay selected when they still exist; else the moved events' notes and rests.
      const kept = selection.kind === 'notes' ? selection.ids.filter((id) => locate(score, id)) : []
      const fallback = moved.flatMap((id) => {
        const found = locate(score, id)
        if (!found) return []
        return found.event.kind === 'note' ? found.event.heads.map((head) => head.id) : [found.event.id]
      })
      const ids = kept.length > 0 ? kept : fallback
      const where = whereText(score, ids)
      const after = effectsText(results, action.direction > 0 ? 'suivait' : 'précédait')
      // The move itself is named by the run (see runManualCommand): one step or several.
      return {
        results,
        selection: selection.kind === 'range' ? selection : ids.length > 0 ? { kind: 'notes', ids } : undefined,
        summary: `${where ? ` (${where})` : ''}${after.length > 0 ? ` ; ${after.join(', ')}` : ''}`,
      }
    }
    case 'tuplet': {
      const mode = action.mode ?? defaultMode('tuplet')
      const { actual, normal } = action
      const results = inputs.map((input) => makeTuplet(score, { selection: input, actual, normal, mode }))
      const groups = results.reduce((total, result) => total + result.groups, 0)
      const divided = results.every((result) => result.divided)
      const ids = divided ? results.flatMap((result) => result.selected) : []
      const where = whereText(score, divided ? ids : results.flatMap((result) => result.changedIds))
      const name = capitalized(tupletText(actual, normal, groups))
      const follower = rests ? 'silences' : groups > 1 ? 'chaque note suivie de silences' : 'la note suivie de silences'
      const what = divided ? `${name} : ${follower}` : name
      const after = effectsText(results)
      return {
        results,
        selection: divided && selection.kind === 'notes' ? { kind: 'notes', ids } : selection,
        summary: `${what}${where ? ` (${where})` : ''}${after.length > 0 ? ` ; ${after.join(', ')}` : ''}`,
      }
    }
    case 'untuplet': {
      const mode = action.mode ?? defaultMode('untuplet')
      const results = inputs.map((input) => removeTuplet(score, { selection: input, mode }))
      const groups = results.reduce((total, result) => total + result.groups, 0)
      const where = whereText(
        score,
        results.flatMap((result) => result.changedIds),
      )
      const after = effectsText(results)
      return {
        results,
        selection,
        summary:
          `${groups > 1 ? `${groups} n-olets retirés` : 'N-olet retiré'}${where ? ` (${where})` : ''}` +
          (after.length > 0 ? ` ; ${after.join(', ')}` : ''),
      }
    }
    case 'tie': {
      // Ties wherever something is untied, else unties everything: as the button shows it.
      const states = inputs.map((input) => selectionTied(score, input))
      if (states.every((state) => state === undefined)) {
        throw new EngineError('Rien à lier : il faut une note suivie d’une note de même hauteur.')
      }
      const tie = states.some((state) => state === false)
      const results = inputs.flatMap((input, index) =>
        states[index] === undefined || (tie && states[index]) ? [] : [toggleTie(score, { selection: input })],
      )
      const done = results.some((result) => result.tied)
      const where = whereText(
        score,
        results.flatMap((result) => result.changedIds),
      )
      return {
        command: done ? 'Lier' : 'Délier',
        results,
        selection,
        summary: `${done ? 'Lié' : 'Délié'}${where ? ` (${where})` : ''}`,
      }
    }
    case 'voice':
    case 'split':
    case 'merge': {
      const run = (input: SelectionInput): ChangeVoiceResult =>
        action.kind === 'voice'
          ? changeVoice(score, { selection: input, voice: action.voice })
          : action.kind === 'split'
            ? splitStems(score, { selection: input })
            : mergeStems(score, { selection: input })
      // A range: each staff on its own, and those with nothing to do are left out (one at least must change).
      const results: ChangeVoiceResult[] = []
      let failure: unknown
      for (const input of inputs) {
        try {
          results.push(run(input))
        } catch (error) {
          if (inputs.length === 1 || !(error instanceof EngineError)) throw error
          failure ??= error
        }
      }
      if (results.length === 0) throw failure
      const moved = results.flatMap((result) => result.moved)
      const where = whereText(score, moved)
      const count = plural(moved.length, 'note')
      const merged = results.some((result) => result.merged)
      const what =
        action.kind === 'voice'
          ? `${capitalized(count)} en voix ${action.voice}${merged ? ', en accords avec les notes déjà là' : ''}`
          : action.kind === 'split'
            ? `Hampes séparées : ${count} en voix suivante`
            : `Hampes fusionnées : ${count} en accords`
      return {
        results,
        selection: selection.kind === 'notes' ? { kind: 'notes', ids: moved } : selection,
        summary: `${what}${where ? ` (${where})` : ''}`,
      }
    }
    case 'hand': {
      const target = inputs.length === 1 ? otherHand(score, inputs[0]) : undefined
      if (!target) throw new EngineError('Choisissez des notes d’une seule main du piano.')
      const below = target.part?.index === 1
      if (action.direction !== undefined && below !== (action.direction === 1)) {
        throw new EngineError(`Ces notes sont déjà à la main ${below ? 'droite' : 'gauche'}.`)
      }
      const result = changeStaff(score, { selection: inputs[0], staff: target.id })
      const where = whereText(score, result.moved)
      const hand = target.part?.index === 0 ? 'droite' : 'gauche'
      const count = capitalized(plural(result.moved.length, 'note'))
      return {
        command: `Passer à la main ${hand}`,
        results: [result],
        // The notes moved, on the other hand (a range of measures would stay on the hand they left).
        selection: { kind: 'notes', ids: result.moved },
        summary: `${count} à la main ${hand}${result.merged ? ', en accords avec les notes déjà là' : ''}${where ? ` (${where})` : ''}`,
      }
    }
    case 'copy':
      throw new Error('a copy does not change the score')
    case 'cut': {
      const where = selectionWhere(score, selection)
      const { fragment, result } = cutFragment(score, inputs)
      const left = result.changedIds.filter((id) => locate(score, id))
      return {
        clipboard: fragment,
        results: [result],
        selection: selection.kind === 'range' ? selection : left.length > 0 ? { kind: 'notes', ids: left } : undefined,
        summary: `Coupé : ${fragmentText(fragment)}${where}\u00a0; silences à la place`,
      }
    }
    case 'paste': {
      if (!clipboard) throw new EngineError('Rien à coller : copiez d’abord des notes ou des mesures.')
      // A range starts at its first staff: the others follow the copy.
      const result = pasteFragment(score, clipboard, { selection: inputs[0], mode: action.mode })
      const { measures, staves, measuresAdded: added } = result
      const pasted: UISelection = measures
        ? {
            kind: 'range',
            staffId: staves[0].id,
            ...(staves.length > 1 ? { lastStaffId: staves.at(-1)!.id } : {}),
            ...measures,
          }
        : { kind: 'notes', ids: result.pasted }
      const where = measures ? selectionLabel(score, pasted) : whereText(score, result.pasted)
      const effects = [
        result.overwrote ? 'ce qui était là est écrasé' : '',
        result.pushed ? 'la suite est décalée jusqu’au silence suivant' : '',
        added > 0 ? `${plural(added, 'mesure')} ajoutée${added > 1 ? 's' : ''}` : '',
        result.chordsLeftOut ? 'accords chiffrés laissés de côté (ils vont sur la portée du haut)' : '',
      ].filter(Boolean)
      return {
        results: [result],
        selection: pasted,
        summary: `Collé : ${fragmentText(clipboard)}${where ? ` → ${where}` : ''}${effects.length > 0 ? `\u00a0; ${effects.join(', ')}` : ''}`,
      }
    }
    case 'chords-detect':
    case 'chords-set':
    case 'chords-clear': {
      const { result, command, summary } = applyChords(score, action, selection)
      return { command, results: [result], selection, summary }
    }
    case 'hide': {
      const hidden = restsHidden(score, inputs)
      if (hidden === undefined) throw new EngineError('La sélection ne contient aucun silence.')
      // A range: the staves without rests are left out.
      const results = inputs.flatMap((input) =>
        restsToHide(score, input).length > 0 ? [setRestsHidden(score, { selection: input, hidden: !hidden })] : [],
      )
      const ids = results.flatMap((result) => result.changedIds)
      const where = whereText(score, ids)
      return {
        command: hidden ? 'Montrer les silences' : 'Cacher les silences',
        results,
        selection,
        summary: `${capitalized(plural(ids.length, 'silence'))} ${hidden ? 'montré' : 'caché'}${ids.length > 1 ? 's' : ''}${where ? ` (${where})` : ''}`,
      }
    }
  }
}

export interface ManualOutcome {
  state: SessionState
  /** The selection after the command (undefined: no selection). */
  selection: UISelection | undefined
  /** After a copy or a cut: what the clipboard holds now. */
  clipboard?: Fragment
  /** After a copy, which leaves no entry in the history: what was copied, in words. */
  notice?: string
}

/** " (Flûte, mesure 2)": where the selection is, when the text of the clipboard does not say it. */
function selectionWhere(score: Score, selection: UISelection): string {
  if (selection.kind === 'notes') {
    const where = whereText(score, selection.ids)
    return where && ` (${where})`
  }
  const { from, to } = selection
  return `, ${from === to ? `mesure ${from}` : `mesures ${from}–${to}`}`
}

/**
 * Runs a manual command on the selection, as one undoable step. A failure leaves the score as it was
 * and adds a failed entry with the reason, in French.
 */
/**
 * What a chord command would make of the score, without committing it: a copy of the score and the notes it
 * changed (the respelled ones), shown while the chord form is open. Undefined when it cannot be written.
 */
export function previewChords(
  score: Score,
  action: ChordAction,
  selection: UISelection,
): { score: Score; changedIds: string[] } | undefined {
  const copy = structuredClone(score)
  try {
    const { result } = applyChords(copy, action, selection)
    if (validateScore(copy).length > 0) return undefined
    return { score: copy, changedIds: result.changedIds }
  } catch {
    return undefined
  }
}

export function runManualCommand(
  state: SessionState,
  action: ManualAction,
  selection: UISelection,
  clipboard?: Fragment,
): ManualOutcome {
  const inputs = selectionInputs(state.score, selection)
  const rests = onlyRests(state.score, inputs)
  const command = manualLabel(action, rests)
  const selectionText = describeSelection(state.score, selection)
  const fail = (summary: string): ManualOutcome => {
    const pushed = pushEntry(state, {
      command,
      kind: 'manual',
      status: 'failed',
      summary,
      warnings: [],
      calls: [],
      questions: [],
      provider: '',
      selection: selectionText,
    })
    return { state: { ...state, entries: pushed.entries, nextEntryId: pushed.nextEntryId }, selection }
  }
  if (inputs.length === 0 || !selectionLabel(state.score, selection)) return fail('La sélection n’existe plus.')

  if (action.kind === 'copy') {
    try {
      const { fragment } = copyFragment(state.score, inputs)
      const notice = `Copié : ${fragmentText(fragment)}${selectionWhere(state.score, selection)}. Choisissez où coller.`
      return { state, selection, clipboard: fragment, notice }
    } catch (error) {
      if (error instanceof EngineError) return fail(error.message)
      throw error
    }
  }

  const score = structuredClone(state.score)
  let applied: Applied
  try {
    applied = apply(score, action, selection, inputs, rests, clipboard)
  } catch (error) {
    if (error instanceof EngineError) return fail(error.message)
    return fail(`Erreur interne du moteur : ${error instanceof Error ? error.message : String(error)}`)
  }
  const problems = validateScore(score)
  if (problems.length > 0)
    return fail(`Erreur interne du moteur, rien n’a changé : ${problems.slice(0, 3).join(' ; ')}`)

  const changedIds = applied.results.flatMap((result) => result.changedIds)
  const warnings = applied.results.flatMap((result) => result.warnings)

  // A pitch move or a nudge right after another one on the same selection (nothing else in between,
  // nothing undone): the same entry and undo step, with the net move.
  const last = state.entries.at(-1)
  const snapshot = state.undoStack.at(-1)
  const previous =
    last?.kind === 'manual' && last.status === 'done' && snapshot?.entryId === last.id && state.redoStack.length === 0
      ? last
      : undefined
  const same = (run: { selection: UISelection } | undefined) =>
    !!run && JSON.stringify(run.selection) === JSON.stringify(selection)

  let runEntry: Omit<SessionEntry, 'id'> | undefined
  let merge = false
  if (action.kind === 'pitch') {
    const step = stepOf(action)
    const run = same(previous?.pitchRun) ? previous!.pitchRun : undefined
    const semitones = (run?.semitones ?? 0) + step.semitones
    const octaves = (run?.octaves ?? 0) + step.octaves
    merge = !!run
    runEntry = {
      command: pitchMoveText(semitones, octaves, 'command'),
      kind: 'manual',
      status: 'done',
      summary: pitchMoveText(semitones, octaves, 'summary') + applied.summary,
      warnings,
      calls: [],
      questions: [],
      provider: '',
      selection: run ? previous!.selection : selectionText,
      pitchRun: { selection, semitones, octaves },
    }
  } else if (action.kind === 'nudge') {
    const mode = action.mode ?? defaultMode('nudge')
    const candidate = previous?.nudgeRun
    const run = same(candidate) && candidate!.mode === mode ? candidate : undefined
    const net = (run?.net ?? 0) + action.direction * THIRTY_SECONDS[action.value]
    merge = !!run
    const suffix = modeSuffix(action)
    runEntry = {
      command: nudgeMoveText(net, 'command') + suffix,
      kind: 'manual',
      status: 'done',
      summary: nudgeMoveText(net, 'summary') + applied.summary,
      warnings,
      calls: [],
      questions: [],
      provider: '',
      selection: run ? previous!.selection : selectionText,
      // The selection the next nudge will come with: the same notes, after the move.
      nudgeRun: { selection: applied.selection ?? selection, mode, net },
    }
  }
  if (runEntry && merge) {
    return {
      state: {
        ...state,
        score,
        entries: [...state.entries.slice(0, -1), { ...runEntry, id: last!.id }],
        undoStack: [...state.undoStack.slice(0, -1), { ...snapshot!, after: score }],
        lastChangedIds: changedIds,
      },
      selection: applied.selection,
    }
  }

  const pushed = pushEntry(
    state,
    runEntry ?? {
      command: applied.command ?? command,
      kind: 'manual',
      status: 'done',
      summary: applied.summary,
      warnings,
      calls: [],
      questions: [],
      provider: '',
      selection: selectionText,
    },
  )
  return {
    state: {
      ...state,
      score,
      entries: pushed.entries,
      nextEntryId: pushed.nextEntryId,
      undoStack: [...state.undoStack, { entryId: pushed.id, before: state.score, after: score }].slice(-UNDO_LIMIT),
      redoStack: [],
      lastChangedIds: changedIds,
    },
    selection: applied.selection,
    ...(applied.clipboard ? { clipboard: applied.clipboard } : {}),
  }
}
