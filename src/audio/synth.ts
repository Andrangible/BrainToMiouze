/**
 * Deterministic test recordings, made from a capture written as music (see `performance`): a piano,
 * a sung voice with vibrato, a hummed voice, or taps on a table, with a little background noise.
 * They stand in for real recordings in the tests, the corpus and the fake microphone of the e2e tests.
 */
import type { CaptureData } from '../engine/model/types'

export type Timbre = 'piano' | 'voice' | 'hum' | 'taps'

export interface SynthOptions {
  timbre: Timbre
  sampleRate?: number
  /** Background noise level in dBFS (default -60). */
  noiseDb?: number
  seed?: number
  /** Silence added after the last note, in seconds (default 1). */
  tail?: number
  /** A real room: low rumble (dBFS), mains hum at 50 Hz (dBFS), and knocks (pedal, bench) at these times. */
  room?: { rumbleDb?: number; humDb?: number; knocks?: number[] }
}

function random(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const frequency = (midi: number) => 440 * 2 ** ((midi - 69) / 12)

/** Gain of a harmonic for each timbre (a rough spectral envelope). */
function harmonicGain(timbre: Timbre, harmonic: number, f0: number): number {
  const f = f0 * harmonic
  switch (timbre) {
    case 'piano':
      return 1 / harmonic ** 1.3
    case 'voice': {
      // Glottal source with two formants around 600 and 1200 Hz.
      const formant = (center: number, width: number) => Math.exp(-(((f - center) / width) ** 2))
      return (1 / harmonic) * (0.3 + formant(600, 300) + 0.6 * formant(1200, 400))
    }
    case 'hum':
      return harmonic === 1 ? 1 : 0.15 / harmonic ** 2
    case 'taps':
      return 0
  }
}

export function synthesize(capture: CaptureData, options: SynthOptions): Float32Array {
  const rate = options.sampleRate ?? 22050
  const end = Math.max(0, ...capture.notes.map((note) => note.start + note.duration)) + (options.tail ?? 1)
  const out = new Float32Array(Math.ceil(end * rate))
  const rand = random(options.seed ?? 1)
  const timbre = options.timbre

  capture.notes.forEach((note, index) => {
    const start = Math.floor(note.start * rate)
    if (timbre === 'taps' || note.midi === undefined) {
      // A knock: filtered noise with a fast decay.
      let low = 0
      for (let i = 0; i < 0.08 * rate && start + i < out.length; i++) {
        low += 0.35 * (rand() * 2 - 1 - low)
        out[start + i] += 0.8 * low * Math.exp(-i / (0.012 * rate))
      }
      return
    }
    const f0 = frequency(note.midi)
    // Release: the damper (piano) or the end of the breath, without a click.
    const release = timbre === 'piano' ? 0.25 : 0.15
    const length = Math.floor((note.duration + release) * rate)
    const attack = timbre === 'piano' ? 0.004 : timbre === 'voice' ? 0.05 : 0.08
    const harmonics: { n: number; gain: number; phase: number }[] = []
    for (let n = 1; n * f0 < rate / 2.2 && n <= 24; n++) {
      const gain = harmonicGain(timbre, n, f0)
      if (gain > 0.002) harmonics.push({ n, gain, phase: rand() * 2 * Math.PI })
    }
    const vibratoRate = 5.2 + (index % 3) * 0.3
    const vibratoDepth = timbre === 'voice' ? 0.012 : timbre === 'hum' ? 0.006 : 0
    let phase = 0
    for (let i = 0; i < length && start + i < out.length; i++) {
      const t = i / rate
      let envelope = Math.min(1, t / attack)
      if (timbre === 'piano') envelope *= Math.exp(-2.5 * t)
      if (t > note.duration) envelope *= Math.exp(-(t - note.duration) / (release / 5))
      // Vibrato starts after the attack, as in singing; the phase is integrated.
      const depth = vibratoDepth * Math.min(1, Math.max(0, (t - 0.15) / 0.2))
      phase += (2 * Math.PI * f0 * (1 + depth * Math.sin(2 * Math.PI * vibratoRate * t))) / rate
      let value = 0
      for (const h of harmonics) value += h.gain * Math.sin(h.n * phase + h.phase)
      out[start + i] += 0.25 * envelope * value
    }
  })

  const room = options.room
  if (room) {
    const rumble = 10 ** ((room.rumbleDb ?? -120) / 20)
    const hum = 10 ** ((room.humDb ?? -120) / 20)
    let low = 0
    for (let i = 0; i < out.length; i++) {
      const t = i / rate
      // Low-passed noise (traffic, ventilation) and a hum with its first harmonics.
      low += 0.02 * (rand() * 2 - 1 - low)
      out[i] += rumble * 8 * low
      out[i] +=
        hum *
        (Math.sin(2 * Math.PI * 50 * t) + 0.5 * Math.sin(2 * Math.PI * 100 * t) + 0.3 * Math.sin(2 * Math.PI * 150 * t))
    }
    for (const time of room.knocks ?? []) {
      // A dull knock: a decaying low tone with some noise.
      const start = Math.floor(time * rate)
      for (let i = 0; i < 0.25 * rate && start + i < out.length; i++) {
        const t = i / rate
        const envelope = Math.exp(-t / 0.05)
        out[start + i] +=
          0.12 * envelope * (Math.sin(2 * Math.PI * 65 * t) + 0.4 * (rand() * 2 - 1) * Math.exp(-t / 0.01))
      }
    }
  }
  const noise = 10 ** ((options.noiseDb ?? -60) / 20)
  let peak = 0
  for (let i = 0; i < out.length; i++) peak = Math.max(peak, Math.abs(out[i]))
  const gain = peak > 0.9 ? 0.9 / peak : 1
  for (let i = 0; i < out.length; i++) out[i] = out[i] * gain + noise * (rand() * 2 - 1)
  return out
}
