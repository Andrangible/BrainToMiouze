/**
 * Compact text view of the score for the LLM: what exists and where. Pitches use the same
 * notation as the tools (scientific pitch, C4 = middle C), not ABC letters, to avoid conversions.
 */
import { onsets } from './measure'
import { chordText } from './model/chord'
import { beatText } from './ops/chordSymbols'
import { measureLength } from './model/duration'
import { equals, type Fraction } from './model/fraction'
import { getInstrument, isOneStaffOfMany, staffLayout } from './model/instruments'
import { keyName } from './model/key'
import { formatPitchInKey } from './model/pitch'
import type { Event, Score, Staff, Pitch } from './model/types'
import { printsName } from './query'
import { hasVoices, measureEvents, measureVoices } from './voices'

const DURATION: Record<Event['value'], string> = {
  whole: 'w',
  half: 'h',
  quarter: 'q',
  eighth: 'e',
  '16th': 's',
  '32nd': 't',
}

export { keyName }

export const VIEW_LEGEND =
  'Pitches as in the tools: a letter without accidental takes the key signature, "n" is a natural against it ' +
  '("Bn4" in C minor). Notation: pitch + duration (w whole, h half, q quarter, e eighth, s 16th, t 32nd), "." dotted, ' +
  '"~" tied to the next note (which holds the same sound: not a new note), "<C4 E4>q" chord, "z" rest, "Z" whole-measure rest (as in ABC), "3[...]" triplet ' +
  '(n:m[...] for other tuplets), "tr" trill, "tr(A5)" trill with that upper note, "+staccato" and similar marks, ' +
  '"(" and ")" slur start and end, "!p!" dynamic, "!<(!" … "!<)!" crescendo hairpin, "!>(!" … "!>)!" diminuendo.'

/** Added to the legend when the score has hidden rests. */
export const HIDDEN_LEGEND = '"x" is a hidden rest (not printed), "X" a hidden whole-measure rest.'

/** Added to the legend when the score has chord symbols. */
export const CHORDS_LEGEND =
  '"{A7@1 C-@3}" at the start of a measure: chord symbols printed above the staff, each with its beat; their roots are spelled in full (no key signature).'

/** Added to the legend when a staff has several voices somewhere. */
/** Added to the legend when a note has grace notes. */
export const GRACES_LEGEND = '"gr(Ab4)C5q": grace notes played just before the note, without a value of their own.'

export const VOICES_LEGEND = '" & " separates the voices of a measure: voice 1 (stems up), then voice 2 (stems down)…'

function eventText(event: Event, withIds: boolean, fifths: number): string {
  const formatPitch = (pitch: Pitch) => formatPitchInKey(pitch, fifths)
  const id = withIds ? `#${event.kind === 'note' && event.heads.length === 1 ? event.heads[0].id : event.id}` : ''
  if (event.kind === 'rest') {
    const [whole, part] = event.hidden ? ['X', 'x'] : ['Z', 'z']
    return event.fullMeasure ? `${whole}${id}` : `${part}${DURATION[event.value]}${'.'.repeat(event.dots)}${id}`
  }
  const pitches = event.heads.map(
    (head) => formatPitch(head.pitch) + (withIds && event.heads.length > 1 ? `#${head.id}` : ''),
  )
  const chord = pitches.length > 1 ? `<${pitches.join(' ')}>` : pitches[0]
  // Grace notes before the note: "gr(Ab4)C5q" (braces are taken by chord symbols).
  const body = event.graces?.length ? `gr(${event.graces.map((g) => formatPitch(g.pitch)).join(' ')})${chord}` : chord
  const tie = event.heads.some((head) => head.tieToNext) ? '~' : ''
  const ornament = event.ornament
  const trill = ornament?.type === 'trill' ? (ornament.auxiliary ? `tr(${formatPitch(ornament.auxiliary)})` : 'tr') : ''
  const marks = [
    ...event.articulations,
    ...(ornament && ornament.type !== 'trill' ? [ornament.type] : []),
    ...(event.tremolo ? [`tremolo${event.tremolo}`] : []),
  ]
    .map((mark) => `+${mark}`)
    .join('')
  return `${body}${DURATION[event.value]}${'.'.repeat(event.dots)}${tie}${trill}${marks}${id}`
}

