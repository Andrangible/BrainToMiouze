/**
 * Measures the audio transcription against the MIDI of the same performance (a take recorded by a
 * microphone and a MIDI keyboard at the same time): offset between the two, recall and precision of the
 * notes, and the errors sorted by kind (harmonics, an octave below, notes ringing heard again, notes
 * missed). To tune src/audio/postprocess.ts on real sound.
 *
 *   npx tsx scripts/compare-take.ts <take.wav|mp3|m4a> --ref <take.mid|project.btm|capture.json>
 *     [--capture c1]            (the MIDI capture of a project; default: the first one with velocities)
 *     [--outputs <file.json>]   (Basic Pitch's outputs, cached as by analyze-take.ts: the model takes
 *                                about two minutes for 90 s of sound, the cleaning a second)
 *     [--offset <seconds>]      (seconds the audio started before the MIDI; found if not given)
 *     [--list]                  (every error with its time in the MIDI take)
 *     [--model oaf]             (Onsets & Frames, the piano model, instead of Basic Pitch: a few seconds)
 *
 * The audio can also be a fixture written by `analyze-take.ts --fixture` (src/audio/takeFixture.ts):
 * then only the cleaning runs. A capture.json is a fixture of src/midi/fixtures ([midi, start, duration…]).
 * Audio other than WAV is decoded by ffmpeg. Times of a .mid count from its first note, as a MIDI capture.
 */
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { analyzeRecording } from '../src/audio/analyze'
import { nodeModel } from '../src/audio/nodeModel'
import { nodeOafSession, nodeTensor } from '../src/audio/oaf/node'
import { transcribePiano } from '../src/audio/oaf/run'
import { cleanNotesReport } from '../src/audio/postprocess'
import { ANALYSIS_RATE } from '../src/audio/resample'
import {
  compareTake,
  fixtureNotes,
  levelFromFrames,
  type TakeComparison,
  type TakeFixture,
  type TimedNote,
} from '../src/audio/takeFixture'
import { evaluate, loadModel, type ModelOutputs, notesFromOutputs, type PitchNote } from '../src/audio/transcribe'
import { decodeWav } from '../src/audio/wav'
import { parseProject } from '../src/project/format'

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    ref: { type: 'string', default: '' },
    capture: { type: 'string', default: '' },
    outputs: { type: 'string', default: '' },
    offset: { type: 'string', default: '' },
    list: { type: 'boolean', default: false },
    model: { type: 'string', default: 'basic-pitch' },
  },
})
const file = positionals[0]
if (!file || !values.ref) {
  console.error(
    'Usage: compare-take.ts <take.wav|mp3|fixture.json> --ref <take.mid|project.btm|capture.json> [--capture c1] [--outputs file.json] [--offset s] [--list] [--model oaf]',
  )
  process.exit(2)
}

const NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B']
const name = (midi: number) => `${NAMES[midi % 12]}${Math.floor(midi / 12) - 1}`
const percent = (value: number) => `${(value * 100).toFixed(1)} %`

function reference(path: string): TimedNote[] {
  const bytes = readFileSync(path)
  if (/\.mid$/i.test(path)) {
    // @tonejs/midi is CommonJS: under tsx, its named export is reached through require.
    const { Midi } = createRequire(import.meta.url)('@tonejs/midi') as typeof import('@tonejs/midi')
    const notes = new Midi(bytes).tracks.filter((track) => track.channel !== 9).flatMap((track) => track.notes)
    const first = Math.min(...notes.map((note) => note.time))
    return notes.map((note) => ({ midi: note.midi, start: note.time - first, duration: note.duration }))
  }
  const text = bytes.toString('utf8')
  if (/\.btm$/i.test(path)) {
    const captures = parseProject(text).session.score.captures ?? []
    const capture = values.capture
      ? captures.find((c) => c.id === values.capture)
      : captures.find((c) => c.notes.some((note) => note.velocity !== undefined))
    if (!capture) throw new Error(`No MIDI capture ${values.capture} in ${path}`)
    return capture.notes.filter((note) => note.midi !== undefined) as TimedNote[]
  }
  return (JSON.parse(text) as { notes: number[][] }).notes.map(([midi, start, duration]) => ({ midi, start, duration }))
}

