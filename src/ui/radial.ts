/**
 * The radial menu of the selection: its levels and items, the layout of the ring, and the choices it
 * remembers in this browser (insert before or after, insert or overwrite, the value inserted last).
 */
import type { ChordStyle } from '../engine/model/chord'
import type { NoteValue } from '../engine/model/types'
import { CHORD_GRIDS, type ChordGrid } from '../engine/ops/chordSymbols'
import { GRID_NAMES } from '../session/chords'
import {
  defaultMode,
  INSERT_VALUES,
  type InsertWhere,
  type ManualAction,
  type SelectionInfo,
  tupletText,
  valueName,
  type WriteMode,
} from '../session/manual'
import type { MoveDirection } from '../session/navigate'
import type { GlyphName } from './glyphs'

export type RadialLevel =
  'root' | 'pitch' | 'note' | 'rest' | 'duration' | 'nudge' | 'tuplet' | 'voice' | 'chords' | 'clipboard'

export interface RadialItem {
  key: string
  /** The symbol on the button. */
  glyph: GlyphName
  /** Accessible name and tooltip. */
  title: string
  action?: ManualAction
  /** Opens a sub-menu, around this button. */
  open?: RadialLevel
  /** A choice kept for next time (before or after, insert or overwrite): the prefs after a tap. */
  toggle?: RadialPrefs
  /** The nudge value after a tap (not kept: it starts from the selection each time). */
  cycle?: NoteValue
  /** Highlighted (the value used last, or the value of the selection). */
  current?: boolean
  /** Opens a form in place of the ring: another tuplet ratio, or the chord symbols beat by beat. */
  form?: 'tuplet' | 'chords'
  /** The chord form opens filled with the chords the engine proposes for this grid, to check before OK. */
  detect?: ChordGrid
}

/** The selection as the sub-menus show it: rests or notes, the value they share, the first value, tuplet, ties. */
export type SelectionDurations = SelectionInfo

/** A tuplet ratio: `actual` notes in the time of `normal`. */
export interface Ratio {
  actual: number
  normal: number
}

/** The ratios of the tuplet sub-menu: the usual ones, then the other ratio used last. */
export const TUPLET_PRESETS: readonly Ratio[] = [
  { actual: 3, normal: 2 },
  { actual: 5, normal: 4 },
  { actual: 6, normal: 4 },
  { actual: 7, normal: 4 },
  { actual: 2, normal: 3 },
  { actual: 4, normal: 3 },
]

/** A ratio the engine accepts: whole numbers, 2 to 64 notes in the time of 1 to 64, not equal. */
export function validRatio(ratio: Ratio): boolean {
  const { actual, normal } = ratio
  return (
    Number.isInteger(actual) &&
    Number.isInteger(normal) &&
    actual >= 2 &&
    actual <= 64 &&
    normal >= 1 &&
    normal <= 64 &&
    actual !== normal
  )
}

const sameRatio = (a: Ratio | undefined, b: Ratio | undefined) =>
  !!a && !!b && a.actual === b.actual && a.normal === b.normal

/** The nudge value when the sub-menu opens: that of the first selected note or rest, else a quarter. */
export function initialNudgeValue(durations: SelectionDurations | undefined): NoteValue {
  return durations?.first ?? 'quarter'
}

/** The sub-menus with a choice between insert and overwrite. */
export type ModeMenu = 'insert' | 'duration' | 'nudge' | 'tuplet' | 'paste'