/** Dynamics and hairpin ends/starts at a position of a measure, as ABC-like decorations. */
function marksAt(score: Score, staff: Staff, index: number, offset: Fraction): string {
  const marks: string[] = []
  const hairpins = score.spanners.filter((s) => s.kind === 'hairpin' && s.staffId === staff.id)
  for (const h of hairpins) {
    if (h.kind === 'hairpin' && h.end.measure === index && equals(h.end.offset, offset))
      marks.push(h.type === 'crescendo' ? '!<)!' : '!>)!')
  }
  for (const dynamic of staff.measures[index].dynamics)
    if (equals(dynamic.offset, offset)) marks.push(`!${dynamic.mark}!`)
  for (const h of hairpins) {
    if (h.kind === 'hairpin' && h.start.measure === index && equals(h.start.offset, offset))
      marks.push(h.type === 'crescendo' ? '!<(!' : '!>(!')
  }
  return marks.join('')
}

function voiceText(
  score: Score,
  staff: Staff,
  index: number,
  events: Event[],
  withIds: boolean,
  marksHere: (offset: Fraction) => boolean,
): string {
  const starts = onsets(events)
  const slurs = score.spanners.filter((s) => s.kind === 'slur' && s.staffId === staff.id)
  const text = (event: Event, i: number) => {
    const opens = slurs.filter((s) => s.kind === 'slur' && s.start === event.id).length
    const closes = slurs.filter((s) => s.kind === 'slur' && s.end === event.id).length
    const marks = marksHere(starts[i]) ? marksAt(score, staff, index, starts[i]) : ''
    return `${marks}${'('.repeat(opens)}${eventText(event, withIds, score.measures[index].key.fifths)}${')'.repeat(closes)}`
  }
  const parts: string[] = []
  let i = 0
  while (i < events.length) {
    const tuplet = events[i].tuplet
    if (!tuplet) {
      parts.push(text(events[i], i))
      i += 1
      continue
    }
    const group: string[] = []
    while (i < events.length && events[i].tuplet?.id === tuplet.id) {
      group.push(text(events[i], i))
      i += 1
    }
    const label = tuplet.actual === 3 && tuplet.normal === 2 ? '3' : `${tuplet.actual}:${tuplet.normal}`
    parts.push(`${label}[${group.join(' ')}]`)
  }
  return parts.join(' ')
}

function measureText(score: Score, staff: Staff, index: number, withIds: boolean): string {
  const voices = measureVoices(staff.measures[index])
  // Directions are shown once, in the first voice that has an event at their position.
  const voiceStarts = voices.map((events) => onsets(events))
  const owner = (offset: Fraction) => voiceStarts.findIndex((starts) => starts.some((start) => equals(start, offset)))
  const texts = voices.map((events, voice) =>
    voiceText(score, staff, index, events, withIds, (offset) => owner(offset) === voice),
  )
  const end = marksAt(score, staff, index, measureLength(score.measures[index].time))
  const chords = staff.measures[index].chords
  const symbols = chords
    ? `{${chords.map((chord) => `${chordText(chord)}@${beatText(score, index, chord.offset)}`).join(' ')}} `
    : ''
  return symbols + texts.join(' & ') + (end ? ` ${end}` : '')
}

/** 1-based number of the last measure with notes on this staff, or 0. */
export function lastWrittenMeasure(staff: Staff): number {
  for (let index = staff.measures.length - 1; index >= 0; index--) {
    if (measureEvents(staff.measures[index]).some((event) => event.kind === 'note')) return index + 1
  }
  return 0
}

export interface ScoreViewOptions {
  /** 1-based inclusive measure range (default: the whole score). */
  from?: number
  to?: number
  /** Append note ids (#n12) to each element. */
  withIds?: boolean
}

