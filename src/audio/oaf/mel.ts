/**
 * The log mel spectrogram that Onsets & Frames reads: 16 kHz mono, FFT of 2048, hop of 512 (32 ms),
 * 229 mel bands from 30 Hz to 8 kHz, power in dB with an 80 dB range below each frame's loudest band.
 *
 * Port of @magenta/music 1.23.1 (src/core/audio_utils.ts and src/transcription/audio_utils.ts,
 * Apache 2.0, © Google LLC), with its quirks kept so that the model reads what it was trained on: the
 * symmetric Hann window, the reflection padding of half a window, the Slaney-like filters normalised by
 * their width, and the 80 dB range taken per frame (not over the whole spectrogram).
 */
import { fft } from '../onsets'

export const OAF_RATE = 16000
export const OAF_HOP = 512
export const MEL_BINS = 229
const N_FFT = 2048
const F_MIN = 30
const AMIN = 1e-10
const TOP_DB = 80

/** Seconds per spectrogram frame. */
export const FRAME_SECONDS = OAF_HOP / OAF_RATE

interface Band {
  first: number
  weights: Float64Array
}

let bands: Band[] | undefined

/** The mel filters, kept as their non-zero part (each band covers a few FFT bins). */
function melBands(): Band[] {
  if (bands) return bands
  const bins = N_FFT / 2 + 1
  const hzToMel = (hz: number) => 1125 * Math.log(1 + hz / 700)
  const melToHz = (mel: number) => 700 * (Math.exp(mel / 1125) - 1)
  const fftFreqs = Array.from({ length: bins }, (_, i) => ((OAF_RATE / 2) * i) / (bins - 1))
  const melMin = hzToMel(F_MIN)
  const melMax = hzToMel(OAF_RATE / 2)
  const melFreqs = Array.from({ length: MEL_BINS + 2 }, (_, i) =>
    melToHz(melMin + ((melMax - melMin) * i) / (MEL_BINS + 1)),
  )
  bands = []
  for (let m = 0; m < MEL_BINS; m++) {
    const [low, center, high] = [melFreqs[m], melFreqs[m + 1], melFreqs[m + 2]]
    const norm = 2 / (high - low)
    const weights: number[] = []
    let first = -1
    for (let j = 0; j < bins; j++) {
      const lower = (fftFreqs[j] - low) / (center - low)
      const upper = (high - fftFreqs[j]) / (high - center)
      const weight = Math.max(0, Math.min(lower, upper))
      if (weight > 0) {
        if (first < 0) first = j
        weights[j - first] = weight * norm
      } else if (first >= 0) break
    }
    bands.push({ first: Math.max(0, first), weights: Float64Array.from(weights, (w) => w ?? 0) })
  }
  return bands
}

/** Number of spectrogram frames for this many samples. */
export function melFrames(samples: number): number {
  return Math.floor(samples / OAF_HOP) + 1
}

/** The log mel spectrogram of 16 kHz mono audio: `frames × 229` values, frame after frame. */
export function melSpectrogram(audio: Float32Array): Float32Array {
  const filters = melBands()
  const pad = N_FFT / 2
  // Reflection padding of half a window on each side (magenta's padReflect).
  const padded = new Float32Array(audio.length + 2 * pad)
  padded.set(audio, pad)
  for (let i = 0; i < pad; i++) {
    padded[i] = padded[2 * pad - i]
    padded[padded.length - i - 1] = padded[padded.length - 2 * pad + i - 1]
  }
  const frames = melFrames(audio.length)
  const window = Float64Array.from({ length: N_FFT }, (_, i) => 0.5 * (1 - Math.cos((2 * Math.PI * i) / (N_FFT - 1))))
  const out = new Float32Array(frames * MEL_BINS)
  const re = new Float64Array(N_FFT)
  const im = new Float64Array(N_FFT)
  const power = new Float64Array(N_FFT / 2 + 1)
  for (let f = 0; f < frames; f++) {
    const start = f * OAF_HOP
    for (let i = 0; i < N_FFT; i++) {
      re[i] = (padded[start + i] ?? 0) * window[i]
      im[i] = 0
    }
    fft(re, im)
    for (let k = 0; k < power.length; k++) power[k] = re[k] * re[k] + im[k] * im[k]
    let loudest = -Infinity
    const row = f * MEL_BINS
    for (let m = 0; m < MEL_BINS; m++) {
      const { first, weights } = filters[m]
      let sum = 0
      for (let j = 0; j < weights.length; j++) sum += power[first + j] * weights[j]
      const db = 10 * Math.log10(Math.max(AMIN, sum))
      out[row + m] = db
      loudest = Math.max(loudest, db)
    }
    for (let m = 0; m < MEL_BINS; m++) out[row + m] = Math.max(out[row + m], loudest - TOP_DB)
  }
  return out
}
