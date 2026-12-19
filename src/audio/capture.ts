/**
 * In the app: from a recording to capture data, with Basic Pitch and TensorFlow.js, or Onsets & Frames
 * for the piano (setting `recording.transcription`), loaded on demand (only for pitched captures), and
 * kept for the next recordings.
 */
import { analyzeRecording, type CaptureKind, type Recording } from './analyze'
import type { PitchNote } from './transcribe'

/** Which network hears the notes: Basic Pitch (voice, any instrument) or Onsets & Frames (piano only). */
export type TranscriptionModel = 'basic-pitch' | 'onsets-frames'

async function transcriber(audio: Float32Array): Promise<PitchNote[]> {
  const [{ transcribePitches }, { browserModel }] = await Promise.all([import('./transcribe'), import('./model')])
  return transcribePitches(audio, browserModel)
}

async function piano(audio: Float32Array) {
  const { onsetsFrames } = await import('./oaf/oafClient')
  return (await onsetsFrames()).transcribe(audio)
}

/** Starts loading the model while the user plays, so that the transcription is quick afterwards. */
export function preloadTranscription(model: TranscriptionModel = 'basic-pitch'): void {
  const loading =
    model === 'onsets-frames'
      ? import('./oaf/oafClient').then(({ onsetsFrames }) => onsetsFrames())
      : Promise.all([import('./transcribe'), import('./model')]).then(([{ loadModel }, { browserModel }]) =>
          loadModel(browserModel),
        )
  loading.catch(() => {
    // Retried, with its error shown, when the recording is transcribed.
  })
}

export function transcribeRecording(
  recording: Recording,
  kind: CaptureKind,
  model: TranscriptionModel = 'basic-pitch',
) {
  return analyzeRecording(recording, { kind, transcriber, ...(model === 'onsets-frames' ? { piano } : {}) })
}

/** For the debug log: how the piano model ran (load time, threads, time of the last transcription). */
export async function transcriptionInfo(model: TranscriptionModel) {
  if (model !== 'onsets-frames') return undefined
  const { onsetsFramesInfo } = await import('./oaf/oafClient')
  return onsetsFramesInfo()
}
