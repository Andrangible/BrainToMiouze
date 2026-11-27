import { getInstrument } from '../model/instruments'
import type { Score, Staff } from '../model/types'
import { EngineError } from './errors'

const normalize = (text: string): string => text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim()

export function describeStaves(score: Score): string {
  return score.staves.length === 0
    ? 'no staff yet'
    : score.staves.map((staff) => `${staff.id} "${staff.name}" (${staff.instrument})`).join(', ')
}

/**
 * Finds a staff from an id ("p3"), a name ("Violoncelles", "violoncelle") or an instrument key ("cello").
 * Throws an EngineError listing the staves when the reference is unknown or ambiguous.
 */
export function findStaff(score: Score, reference: string): Staff {
  const ref = normalize(reference)
  const byId = score.staves.find((staff) => staff.id === reference.trim())
  if (byId) return byId
  const candidates = [
    (staff: Staff) => normalize(staff.name) === ref,
    (staff: Staff) => staff.instrument === ref || normalize(getInstrument(staff.instrument).name) === ref,
    (staff: Staff) => normalize(staff.name).startsWith(ref) || ref.startsWith(normalize(staff.name)),
  ]
  for (const matches of candidates) {
    const found = score.staves.filter(matches)
    if (found.length === 1) return found[0]
    if (found.length > 1) {
      throw new EngineError(
        `Staff "${reference}" is ambiguous: ${found.map((s) => `${s.id} "${s.name}"`).join(', ')}. Use the staff id.`,
      )
    }
  }
  throw new EngineError(`Unknown staff "${reference}". Staves: ${describeStaves(score)}.`)
}
