/**
 * Analyzes a recorded take (WAV) with the app's pipeline under Node and prints what Basic Pitch heard,
 * what the cleaning kept, and what it dropped, to tune src/audio/postprocess.ts on real sound.
 *
 *   npx tsx .claude/skills/audio-take/analyze-take.ts <file.wav> [--kind notes|rhythm|auto] [--mono true|false|auto]
 *     [--count-in <qpm>]   (the take was recorded after the app's count-in: downbeat at PRE_ROLL)
 *     [--outputs <file.json>]   (the model's outputs: read from the file if it exists, else written to it;
 *                                Basic Pitch takes over a minute for a 40 s take, the cleaning a second)
 *     [--fixture <file.json>]   (writes what the cleaning reads: the model's notes, onsets, levels, floor;
 *                                see src/audio/takeFixture.ts, to tune src/audio/postprocess.ts in a test)
 *     [--about <text>]          (description stored in the fixture)
 *
 * Other formats than WAV (MP3, M4A…) are decoded by ffmpeg, which must be installed.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { analyzeRecording, type CaptureKind, noiseFloor, prepare, type Recording } from '../../../src/audio/analyze'
import { detectOnsets } from '../../../src/audio/onsets'
import { PRE_ROLL } from '../../../src/audio/input'
import { nodeModel } from '../../../src/audio/nodeModel'
import { ANALYSIS_RATE } from '../../../src/audio/resample'
import { frameLevels, toFixture } from '../../../src/audio/takeFixture'
import { evaluate, loadModel, type ModelOutputs, notesFromOutputs, type PitchNote } from '../../../src/audio/transcribe'
import { decodeWav } from '../../../src/audio/wav'

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    kind: { type: 'string', default: 'notes' },
    mono: { type: 'string', default: 'auto' },
    'count-in': { type: 'string', default: '' },
    outputs: { type: 'string', default: '' },
    fixture: { type: 'string', default: '' },
    about: { type: 'string', default: '' },
  },
})
const file = positionals[0]
if (!file) {
  console.error(
    'Usage: analyze-take.ts <file.wav|mp3> [--kind notes|rhythm|auto] [--mono true|false|auto] [--count-in qpm] [--outputs file.json] [--fixture file.json]',
  )
  process.exit(2)
}

const NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B']
const name = (midi: number) => `${NAMES[midi % 12]}${Math.floor(midi / 12) - 1}`
const s = (x: number) => x.toFixed(3).padStart(7)

/** A WAV file as it is; another format decoded to mono WAV at the analysis rate by ffmpeg. */
function readAudio(path: string): Uint8Array {
  if (/\.wav$/i.test(path)) return readFileSync(path)
  const result = spawnSync(
    'ffmpeg',
    ['-v', 'error', '-i', path, '-ac', '1', '-ar', String(ANALYSIS_RATE), '-f', 'wav', '-'],
    {
      maxBuffer: 1 << 30,
    },
  )
  if (result.status !== 0) throw new Error(`ffmpeg could not decode ${path}: ${result.stderr}`)
  return result.stdout
}

const { samples, sampleRate } = decodeWav(readAudio(file))
const qpm = Number(values['count-in'])
const recording: Recording = {
  samples,
  sampleRate,
  ...(qpm ? { click: { qpm, downbeat: PRE_ROLL } } : {}),
}
const audio = prepare(recording)
const floor = noiseFloor(audio, ANALYSIS_RATE)
console.log(
  `${file}: ${(samples.length / sampleRate).toFixed(2)} s at ${sampleRate} Hz, ` +
    `noise floor ${floor.toFixed(1)} dBFS after normalization`,
)

const cache = values.outputs
async function modelOutputs(prepared: Float32Array): Promise<ModelOutputs> {
  if (cache && existsSync(cache)) return JSON.parse(readFileSync(cache, 'utf8')) as ModelOutputs
  const outputs = await evaluate(await loadModel(nodeModel()), prepared)
  if (cache) writeFileSync(cache, JSON.stringify(outputs))
  return outputs
}
let raw: PitchNote[] = []
const capture = await analyzeRecording(recording, {
  kind: values.kind as CaptureKind,
  monophonic: values.mono === 'auto' ? 'auto' : values.mono === 'true',
  transcriber: async (prepared) => (raw = notesFromOutputs(await modelOutputs(prepared))),
})

if (raw.length > 0) {
  console.log(`\nBasic Pitch heard ${raw.length} notes (start s, duration s, amplitude, model's onset activation):`)
  for (const note of raw)
    console.log(
      `  ${name(note.midi).padEnd(4)} ${s(note.start)} ${s(note.duration)}  ${note.amplitude.toFixed(2)}` +
        `  onset ${(note.onset ?? 0).toFixed(2)}`,
    )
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
    console.log(
      `  ${name(note.midi).padEnd(4)} ${s(note.start)} ${s(note.duration)}  ${note.amplitude.toFixed(2)}` +
        `  onset ${(note.onset ?? 0).toFixed(2)}`,
    )
}

if (values.fixture) {
  const fixture = toFixture(
    values.about || `Take ${file}, analyzed by analyze-take.ts`,
    Math.round((samples.length / sampleRate) * 1000) / 1000,
    floor,
    frameLevels(audio, ANALYSIS_RATE),
    detectOnsets(audio, ANALYSIS_RATE),
    raw,
  )
  writeFileSync(values.fixture, JSON.stringify(fixture))
  console.log(`\nFixture written to ${values.fixture}: ${fixture.notes.length} notes, ${fixture.onsets.length} onsets`)
}
