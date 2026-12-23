import { dottedLength } from '../model/duration'
import { add, compare, equals, type Fraction, frac, mul, ZERO } from '../model/fraction'
import { newId } from '../model/ids'
import { formatPitchInKey, midiNumber, samePitch } from '../model/pitch'
import type { Event, NoteEvent, NoteValue, Score, Staff, TupletRef } from '../model/types'
import { EngineError, type OpResult } from './errors'
import { centerMidi, rangeWarnings, resolveAscending, resolvePitch } from './pitches'
import { beatOffset, measureIndex, voiceIndex, voiceText } from './position'
import { beatText } from './chordSymbols'
import { findStaff } from './staves'
import { writeEvents, type WriteResult } from './timeline'
import { onsets } from '../measure'
import { measureVoices, voiceChain, voiceEvents } from '../voices'

export interface NoteInput {
  /** A single pitch, e.g. "Eb3". Without octave, the octave closest to the previous note (the first: to the instrument's center). */
  pitch?: string
  /**
   * Several pitches for a chord. Not named "pitches": with strict tool use, a key that extends another
   * key ("pitch") could not be written by the model (Claude, November 2026).
   */
  chord?: string[]
  /** A rest instead of a note. */
  rest?: boolean
  duration: NoteValue
  dots?: number
  /** Tie to the next note (same pitch). */
  tie?: boolean
  /** Consecutive notes with the same tuplet form groups, e.g. {actual: 3, normal: 2} for triplets. */
  tuplet?: { actual: number; normal: number }
  /** Trill (the tools); mordents come from captures only. */
  ornament?: { type: 'trill'; auxiliary?: string } | { type: 'mordent' | 'inverted-mordent' }
  /** Grace notes before the note, pitch names with octave (captures only). */
  graces?: string[]
}

export interface InsertNotesParams {
  staff: string
  /** 1-based measure; the measure right after the last one extends the score. */
  measure: number
  /** 1-based beat in the measure (default 1); decimals for off-beats, e.g. 2.5. */
  beat?: number
  notes: NoteInput[]
  /** 1-based voice of the staff (default 1); the other voices stay. */
  voice?: number
  /**
   * Refuse to erase notes that are not written again (the agent's tool): an erased note must be moved to its voice,
   * confirmed by the user or deleted first with delete. Without it, overwritten notes simply give way.
   */
  keepNotes?: boolean
  /**
   * With keepNotes: the score the order of the notes is checked against (the one before the agent's command), or
   * 'none' for no check (a reorder the user confirmed). Default: the score as it is before this write.
   */
  orderFrom?: Score | 'none'
}

/** Assigns tuplet groups: consecutive notes with the same ratio, closed once they fill `actual` units. */
function tupletRefs(score: Score, notes: NoteInput[], where: string): (TupletRef | undefined)[] {
  const refs: (TupletRef | undefined)[] = []
  let current: { ref: TupletRef; written: Fraction; unit: Fraction } | undefined
  notes.forEach((input, index) => {
    // A tuplet 1:1 is no tuplet: Haiku wrote one on plain notes (FP-7 take, 10 Dec. 2026).
    const ratio = input.tuplet && input.tuplet.actual === input.tuplet.normal ? undefined : input.tuplet
    if (!ratio) {
      if (current) throw new EngineError(`Incomplete tuplet before note ${index + 1} in ${where}`)
      refs.push(undefined)
      return
    }
    if (
      !Number.isInteger(ratio.actual) ||
      !Number.isInteger(ratio.normal) ||
      ratio.actual < 2 ||
      ratio.normal < 1 ||
      ratio.actual === ratio.normal
    ) {
      throw new EngineError(`Invalid tuplet ${ratio.actual}:${ratio.normal} on note ${index + 1}`)
    }
    if (current && (current.ref.actual !== ratio.actual || current.ref.normal !== ratio.normal)) {
      throw new EngineError(
        `Incomplete ${current.ref.actual}:${current.ref.normal} tuplet before note ${index + 1} in ${where}`,
      )
    }
    const length = dottedLength(input.duration, input.dots ?? 0)
    if (!current) {
      current = {
        ref: { id: newId(score, 't'), actual: ratio.actual, normal: ratio.normal },
        written: ZERO,
        unit: length,
      }
    }
    current.written = add(current.written, length)
    if (compare(length, current.unit) < 0) current.unit = length
    refs.push(current.ref)
    const full = mul(current.unit, frac(ratio.actual))
    if (equals(current.written, full)) current = undefined
    else if (compare(current.written, full) > 0) {
      throw new EngineError(
        `The ${ratio.actual}:${ratio.normal} tuplet ending at note ${index + 1} does not add up to ${ratio.actual} equal units`,
      )
    }
  })
  if (current)
    throw new EngineError(
      `Incomplete ${current.ref.actual}:${current.ref.normal} tuplet at the end of the notes in ${where}`,
    )
  return refs
}

