import { restValuesToFill } from '../measure'
import { eventLength, measureLength } from '../model/duration'
import { add, type Fraction, ZERO } from '../model/fraction'
import { newId } from '../model/ids'
import { transposeOctaves } from '../model/pitch'
import type { Event, Score, Spanner, Staff, TupletRef } from '../model/types'
import { EngineError, type OpResult } from './errors'
import { changedIdsOf } from './insertNotes'
import { rangeWarnings } from './pitches'
import { resolveSelection, type SelectionInput } from './selection'
import { findStaff } from './staves'
import { dropReferences, writeEvents } from './timeline'
import { staffVoiceCount, trimVoices, voiceEvents } from '../voices'

export interface DoubleParams {
  /** Notes of one staff (a staff and measures, or note ids). */
  selection: SelectionInput
  /** Staff that receives the copy (it must exist: add it first with add_staff). */
  target: string
  /** Octave shift of the copy: 1 = an octave higher, -1 = an octave lower (default 0). */
  octaves?: number
}

class Cloner {
  readonly ids = new Map<string, string>()
  private readonly tuplets = new Map<string, TupletRef>()

  constructor(
    private readonly score: Score,
    private readonly octaves: number,
  ) {}

  event(event: Event): Event {
    let tuplet: TupletRef | undefined
    if (event.tuplet) {
      tuplet = this.tuplets.get(event.tuplet.id) ?? { ...event.tuplet, id: newId(this.score, 't') }
      this.tuplets.set(event.tuplet.id, tuplet)
    }
    const base = { id: newId(this.score, 'e'), value: event.value, dots: event.dots, ...(tuplet ? { tuplet } : {}) }
    this.ids.set(event.id, base.id)
    if (event.kind === 'rest') return { kind: 'rest', ...base }
    return {
      kind: 'note',
      ...base,
      heads: event.heads.map((head) => ({
        id: newId(this.score, 'n'),
        pitch: transposeOctaves(head.pitch, this.octaves),
        tieToNext: head.tieToNext,
      })),
      articulations: [...event.articulations],
      ...(event.ornament
        ? {
            ornament:
              event.ornament.type === 'trill'
                ? {
                    type: 'trill' as const,
                    ...(event.ornament.auxiliary
                      ? { auxiliary: transposeOctaves(event.ornament.auxiliary, this.octaves) }
                      : {}),
                    ...(event.ornament.lineEnd ? { lineEnd: event.ornament.lineEnd } : {}),
                  }
                : { ...event.ornament },
          }
        : {}),
      ...(event.tremolo ? { tremolo: event.tremolo } : {}),
      ...(event.graces
        ? { graces: event.graces.map((grace) => ({ pitch: transposeOctaves(grace.pitch, this.octaves) })) }
        : {}),
    }
  }

  /** Trill lines point to the copied events, or are dropped when their end was not copied. */
  fixTrillLines(events: Event[]): void {
    for (const event of events) {
      if (event.kind !== 'note' || event.ornament?.type !== 'trill' || !event.ornament.lineEnd) continue
      const mapped = this.ids.get(event.ornament.lineEnd)
      if (mapped) event.ornament.lineEnd = mapped
      else delete event.ornament.lineEnd
    }
  }
}

interface Placed {
  measure: number
  offset: Fraction
  event: Event
}

/**
 * Events of one voice of a staff with their positions; whole-measure rests are written out as
 * ordinary rests. Measures without the voice are left out.
 */
function staffTimeline(score: Score, staff: Staff, voice: number): Placed[] {
  const result: Placed[] = []
  staff.measures.forEach((measure, index) => {
    let position = ZERO
    for (const event of voiceEvents(measure, voice) ?? []) {
      const parts: Event[] =
        event.kind === 'rest' && event.fullMeasure
          ? restValuesToFill(ZERO, measureLength(score.measures[index].time)).map((value) => ({
              kind: 'rest',
              id: event.id,
              value,
              dots: 0,
            }))
          : [event]
      for (const part of parts) {
        result.push({ measure: index, offset: position, event: part })
        position = add(position, eventLength(part))
      }
    }
  })
  return result
}