export function scoreView(score: Score, options: ScoreViewOptions = {}): string {
  const total = score.measures.length
  const from = Math.max(1, options.from ?? 1)
  const to = Math.min(total, options.to ?? total)
  const lines: string[] = []
  lines.push(`Score "${score.title}": ${total} measure(s), ${score.staves.length} staff/staves.`)

  // Key and time, grouped over runs of identical measures.
  const runs: string[] = []
  let runStart = 0
  score.measures.forEach((info, index) => {
    const next = score.measures[index + 1]
    const same =
      next &&
      next.key.fifths === info.key.fifths &&
      next.key.mode === info.key.mode &&
      next.time.beats === info.time.beats &&
      next.time.beatType === info.time.beatType &&
      !next.timeHidden &&
      !info.timeHidden
    if (!same) {
      const range = runStart === index ? `m${index + 1}` : `m${runStart + 1}–${index + 1}`
      const hidden = info.timeHidden ? ' not printed (a cadenza: one free measure)' : ''
      runs.push(`${range}: ${keyName(info.key)}, ${info.time.beats}/${info.time.beatType}${hidden}`)
      runStart = index + 1
    }
  })
  lines.push(`Key and time: ${runs.join('; ')}`)
  const barlines = score.measures.flatMap((info, index) =>
    info.barline ? [`${info.barline} after m${index + 1}`] : [],
  )
  if (barlines.length)
    lines.push(`Barlines: ${barlines.join(', ')} (the last measure always ends with a final barline)`)

  if (score.staves.length === 0) {
    lines.push('Staves: none yet (add staves before writing notes).')
    return lines.join('\n')
  }
  lines.push('Staves (top to bottom):')
  for (const staff of score.staves) {
    const instrument = getInstrument(staff.instrument)
    const last = lastWrittenMeasure(staff)
    const part = staff.part
      ? `${staff.part.index === 0 ? 'top' : 'bottom'} staff of the braced part "${staff.part.name}" ` +
        `(${staff.part.index === 0 ? 'right hand' : 'left hand'}), `
      : isOneStaffOfMany(staff)
        ? 'on a single staff (both hands), '
        : ''
    lines.push(
      `  ${staff.id} "${staff.name}"${printsName(score, staff) ? '' : ' (name not printed)'}: ${staff.instrument}, ${part}${staff.clef} clef, range ${instrument.range.low}–${instrument.range.high} ` +
        `(comfortable ${instrument.comfortable.low}–${instrument.comfortable.high}), central register ${staffLayout(staff).center}, ` +
        (last ? `last written measure ${last}` : 'no notes yet'),
    )
  }
  const voices = score.staves.some((staff) => staff.measures.some(hasVoices))
  const hidden = score.staves.some((staff) =>
    staff.measures.some((measure) => measureEvents(measure).some((event) => event.kind === 'rest' && event.hidden)),
  )
  const chords = score.staves.some((staff) => staff.measures.some((measure) => measure.chords))
  const graces = score.staves.some((staff) =>
    staff.measures.some((measure) => measureEvents(measure).some((event) => event.kind === 'note' && event.graces)),
  )
  lines.push(
    [
      VIEW_LEGEND,
      ...(voices ? [VOICES_LEGEND] : []),
      ...(hidden ? [HIDDEN_LEGEND] : []),
      ...(chords ? [CHORDS_LEGEND] : []),
      ...(graces ? [GRACES_LEGEND] : []),
    ].join(' '),
  )
  if (from > 1 || to < total) lines.push(`Showing measures ${from}–${to} of ${total}.`)
  for (const staff of score.staves) {
    const measures = staff.measures
      .slice(from - 1, to)
      .map(
        (_, offset) => `m${from + offset}: ${measureText(score, staff, from - 1 + offset, options.withIds ?? false)}`,
      )
    lines.push(`${staff.id} ${measures.join(' | ')} |`)
  }
  return lines.join('\n')
}

/** Measures to show the model: everything up to 24 measures, else the last 16 and the focus range. */
export function viewRange(score: Score, focus?: { from: number; to: number }): { from: number; to: number } {
  const total = score.measures.length
  if (total <= 24) return { from: 1, to: total }
  const from = Math.min(total - 15, focus?.from ?? total)
  return { from: Math.max(1, from), to: total }
}