/** A WAV file as it is; another format decoded to mono WAV at the analysis rate by ffmpeg. */
function readAudio(path: string): Uint8Array {
  if (/\.wav$/i.test(path)) return readFileSync(path)
  const args = ['-v', 'error', '-i', path, '-ac', '1', '-ar', String(ANALYSIS_RATE), '-f', 'wav', '-']
  const result = spawnSync('ffmpeg', args, { maxBuffer: 1 << 30 })
  if (result.status !== 0) throw new Error(`ffmpeg could not decode ${path}: ${result.stderr}`)
  return result.stdout
}

async function transcribe(path: string): Promise<{ raw: PitchNote[]; notes: TimedNote[] }> {
  if (/\.json$/i.test(path)) {
    const fixture = JSON.parse(readFileSync(path, 'utf8')) as TakeFixture
    const raw = fixtureNotes(fixture)
    const { notes } = cleanNotesReport(raw, {
      onsets: fixture.onsets.map(([time, strength]) => ({ time, strength })),
      level: levelFromFrames(fixture.levels),
      floor: fixture.floor,
      monophonic: 'auto',
    })
    return { raw, notes: notes as TimedNote[] }
  }
  if (values.model === 'oaf') {
    const capture = await analyzeRecording(decodeWav(readAudio(path)), {
      kind: 'notes',
      transcriber: () => Promise.reject(new Error('Basic Pitch is not used with --model oaf')),
      piano: async (audio) => transcribePiano(await nodeOafSession(), nodeTensor, audio),
    })
    // Onsets & Frames' notes are used as they come: the raw notes are the capture's.
    return { raw: capture.notes as TimedNote[] as PitchNote[], notes: capture.notes as TimedNote[] }
  }
  const cache = values.outputs
  let raw: PitchNote[] = []
  const capture = await analyzeRecording(decodeWav(readAudio(path)), {
    kind: 'notes',
    monophonic: 'auto',
    transcriber: async (prepared) => {
      let outputs: ModelOutputs
      if (cache && existsSync(cache)) outputs = JSON.parse(readFileSync(cache, 'utf8')) as ModelOutputs
      else {
        outputs = await evaluate(await loadModel(nodeModel()), prepared)
        if (cache) writeFileSync(cache, JSON.stringify(outputs))
      }
      return (raw = notesFromOutputs(outputs))
    },
  })
  return { raw, notes: capture.notes as TimedNote[] }
}

function report(label: string, count: number, comparison: TakeComparison) {
  console.log(
    `${label}: ${count} notes, recall ${percent(comparison.recall)}, precision ${percent(comparison.precision)}` +
      ` (${comparison.matched} matched)`,
  )
  for (const [title, groups] of [
    ['missed', comparison.missed],
    ['extra', comparison.extra],
  ] as const) {
    const kinds = Object.entries(groups).sort((a, b) => b[1].length - a[1].length)
    console.log(`  ${title}: ${kinds.map(([kind, notes]) => `${kind} ${notes.length}`).join(', ') || 'none'}`)
    if (values.list)
      for (const [kind, notes] of kinds)
        console.log(
          `    ${kind}: ${notes
            .map(
              (note) =>
                `${name(note.midi)}@${(title === 'extra' ? note.start - comparison.offset : note.start).toFixed(2)}`,
            )
            .join(' ')}`,
        )
  }
}

const ref = reference(values.ref)
const { raw, notes } = await transcribe(file)
const given = values.offset ? Number(values.offset) : undefined
const cleaned = compareTake(ref, notes, given)
console.log(`Reference: ${ref.length} notes; the audio starts ${cleaned.offset.toFixed(2)} s before the MIDI`)
if (values.model === 'oaf') report('Onsets & Frames', notes.length, cleaned)
else {
  report("Basic Pitch's notes", raw.length, compareTake(ref, raw, cleaned.offset))
  report('Capture (cleaned)', notes.length, cleaned)
}