export function buildEvents(score: Score, staff: Staff, notes: NoteInput[], where: string): Event[] {
  if (notes.length === 0) throw new EngineError('No notes given')
  const refs = tupletRefs(score, notes, where)
  // Pitches without octave follow the melody: the first near the central register, each next one
  // in the octave closest to the note before it (« sol fa mib ré » goes down by step).
  let reference = centerMidi(staff)
  return notes.map((input, index): Event => {
    const dots = input.dots ?? 0
    if (!Number.isInteger(dots) || dots < 0 || dots > 2)
      throw new EngineError(`Invalid dots ${dots} on note ${index + 1}`)
    const base = { id: newId(score, 'e'), value: input.duration, dots, ...(refs[index] ? { tuplet: refs[index] } : {}) }
    const names = input.chord?.length ? input.chord : input.pitch ? [input.pitch] : []
    if (input.rest || names.length === 0) {
      if (!input.rest)
        throw new EngineError(
          `Note ${index + 1} has no pitch: write "pitch", "chord" or rest: true right after its duration and dots`,
        )
      return { kind: 'rest', ...base }
    }
    // A chord without octaves is stacked up from its first note, placed near the central register.
    const first = resolvePitch(names[0], reference)
    const chord = [first, ...resolveAscending(names.slice(1), midiNumber(first) + 1)]
    reference = midiNumber(first)
    const event: NoteEvent = {
      kind: 'note',
      ...base,
      heads: chord.map((pitch) => ({ id: newId(score, 'n'), pitch, tieToNext: input.tie ?? false })),
      articulations: [],
    }
    if (input.ornament?.type === 'trill') {
      const main = event.heads[event.heads.length - 1].pitch
      event.ornament = input.ornament.auxiliary
        ? { type: 'trill', auxiliary: resolvePitch(input.ornament.auxiliary, midiNumber(main) + 1) }
        : { type: 'trill' }
    } else if (input.ornament) {
      event.ornament = { type: input.ornament.type }
    }
    if (input.graces?.length) event.graces = input.graces.map((name) => ({ pitch: resolvePitch(name, reference) }))
    return event
  })
}

/** A trill on a note tied to the next ones gets a wavy line up to the end of the tie chain (of its voice, 0-based). */
export function extendTrillLines(staff: Staff, placed: Event[], voice = 0): void {
  const flat = voiceChain(staff, voice).map((entry) => entry?.event)
  for (const event of placed) {
    if (event.kind !== 'note' || event.ornament?.type !== 'trill') continue
    let index = flat.indexOf(event)
    if (index < 0) continue
    while (index < flat.length - 1) {
      const current = flat[index]!
      const next = flat[index + 1]
      if (current.kind !== 'note' || next?.kind !== 'note') break
      const tied = current.heads.some(
        (head) => head.tieToNext && next.heads.some((h) => samePitch(h.pitch, head.pitch)),
      )
      if (!tied) break
      index += 1
    }
    const end = flat[index]!
    if (end !== event) event.ornament.lineEnd = end.id
  }
}