/** The items of a level of the menu, clockwise from the top. The way back is the center of a sub-menu. */
export function radialItems(
  level: RadialLevel,
  prefs: RadialPrefs,
  durations: SelectionDurations = { rests: false },
  nudgeValue: NoteValue = initialNudgeValue(durations),
): RadialItem[] {
  switch (level) {
    case 'root':
      return [
        { key: 'pitch', glyph: 'pitch', title: 'Hauteur : monter ou descendre', open: 'pitch' },
        { key: 'duration', glyph: 'duration', title: 'Durée : changer la valeur', open: 'duration' },
        { key: 'nudge', glyph: 'nudge', title: 'Décaler : plus tôt ou plus tard', open: 'nudge' },
        { key: 'tuplet', glyph: 'tuplet', title: 'N-olets : triolet, quintolet… ou un autre rapport', open: 'tuplet' },
        {
          key: 'voice',
          glyph: 'voice',
          title: 'Voix : changer de voix, séparer ou fusionner les hampes, cacher les silences',
          open: 'voice',
        },
        {
          key: 'chords',
          glyph: 'chords',
          title: 'Accords : trouver ou écrire les symboles d’accords au-dessus de la portée',
          open: 'chords',
        },
        { key: 'clipboard', glyph: 'clipboard', title: 'Copier, couper ou coller', open: 'clipboard' },
        { key: 'delete', glyph: 'erase', title: 'Effacer la sélection (Suppr.)', action: { kind: 'delete' } },
        { key: 'rest', glyph: 'add-rest', title: 'Insérer un silence', open: 'rest' },
        { key: 'note', glyph: 'add-note', title: 'Insérer une note', open: 'note' },
      ]
    case 'clipboard': {
      const copy: RadialItem[] = [
        { key: 'copy', glyph: 'copy', title: 'Copier la sélection (Ctrl+C)', action: { kind: 'copy' } },
        {
          key: 'cut',
          glyph: 'cut',
          title: 'Couper la sélection : silences à la place (Ctrl+X)',
          action: { kind: 'cut' },
        },
      ]
      if (!durations.clipboard) return copy
      const mode = prefs.modes.paste
      const paste: RadialItem = {
        key: 'paste',
        glyph: 'paste',
        title: `Coller ${durations.clipboard} à partir de la sélection (Ctrl+V)`,
        action: { kind: 'paste', mode },
      }
      return [paste, ...copy, modeItem(prefs, 'paste')]
    }
    case 'duration': {
      const { rests } = durations
      const mode = prefs.modes.duration
      const values = INSERT_VALUES.map((value): RadialItem => ({
        key: `duration-${value}`,
        glyph: `${rests ? 'rest' : 'note'}-${value}`,
        title: `Durée : ${valueName(value, rests)}`,
        action: { kind: 'duration', value, mode },
        current: durations.value === value && !durations.dotted,
      }))
      const dot: RadialItem = {
        key: 'dot',
        glyph: rests ? 'dotted-rest' : 'dotted-note',
        title: durations.dotted ? 'Retirer le point' : 'Ajouter le point',
        action: { kind: 'dot', mode },
        current: !!durations.dotted,
      }
      const tie: RadialItem = {
        key: 'tie',
        glyph: 'tie',
        title: durations.tied ? 'Délier' : 'Lier à la note suivante de même hauteur',
        action: { kind: 'tie' },
        current: !!durations.tied,
      }
      return [...values, dot, tie, modeItem(prefs, 'duration')]
    }
    case 'tuplet': {
      const mode = prefs.modes.tuplet
      const ratios = [...TUPLET_PRESETS]
      if (prefs.ratio && !ratios.some((ratio) => sameRatio(ratio, prefs.ratio))) ratios.push(prefs.ratio)
      const presets = ratios.map(({ actual, normal }): RadialItem => {
        const preset = TUPLET_PRESETS.some((ratio) => sameRatio(ratio, { actual, normal }))
        return {
          key: `tuplet-${actual}-${normal}`,
          glyph: preset ? `tuplet-${actual}` : `tuplet-${actual}:${normal}`,
          title: `${tupletText(actual, normal).replace(/^./, (c) => c.toUpperCase())} : ${actual} notes dans le temps de ${normal}`,
          action: { kind: 'tuplet', actual, normal, mode },
          current: sameRatio(durations.tuplet, { actual, normal }),
        }
      })
      const other: RadialItem = {
        key: 'tuplet-other',
        glyph: 'tuplet-other',
        title: 'Autre rapport… (par exemple 11 pour 8)',
        form: 'tuplet',
      }
      const remove: RadialItem[] = durations.tuplet
        ? [{ key: 'untuplet', glyph: 'tuplet-remove', title: 'Retirer le n-olet', action: { kind: 'untuplet', mode } }]
        : []
      return [...presets, other, ...remove, modeItem(prefs, 'tuplet')]
    }
    case 'voice': {
      // The voice of the selected notes is marked when they are all in one.
      const only = durations.voices?.length === 1 ? durations.voices[0] : undefined
      const voices = ([1, 2, 3, 4] as const).map((voice): RadialItem => ({
        key: `voice-${voice}`,
        glyph: `voice-${voice}`,
        title: `Passer en voix ${voice}${voice === 1 ? ' (hampes en haut)' : voice === 2 ? ' (hampes en bas)' : ''} (Ctrl+Alt+${voice})`,
        action: { kind: 'voice', voice },
        current: only === voice,
      }))
      return [
        ...voices,
        {
          key: 'split',
          glyph: 'split',
          title: 'Séparer les hampes : les notes du bas de l’accord en voix suivante',
          action: { kind: 'split' },
        },
        {
          key: 'merge',
          glyph: 'merge',
          title: 'Fusionner les hampes : les notes de même valeur en accords',
          action: { kind: 'merge' },
        },
        // Only when the notes are all on one hand of a piano.
        ...(durations.otherHand === undefined
          ? []
          : [
              {
                key: 'hand',
                glyph: durations.otherHand === 'gauche' ? 'hand-down' : 'hand-up',
                title: `Passer à la main ${durations.otherHand} (Ctrl+Maj+${durations.otherHand === 'gauche' ? '↓' : '↑'}) : dans la première voix où les notes ont leur place`,
                action: { kind: 'hand' },
              } satisfies RadialItem,
            ]),
        // Only when the selection has rests; marked when they are all hidden (the button shows them).
        ...(durations.hiddenRests === undefined
          ? []
          : [
              {
                key: 'hide',
                glyph: 'hide-rest',
                title: durations.hiddenRests
                  ? 'Montrer les silences cachés (V)'
                  : 'Cacher les silences (V) : ceux des voix 2 à 4 dans une plage de mesures',
                action: { kind: 'hide' },
                current: durations.hiddenRests,
              } satisfies RadialItem,
            ]),
      ]
    }
    case 'chords': {
      const { chordGrid: grid, chordStyle: style } = prefs
      const next = CHORD_GRIDS[(CHORD_GRIDS.indexOf(grid) + 1) % CHORD_GRIDS.length]
      const notes = !!durations.chords?.byNotes
      return [
        {
          key: 'chords-detect',
          glyph: 'chords-detect',
          title: notes
            ? 'Trouver l’accord des notes choisies : choix recommandé et autres lectures, à vérifier'
            : `Trouver les accords ${GRID_NAMES[grid]}, d’après les notes : choix recommandés et autres lectures, à vérifier`,
          form: 'chords',
          detect: grid,
        },
        // The selected notes get one chord; measures, one per measure, half measure or beat.
        ...(notes
          ? []
          : [
              {
                key: 'chords-grid',
                glyph: `chords-grid-${grid}`,
                title: `Un accord ${GRID_NAMES[grid]} au plus (toucher pour changer : ${GRID_NAMES[next]})`,
                toggle: { ...prefs, chordGrid: next },
              } satisfies RadialItem,
            ]),
        {
          key: 'chords-style',
          glyph: `chords-style-${style}`,
          title:
            style === 'jazz'
              ? 'Écriture jazz : C-, C-7, CΔ7 (toucher pour Cm, Cm7, Cmaj7)'
              : 'Écriture : Cm, Cm7, Cmaj7 (toucher pour C-, C-7, CΔ7)',
          toggle: { ...prefs, chordStyle: style === 'jazz' ? 'standard' : 'jazz' },
        },
        {
          key: 'chords-form',
          glyph: 'chords-write',
          title: 'Écrire les accords, temps par temps (par exemple A7 au 1er temps, C- au 3e)…',
          form: 'chords',
        },
        ...(durations.chords?.any
          ? [
              {
                key: 'chords-clear',
                glyph: 'chords-erase',
                title: 'Effacer les accords des mesures choisies',
                action: { kind: 'chords-clear' },
              } satisfies RadialItem,
            ]
          : []),
      ]
    }
    case 'pitch':
      return [
        pitchItem('up-semitone', 'up', 'Monter d’un demi-ton (↑)', 'semitone', 1),
        pitchItem('up-octave', 'octave-up', 'Monter d’une octave (Ctrl+↑)', 'octave', 1),
        pitchItem('down-semitone', 'down', 'Descendre d’un demi-ton (↓)', 'semitone', -1),
        pitchItem('down-octave', 'octave-down', 'Descendre d’une octave (Ctrl+↓)', 'octave', -1),
        {
          key: 'enharmonic',
          glyph: 'enharmonic',
          title: 'Enharmonie : fa♯ ↔ sol♭ (J)',
          action: { kind: 'enharmonic' },
        },
      ]
    case 'nudge': {
      const value = nudgeValue
      const mode = prefs.modes.nudge
      // From the selection's value, a tap goes to the next one (a 32nd: back to the whole note).
      const next = INSERT_VALUES[(INSERT_VALUES.indexOf(value) + 1) % INSERT_VALUES.length]
      return [
        {
          key: 'nudge-value',
          glyph: `note-${value}`,
          title: `Décaler d’une ${valueName(value, false)} (toucher pour changer : ${valueName(next, false)})`,
          cycle: next,
        },
        {
          key: 'nudge-later',
          glyph: 'right',
          title: `Décaler d’une ${valueName(value, false)} plus tard`,
          action: { kind: 'nudge', direction: 1, value, mode },
        },
        modeItem(prefs, 'nudge'),
        {
          key: 'nudge-earlier',
          glyph: 'left',
          title: `Décaler d’une ${valueName(value, false)} plus tôt`,
          action: { kind: 'nudge', direction: -1, value, mode },
        },
      ]
    }
    case 'note':
    case 'rest': {
      const rest = level === 'rest'
      const where = prefs.where === 'before' ? 'avant' : 'après'
      const mode = prefs.modes.insert
      const values = INSERT_VALUES.map((value): RadialItem => ({
        key: value,
        glyph: `${rest ? 'rest' : 'note'}-${value}`,
        title: `Insérer ${rest ? 'un silence' : 'une note'} (${valueName(value, rest)}) ${where} la sélection`,
        action: { kind: 'insert', rest, value, where: prefs.where, mode },
        current: prefs.value === value,
      }))
      const toggle: RadialItem = {
        key: 'where',
        glyph: prefs.where === 'before' ? 'before' : 'after',
        title: `Insérer ${where} la sélection (toucher pour changer)`,
        toggle: { ...prefs, where: prefs.where === 'before' ? 'after' : 'before' },
      }
      return [...values, toggle, modeItem(prefs, 'insert')]
    }
  }
}

