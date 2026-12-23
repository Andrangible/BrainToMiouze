import { newId } from '../model/ids'
import { getInstrument } from '../model/instruments'
import type { Clef, Score, Staff } from '../model/types'
import { EngineError, type OpResult } from './errors'
import { rangeWarnings } from './pitches'
import { onlyPart } from '../query'
import { findStaff } from './staves'
import { emptyMeasure, staffEvents } from './timeline'

export interface SetStaffParams {
  staff: string
  /** New instrument (key of the instrument table); its notes, ids and marks are kept. */
  instrument?: string
  /** With `instrument`: a multi-staff instrument (the piano) on a single staff, with this clef. */
  oneStaff?: Clef
  /** New printed name; with a new instrument and no name, the instrument's name. */
  name?: string
  /** false hides the name at the left of the systems (and its abbreviation), true shows it again. */
  showName?: boolean
}

/**
 * Changes a staff without touching its notes: its instrument (sound, range, clef), its printed name,
 * or whether that name is printed. A staff that becomes a two-staff piano becomes one of its hands
 * (the left one in bass clef), with the other hand added empty; the hands of a two-staff piano keep
 * their instrument (only the name of the whole piano changes).
 */
export function setStaff(score: Score, params: SetStaffParams): OpResult {
  const staff = findStaff(score, params.staff)
  if (params.instrument === undefined && params.name === undefined && params.showName === undefined) {
    throw new EngineError('Nothing to change: give an instrument, a name or show_name')
  }
  if (params.name !== undefined && !params.name.trim()) {
    throw new EngineError('The name is empty: to print no name, use show_name false')
  }
  const done: string[] = []
  const warnings: string[] = []
  const changedIds = new Set<string>()
  let staves = partStaves(score, staff)

  if (params.instrument !== undefined) {
    const target = getInstrument(params.instrument)
    const twoStaves = !!target.staves && !params.oneStaff
    if (params.oneStaff && !target.staves?.some((layout) => layout.clef === params.oneStaff)) {
      throw new EngineError(`${params.instrument} on one staff takes the clef of one of its staves`)
    }
    if (staff.part) {
      if (!(params.instrument === staff.instrument && twoStaves)) {
        throw new EngineError(
          `${staff.id} "${staff.name}" is a hand of a two-staff ${staff.instrument}: its instrument cannot change. ` +
            'Add the new instrument with add_staff, copy each hand with double, then delete the piano',
        )
      }
    } else if (twoStaves) {
      staves = makeHands(score, staff, params.instrument)
      done.push(
        `${staff.id} became the ${staff.part!.index === 0 ? 'right' : 'left'} hand of a two-staff ${params.instrument} ` +
          `(${staves.map((s) => `${s.id} ${s.clef} clef`).join(', ')}; the other hand is empty)`,
      )
    } else {
      const clef = params.oneStaff ?? target.clef
      const before = `${staff.instrument}, ${staff.clef} clef`
      staff.instrument = params.instrument
      staff.clef = clef
      staff.abbreviation = target.abbreviation
      done.push(
        `${staff.id} is now ${params.instrument}${params.oneStaff ? ' on one staff' : ''}, ${clef} clef (was ${before})`,
      )
    }
    if (params.name === undefined) setName(score, staves, target.name)
    for (const each of staves) {
      changedIds.add(each.id)
      warnings.push(
        ...rangeWarnings(
          each,
          staffEvents(each).map((entry) => entry.event),
        ),
      )
    }
  }

  if (params.name !== undefined) {
    const name = setName(score, staves, params.name.trim())
    done.push(`named "${name}"${name !== params.name.trim() ? ' (the name was taken)' : ''}`)
    staves.forEach((each) => changedIds.add(each.id))
  } else if (params.instrument !== undefined) {
    done.push(`named "${staves[0].part?.name ?? staves[0].name}"`)
  }

  if (params.showName !== undefined) {
    for (const each of staves) {
      delete each.nameHidden
      delete each.nameShown
      if (!params.showName) each.nameHidden = true
      else if (onlyPart(score)) each.nameShown = true
      changedIds.add(each.id)
    }
    done.push(params.showName ? 'its name is printed' : 'its name is hidden')
  }

  return {
    changedIds: [...changedIds],
    warnings,
    summary: `${staves.map((s) => s.id).join(' and ')}: ${done.join('; ')}`,
  }
}

/** The staves of the staff's part (both hands of a piano), or the staff alone. */
function partStaves(score: Score, staff: Staff): Staff[] {
  return staff.part ? score.staves.filter((other) => other.part?.id === staff.part!.id) : [staff]
}

/** Names a staff or a whole part ("Piano", its hands "Piano main droite"…), numbered if another staff has the name. */
function setName(score: Score, staves: Staff[], base: string): string {
  const others = score.staves.filter((other) => !staves.includes(other))
  const taken = (name: string) => others.some((other) => (other.part?.name ?? other.name) === name)
  let name = base
  for (let n = 2; taken(name); n++) name = `${base} ${n}`
  const layouts = getInstrument(staves[0].instrument).staves
  for (const each of staves) {
    if (each.part) {
      each.part.name = name
      each.name = `${name} ${layouts?.[each.part.index]?.hand ?? ''}`.trim()
    } else {
      each.name = name
    }
  }
  return name
}

/**
 * Turns a one-staff instrument into a hand of a two-staff instrument (the piano): the hand of its clef
 * (bass: the left hand, otherwise the right), the other hand added empty beside it. Chord symbols go
 * to the top staff of the part.
 */
function makeHands(score: Score, staff: Staff, instrument: string): Staff[] {
  const target = getInstrument(instrument)
  const layouts = target.staves!
  const found = layouts.findIndex((layout) => layout.clef === staff.clef)
  const index = found === -1 ? 0 : found
  const staves: Staff[] = layouts.map((layout, position) =>
    position === index
      ? staff
      : {
          id: newId(score, 'p'),
          instrument,
          name: '',
          abbreviation: target.abbreviation,
          clef: layout.clef,
          measures: score.measures.map(() => emptyMeasure(score)),
        },
  )
  staff.instrument = instrument
  staff.clef = layouts[index].clef
  staff.abbreviation = target.abbreviation
  const name = staff.name
  staves.forEach((each, position) => (each.part = { id: staves[0].id, index: position, name }))
  if (staff.nameHidden) staves.forEach((each) => (each.nameHidden = true))
  if (staff.nameShown) staves.forEach((each) => (each.nameShown = true))
  // Chord symbols sit above the top staff of a part.
  if (index > 0) {
    staff.measures.forEach((measure, m) => {
      if (!measure.chords) return
      staves[0].measures[m].chords = measure.chords
      delete measure.chords
    })
  }
  const at = score.staves.indexOf(staff)
  score.staves.splice(at, 1, ...staves)
  return staves
}
