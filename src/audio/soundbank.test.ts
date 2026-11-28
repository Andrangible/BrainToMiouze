import { readFileSync } from 'node:fs'
import {
  BasicMIDI,
  BasicSoundBank,
  SoundBankLoader,
  SpessaSynthProcessor,
  SpessaSynthSequencer,
} from 'spessasynth_core'
import { describe, expect, it } from 'vitest'
import { addStaff, createScore, note, writeMeasure } from '../engine/build'
import { toMidi } from '../engine/export/midi'
import { INSTRUMENTS } from '../engine/model/instruments'

const RATE = 22050

/** Renders a MIDI file offline with the app's sound bank, as the player does in the browser. */
async function render(midiBytes: Uint8Array): Promise<Float32Array> {
  await BasicSoundBank.ready
  const file = readFileSync('public/sounds/orchestra.sf3')
  const bank = SoundBankLoader.fromArrayBuffer(file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength))
  const midi = BasicMIDI.fromArrayBuffer(midiBytes.slice().buffer)
  const synth = new SpessaSynthProcessor(RATE)
  await synth.ready
  synth.soundBankManager.addSoundBank(bank, 'main')
  const sequencer = new SpessaSynthSequencer(synth)
  sequencer.loadNewSongList([midi])
  sequencer.play()
  const total = Math.ceil((midi.duration + 0.5) * RATE)
  const left = new Float32Array(total)
  const right = new Float32Array(total)
  for (let done = 0; done < total; done += 128) {
    sequencer.processTick()
    synth.process(left, right, done, Math.min(128, total - done))
  }
  return left.map((sample, i) => (sample + right[i]) / 2)
}

function rms(samples: Float32Array, from: number, to: number): number {
  const slice = samples.subarray(Math.round(from * RATE), Math.round(to * RATE))
  return Math.sqrt(slice.reduce((sum, value) => sum + value * value, 0) / slice.length)
}

describe('sound bank', () => {
  it('has a sound for every instrument of the engine', async () => {
    const keys = Object.keys(INSTRUMENTS)
    const score = createScore({
      title: 'Instruments',
      key: { fifths: 0, mode: 'major' },
      time: { beats: 4, beatType: 4 },
      measureCount: keys.length,
    })
    // One instrument per measure, on its central note: at tempo 120 a measure lasts 2 s.
    keys.forEach((key, index) => {
      const staff = addStaff(score, key)
      writeMeasure(score, staff, index + 1, [note(INSTRUMENTS[key as keyof typeof INSTRUMENTS].center, 'whole')])
    })
    const audio = await render(toMidi(score, { tempo: 120 }))
    keys.forEach((key, index) => {
      expect(rms(audio, index * 2 + 0.2, index * 2 + 1.5), key).toBeGreaterThan(0.005)
    })
    expect(rms(audio, keys.length * 2 + 0.3, keys.length * 2 + 0.5)).toBeLessThan(0.005)
  })
})