const MODE_TITLES: Record<WriteMode, string> = {
  insert: 'Mode : insérer, la suite se décale (toucher pour écraser)',
  overwrite: 'Mode : écraser, les voisins sont remplacés (toucher pour insérer)',
}

/** The insert / overwrite choice of a sub-menu. */
function modeItem(prefs: RadialPrefs, menu: ModeMenu): RadialItem {
  const mode = prefs.modes[menu]
  return {
    key: 'mode',
    glyph: mode === 'insert' ? 'mode-insert' : 'mode-overwrite',
    title: MODE_TITLES[mode],
    toggle: { ...prefs, modes: { ...prefs.modes, [menu]: mode === 'insert' ? 'overwrite' : 'insert' } },
  }
}

function pitchItem(
  key: string,
  glyph: GlyphName,
  title: string,
  by: 'semitone' | 'octave',
  direction: 1 | -1,
): RadialItem {
  return { key, glyph, title, action: { kind: 'pitch', by, direction } }
}

/** Size of a button of the ring, in CSS pixels: large enough for a finger. */
export const BUTTON_SIZE = 58

/** Radius of the ring for a number of items: the buttons do not touch, and the hole shows the selection. */
export function ringRadius(count: number): number {
  return Math.max(76, Math.ceil(((BUTTON_SIZE + 8) * count) / (2 * Math.PI)))
}

