/**
 * Pitch transcription with Spotify's Basic Pitch (Apache 2.0): a small neural network that turns 22 050 Hz
 * mono audio into notes, for voice and instruments, chords included. The inference follows
 * `@spotify/basic-pitch` (src/inference.ts), on the modular TensorFlow.js packages, with the tensors
 * released after use; its note extraction (toMidi) is used as is.
 *
 * This module is loaded on demand: TensorFlow.js weighs about as much as the rest of the app.
 */
import { addPitchBendsToNoteEvents, noteFramesToTime, outputToNotesPoly } from './basicPitchNotes'
import * as tf from '@tensorflow/tfjs-core'
import '@tensorflow/tfjs-backend-cpu'
import '@tensorflow/tfjs-backend-webgl'
import { type GraphModel, loadGraphModel } from '@tensorflow/tfjs-converter'
import { ANALYSIS_RATE } from './resample'

/** A note found by the model. Times in seconds; pitch bends in thirds of a semitone. */
export interface PitchNote {
  midi: number
  start: number
  duration: number
  /** 0..1, from the model's note activations. */
  amplitude: number
  /**
   * 0..1, the model's onset activation at the start of the note: high when it heard the note struck
   * (a repeated piano note under the pedal), low for a note found by its sustain alone.
   */
  onset?: number
  bends?: number[]
}

// Constants of Basic Pitch (basic_pitch/constants.py).
const FFT_HOP = 256
const ANNOTATIONS_FPS = Math.floor(ANALYSIS_RATE / FFT_HOP)
const AUDIO_N_SAMPLES = ANALYSIS_RATE * 2 - FFT_HOP
const N_OVERLAPPING_FRAMES = 30
const N_OVERLAP_OVER_2 = Math.floor(N_OVERLAPPING_FRAMES / 2)
const OVERLAP_LENGTH_FRAMES = N_OVERLAPPING_FRAMES * FFT_HOP
const HOP_SIZE = AUDIO_N_SAMPLES - OVERLAP_LENGTH_FRAMES

/** How the model files are found: by URL in the browser, from memory in Node. */
export type ModelSource = { url: string; weights: string } | { artifacts: tf.io.ModelArtifacts }

let backendReady: Promise<string> | undefined

/** WebGL when the browser has it, otherwise the CPU (Node, tests). */
async function ensureBackend(): Promise<string> {
  backendReady ??= (async () => {
    const hasWebgl = typeof document !== 'undefined' || typeof OffscreenCanvas !== 'undefined'
    if (hasWebgl) {
      try {
        if (await tf.setBackend('webgl')) {
          await tf.ready()
          return 'webgl'
        }
      } catch {
        // Fall back to the CPU below.
      }
    }
    await tf.setBackend('cpu')
    await tf.ready()
    return 'cpu'
  })()
  return backendReady
}

const models = new Map<string, Promise<GraphModel>>()

export function loadModel(source: ModelSource): Promise<GraphModel> {
  const key = 'url' in source ? source.url : 'memory'
  let model = models.get(key)
  if (!model) {
    model = ensureBackend().then(() =>
      'url' in source
        ? loadGraphModel(source.url, { weightUrlConverter: async () => source.weights })
        : loadGraphModel(tf.io.fromMemory(source.artifacts)),
    )
    models.set(key, model)
    model.catch(() => models.delete(key))
  }
  return model
}

/** Runs the model over the audio in overlapping 2-second windows and returns its three outputs. */
export async function evaluate(model: GraphModel, audio: Float32Array): Promise<ModelOutputs> {
  const framed = tf.tidy(() => {
    const padded = tf.concat1d([tf.zeros([Math.floor(OVERLAP_LENGTH_FRAMES / 2)], 'float32'), tf.tensor1d(audio)])
    return tf.expandDims(tf.signal.frame(padded, AUDIO_N_SAMPLES, HOP_SIZE, true, 0), -1) as tf.Tensor3D
  })
  const total = Math.floor(audio.length * (ANNOTATIONS_FPS / ANALYSIS_RATE))
  const result = { frames: [] as number[][], onsets: [] as number[][], contours: [] as number[][] }
  try {
    for (let i = 0; i < framed.shape[0] && result.frames.length < total; i++) {
      const outputs = tf.tidy(() => {
        const batch = tf.slice(framed, i, 1)
        const [frames, onsets, contours] = model.execute(batch, [
          'Identity_1',
          'Identity_2',
          'Identity',
        ]) as tf.Tensor3D[]
        // Chained tensor methods are not registered with the modular packages: functional ops only.
        const unwrap = (output: tf.Tensor3D) => {
          const inner = tf.slice(output, [0, N_OVERLAP_OVER_2, 0], [-1, output.shape[1] - 2 * N_OVERLAP_OVER_2, -1])
          const rows = Math.min(inner.shape[0] * inner.shape[1], total - result.frames.length)
          return tf.slice(tf.reshape(inner, [inner.shape[0] * inner.shape[1], inner.shape[2]]), [0, 0], [rows, -1])
        }
        return [unwrap(frames), unwrap(onsets), unwrap(contours)]
      })
      const [frames, onsets, contours] = await Promise.all(
        outputs.map((tensor) => tensor.array() as Promise<number[][]>),
      )
      outputs.forEach((tensor) => tensor.dispose())
      result.frames.push(...frames)
      result.onsets.push(...onsets)
      result.contours.push(...contours)
    }
  } finally {
    framed.dispose()
  }
  return result
}

/** The three outputs of the model, frame by frame (86 frames per second, 88 piano keys). */
export interface ModelOutputs {
  frames: number[][]
  onsets: number[][]
  contours: number[][]
}

/** Lowest MIDI note of the model's outputs (Basic Pitch's MIDI_OFFSET). */
const MIDI_OFFSET = 21
/** Frames around a note's start where its onset activation is read (before, after). */
const ONSET_FRAMES: [number, number] = [2, 3]

/** Notes from the model's outputs: Basic Pitch's note extraction with its default thresholds. */
export function notesFromOutputs({ frames, onsets, contours }: ModelOutputs): PitchNote[] {
  if (frames.length === 0) return []
  const onsetAt = (startFrame: number, midi: number) => {
    let peak = 0
    for (let i = Math.max(0, startFrame - ONSET_FRAMES[0]); i <= startFrame + ONSET_FRAMES[1] && i < onsets.length; i++)
      peak = Math.max(peak, onsets[i][midi - MIDI_OFFSET] ?? 0)
    return Math.round(peak * 100) / 100
  }
  // Thresholds of Basic Pitch's defaults; notes shorter than 11 frames (128 ms) are dropped.
  const events = addPitchBendsToNoteEvents(
    contours,
    outputToNotesPoly(frames, onsets, 0.5, 0.3, 11, true, null, null, true, 11),
  )
  const timed = noteFramesToTime(events)
  return timed
    .map((note, i) => ({
      midi: note.pitchMidi,
      start: note.startTimeSeconds,
      duration: note.durationSeconds,
      amplitude: note.amplitude,
      onset: onsetAt(events[i].startFrame, note.pitchMidi),
      ...(note.pitchBends ? { bends: note.pitchBends } : {}),
    }))
    .sort((a, b) => a.start - b.start || a.midi - b.midi)
}

/** Notes of a 22 050 Hz mono signal. */
export async function transcribePitches(audio: Float32Array, source: ModelSource): Promise<PitchNote[]> {
  const model = await loadModel(source)
  return notesFromOutputs(await evaluate(model, audio))
}

/** The backend in use, for diagnostics. */
export const backendName = () => ensureBackend()