export function changedIdsOf(events: Event[]): string[] {
  return events.flatMap((event) => (event.kind === 'note' ? event.heads.map((head) => head.id) : [event.id]))
}

/** A note that only continues the previous one (tied, same pitches): not a new note for the summary. */
function isTiedFrom(previous: Event, event: Event): boolean {
  return (
    previous.kind === 'note' &&
    event.kind === 'note' &&
    previous.heads.every((head) => head.tieToNext) &&
    previous.heads.length === event.heads.length &&
    previous.heads.every((head, i) => samePitch(head.pitch, event.heads[i].pitch))
  )
}

/**
 * The notes a rewrite replaced whose pitches are not written again in their measure: told to the model,
 * which overwrote a melody note sitting in the lower voice when it lengthened the chords there (André,
 * 11 Dec.). Rewriting the same notes in another rhythm, or a note already moved to another voice at its
 * place, says nothing.
 */
function lostNotesText(score: Score, staff: Staff, placed: Event[], overwritten: WriteResult['overwritten']): string {
  const written = new Set(
    placed.flatMap((event) => (event.kind === 'note' ? event.heads.map((head) => midiNumber(head.pitch)) : [])),
  )
  const elsewhere = (midi: number, measure: number, offset: Fraction) =>
    measureVoices(staff.measures[measure]).some((events) => {
      const starts = onsets(events)
      return events.some(
        (event, i) =>
          event.kind === 'note' &&
          equals(starts[i], offset) &&
          event.heads.some((head) => midiNumber(head.pitch) === midi),
      )
    })
  const lost = overwritten.filter(({ event, measure, offset }) =>
    event.heads.some((head) => {
      const midi = midiNumber(head.pitch)
      return !written.has(midi) && !elsewhere(midi, measure, offset)
    }),
  )
  if (lost.length === 0) return ''
  const names = lost.map(({ event, measure }) => {
    const fifths = score.measures[measure].key.fifths
    const heads = event.heads.map((head) => formatPitchInKey(head.pitch, fifths)).join('+')
    return `${heads} (m. ${measure + 1})`
  })
  const shown = names.length > 8 ? `${names.slice(0, 8).join(', ')} …` : names.join(', ')
  return (
    `. Notes of this voice replaced and not written again: ${shown}. ` +
    'Fine when the command replaces them; but a note of another line (a melody note in a lower voice) ' +
    'moves to its voice, and a note the command did not mean to remove stays'
  )
}

/**
 * Notes the write would erase: overwritten, their pitch not written again, and no note of any voice starting where
 * they started (a note replaced by another one at its place is a correction, not an erasure). The model must keep
 * them (move them to their voice) or ask; only the command itself can remove them, with delete first.
 */
function erasedNotesError(
  score: Score,
  staff: Staff,
  placed: Event[],
  overwritten: WriteResult['overwritten'],
  voice: number,
): EngineError | undefined {
  const written = new Set(
    placed.flatMap((event) => (event.kind === 'note' ? event.heads.map((head) => midiNumber(head.pitch)) : [])),
  )
  const attacked = (measure: number, offset: Fraction) =>
    measureVoices(staff.measures[measure]).some((events) => {
      const starts = onsets(events)
      return events.some((event, i) => event.kind === 'note' && equals(starts[i], offset))
    })
  const erased = overwritten.filter(
    ({ event, measure, offset }) =>
      !attacked(measure, offset) && event.heads.some((head) => !written.has(midiNumber(head.pitch))),
  )
  if (erased.length === 0) return undefined
  const names = erased.map(({ event, measure, offset }) => {
    const fifths = score.measures[measure].key.fifths
    const heads = event.heads.map((head) => `${formatPitchInKey(head.pitch, fifths)} ${head.id}`).join('+')
    return `${heads} (m. ${measure + 1}, beat ${beatText(score, measure, offset)})`
  })
  const shown = names.length > 8 ? `${names.slice(0, 8).join(', ')} …` : names.join(', ')
  return new EngineError(
    `Nothing written: this would erase notes of ${staff.name}${voiceText(voice)} that are not written again: ` +
      `${shown}. Keep them: a note of another line (a melody note in the lower voice, where the upper voice has a ` +
      'rest "r" or "x" at its beat) moves first to that voice at its beat with insert_notes, then write this. If no ' +
      'voice fits, ask the user with ask_user before removing them. Only when the command itself asks to remove or ' +
      'replace them, delete them first with delete (their ids), then write.',
  )
}

