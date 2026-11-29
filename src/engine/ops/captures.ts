/** Audio captures stored in the score: adding one, finding one. */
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
  capture.notes.forEach((note, index) => {
    const valid =
      Number.isFinite(note.start) &&
      Number.isFinite(note.duration) &&
      note.start >= 0 &&
      note.duration >= 0 &&
      Number.isFinite(note.confidence) &&
      (note.midi === undefined || (Number.isInteger(note.midi) && note.midi >= 0 && note.midi <= 127)) &&
      (note.alt === undefined || (Number.isInteger(note.alt) && note.alt >= 0 && note.alt <= 127))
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
    }))
  const problems = captureProblems({ ...data, notes })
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
        ? `There is no audio capture yet: ask the user to record one (record_audio)`
        : `Unknown capture "${id}": the captures are ${captures.map((c) => c.id).join(', ')}`,
    )
  }
  if (capture.notes.length === 0) throw new EngineError(`${capture.id} is empty: nothing was heard`)
  return capture
}
