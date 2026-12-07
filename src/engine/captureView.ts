/**
 * Text view of the audio captures for the LLM: what was heard (pitches and times), and how the
 * engine reads it by default (tempo and a preview in the score's meter), so that the model can choose
 * the staff, the position, the grid and what to keep.
 */
import { groupOnsets } from './capture/chords'
import { Timeline } from './capture/meter'
import { renderCapture } from './capture/render'
import { inputsText } from './capture/spell'
import { formatPitchInKey, spellMidi } from './model/pitch'
import type { Capture, KeySignature, Score } from './model/types'

const DETAILED = 3
const MAX_ONSETS = 24
const PREVIEW_MEASURES = 8

const s = (value: number) => value.toFixed(2)

function header(capture: Capture, key: KeySignature): string {
  const count = capture.notes.length
  const what = capture.kind === 'rhythm' ? `tapped rhythm, ${count} tap(s)` : `${count} pitched note(s)`
  const click = capture.click ? `count-in at quarter = ${Math.round(capture.click.qpm)}` : 'no count-in'
  const midis = capture.notes.flatMap((note) => (note.midi === undefined ? [] : [note.midi]))
  const range =
    midis.length > 0
      ? `, range ${formatPitchInKey(spellMidi(Math.min(...midis), key), key.fifths)}–${formatPitchInKey(spellMidi(Math.max(...midis), key), key.fifths)}`
      : ''
  const ignored = capture.ignored ? `, ${capture.ignored} sound(s) without an attack ignored as noise` : ''
  return `${capture.id}: ${what}, ${s(capture.duration)} s, ${click}${range}${ignored}`
}

function onsetsText(capture: Capture, key: KeySignature): string {
  const onsets = groupOnsets(capture.notes)
  const parts = onsets.slice(0, MAX_ONSETS).map((onset) => {
    const length = `${s(onset.time)}+${s(Math.max(0, onset.end - onset.time))}`
    if (onset.midis.length === 0) return s(onset.time)
    const names = onset.notes.map(({ note }) => {
      const name = formatPitchInKey(spellMidi(note.midi!, key), key.fifths)
      if (note.confidence >= 0.5) return name
      return `${name}?${note.alt !== undefined ? `(or ${formatPitchInKey(spellMidi(note.alt, key), key.fifths)})` : ''}`
    })
    return `${names.length > 1 ? `<${names.join(' ')}>` : names[0]} ${length}`
  })
  const more = onsets.length > MAX_ONSETS ? `, … (${onsets.length - MAX_ONSETS} more)` : ''
  const label = capture.kind === 'rhythm' ? 'Taps (seconds)' : 'Notes (pitch, start+length in seconds; "?" = uncertain)'
  return `${label}: ${parts.join(', ')}${more}`
}

function previewText(capture: Capture, score: Score): string {
  const info = score.measures[score.measures.length - 1]
  const virtual: Score = { title: '', nextId: 1, measures: [{ ...info }], staves: [], spanners: [] }
  const timeline = new Timeline(virtual, 200)
  try {
    const rendered = renderCapture({
      capture,
      timeline,
      anchor: 0,
      grid: 'auto',
      keep: capture.kind === 'rhythm' ? 'rhythm' : 'both',
      sequence: [['x']],
    })
    const measures = inputsText(rendered.notes, timeline, rendered.regionStart, info.key.fifths).split(' | ')
    const text = measures.slice(0, PREVIEW_MEASURES).join(' | ') + (measures.length > PREVIEW_MEASURES ? ' | …' : '')
    const tempo =
      rendered.tempo === 'click'
        ? `tempo quarter = ${Math.round(rendered.qpm!)} (count-in${rendered.clickQpm ? ` at ${Math.round(rendered.clickQpm)}, followed` : ''})`
        : `estimated tempo quarter = ${Math.round(rendered.qpm!)} (first note = beat 1)`
    return `Default reading (grid auto, ${info.time.beats}/${info.time.beatType}, ${tempo}): ${text}`
  } catch (error) {
    return `Default reading unavailable: ${error instanceof Error ? error.message : String(error)}`
  }
}

/** Detailed view of one capture (header, notes, default reading). */
export function captureDetails(score: Score, capture: Capture): string {
  const key = score.measures[score.measures.length - 1].key
  return [header(capture, key), `  ${onsetsText(capture, key)}`, `  ${previewText(capture, score)}`].join('\n')
}

/** All captures, the most recent ones in detail; empty when there is none. */
export function captureView(score: Score): string {
  const captures = score.captures ?? []
  if (captures.length === 0) return ''
  const key = score.measures[score.measures.length - 1].key
  const lines = [
    'Audio captures (oldest first, the last one is the most recent). Write them with insert_capture or apply_rhythm:',
  ]
  captures.forEach((capture, index) => {
    lines.push(
      index >= captures.length - DETAILED ? `- ${captureDetails(score, capture)}` : `- ${header(capture, key)}`,
    )
  })
  return lines.join('\n')
}