/** The attacks of all the voices of measures `from`..`to` (indices), in time order: pitches starting together. */
function attackSequence(
  staff: Staff,
  from: number,
  to: number,
): { measure: number; offset: Fraction; midis: number[] }[] {
  const attacks = new Map<string, { measure: number; offset: Fraction; midis: Set<number> }>()
  for (let voice = 0; voice < 4; voice++) {
    let tied = new Set<number>()
    for (let index = 0; index <= Math.min(to, staff.measures.length - 1); index++) {
      const events = voiceEvents(staff.measures[index], voice)
      if (!events) {
        tied = new Set()
        continue
      }
      const starts = onsets(events)
      events.forEach((event, i) => {
        if (event.kind !== 'note') {
          tied = new Set()
          return
        }
        const fresh = event.heads.map((head) => midiNumber(head.pitch)).filter((midi) => !tied.has(midi))
        tied = new Set(event.heads.filter((head) => head.tieToNext).map((head) => midiNumber(head.pitch)))
        if (index < from || fresh.length === 0) return
        const key = `${index}:${starts[i].n}/${starts[i].d}`
        const attack = attacks.get(key) ?? { measure: index, offset: starts[i], midis: new Set<number>() }
        for (const midi of fresh) attack.midis.add(midi)
        attacks.set(key, attack)
      })
    }
  }
  return [...attacks.values()]
    .sort((a, b) => a.measure - b.measure || compare(a.offset, b.offset))
    .map((attack) => ({ ...attack, midis: [...attack.midis].sort((x, y) => x - y) }))
}

/**
 * Refuses a write after which the notes, heard in all the voices, come in another order: the model moved notes
 * around while rewriting a rhythm or merging voices (m. 12 of André's ballad, 11 Dec.: a tied note read as a new
 * one). The attacks that stay the same at the start and at the end are left out; in what remains, only the pitches
 * found on both sides count, so a corrected pitch or a note added is not a change of order.
 */
