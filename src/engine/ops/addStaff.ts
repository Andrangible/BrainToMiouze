import { newId } from '../model/ids'
import { getInstrument } from '../model/instruments'
import type { Score, Staff } from '../model/types'
import type { OpResult } from './errors'
import { emptyMeasure } from './timeline'

export interface AddStaffParams {
  /** Key of the instrument table (flute, oboe, bassoon, violin, viola, cello, contrabass). */
  instrument: string
  /** Name printed on the score; defaults to the instrument name. */
  name?: string
}

/**
 * Adds a staff in orchestral score order (woodwinds, then strings; after staves of the same
 * instrument), filled with whole-measure rests. A repeated name gets a number ("Violons 2").
 */
export function addStaff(score: Score, params: AddStaffParams): OpResult & { staff: Staff } {
  const instrument = getInstrument(params.instrument)
  const baseName = params.name?.trim() || instrument.name
  let name = baseName
  for (let n = 2; score.staves.some((staff) => staff.name === name); n++) name = `${baseName} ${n}`
  const staff: Staff = {
    id: newId(score, 'p'),
    instrument: params.instrument,
    name,
    abbreviation: instrument.abbreviation,
    clef: instrument.clef,
    measures: [],
  }
  staff.measures = score.measures.map(() => emptyMeasure(score))
  const index = score.staves.findIndex((other) => getInstrument(other.instrument).order > instrument.order)
  if (index === -1) score.staves.push(staff)
  else score.staves.splice(index, 0, staff)
  const position = score.staves.indexOf(staff)
  const neighbour = position > 0 ? `below ${score.staves[position - 1].id}` : 'at the top'
  return {
    staff,
    changedIds: [staff.id],
    warnings: [],
    summary: `Added staff ${staff.id} "${staff.name}" (${params.instrument}, ${staff.clef} clef), ${neighbour} in score order`,
  }
}
