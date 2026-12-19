/**
 * Onsets & Frames (Magenta, Apache 2.0): a piano transcription network, converted to ONNX by
 * scripts/oaf-to-onnx.py. It hears struck piano notes, pedal and repeated notes included, better than
 * Basic Pitch (F 92 to 96 % against 83 to 85 % on four takes compared to their MIDI, `docs/journal.md`,
 * 17 to 19 Dec. 2026), and needs no cleaning of its notes. Piano only.
 *
 * Runs with any ONNX Runtime that follows onnxruntime-common (Web in the browser, Node in tests), in
 * chunks of 8 s with the LSTM states carried over: the same outputs as on the whole take, with a memory
 * that does not grow with its length (about 260 MB for 90 s at once).
 */
import { decodeNotes, OAF_PITCHES, type DecodeOptions, type OafOutputs } from './decode'
import { MEL_BINS, melFrames, melSpectrogram } from './mel'

/** The model file served with the app (public/models), named after its inputs and outputs. */
export const OAF_MODEL_FILE = 'onsets-frames-uni-v1.onnx'

const STATES = ['onsets_h', 'onsets_c', 'frame_h', 'frame_c'] as const
const STATE_SIZE = 384
/** Frames per run (about 8 s). */
const CHUNK = 256
/** Frames of context on each side of a chunk, for the convolutions (3 are enough). */
const CONTEXT = 8

/** What the runner needs of a tensor and a session (onnxruntime-common, either package). */
export interface OnnxTensor {
  data: unknown
}
export interface OnnxSession {
  run(feeds: Record<string, OnnxTensor>): Promise<Record<string, OnnxTensor>>
}
export type TensorFactory = (
  type: 'float32' | 'int64',
  data: Float32Array | BigInt64Array,
  dims: readonly number[],
) => OnnxTensor

/** Runs the network on a mel spectrogram (`frames × 229`), chunk by chunk. */
export async function runOnsetsFrames(
  session: OnnxSession,
  tensor: TensorFactory,
  mel: Float32Array,
  onProgress?: (done: number) => void,
): Promise<OafOutputs> {
  const count = mel.length / MEL_BINS
  const outputs: OafOutputs = {
    onsets: new Float32Array(count * OAF_PITCHES),
    frames: new Float32Array(count * OAF_PITCHES),
    velocities: new Float32Array(count * OAF_PITCHES),
  }
  let states = Object.fromEntries(
    STATES.map((name) => [name, tensor('float32', new Float32Array(STATE_SIZE), [1, 1, STATE_SIZE])]),
  )
  for (let start = 0; start < count; start += CHUNK) {
    const end = Math.min(count, start + CHUNK)
    const from = Math.max(0, start - CONTEXT)
    const to = Math.min(count, end + CONTEXT)
    const result = await session.run({
      mel: tensor('float32', mel.subarray(from * MEL_BINS, to * MEL_BINS), [1, to - from, MEL_BINS]),
      range: tensor('int64', BigInt64Array.from([BigInt(start - from), BigInt(end - from)]), [2]),
      ...states,
    })
    outputs.onsets.set(result.onsets_out.data as Float32Array, start * OAF_PITCHES)
    outputs.frames.set(result.frames_out.data as Float32Array, start * OAF_PITCHES)
    outputs.velocities.set(result.velocities.data as Float32Array, start * OAF_PITCHES)
    states = Object.fromEntries(STATES.map((name) => [name, result[`${name}_out`]]))
    onProgress?.(end / count)
  }
  return outputs
}

/** 16 kHz mono audio → piano notes (seconds), with magenta's thresholds. */
export async function transcribePiano(
  session: OnnxSession,
  tensor: TensorFactory,
  audio: Float32Array,
  options?: DecodeOptions & { onProgress?: (done: number) => void },
) {
  if (melFrames(audio.length) < 2) return []
  const outputs = await runOnsetsFrames(session, tensor, melSpectrogram(audio), options?.onProgress)
  return decodeNotes(outputs, options)
}
