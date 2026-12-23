/**
 * Whole-score consistency checks, run after every tool call. A problem here is an engine bug,
 * never a mistake of the model.
 */
import { isMeasureFull } from './measure'
import { dottedLength, measureLength } from './model/duration'
import { add, compare, equals, frac, mul, ZERO } from './model/fraction'
import { KIND_INTERVALS } from './model/chord'
import { getInstrument } from './model/instruments'
import type { Event, Score } from './model/types'
import { captureProblems } from './ops/captures'
import { MAX_VOICES, measureEvents, measureOnsets, measureVoices } from './voices'

export function validateScore(score: Score): string[] {
  const problems: string[] = []
  const ids = new Map<string, number>()
  const count = (id: string) => ids.set(id, (ids.get(id) ?? 0) + 1)

  for (const staff of score.staves) {
    count(staff.id)
    if (staff.measures.length !== score.measures.length) {
      problems.push(`${staff.id} has ${staff.measures.length} measures, the score ${score.measures.length}`)
    }
    const eventIds = new Set<string>()
    staff.measures.forEach((measure, index) => {
      count(measure.id)
      const info = score.measures[index]
      if (!info) return
      const voices = measureVoices(measure)
      if (voices.length > MAX_VOICES) problems.push(`${staff.id} m${index + 1} has ${voices.length} voices`)
      const last = measure.extraVoices?.at(-1)
      if (measure.extraVoices && (!last || last.every((event) => event.kind === 'rest'))) {
        problems.push(`${staff.id} m${index + 1} ends with an empty voice`)
      }
      voices.forEach((events, voice) => {
        const where = `${staff.id} m${index + 1}${voices.length > 1 ? ` voice ${voice + 1}` : ''}`
        if (!isMeasureFull(events, info.time)) problems.push(`${where} is not full`)
        // Tuplets: contiguous groups inside one voice of one measure that add up to `actual` equal units.
        const groups = new Map<string, Event[]>()
        events.forEach((event) => {
          count(event.id)
          eventIds.add(event.id)
          if (event.kind === 'note') event.heads.forEach((head) => count(head.id))
          if (event.tuplet) groups.set(event.tuplet.id, [...(groups.get(event.tuplet.id) ?? []), event])
        })
        for (const [id, group] of groups) {
          const first = events.indexOf(group[0])
          if (events.slice(first, first + group.length).some((event) => event.tuplet?.id !== id)) {
            problems.push(`tuplet ${id} is not contiguous in ${where}`)
          }
          const lengths = group.map((event) => dottedLength(event.value, event.dots))
          const written = lengths.reduce(add, ZERO)
          const unit = lengths.reduce((min, length) => (compare(length, min) < 0 ? length : min))
          if (!equals(written, mul(unit, frac(group[0].tuplet!.actual)))) problems.push(`tuplet ${id} is incomplete`)
        }
      })
      const valid = [...measureOnsets(measure), measureLength(info.time)]
      for (const dynamic of measure.dynamics) {
        count(dynamic.id)
        if (!valid.some((onset) => equals(onset, dynamic.offset))) problems.push(`${dynamic.id} is not on an onset`)
      }
      // Chord symbols: anywhere in the measure, sorted, one per position, above the top staff of a part.
      if (measure.chords) {
        if (measure.chords.length === 0) problems.push(`${staff.id} m${index + 1} has an empty chord list`)
        if (staff.part && staff.part.index > 0)
          problems.push(`${staff.id} m${index + 1} has chords below a part's top staff`)
        measure.chords.forEach((chord, i) => {
          count(chord.id)
          if (compare(chord.offset, ZERO) < 0 || compare(chord.offset, measureLength(info.time)) >= 0) {
            problems.push(`chord ${chord.id} is outside its measure`)
          }
          if (i > 0 && compare(measure.chords![i - 1].offset, chord.offset) >= 0) {
            problems.push(`chords of ${staff.id} m${index + 1} are not in order`)
          }
          if (!KIND_INTERVALS[chord.kind]) problems.push(`chord ${chord.id} has an unknown kind ${chord.kind}`)
        })
      }
    })
    for (const measure of staff.measures) {
      for (const event of measureEvents(measure)) {
        if (
          event.kind === 'note' &&
          event.ornament?.type === 'trill' &&
          event.ornament.lineEnd &&
          !eventIds.has(event.ornament.lineEnd)
        ) {
          problems.push(`trill line of ${event.id} ends on a missing event`)
        }
      }
    }
    for (const spanner of score.spanners.filter((s) => s.staffId === staff.id)) {
      count(spanner.id)
      if (spanner.kind === 'slur' && (!eventIds.has(spanner.start) || !eventIds.has(spanner.end))) {
        problems.push(`slur ${spanner.id} refers to a missing event`)
      }
      if (spanner.kind === 'hairpin') {
        for (const anchor of [spanner.start, spanner.end]) {
          const measure = staff.measures[anchor.measure]
          const info = score.measures[anchor.measure]
          if (!measure || !info) {
            problems.push(`hairpin ${spanner.id} refers to a missing measure`)
            continue
          }
          const valid = [...measureOnsets(measure), measureLength(info.time)]
          if (!valid.some((onset) => equals(onset, anchor.offset)))
            problems.push(`hairpin ${spanner.id} is not on an onset`)
        }
      }
    }
  }
  // Multi-staff parts: contiguous, complete and in order, named after their top staff.
  score.staves.forEach((staff, position) => {
    if (!staff.part) return
    const { id, index } = staff.part
    const top = score.staves[position - index]
    const expected = getInstrument(staff.instrument).staves?.length ?? 1
    if (top?.id !== id || top.part?.index !== 0) problems.push(`${staff.id} is not below the top staff of part ${id}`)
    if (index >= expected) problems.push(`${staff.id} has index ${index} in a ${expected}-staff part`)
    const members = score.staves.filter((other) => other.part?.id === id)
    if (members.length !== expected) problems.push(`part ${id} has ${members.length} staves, not ${expected}`)
    if (
      members.some(
        (other) =>
          other.instrument !== staff.instrument ||
          other.part?.name !== staff.part?.name ||
          other.nameHidden !== staff.nameHidden ||
          other.nameShown !== staff.nameShown,
      )
    ) {
      problems.push(`part ${id} mixes instruments, names or hidden names`)
    }
  })
  const staffIds = new Set(score.staves.map((staff) => staff.id))
  for (const spanner of score.spanners) {
    if (!staffIds.has(spanner.staffId)) problems.push(`spanner ${spanner.id} refers to a missing staff`)
  }
  for (const [id, n] of ids) if (n > 1) problems.push(`id ${id} is used ${n} times`)
  // Captures: "cN" ids, each once, with valid data.
  const captureIds = new Set<string>()
  for (const capture of score.captures ?? []) {
    if (!/^c\d+$/.test(capture.id)) problems.push(`capture id ${capture.id} is not of the form cN`)
    if (captureIds.has(capture.id)) problems.push(`capture ${capture.id} is defined twice`)
    captureIds.add(capture.id)
    problems.push(...captureProblems(capture))
  }
  return problems
}