/** Centers of the buttons around (0, 0), the first at the top, clockwise. */
export function ringPositions(count: number): { x: number; y: number }[] {
  const radius = ringRadius(count)
  return Array.from({ length: count }, (_, index) => {
    const angle = -Math.PI / 2 + (2 * Math.PI * index) / count
    return { x: Math.round(radius * Math.cos(angle)), y: Math.round(radius * Math.sin(angle)) }
  })
}

/** Size of the arrows around the ring, which move the selection: smaller, outside the commands. */
export const MOVE_SIZE = 44

const MOVE_UNITS: Record<MoveDirection, { x: number; y: number }> = {
  previous: { x: -1, y: 0 },
  next: { x: 1, y: 0 },
  // In the corners of the ring, beside the arrow to the next figure: they take no more height than the ring.
  up: { x: Math.SQRT1_2, y: -Math.SQRT1_2 },
  down: { x: Math.SQRT1_2, y: Math.SQRT1_2 },
}

/** Center of an arrow around a ring of `count` buttons centered on (0, 0): as close as it fits without touching them. */
export function movePosition(direction: MoveDirection, count: number): { x: number; y: number } {
  const unit = MOVE_UNITS[direction]
  const apart = (BUTTON_SIZE + MOVE_SIZE) / 2 + 3
  const distance = ringPositions(count).reduce(
    (far, button) => {
      const along = button.x * unit.x + button.y * unit.y
      const across = Math.abs(button.x * unit.y - button.y * unit.x)
      return across < apart ? Math.max(far, along + Math.sqrt(apart ** 2 - across ** 2)) : far
    },
    ringRadius(count) + BUTTON_SIZE / 2,
  )
  return { x: Math.round(distance * unit.x), y: Math.round(distance * unit.y) }
}

