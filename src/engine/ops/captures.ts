/** Captures stored in the score (microphone or MIDI): adding one, finding one. */
import type { Capture, CaptureData, CaptureNote, Score } from '../model/types'
import { EngineError } from './errors'

const ms = (value: number) => Math.round(value * 1000) / 1000

export function captureList(score: Score): Capture[] {
  return score.captures ?? []
}

/** Checks a capture's data: finite times, sorted notes, MIDI pitches. Returns problems. */
export function captureProblems(capture: CaptureData & { id?: string }): string[] {
  const problems: string[] = []
  const name = capture.id ?? 'capture'
  if (capture.kind !== 'notes' && capture.kind !== 'rhythm') problems.push(`${name} has an unknown kind`)
  if (!Number.isFinite(capture.duration) || capture.duration < 0) problems.push(`${name} has an invalid duration`)
  if (capture.click && !(capture.click.qpm > 0 && Number.isFinite(capture.click.downbeat))) {
    problems.push(`${name} has an invalid click`)
  }
  if (capture.ignored !== undefined && !(Number.isInteger(capture.ignored) && capture.ignored >= 0)) {
    problems.push(`${name} has an invalid count of ignored sounds`)
  }
  const midi = capture.midi
  if (midi) {
    if (midi.from !== 'keyboard' && midi.from !== 'file') problems.push(`${name} has an unknown MIDI source`)
    const pedal = midi.pedal ?? []
    pedal.forEach(([start, end], index) => {
      const valid = Number.isFinite(start) && Number.isFinite(end) && start >= 0 && end >= start
      if (!valid || (index > 0 && start < pedal[index - 1][1])) problems.push(`${name} pedal ${index + 1} is invalid`)
    })
    if (midi.time && !(Number.isInteger(midi.time.beats) && midi.time.beats > 0 && midi.time.beatType > 0)) {
      problems.push(`${name} has an invalid meter`)
    }
  }
  capture.notes.forEach((note, index) => {
    const valid =
      Number.isFinite(note.start) &&
      Number.isFinite(note.duration) &&
      note.start >= 0 &&
      note.duration >= 0 &&
      Number.isFinite(note.confidence) &&
      (note.midi === undefined || (Number.isInteger(note.midi) && note.midi >= 0 && note.midi <= 127)) &&
      (note.alt === undefined || (Number.isInteger(note.alt) && note.alt >= 0 && note.alt <= 127)) &&
      (note.velocity === undefined || (Number.isInteger(note.velocity) && note.velocity >= 1 && note.velocity <= 127))
    if (!valid) problems.push(`${name} note ${index + 1} is invalid`)
    if (index > 0 && note.start < capture.notes[index - 1].start) problems.push(`${name} notes are not sorted`)
  })
  return problems
}

/** Adds a capture as "cN" (the next free number) and returns it. */
export function addCapture(score: Score, data: CaptureData): Capture {
  const notes: CaptureNote[] = [...data.notes]
    .sort((a, b) => a.start - b.start)
    .map((note) => ({
      ...(note.midi !== undefined ? { midi: note.midi } : {}),
      start: ms(note.start),
      duration: ms(note.duration),
      confidence: Math.round(note.confidence * 100) / 100,
      ...(note.alt !== undefined ? { alt: note.alt } : {}),
      ...(note.velocity !== undefined ? { velocity: note.velocity } : {}),
    }))
  const midi = data.midi && {
    from: data.midi.from,
    ...(data.midi.name ? { name: data.midi.name } : {}),
    ...(data.midi.pedal?.length
      ? { pedal: data.midi.pedal.map(([start, end]): [number, number] => [ms(start), ms(end)]) }
      : {}),
    ...(data.midi.time ? { time: { ...data.midi.time } } : {}),
  }
  const problems = captureProblems({ ...data, notes, ...(midi ? { midi } : {}) })
  if (problems.length > 0) throw new EngineError(`Invalid capture: ${problems.join('; ')}`)
  const captures = captureList(score)
  const number = Math.max(0, ...captures.map((capture) => Number(capture.id.slice(1)))) + 1
  const capture: Capture = {
    id: `c${number}`,
    kind: data.kind,
    duration: ms(data.duration),
    ...(data.click ? { click: { qpm: data.click.qpm, downbeat: ms(data.click.downbeat) } } : {}),
    notes,
    ...(data.ignored ? { ignored: data.ignored } : {}),
    ...(midi ? { midi } : {}),
    ...(data.file !== undefined ? { file: data.file } : {}),
  }
  score.captures = [...captures, capture]
  return capture
}

export function findCapture(score: Score, id: string): Capture {
  const captures = captureList(score)
  const capture = captures.find((candidate) => candidate.id === id.trim())
  if (!capture) {
    throw new EngineError(
      captures.length === 0
        ? `There is no capture yet: ask the user to record one (record_audio)`
        : `Unknown capture "${id}": the captures are ${captures.map((c) => c.id).join(', ')}`,
    )
  }
  if (capture.notes.length === 0) throw new EngineError(`${capture.id} is empty: nothing was heard`)
  return capture
}

/**
 * The notes as they sound: a key released while the sustain pedal is down goes on until the pedal is
 * lifted (a pianist lifts the keys early under the pedal, yet the written note is held). The engine
 * writes these lengths; the capture keeps the key lengths.
 */
export function soundingNotes(capture: Capture): CaptureNote[] {
  const pedal = capture.midi?.pedal
  if (!pedal?.length) return capture.notes
  return capture.notes.map((note) => {
    const end = note.start + note.duration
    const held = pedal.find(([down, up]) => down <= end && end < up)
    return held ? { ...note, duration: Math.round((held[1] - note.start) * 1000) / 1000 } : note
  })
}
