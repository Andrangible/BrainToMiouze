/**
 * Compact text view of the score for the LLM: what exists and where. Pitches use the same
 * notation as the tools (scientific pitch, C4 = middle C), not ABC letters, to avoid conversions.
 */
import { getInstrument } from './model/instruments'
import { formatPitch } from './model/pitch'
import type { Event, KeySignature, Score } from './model/types'

const DURATION: Record<Event['value'], string> = {
  whole: 'w',
  half: 'h',
  quarter: 'q',
  eighth: 'e',
  '16th': 's',
  '32nd': 't',
}

const MAJOR = ['Cb', 'Gb', 'Db', 'Ab', 'Eb', 'Bb', 'F', 'C', 'G', 'D', 'A', 'E', 'B', 'F#', 'C#']
const MINOR = ['Ab', 'Eb', 'Bb', 'F', 'C', 'G', 'D', 'A', 'E', 'B', 'F#', 'C#', 'G#', 'D#', 'A#']

export function keyName(key: KeySignature): string {
  const tonic = (key.mode === 'major' ? MAJOR : MINOR)[key.fifths + 7]
  return `${tonic} ${key.mode} (${key.fifths > 0 ? '+' : ''}${key.fifths})`
}

export const VIEW_LEGEND =
  'Notation: pitch + duration (w whole, h half, q quarter, e eighth, s 16th, t 32nd), "." dotted, ' +
  '"~" tied to the next note, "<C4 E4>q" chord, "r" rest, "R" whole-measure rest, "3[...]" triplet ' +
  '(n:m[...] for other tuplets), "tr" trill, "tr(A5)" trill with that upper note, "+staccato" and similar marks.'

function eventText(event: Event, withIds: boolean): string {
  const id = withIds ? `#${event.kind === 'note' && event.heads.length === 1 ? event.heads[0].id : event.id}` : ''
  if (event.kind === 'rest')
    return event.fullMeasure ? `R${id}` : `r${DURATION[event.value]}${'.'.repeat(event.dots)}${id}`
  const pitches = event.heads.map(
    (head) => formatPitch(head.pitch) + (withIds && event.heads.length > 1 ? `#${head.id}` : ''),
  )
  const body = pitches.length > 1 ? `<${pitches.join(' ')}>` : pitches[0]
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

function measureText(events: Event[], withIds: boolean): string {
  const parts: string[] = []
  let i = 0
  while (i < events.length) {
    const tuplet = events[i].tuplet
    if (!tuplet) {
      parts.push(eventText(events[i], withIds))
      i += 1
      continue
    }
    const group: string[] = []
    while (i < events.length && events[i].tuplet?.id === tuplet.id) group.push(eventText(events[i++], withIds))
    const label = tuplet.actual === 3 && tuplet.normal === 2 ? '3' : `${tuplet.actual}:${tuplet.normal}`
    parts.push(`${label}[${group.join(' ')}]`)
  }
  return parts.join(' ')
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
      next.time.beatType === info.time.beatType
    if (!same) {
      const range = runStart === index ? `m${index + 1}` : `m${runStart + 1}–${index + 1}`
      runs.push(`${range}: ${keyName(info.key)}, ${info.time.beats}/${info.time.beatType}`)
      runStart = index + 1
    }
  })
  lines.push(`Key and time: ${runs.join('; ')}`)

  if (score.staves.length === 0) {
    lines.push('Staves: none yet (add staves before writing notes).')
    return lines.join('\n')
  }
  lines.push('Staves (top to bottom):')
  for (const staff of score.staves) {
    const instrument = getInstrument(staff.instrument)
    lines.push(
      `  ${staff.id} "${staff.name}": ${staff.instrument}, ${staff.clef} clef, range ${instrument.range.low}–${instrument.range.high}, central register ${instrument.center}`,
    )
  }
  lines.push(VIEW_LEGEND)
  if (from > 1 || to < total) lines.push(`Showing measures ${from}–${to} of ${total}.`)
  for (const staff of score.staves) {
    const measures = staff.measures
      .slice(from - 1, to)
      .map((measure, offset) => `m${from + offset}: ${measureText(measure.events, options.withIds ?? false)}`)
    lines.push(`${staff.id} ${measures.join(' | ')} |`)
  }
  return lines.join('\n')
}
