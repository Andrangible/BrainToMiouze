/**
 * From a recording to a capture: resampled to 22 050 Hz, onsets by spectral flux, pitches by Basic
 * Pitch. A tapped rhythm (few pitched notes for many onsets) becomes a rhythm capture. Deterministic:
 * the same audio always gives the same capture; the model never hears it.
 */
import type { CaptureData } from '../engine/model/types'
import { detectOnsets } from './onsets'
import { cleanNotes } from './postprocess'
import { ANALYSIS_RATE, resample } from './resample'
import type { PitchNote } from './transcribe'

export interface Recording {
  samples: Float32Array
  sampleRate: number
  /** Count-in before the recording: tempo and time of the downbeat in the recording (seconds). */
  click?: { qpm: number; downbeat: number }
}

/** Pitch transcription of 22 050 Hz mono audio (Basic Pitch, or a stand-in in tests). */
export type Transcriber = (audio: Float32Array) => Promise<PitchNote[]>

export type CaptureKind = 'notes' | 'rhythm' | 'auto'

export interface AnalyzeOptions {
  kind: CaptureKind
  transcriber: Transcriber
  monophonic?: boolean | 'auto'
}

/** Mono audio at the analysis rate, with its peak brought to 0.9 (quiet microphones). */
export function prepare(recording: Recording): Float32Array {
  const audio = Float32Array.from(resample(recording.samples, recording.sampleRate, ANALYSIS_RATE))
  let peak = 0
  for (const sample of audio) peak = Math.max(peak, Math.abs(sample))
  if (peak > 1e-4) for (let i = 0; i < audio.length; i++) audio[i] *= 0.9 / peak
  return audio
}

export async function analyzeRecording(recording: Recording, options: AnalyzeOptions): Promise<CaptureData> {
  const audio = prepare(recording)
  const duration = Math.round((recording.samples.length / recording.sampleRate) * 1000) / 1000
  const base = { duration, ...(recording.click ? { click: recording.click } : {}) }
  const onsets = detectOnsets(audio, ANALYSIS_RATE)
  const rhythm = (): CaptureData => ({
    kind: 'rhythm',
    ...base,
    notes: onsets.map((onset) => ({
      start: Math.round(onset.time * 1000) / 1000,
      duration: 0.05,
      confidence: Math.round(Math.max(0.5, onset.strength) * 100) / 100,
    })),
  })
  if (options.kind === 'rhythm') return rhythm()
  const level = (start: number, end: number) => {
    const from = Math.max(0, Math.floor(start * ANALYSIS_RATE))
    const to = Math.min(audio.length, Math.ceil(end * ANALYSIS_RATE))
    let energy = 0
    for (let i = from; i < to; i++) energy += audio[i] * audio[i]
    return 10 * Math.log10(energy / Math.max(1, to - from) + 1e-12)
  }
  const notes = cleanNotes(await options.transcriber(audio), { onsets, level, monophonic: options.monophonic })
  if (options.kind === 'auto' && onsets.length >= 2 && notes.length < 0.5 * onsets.length) return rhythm()
  return { kind: 'notes', ...base, notes }
}