/** Keeps the ring and its arrows inside the visible part of the screen (client coordinates), between the bars. */
export function clampCenter(
  point: { x: number; y: number },
  area: { left: number; top: number; right: number; bottom: number },
  count: number,
): { x: number; y: number } {
  const reach = ringRadius(count) + BUTTON_SIZE / 2 + 6
  const across = movePosition('next', count).x + MOVE_SIZE / 2 + 4
  const clamp = (value: number, min: number, max: number, reach: number) =>
    max - min < 2 * reach ? (min + max) / 2 : Math.min(Math.max(value, min + reach), max - reach)
  return { x: clamp(point.x, area.left, area.right, across), y: clamp(point.y, area.top, area.bottom, reach) }
}

/**
 * Where the chord form goes so as not to hide the selection (client coordinates, the bars left out):
 * below it if it fits there, else above it, else on the side with more room (below when equal); centred
 * on the ring without a selection on the screen.
 */
export function chordFormSide(
  selection: { top: number; bottom: number } | undefined,
  height: number,
  area: { top: number; bottom: number },
  gap = FORM_GAP,
): 'below' | 'above' | 'center' {
  if (!selection || selection.bottom < area.top || selection.top > area.bottom) return 'center'
  const below = area.bottom - selection.bottom - gap
  const above = selection.top - area.top - gap
  if (below >= height) return 'below'
  if (above >= height) return 'above'
  return below >= above ? 'below' : 'above'
}

/** Space between the chord form and the selection. */
export const FORM_GAP = 10

/** A rectangle on the screen, in client coordinates. */
export interface Box {
  left: number
  top: number
  right: number
  bottom: number
}

/** A box of this size moved inside the zone (to its top left corner when it is bigger). */
export function clampBox(
  at: { left: number; top: number },
  size: { width: number; height: number },
  zone: Box,
): { left: number; top: number } {
  const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(value, high))
  return {
    left: clamp(at.left, zone.left, zone.right - size.width),
    top: clamp(at.top, zone.top, zone.bottom - size.height),
  }
}

/**
 * Where the chord form opens on the screen: beside the selection (`chordFormSide`), centred on it across,
 * inside the zone of the score (between the bars, off the history); in the middle of the zone without a
 * selection on the screen.
 */
export function placeChordForm(
  selection: Box | undefined,
  size: { width: number; height: number },
  zone: Box,
  gap = FORM_GAP,
): { left: number; top: number; side: 'below' | 'above' | 'center' } {
  const side = chordFormSide(selection, size.height, zone, gap)
  const top =
    side === 'below' && selection
      ? selection.bottom + gap
      : side === 'above' && selection
        ? selection.top - gap - size.height
        : (zone.top + zone.bottom - size.height) / 2
  const middle = side !== 'center' && selection ? (selection.left + selection.right) / 2 : (zone.left + zone.right) / 2
  return { ...clampBox({ left: middle - size.width / 2, top }, size, zone), side }
}

export interface RadialPrefs {
  where: InsertWhere
  /** The value inserted last, highlighted next time. */
  value?: NoteValue
  /** Insert or overwrite, for each sub-menu that changes a length. */
  modes: Record<ModeMenu, WriteMode>
  /** The other tuplet ratio used last (« autre… »), offered next time. */
  ratio?: Ratio
  /** How often the engine names a chord, and how it writes them. */
  chordGrid: ChordGrid
  chordStyle: ChordStyle
  /** The chord form also rewrites the notes as the chords spell them (enharmonics). */
  chordRespell?: boolean
}

