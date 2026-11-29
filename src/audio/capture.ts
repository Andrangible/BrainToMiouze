/**
 * In the app: from a recording to capture data, with Basic Pitch and TensorFlow.js loaded on demand
 * (only for pitched captures), and kept for the next recordings.
 */
import { analyzeRecording, type CaptureKind, type Recording } from './analyze'
import type { PitchNote } from './transcribe'

async function transcriber(audio: Float32Array): Promise<PitchNote[]> {
  const [{ transcribePitches }, { browserModel }] = await Promise.all([import('./transcribe'), import('./model')])
  return transcribePitches(audio, browserModel)
}

/** Starts loading the model while the user plays, so that the transcription is quick afterwards. */
export function preloadTranscription(): void {
  void Promise.all([import('./transcribe'), import('./model')])
    .then(([{ loadModel }, { browserModel }]) => loadModel(browserModel))
    .catch(() => {
      // Retried, with its error shown, when the recording is transcribed.
    })
}

export function transcribeRecording(recording: Recording, kind: CaptureKind) {
  return analyzeRecording(recording, { kind, transcriber })
}
