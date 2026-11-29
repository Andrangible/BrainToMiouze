/** Global setup: writes the fake microphone file (the piano motif of the audio corpus, at 48 kHz). */
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { FAKE_MICROPHONE } from '../playwright.config'
import { synthesize } from '../src/audio/synth'
import { encodeWav } from '../src/audio/wav'
import { AUDIO_FIXTURES, fixtureCapture } from '../src/corpus/audio'

export default function writeFakeMicrophone(): void {
  mkdirSync(dirname(FAKE_MICROPHONE), { recursive: true })
  const motif = AUDIO_FIXTURES['piano-motif']
  const samples = synthesize(fixtureCapture('piano-motif'), { timbre: motif.timbre, sampleRate: 48000 })
  writeFileSync(FAKE_MICROPHONE, encodeWav(samples, 48000))
}
