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

/** Adds a staff at the bottom of the score, filled with whole-measure rests. */
export function addStaff(score: Score, params: AddStaffParams): OpResult & { staff: Staff } {
  const instrument = getInstrument(params.instrument)
  const staff: Staff = {
    id: newId(score, 'p'),
    instrument: params.instrument,
    name: params.name?.trim() || instrument.name,
    abbreviation: instrument.abbreviation,
    clef: instrument.clef,
    measures: [],
  }
  staff.measures = score.measures.map(() => emptyMeasure(score))
  score.staves.push(staff)
  return {
    staff,
    changedIds: [staff.id],
    warnings: [],
    summary: `Added staff ${staff.id} "${staff.name}" (${params.instrument}, ${staff.clef} clef)`,
  }
}
