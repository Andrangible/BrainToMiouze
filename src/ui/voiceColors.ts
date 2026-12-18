/**
 * Voices in colors: a display option of the score (nothing changes in the Score or in the export).
 * Voice 1 keeps the score's black; voices 2 to 4 get their own color, chosen apart from the colors of
 * the selection (orange-red) and of the last change (blue).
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

const STORAGE_KEY = 'btm.voiceColors'

export function loadVoiceColors(storage: Pick<Storage, 'getItem'> | undefined = globalStorage()): boolean {
  try {
    return storage?.getItem(STORAGE_KEY) === '1'
  } catch {
    return false
  }
}

export function saveVoiceColors(on: boolean, storage: Pick<Storage, 'setItem'> | undefined = globalStorage()): void {
  try {
    storage?.setItem(STORAGE_KEY, on ? '1' : '0')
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
