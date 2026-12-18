/**
 * Colors of the score, a display choice (nothing changes in the Score or in the export), one button
 * with three states: the notes of the last command in blue (the default), the voices in colors, or
 * neither. In voices, voice 1 keeps the score's black and voices 2 to 4 get their own color, chosen
 * apart from the colors of the selection (orange-red, always shown) and of the last change (blue).
 */
import type { Score } from '../engine/model/types'
import { measureVoices } from '../engine/voices'

/** Voice number → the ids Verovio keeps for its notes and rests: note heads, and rests. */
export type VoiceIds = Record<number, string[]>

/** Ids of the note heads and rests of voices 2 to 4, by voice number. */
export function voiceIds(score: Score): VoiceIds {
  const byVoice: VoiceIds = {}
  for (const staff of score.staves) {
    for (const measure of staff.measures) {
      measureVoices(measure).forEach((events, index) => {
        if (index === 0) return
        const ids = (byVoice[index + 1] ??= [])
        for (const event of events) {
          if (event.kind === 'rest') ids.push(event.id)
          else ids.push(...event.heads.map((head) => head.id))
        }
      })
    }
  }
  return byVoice
}

/** `changes`: the last command's notes in blue; `voices`: voices 2 to 4 in colors; `plain`: neither. */
export type ColorMode = 'changes' | 'voices' | 'plain'

const MODES: ColorMode[] = ['changes', 'voices', 'plain']

/** The state after a click on the button. */
export function nextColorMode(mode: ColorMode): ColorMode {
  return MODES[(MODES.indexOf(mode) + 1) % MODES.length]
}

const STORAGE_KEY = 'btm.scoreColors'
/** The on/off toggle of the first version (18 Dec. 2026): '1' was the voices. */
const OLD_KEY = 'btm.voiceColors'

export function loadColorMode(storage: Pick<Storage, 'getItem'> | undefined = globalStorage()): ColorMode {
  try {
    const stored = storage?.getItem(STORAGE_KEY)
    if (MODES.includes(stored as ColorMode)) return stored as ColorMode
    return storage?.getItem(OLD_KEY) === '1' ? 'voices' : 'changes'
  } catch {
    return 'changes'
  }
}

export function saveColorMode(mode: ColorMode, storage: Pick<Storage, 'setItem'> | undefined = globalStorage()): void {
  try {
    storage?.setItem(STORAGE_KEY, mode)
  } catch {
    // Not persisted; the choice still applies until the page is reloaded.
  }
}

function globalStorage(): Storage | undefined {
  try {
    return globalThis.localStorage
  } catch {
    return undefined
  }
}
