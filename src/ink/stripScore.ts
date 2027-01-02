/** What the writing strip prints: one staff of the score on its own, with room to write. Pure. */
import type { Id, RestEvent, Score, Staff, StaffMeasure, TimeSignature } from '../engine/model/types'

/**
 * An empty measure, without its rest (which would be in the way of the pen): hidden rests, an eighth
 * each, make Verovio leave it the width of a full measure.
 */
function blankMeasure(measure: StaffMeasure, time: TimeSignature): StaffMeasure {
  const unit = Math.max(8, time.beatType)
  const value = unit === 8 ? 'eighth' : unit === 16 ? '16th' : '32nd'
  const count = (time.beats * unit) / time.beatType
  const events = Array.from({ length: count }, (_, index): RestEvent => ({
    id: `${measure.id}-blank-${index}`,
    kind: 'rest',
    value,
    dots: 0,
    hidden: true,
  }))
  return { ...measure, events }
}

const isBlank = (measure: StaffMeasure) =>
  !measure.extraVoices && measure.events.every((event) => event.kind === 'rest' && !event.tuplet)

function alone(staff: Staff, measures: StaffMeasure[]): Staff {
  const { part: _part, nameShown: _shown, ...rest } = staff
  return { ...rest, nameHidden: true, measures }
}

export function stripScore(score: Score, staffId: Id): Score | undefined {
  const staff = score.staves.find((staff) => staff.id === staffId)
  if (!staff) return undefined
  const measures = staff.measures.map((measure, index) =>
    isBlank(measure) ? blankMeasure(measure, score.measures[index].time) : measure,
  )
  return {
    ...score,
    captures: undefined,
    staves: [alone(staff, measures)],
    spanners: score.spanners.filter((spanner) => spanner.staffId === staffId),
  }
}

/** The clef and key signature of a measure, which stay at the left of the strip while it scrolls. */
export function headerScore(score: Score, staffId: Id, measureIndex: number): Score | undefined {
  const staff = score.staves.find((staff) => staff.id === staffId)
  const info = score.measures[measureIndex]
  if (!staff || !info) return undefined
  const measure: StaffMeasure = { id: 'header', events: [], dynamics: [] }
  return {
    title: '',
    nextId: score.nextId,
    measures: [{ key: info.key, time: info.time, timeHidden: true }],
    staves: [alone(staff, [blankMeasure(measure, info.time)])],
    spanners: [],
  }
}
