/**
 * Text view of the captures (microphone and MIDI) for the LLM: what was heard (pitches and times), and how the
 * engine reads it by default (tempo and a preview in the score's meter), so that the model can choose
 * the staff, the position, the grid and what to keep.
 */
import { groupOnsets } from './capture/chords'
import { estimateKey, keyLabel, spellingKey } from './capture/key'
import { Timeline } from './capture/meter'
import { renderCapture } from './capture/render'
import { locateText } from './capture/locate'
import { captureSections, sectionsText } from './capture/sections'
import { inputsText } from './capture/spell'
import { estimateTime, timeText } from './capture/time'
import { formatPitchInKey, spellMidi } from './model/pitch'
import { soundingNotes } from './ops/captures'
import type { Capture, KeySignature, Score, TimeSignature } from './model/types'
import { lastWrittenMeasure } from './scoreView'

const DETAILED = 3
const MAX_ONSETS = 24
const PREVIEW_MEASURES = 8

const s = (value: number) => value.toFixed(2)

/** "MIDI keyboard", "MIDI file « valse.mid »", "audio file « prise.m4a »": said first, so that the model names the capture as the user does. */
function sourceText(capture: Capture): string {
  const midi = capture.midi
  if (capture.file !== undefined) return `audio file "${capture.file}"`
  if (!midi) return 'microphone'
  return `MIDI ${midi.from === 'file' ? 'file' : 'keyboard'}${midi.name ? ` "${midi.name}"` : ''}`
}

function header(capture: Capture, key: KeySignature): string {
  const spelling = spellingKey(capture, key)
  const estimate = estimateKey(capture)
  const likely = estimate
    ? `, likely key ${keyLabel(estimate.key)}` +
      (spelling !== key ? ` (its notes are spelled in it; the score is in ${keyLabel(key)})` : '')
    : ''
  const count = capture.notes.length
  const what = capture.kind === 'rhythm' ? `tapped rhythm, ${count} tap(s)` : `${count} pitched note(s)`
  const midi = capture.midi
  const click = capture.click
    ? midi?.time
      ? `written at quarter = ${Math.round(capture.click.qpm)} in ${midi.time.beats}/${midi.time.beatType}, first note in measure 1 of the file`
      : `count-in at quarter = ${Math.round(capture.click.qpm)}`
    : 'no count-in'
  const midis = capture.notes.flatMap((note) => (note.midi === undefined ? [] : [note.midi]))
  const range =
    midis.length > 0
      ? `, range ${formatPitchInKey(spellMidi(Math.min(...midis), spelling), key.fifths)}–${formatPitchInKey(spellMidi(Math.max(...midis), spelling), key.fifths)}`
      : ''
  const ignored = capture.ignored ? `, ${capture.ignored} sound(s) without an attack ignored as noise` : ''
  const time = estimateTime(capture)
  const meter = time ? `, ${timeText(time)}` : ''
  const pedal = midi?.pedal?.length ? `, sustain pedal pressed ${midi.pedal.length} time(s)` : ''
  return `${capture.id}: ${sourceText(capture)}, ${what}, ${s(capture.duration)} s, ${click}${range}${likely}${meter}${pedal}${ignored}`
}

function onsetsText(capture: Capture, key: KeySignature): string {
  const spelling = spellingKey(capture, key)
  const onsets = groupOnsets(soundingNotes(capture), 'all', capture.click?.qpm)
  const parts = onsets.slice(0, MAX_ONSETS).map((onset) => {
    const length = `${s(onset.time)}+${s(Math.max(0, onset.end - onset.time))}`
    if (onset.midis.length === 0) return s(onset.time)
    const names = onset.notes.map(({ note }) => {
      const name = formatPitchInKey(spellMidi(note.midi!, spelling), key.fifths)
      if (note.confidence >= 0.5) return name
      return `${name}?${note.alt !== undefined ? `(or ${formatPitchInKey(spellMidi(note.alt, spelling), key.fifths)})` : ''}`
    })
    return `${names.length > 1 ? `<${names.join(' ')}>` : names[0]} ${length}`
  })
  const more = onsets.length > MAX_ONSETS ? `, … (${onsets.length - MAX_ONSETS} more)` : ''
  const label = capture.kind === 'rhythm' ? 'Taps (seconds)' : 'Notes (pitch, start+length in seconds; "?" = uncertain)'
  return `${label}: ${parts.join(', ')}${more}`
}

/** The time the capture will likely be written in: on a score without notes, its likely time when clear. */
function previewTime(capture: Capture, score: Score): TimeSignature {
  const time = score.measures[score.measures.length - 1].time
  const estimate = estimateTime(capture)
  if (!estimate?.clear || score.staves.some((staff) => lastWrittenMeasure(staff) > 0)) return time
  const [{ beats, beatType }] = estimate.readings
  return { beats, beatType }
}

function previewText(capture: Capture, score: Score): string {
  const info = { ...score.measures[score.measures.length - 1], time: previewTime(capture, score) }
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
    const followed = rendered.range
      ? `, then followed between ${Math.round(rendered.range[0])} and ${Math.round(rendered.range[1])}`
      : ''
    return `Default reading (grid auto, ${info.time.beats}/${info.time.beatType}, ${tempo}${followed}): ${text}`
  } catch (error) {
    return `Default reading unavailable: ${error instanceof Error ? error.message : String(error)}`
  }
}

/** Detailed view of one capture (header, notes, default reading). */
export function captureDetails(score: Score, capture: Capture): string {
  const key = score.measures[score.measures.length - 1].key
  const sections = captureSections(capture)
  const located = locateText(score, capture)
  return [
    header(capture, key),
    ...(sections
      ? [
          `  ${sectionsText(sections)}. To write them apart (the user asks for parts, or a meter change in the take), ` +
            'call insert_capture once per section with from/to, each one from the measure after the previous one; ' +
            'a free section: time "free" (measures of the lengths played) or "cadenza" (one unmeasured measure)',
        ]
      : []),
    `  ${onsetsText(capture, key)}`,
    `  ${previewText(capture, score)}`,
    ...(located ? [`  ${located}`] : []),
  ].join('\n')
}

/** All captures, the most recent ones in detail; empty when there is none. */
export function captureView(score: Score): string {
  const captures = score.captures ?? []
  if (captures.length === 0) return ''
  const key = score.measures[score.measures.length - 1].key
  const lines = [
    'Captures (recordings and MIDI; oldest first, the last one is the most recent). Write them with insert_capture or apply_rhythm:',
  ]
  captures.forEach((capture, index) => {
    lines.push(
      index >= captures.length - DETAILED ? `- ${captureDetails(score, capture)}` : `- ${header(capture, key)}`,
    )
  })
  return lines.join('\n')
}
