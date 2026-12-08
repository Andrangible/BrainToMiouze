/**
 * The radial menu of the selection: its levels and items, the layout of the ring, and the choices it
 * remembers in this browser (insert before or after, the last value inserted).
 */
import type { NoteValue } from '../engine/model/types'
import { INSERT_VALUES, type InsertWhere, type ManualAction } from '../session/manual'

export type RadialLevel = 'root' | 'pitch' | 'note' | 'rest'

export interface RadialItem {
  key: string
  /** Shown on the button (short). */
  label: string
  /** Second line, smaller. */
  detail?: string
  /** Accessible name and tooltip. */
  title: string
  action?: ManualAction
  /** Opens a sub-menu. */
  open?: RadialLevel
  /** Toggles insert before / after. */
  toggle?: true
  /** Highlighted (last value used). */
  current?: boolean
}

const NOTE_LABELS: Record<NoteValue, string> = {
  whole: 'Ronde',
  half: 'Blanche',
  quarter: 'Noire',
  eighth: 'Croche',
  '16th': 'Double',
  '32nd': 'Triple',
}

const REST_LABELS: Record<NoteValue, string> = {
  whole: 'Pause',
  half: '½ pause',
  quarter: 'Soupir',
  eighth: '½ soupir',
  '16th': '¼ soupir',
  '32nd': '⅛ soupir',
}

export const BACK: RadialItem = { key: 'back', label: '‹', detail: 'Retour', title: 'Retour' }

/** The items of a level of the menu, clockwise from the top. */
export function radialItems(level: RadialLevel, prefs: RadialPrefs): RadialItem[] {
  switch (level) {
    case 'root':
      return [
        { key: 'pitch', label: '↕', detail: 'Hauteur', title: 'Hauteur : monter ou descendre', open: 'pitch' },
        { key: 'note', label: '+♩', detail: 'Note', title: 'Insérer une note', open: 'note' },
        { key: 'delete', label: '⌫', detail: 'Effacer', title: 'Effacer la sélection', action: { kind: 'delete' } },
        { key: 'rest', label: '+', detail: 'Silence', title: 'Insérer un silence', open: 'rest' },
      ]
    case 'pitch':
      return [
        pitchItem('up-semitone', '↑', '½ ton', 'Monter d’un demi-ton (↑)', 'semitone', 1),
        pitchItem('up-octave', '⇈', 'Octave', 'Monter d’une octave (Ctrl+↑)', 'octave', 1),
        BACK,
        pitchItem('down-octave', '⇊', 'Octave', 'Descendre d’une octave (Ctrl+↓)', 'octave', -1),
        pitchItem('down-semitone', '↓', '½ ton', 'Descendre d’un demi-ton (↓)', 'semitone', -1),
      ]
    case 'note':
    case 'rest': {
      const rest = level === 'rest'
      const labels = rest ? REST_LABELS : NOTE_LABELS
      const where = prefs.where === 'before' ? 'avant' : 'après'
      const values = INSERT_VALUES.map((value): RadialItem => ({
        key: value,
        label: labels[value],
        title: `Insérer ${rest ? 'un silence' : 'une note'} (${labels[value].toLowerCase()}) ${where} la sélection`,
        action: { kind: 'insert', rest, value, where: prefs.where },
        current: prefs.value === value,
      }))
      const toggle: RadialItem = {
        key: 'where',
        label: prefs.where === 'before' ? '⇠' : '⇢',
        detail: prefs.where === 'before' ? 'Avant' : 'Après',
        title: `Insérer ${where} la sélection (toucher pour changer)`,
        toggle: true,
      }
      return [...values, toggle, BACK]
    }
  }
}

function pitchItem(
  key: string,
  label: string,
  detail: string,
  title: string,
  by: 'semitone' | 'octave',
  direction: 1 | -1,
): RadialItem {
  return { key, label, detail, title, action: { kind: 'pitch', by, direction } }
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

/** Keeps the ring inside the viewport (client coordinates). */
export function clampCenter(
  point: { x: number; y: number },
  viewport: { width: number; height: number },
  count: number,
): { x: number; y: number } {
  const reach = ringRadius(count) + BUTTON_SIZE / 2 + 6
  const clamp = (value: number, max: number) =>
    max < 2 * reach ? max / 2 : Math.min(Math.max(value, reach), max - reach)
  return { x: clamp(point.x, viewport.width), y: clamp(point.y, viewport.height) }
}

export interface RadialPrefs {
  where: InsertWhere
  /** The value inserted last, highlighted next time. */
  value?: NoteValue
}

const STORAGE_KEY = 'btm.radial'

export function loadRadialPrefs(storage: Pick<Storage, 'getItem'> | undefined = globalStorage()): RadialPrefs {
  try {
    const raw = JSON.parse(storage?.getItem(STORAGE_KEY) ?? '{}') as Partial<RadialPrefs>
    return {
      where: raw.where === 'before' ? 'before' : 'after',
      ...(raw.value && INSERT_VALUES.includes(raw.value) ? { value: raw.value } : {}),
    }
  } catch {
    return { where: 'after' }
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

/** The manual command of a key press on the score, if any (desktop shortcuts). */
export function shortcutAction(
  event: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey'>,
): ManualAction | undefined {
  if (event.altKey) return undefined
  const octave = event.ctrlKey || event.metaKey
  if (event.key === 'ArrowUp') return { kind: 'pitch', by: octave ? 'octave' : 'semitone', direction: 1 }
  if (event.key === 'ArrowDown') return { kind: 'pitch', by: octave ? 'octave' : 'semitone', direction: -1 }
  if (!octave && (event.key === 'Delete' || event.key === 'Backspace')) return { kind: 'delete' }
  return undefined
}
