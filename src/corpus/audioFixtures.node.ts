/**
 * Audio fixtures under Node: synthesized (until real recordings replace them), then transcribed with
 * the same pipeline as the app (onsets, Basic Pitch, cleaning), so that the corpus measures the whole
 * chain. A real recording `corpus-audio/<name>.wav` is used instead when it exists.
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { analyzeRecording, type Recording } from '../audio/analyze'
import { nodeModel } from '../audio/model.node'
import { synthesize } from '../audio/synth'
import { transcribePitches } from '../audio/transcribe'
import { decodeWav } from '../audio/wav'
import type { CaptureData } from '../engine/model/types'
import { AUDIO_FIXTURES, fixtureCapture } from './audio'

/** Where real recordings go: `corpus-audio/<fixture>.wav`, with the count-in tempo in its name if any. */
export const RECORDINGS_DIR = 'corpus-audio'

export function fixtureRecording(
  name: string,
  sampleRate = 22050,
): Recording & { source: 'recording' | 'synthesized' } {
  const fixture = AUDIO_FIXTURES[name]
  const played = fixtureCapture(name)
  const file = join(RECORDINGS_DIR, `${name}.wav`)
  if (existsSync(file)) {
    const { samples, sampleRate: rate } = decodeWav(readFileSync(file))
    return { samples, sampleRate: rate, ...(played.click ? { click: played.click } : {}), source: 'recording' }
  }
  const samples = synthesize(played, { timbre: fixture.timbre, sampleRate })
  return { samples, sampleRate, ...(played.click ? { click: played.click } : {}), source: 'synthesized' }
}

let model: ReturnType<typeof nodeModel> | undefined

/** The capture the app would make of a fixture. */
export async function transcribedFixture(name: string): Promise<CaptureData> {
  model ??= nodeModel()
  const source = model
  const kind = AUDIO_FIXTURES[name].timbre === 'taps' ? 'rhythm' : 'notes'
  return analyzeRecording(fixtureRecording(name), {
    kind,
    transcriber: (audio) => transcribePitches(audio, source),
  })
}
