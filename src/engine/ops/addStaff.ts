import { newId } from '../model/ids'
import { getInstrument } from '../model/instruments'
import type { Clef, Score, Staff } from '../model/types'
import { EngineError, type OpResult } from './errors'
import { emptyMeasure } from './timeline'

export interface AddStaffParams {
  /** Key of the instrument table (flute, oboe, bassoon, piano, violin, viola, cello, contrabass, jazz_bass). */
  instrument: string
  /** Name printed on the score; defaults to the instrument name. */
  name?: string
  /**
   * A multi-staff instrument (the piano) on a single staff, with this clef (one of its staves'): one
   * staff named like the instrument, without a hand and without a brace.
   */
  oneStaff?: Clef
}

/**
 * Adds an instrument in orchestral score order (woodwinds, keyboards, then strings; after staves of
 * the same instrument), filled with whole-measure rests. A repeated name gets a number ("Violons 2").
 * A piano adds two staves forming one part: right hand (treble clef) above left hand (bass clef), or
 * a single staff with `oneStaff`.
 */
export function addStaff(score: Score, params: AddStaffParams): OpResult & { staff: Staff; staves: Staff[] } {
  const instrument = getInstrument(params.instrument)
  const baseName = params.name?.trim() || instrument.name
  const taken = (name: string) => score.staves.some((staff) => (staff.part?.name ?? staff.name) === name)
  let name = baseName
  for (let n = 2; taken(name); n++) name = `${baseName} ${n}`

  let layouts: readonly { clef: Clef; hand?: string }[] = instrument.staves ?? [{ clef: instrument.clef }]
  if (params.oneStaff) {
    if (!layouts.some((layout) => layout.clef === params.oneStaff))
      throw new EngineError(
        `${params.instrument} on one staff takes the clef of one of its staves: ${layouts.map((l) => l.clef).join(' or ')}`,
      )
    layouts = [{ clef: params.oneStaff }]
  }
  const staves: Staff[] = layouts.map((layout) => ({
    id: newId(score, 'p'),
    instrument: params.instrument,
    name: layout.hand ? `${name} ${layout.hand}` : name,
    abbreviation: instrument.abbreviation,
    clef: layout.clef,
    measures: score.measures.map(() => emptyMeasure(score)),
  }))
  if (staves.length > 1) staves.forEach((staff, index) => (staff.part = { id: staves[0].id, index, name }))

  const index = score.staves.findIndex((other) => getInstrument(other.instrument).order > instrument.order)
  score.staves.splice(index === -1 ? score.staves.length : index, 0, ...staves)
  const position = score.staves.indexOf(staves[0])
  const neighbour = position > 0 ? `below ${score.staves[position - 1].id}` : 'at the top'
  const summary =
    staves.length > 1
      ? `Added ${params.instrument} "${name}" with ${staves.length} braced staves: ` +
        `${staves.map((staff) => `${staff.id} "${staff.name}" (${staff.clef} clef)`).join(' and ')}, ${neighbour} in score order`
      : `Added staff ${staves[0].id} "${name}" (${params.instrument}${params.oneStaff ? ' on one staff' : ''}, ` +
        `${staves[0].clef} clef), ${neighbour} in score order`
  return { staff: staves[0], staves, changedIds: staves.map((staff) => staff.id), warnings: [], summary }
}