export const DEFAULT_PREFS: RadialPrefs = {
  where: 'after',
  modes: {
    insert: defaultMode('insert'),
    duration: defaultMode('duration'),
    nudge: defaultMode('nudge'),
    tuplet: defaultMode('tuplet'),
    paste: defaultMode('paste'),
  },
  chordGrid: 'measure',
  chordStyle: 'standard',
}

const STORAGE_KEY = 'btm.radial'

export function loadRadialPrefs(storage: Pick<Storage, 'getItem'> | undefined = globalStorage()): RadialPrefs {
  try {
    const raw = JSON.parse(storage?.getItem(STORAGE_KEY) ?? '{}') as Partial<RadialPrefs>
    const value = (candidate: unknown): candidate is NoteValue => INSERT_VALUES.includes(candidate as NoteValue)
    const mode = (menu: ModeMenu): WriteMode => {
      const saved = raw.modes?.[menu]
      return saved === 'insert' || saved === 'overwrite' ? saved : DEFAULT_PREFS.modes[menu]
    }
    const ratio =
      raw.ratio && validRatio(raw.ratio) ? { actual: raw.ratio.actual, normal: raw.ratio.normal } : undefined
    return {
      where: raw.where === 'before' ? 'before' : 'after',
      ...(value(raw.value) ? { value: raw.value } : {}),
      modes: {
        insert: mode('insert'),
        duration: mode('duration'),
        nudge: mode('nudge'),
        tuplet: mode('tuplet'),
        paste: mode('paste'),
      },
      ...(ratio ? { ratio } : {}),
      chordGrid: CHORD_GRIDS.includes(raw.chordGrid as ChordGrid) ? raw.chordGrid! : DEFAULT_PREFS.chordGrid,
      chordStyle: raw.chordStyle === 'jazz' ? 'jazz' : 'standard',
      ...(raw.chordRespell === true ? { chordRespell: true } : {}),
    }
  } catch {
    return structuredClone(DEFAULT_PREFS)
  }
}

export function saveRadialPrefs(
  prefs: RadialPrefs,
  storage: Pick<Storage, 'setItem'> | undefined = globalStorage(),
): void {
  try {
    storage?.setItem(STORAGE_KEY, JSON.stringify(prefs))
  } catch {
    // Not kept: the choice still applies until the page is reloaded.
  }
}

function globalStorage(): Storage | undefined {
  try {
    return globalThis.localStorage
  } catch {
    return undefined
  }
}

/** The manual command of a key press on the score, if any (desktop shortcuts); a paste takes `pasteMode`. */
export function shortcutAction(
  event: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey'> & { code?: string; shiftKey?: boolean },
  pasteMode: WriteMode = defaultMode('paste'),
): ManualAction | undefined {
  // Ctrl+Alt+1 to 4, as in MuseScore: the selection goes to that voice (the code, since Alt changes the key).
  const digit =
    /^(?:Digit|Numpad)([1-4])$/.exec(event.code ?? '')?.[1] ?? (/^[1-4]$/.test(event.key) ? event.key : undefined)
  if (event.altKey && (event.ctrlKey || event.metaKey) && digit) return { kind: 'voice', voice: Number(digit) }
  if (event.altKey) return undefined
  const octave = event.ctrlKey || event.metaKey
  // Ctrl+Shift+↑/↓, as in MuseScore: the notes go to the staff above or below (the other hand).
  if (octave && event.shiftKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
    return { kind: 'hand', direction: event.key === 'ArrowUp' ? -1 : 1 }
  }
  if (event.key === 'ArrowUp') return { kind: 'pitch', by: octave ? 'octave' : 'semitone', direction: 1 }
  if (event.key === 'ArrowDown') return { kind: 'pitch', by: octave ? 'octave' : 'semitone', direction: -1 }
  if (!octave && (event.key === 'Delete' || event.key === 'Backspace')) return { kind: 'delete' }
  if (octave && !event.shiftKey) {
    const key = event.key.toLowerCase()
    if (key === 'c') return { kind: 'copy' }
    if (key === 'x') return { kind: 'cut' }
    if (key === 'v') return { kind: 'paste', mode: pasteMode }
  }
  // V, as in MuseScore: hides the rests of the selection, or shows them.
  if (!octave && (event.key === 'v' || event.key === 'V')) return { kind: 'hide' }
  // J, as in MuseScore: the other name of each note (F♯ ↔ G♭).
  if (!octave && (event.key === 'j' || event.key === 'J')) return { kind: 'enharmonic' }
  return undefined
}