/** Copies notes of one staff to another staff at the same positions, optionally octaves apart. */
export function double(score: Score, params: DoubleParams): OpResult {
  const selection = resolveSelection(score, params.selection)
  if (selection.staves.length !== 1)
    throw new EngineError('Double one staff at a time: select the notes of a single staff')
  const source = selection.staves[0]
  const target = findStaff(score, params.target)
  if (target === source)
    throw new EngineError(`The target staff is the source staff (${source.id}): choose another staff`)
  const octaves = params.octaves ?? 0
  if (!Number.isInteger(octaves) || Math.abs(octaves) > 3)
    throw new EngineError(`Invalid octave shift ${octaves}: use -3 to 3`)

  const cloner = new Cloner(score, octaves)
  const placed: Event[] = []
  if (!selection.byNotes) {
    // A measure range is copied whole: the voices of the target beyond those of the source go.
    const removed = new Set<string>()
    for (let index = selection.from; index <= selection.to; index++) {
      const measure = target.measures[index]
      const kept = source.measures[index].extraVoices?.length ?? 0
      if (!measure.extraVoices || measure.extraVoices.length <= kept) continue
      for (const events of measure.extraVoices.splice(kept)) events.forEach((event) => removed.add(event.id))
      trimVoices(measure)
    }
    dropReferences(score, target, removed)
  }
  // Each voice goes to the same voice of the target, in runs of consecutive events, each written
  // from the onset of its first event.
  const tuplets = new Set(selection.events.flatMap((entry) => (entry.event.tuplet ? [entry.event.tuplet.id] : [])))
  for (let voice = 0; voice < staffVoiceCount(source); voice++) {
    const all = staffTimeline(score, source, voice)
    const wanted = new Set(
      selection.byNotes
        ? [
            ...selection.events.filter((entry) => entry.voice === voice).map((entry) => entry.event.id),
            ...all
              .filter((entry) => entry.event.tuplet && tuplets.has(entry.event.tuplet.id))
              .map((entry) => entry.event.id),
          ]
        : all
            .filter((entry) => entry.measure >= selection.from && entry.measure <= selection.to)
            .map((entry) => entry.event.id),
    )
    const runs: Placed[][] = []
    all.forEach((entry, index) => {
      if (!wanted.has(entry.event.id)) return
      const previous = all[index - 1]
      const follows = previous && wanted.has(previous.event.id) && previous.measure >= entry.measure - 1
      if (runs.length > 0 && follows) runs[runs.length - 1].push(entry)
      else runs.push([entry])
    })
    for (const run of runs) {
      const clones = run.map((entry) => cloner.event(entry.event))
      placed.push(...writeEvents(score, target, run[0].measure, run[0].offset, clones, voice).placed)
    }
  }
  cloner.fixTrillLines(placed)

  // Slurs whose both ends were copied.
  const newSpanners: Spanner[] = []
  for (const spanner of score.spanners) {
    if (spanner.staffId !== source.id || spanner.kind !== 'slur') continue
    const start = cloner.ids.get(spanner.start)
    const end = cloner.ids.get(spanner.end)
    if (start && end) newSpanners.push({ kind: 'slur', id: newId(score, 's'), staffId: target.id, start, end })
  }
  // Dynamics and hairpins of a measure-range selection.
  if (!selection.byNotes) {
    for (let index = selection.from; index <= selection.to; index++) {
      target.measures[index].dynamics = source.measures[index].dynamics.map((dynamic) => ({
        ...dynamic,
        id: newId(score, 'd'),
      }))
    }
    const inside = (measure: number) => measure >= selection.from && measure <= selection.to
    score.spanners = score.spanners.filter(
      (spanner) =>
        spanner.staffId !== target.id ||
        spanner.kind !== 'hairpin' ||
        !(inside(spanner.start.measure) || inside(spanner.end.measure)),
    )
    for (const spanner of score.spanners) {
      if (
        spanner.staffId === source.id &&
        spanner.kind === 'hairpin' &&
        inside(spanner.start.measure) &&
        inside(spanner.end.measure)
      ) {
        newSpanners.push({
          ...spanner,
          id: newId(score, 's'),
          staffId: target.id,
          start: { ...spanner.start },
          end: { ...spanner.end },
        })
      }
    }
  }
  score.spanners.push(...newSpanners)

  const notes = placed.filter((event) => event.kind === 'note').length
  const shift =
    octaves === 0 ? 'at the same pitch' : `${Math.abs(octaves)} octave(s) ${octaves > 0 ? 'higher' : 'lower'}`
  return {
    changedIds: changedIdsOf(placed),
    warnings: rangeWarnings(target, placed),
    summary: `Doubled ${notes} note(s) of ${source.id} "${source.name}" on ${target.id} "${target.name}" ${shift}`,
  }
}
