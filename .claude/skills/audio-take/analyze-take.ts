/**
 * Analyzes a recorded take (WAV) with the app's pipeline under Node and prints what Basic Pitch heard,
 * what the cleaning kept, and what it dropped, to tune src/audio/postprocess.ts on real sound.
 *
 *   npx tsx .claude/skills/audio-take/analyze-take.ts <file.wav> [--kind notes|rhythm|auto] [--mono true|false|auto]
 *     [--count-in <qpm>]   (the take was recorded after the app's count-in: downbeat at PRE_ROLL)
 */
import { readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { analyzeRecording, type CaptureKind, noiseFloor, prepare, type Recording } from '../../../src/audio/analyze'
import { PRE_ROLL } from '../../../src/audio/input'
import { nodeModel } from '../../../src/audio/nodeModel'
import { ANALYSIS_RATE } from '../../../src/audio/resample'
import { type PitchNote, transcribePitches } from '../../../src/audio/transcribe'
import { decodeWav } from '../../../src/audio/wav'

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    kind: { type: 'string', default: 'notes' },
    mono: { type: 'string', default: 'auto' },
    'count-in': { type: 'string', default: '' },
  },
})
const file = positionals[0]
if (!file) {
  console.error(
    'Usage: analyze-take.ts <file.wav> [--kind notes|rhythm|auto] [--mono true|false|auto] [--count-in qpm]',
  )
  process.exit(2)
}

const NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B']
const name = (midi: number) => `${NAMES[midi % 12]}${Math.floor(midi / 12) - 1}`
const s = (x: number) => x.toFixed(3).padStart(7)

const { samples, sampleRate } = decodeWav(readFileSync(file))
const qpm = Number(values['count-in'])
const recording: Recording = {
  samples,
  sampleRate,
  ...(qpm ? { click: { qpm, downbeat: PRE_ROLL } } : {}),
}
const audio = prepare(recording)
console.log(
  `${file}: ${(samples.length / sampleRate).toFixed(2)} s at ${sampleRate} Hz, ` +
    `noise floor ${noiseFloor(audio, ANALYSIS_RATE).toFixed(1)} dBFS after normalization`,
)

const model = nodeModel()
let raw: PitchNote[] = []
const capture = await analyzeRecording(recording, {
  kind: values.kind as CaptureKind,
  monophonic: values.mono === 'auto' ? 'auto' : values.mono === 'true',
  transcriber: async (prepared) => (raw = await transcribePitches(prepared, model)),
})

if (raw.length > 0) {
  console.log(`\nBasic Pitch heard ${raw.length} notes (start s, duration s, amplitude):`)
  for (const note of raw)
    console.log(`  ${name(note.midi).padEnd(4)} ${s(note.start)} ${s(note.duration)}  ${note.amplitude.toFixed(2)}`)
}

console.log(
  `\nCapture: kind ${capture.kind}, ${capture.notes.length} notes, ${capture.ignored ?? 0} sounds dropped as noise`,
)
for (const note of capture.notes) {
  const pitch = note.midi === undefined ? 'tap' : name(note.midi)
  const alt = note.alt === undefined ? '' : `  or ${name(note.alt)}`
  console.log(
    `  ${pitch.padEnd(4)} ${s(note.start)} ${s(note.duration)}  confidence ${note.confidence.toFixed(2)}${alt}`,
  )
}

const kept = (note: PitchNote) =>
  capture.notes.some((c) => c.midi === note.midi && Math.abs(c.start - note.start) < 0.08)
const dropped = raw.filter((note) => !kept(note))
if (dropped.length > 0) {
  console.log(`\nNot kept as such (noise, harmonics, joined fragments or a second voice):`)
  for (const note of dropped)
    console.log(`  ${name(note.midi).padEnd(4)} ${s(note.start)} ${s(note.duration)}  ${note.amplitude.toFixed(2)}`)
}
