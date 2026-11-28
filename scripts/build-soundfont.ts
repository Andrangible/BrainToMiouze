/**
 * Builds the sound bank of the control playback: GeneralUser GS (S. Christian Collins), trimmed to
 * the General MIDI programs of the engine's instruments. Compressed (Ogg Vorbis) samples are kept
 * as they are, so the result stays small enough for the PWA cache.
 *
 *   npm run build:soundfont -- <GeneralUserGS.sf3> [output]
 *
 * Source used for public/sounds/orchestra.sf3: the SF3 conversion published with SpessaSynth,
 * https://raw.githubusercontent.com/spessasus/SpessaSynth/master/soundfonts/GeneralUserGS.sf3
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { BasicSoundBank, SoundBankLoader } from 'spessasynth_core'
import { INSTRUMENTS } from '../src/engine/model/instruments'

const [input, output = 'public/sounds/orchestra.sf3'] = process.argv.slice(2)
if (!input) {
  console.error('Usage: npm run build:soundfont -- <GeneralUserGS.sf3> [output]')
  process.exit(1)
}

await BasicSoundBank.ready
const source = readFileSync(input)
const bank = SoundBankLoader.fromArrayBuffer(
  source.buffer.slice(source.byteOffset, source.byteOffset + source.byteLength),
)
const info = bank.soundBankInfo
console.log(`${input}: ${info.name} (${info.version.major}.${info.version.minor}), ${bank.presets.length} presets`)

const programs = new Set(Object.values(INSTRUMENTS).map((instrument) => instrument.midiProgram - 1))
const kept = bank.presets.filter(
  (preset) => preset.bankMSB === 0 && preset.bankLSB === 0 && !preset.isDrum && programs.has(preset.program),
)
for (const program of programs) {
  if (!kept.some((preset) => preset.program === program)) throw new Error(`No preset for GM program ${program + 1}`)
}
for (const preset of [...bank.presets]) if (!kept.includes(preset)) bank.deletePreset(preset)
bank.removeUnusedElements()

bank.soundBankInfo.name = 'BrainToMiouze orchestra (GeneralUser GS)'
bank.soundBankInfo.comment =
  'Trimmed from GeneralUser GS by S. Christian Collins (https://www.schristiancollins.com/generaluser), ' +
  'License v2.0: free to use and modify in software projects. Presets: ' +
  kept.map((preset) => `${preset.program + 1} ${preset.name}`).join(', ')

const written = new Uint8Array(bank.writeSF2())
writeFileSync(output, written)
console.log(
  `${output}: ${kept.length} presets, ${bank.instruments.length} instruments, ${bank.samples.length} samples, ` +
    `${(written.byteLength / 1024).toFixed(0)} KB (source ${(source.byteLength / 1024).toFixed(0)} KB)`,
)