function orderChangeError(
  score: Score,
  before: Staff,
  after: Staff,
  from: number,
  to: number,
): EngineError | undefined {
  type Attack = ReturnType<typeof attackSequence>[number]
  let old = attackSequence(before, from, to)
  let now = attackSequence(after, from, to)
  const same = (x: Attack, y: Attack) =>
    x.midis.length === y.midis.length && x.midis.every((midi, i) => midi === y.midis[i])
  while (old.length > 0 && now.length > 0 && same(old[0], now[0])) {
    old = old.slice(1)
    now = now.slice(1)
  }
  while (old.length > 0 && now.length > 0 && same(old.at(-1)!, now.at(-1)!)) {
    old = old.slice(0, -1)
    now = now.slice(0, -1)
  }
  const pitches = (sequence: Attack[]) => new Set(sequence.flatMap((attack) => attack.midis))
  const keep = (sequence: Attack[], other: Set<number>) =>
    sequence
      .map((attack) => ({ ...attack, midis: attack.midis.filter((midi) => other.has(midi)) }))
      .filter((attack) => attack.midis.length > 0)
  const a = keep(old, pitches(now))
  const b = keep(now, pitches(old))
  const sorted = (sequence: Attack[]) =>
    sequence
      .flatMap((attack) => attack.midis)
      .sort((x, y) => x - y)
      .join()
  if (sorted(a) !== sorted(b) || (a.length === b.length && a.every((attack, i) => same(attack, b[i])))) return undefined
  const name = (staff: Staff, attack: Attack) => {
    const fifths = score.measures[Math.min(attack.measure, score.measures.length - 1)].key.fifths
    const names = attack.midis.map((midi) => {
      for (const events of measureVoices(staff.measures[attack.measure]))
        for (const event of events)
          if (event.kind === 'note')
            for (const head of event.heads)
              if (midiNumber(head.pitch) === midi) return formatPitchInKey(head.pitch, fifths)
      return `${midi}`
    })
    const pitch = names.length > 1 ? `<${names.join(' ')}>` : names[0]
    return `${pitch} (m. ${attack.measure + 1}, beat ${beatText(score, attack.measure, attack.offset)})`
  }
  const list = (staff: Staff, sequence: Attack[]) =>
    sequence
      .slice(0, 8)
      .map((attack) => name(staff, attack))
      .join(', ')
  return new EngineError(
    `Nothing written: the notes would no longer come in the same order (all voices together): before ` +
      `${list(before, a)}; after ${list(after, b)}. Keep the order the notes are heard in: a note tied from the ` +
      'note before it ("~" in the view) is the same sound held, not a new note, and a note moved from another voice ' +
      'takes its place in time among them. Deleting them first does not change this. Only when the command ' +
      'explicitly asks to change their order, ask the user to confirm with ask_user, then write them.',
  )
}

/** Writes notes on a staff from a measure and beat, overwriting what was there. */
export function insertNotes(score: Score, params: InsertNotesParams): OpResult {
  const staff = findStaff(score, params.staff)
  const voice = voiceIndex(params.voice)
  const index = measureIndex(score, params.measure, { allowAppend: true })
  const offset = beatOffset(score, index, params.beat ?? 1)
  const where = `measure ${params.measure} of ${staff.name}${voiceText(voice)}`
  const events = buildEvents(score, staff, params.notes, where)
  if (params.keepNotes) {
    // Tried on a copy first: a refused write leaves the score as it was.
    const trial = structuredClone(score)
    const trialStaff = findStaff(trial, params.staff)
    const attempt = writeEvents(trial, trialStaff, index, offset, structuredClone(events), voice)
    const erased = erasedNotesError(trial, trialStaff, attempt.placed, attempt.overwritten, voice)
    if (erased) throw erased
    if (params.orderFrom !== 'none') {
      const from = params.orderFrom?.staves.find((other) => other.id === staff.id) ?? staff
      const reordered = orderChangeError(trial, from, trialStaff, index, attempt.lastMeasure)
      if (reordered) throw reordered
    }
  }
  const { placed, lastMeasure, overwritten } = writeEvents(score, staff, index, offset, events, voice)
  extendTrillLines(staff, placed, voice)
  const notes = placed.filter((event): event is NoteEvent => event.kind === 'note')
  // The pitches as written, accidentals explicit: the model's summary names the notes actually written
  // (a "la" said in C minor is Ab), not the names it sent.
  const fifths = score.measures[index].key.fifths
  const pitches = notes
    .filter((event, i) => !(i > 0 && isTiedFrom(notes[i - 1], event)))
    .map((event) => event.heads.map((head) => formatPitchInKey(head.pitch, fifths)).join('+'))
  const shown = pitches.length > 16 ? `${pitches.slice(0, 16).join(' ')} …` : pitches.join(' ')
  return {
    changedIds: changedIdsOf(placed),
    warnings: rangeWarnings(staff, placed),
    summary:
      `Wrote ${notes.length} note(s) on ${staff.id} "${staff.name}"${voiceText(voice)}, measures ${index + 1}–${lastMeasure + 1}` +
      (shown ? `: ${shown}` : '') +
      lostNotesText(score, staff, placed, overwritten),
  }
}
