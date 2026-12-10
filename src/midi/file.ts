/**
 * MIDI files (.mid) as captures, and captures back to MIDI files, with @tonejs/midi (MIT).
 *
 * A file is either a performance (played and recorded: its ticks follow the player, not the beats)
 * or written (from a notation program, or played to a metronome on the file's own clock): its notes
 * sit on a grid of its ticks. A written file gives its tempo and meter as a count-in would: the
 * engine then writes it on its beats exactly. A performance is quantized like a recording, the tempo
 * estimated from the notes.
 */
import { Midi } from '@tonejs/midi'
import type { Capture, CaptureData, CaptureMidi, CaptureNote } from '../engine/model/types'

/** Tracks read as separate captures; the others are left out (said in the warnings). */
const MAX_TRACKS = 8
/** Grid of a written file: 1/24 of a quarter note holds every note value down to 32nd notes and sextuplets. */
const GRID_PER_QUARTER = 24
/** Share of attacks on the grid, and least number of attacks, for a file to count as written. */
const ON_GRID = 0.9
const MIN_NOTES = 4
/** MIDI channel 10 (9 from 0) is for drums: no pitches to write. */
const DRUMS = 9

export interface MidiFileRead {
  captures: CaptureData[]
  /** Notes on the beats of the file: tempo and meter come from the file. */
  written: boolean
  /** In French, for the person: tracks left out, drums. */
  warnings: string[]
}

/** True when the bytes are a Standard MIDI File (they start with "MThd"). */
export function isMidiFile(bytes: Uint8Array): boolean {
  return bytes.length >= 14 && String.fromCharCode(...bytes.subarray(0, 4)) === 'MThd'
}

const round = (value: number) => Math.round(value * 1000) / 1000

/** Whether the attacks sit on the file's grid of beats. */
export function onGrid(ticks: number[], ppq: number): boolean {
  if (ticks.length < MIN_NOTES) return false
  const step = ppq / GRID_PER_QUARTER
  const tolerance = Math.max(0.5, step / 4)
  const fitting = ticks.filter((tick) => Math.abs(tick - Math.round(tick / step) * step) <= tolerance).length
  return fitting >= ON_GRID * ticks.length
}

/** Reads a .mid file into captures: one per track with notes (drums left out). */
export function readMidiFile(bytes: Uint8Array, fileName: string): MidiFileRead {
  const midi = new Midi(bytes)
  const warnings: string[] = []
  const pitched = midi.tracks.filter((track) => track.notes.length > 0 && track.channel !== DRUMS)
  if (midi.tracks.some((track) => track.notes.length > 0 && track.channel === DRUMS)) {
    warnings.push('La batterie (canal 10) est laissée de côté : elle n’a pas de hauteurs à écrire.')
  }
  const tracks = pitched.slice(0, MAX_TRACKS)
  if (pitched.length > MAX_TRACKS) {
    warnings.push(`Seules les ${MAX_TRACKS} premières pistes sont lues (le fichier en a ${pitched.length}).`)
  }
  if (tracks.length === 0) return { captures: [], written: false, warnings }

  const ppq = midi.header.ppq
  const allTicks = tracks.flatMap((track) => track.notes.map((note) => note.ticks))
  const written = onGrid(allTicks, ppq)
  const signature = midi.header.timeSignatures[0]?.timeSignature
  const [beats, beatType] = signature && signature[0] > 0 && signature[1] > 0 ? signature : [4, 4]
  const qpm = midi.header.tempos[0]?.bpm ?? 120

  // Written: the file's ticks at one tempo (tempo changes are expression, not rhythm), from the start
  // of the measure of the first note. A performance: seconds from the first note.
  const firstTick = Math.min(...allTicks)
  const measureTicks = (ppq * 4 * beats) / beatType
  const originTick = written ? Math.floor(firstTick / measureTicks) * measureTicks : firstTick
  const toSeconds = written
    ? (ticks: number) => round(((ticks - originTick) / ppq) * (60 / qpm))
    : (ticks: number) => round(midi.header.ticksToSeconds(ticks) - midi.header.ticksToSeconds(originTick))

  const base = fileName.replace(/\.(mid|midi|smf|kar)$/i, '')
  const captures = tracks.map((track, index): CaptureData => {
    const notes: CaptureNote[] = [...track.notes]
      .sort((a, b) => a.ticks - b.ticks || a.midi - b.midi)
      .map((note) => ({
        midi: note.midi,
        start: toSeconds(note.ticks),
        duration: Math.max(0, round(toSeconds(note.ticks + note.durationTicks) - toSeconds(note.ticks))),
        confidence: 1,
        velocity: Math.min(127, Math.max(1, Math.round(note.velocity * 127))),
      }))
    const pedal: [number, number][] = []
    let down: number | undefined
    for (const change of [...(track.controlChanges[64] ?? [])].sort((a, b) => a.ticks - b.ticks)) {
      if (change.value >= 0.5 && down === undefined) down = change.ticks
      else if (change.value < 0.5 && down !== undefined) {
        if (change.ticks > originTick) pedal.push([Math.max(0, toSeconds(down)), toSeconds(change.ticks)])
        down = undefined
      }
    }
    const end = Math.max(...notes.map((note) => note.start + note.duration), ...pedal.map(([, up]) => up))
    if (down !== undefined) pedal.push([Math.max(0, toSeconds(down)), Math.max(end, toSeconds(down))])
    const trackName = track.name.trim() || `piste ${index + 1}`
    const info: CaptureMidi = {
      from: 'file',
      name: tracks.length > 1 ? `${base} · ${trackName}` : base,
      ...(pedal.length > 0 ? { pedal } : {}),
      ...(written ? { time: { beats, beatType } } : {}),
    }
    return {
      kind: 'notes',
      duration: round(end),
      ...(written ? { click: { qpm, downbeat: 0 } } : {}),
      notes,
      midi: info,
    }
  })
  return { captures, written, warnings }
}

/**
 * A capture as a MIDI file (piano, one track): to keep a take for the corpus or open it elsewhere.
 * Times are kept in seconds; the tempo is the count-in's, else 120.
 */
export function captureToMidiFile(capture: Capture): Uint8Array {
  const midi = new Midi()
  midi.header.setTempo(capture.click?.qpm ?? 120)
  if (capture.midi?.time) {
    midi.header.timeSignatures.push({ ticks: 0, timeSignature: [capture.midi.time.beats, capture.midi.time.beatType] })
  }
  midi.header.update()
  midi.header.name = capture.midi?.name ?? capture.id
  const track = midi.addTrack()
  track.name = capture.midi?.name ?? capture.id
  for (const note of capture.notes) {
    track.addNote({
      midi: note.midi ?? 60,
      time: note.start,
      duration: Math.max(0.01, note.duration),
      velocity: (note.velocity ?? 80) / 127,
    })
  }
  for (const [down, up] of capture.midi?.pedal ?? []) {
    track.addCC({ number: 64, value: 1, time: down })
    track.addCC({ number: 64, value: 0, time: up })
  }
  return midi.toArray()
}
