/**
 * Onset detection by spectral flux: the rise of the log spectrum from one frame to the next, with an
 * adaptive threshold. Works on taps, claps, plucked or struck notes and sung syllables. The detector
 * is incremental, so that the recorder can follow the playing live and stop after a silence.
 */

export const FRAME_SIZE = 1024
export const HOP = 256
/** Width of the maximum filter over frequency (bins of 21.5 Hz at 22 050 Hz). */
const VIBRATO_BINS = 3
/** Flux always needed for an onset: beating partials of a held chord stay below it. */
const FLUX_FLOOR = 25

/** In-place radix-2 FFT of a complex signal (re, im), length a power of two. */
export function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1
    for (; j & bit; bit >>= 1) j ^= bit
    j ^= bit
    if (i < j) {
      ;[re[i], re[j]] = [re[j], re[i]]
      ;[im[i], im[j]] = [im[j], im[i]]
    }
  }
  for (let size = 2; size <= n; size <<= 1) {
    const angle = (-2 * Math.PI) / size
    const wr = Math.cos(angle)
    const wi = Math.sin(angle)
    for (let start = 0; start < n; start += size) {
      let cr = 1
      let ci = 0
      for (let k = 0; k < size / 2; k++) {
        const a = start + k
        const b = a + size / 2
        const tr = re[b] * cr - im[b] * ci
        const ti = re[b] * ci + im[b] * cr
        re[b] = re[a] - tr
        im[b] = im[a] - ti
        re[a] += tr
        im[a] += ti
        const next = cr * wr - ci * wi
        ci = cr * wi + ci * wr
        cr = next
      }
    }
  }
}

export interface DetectedOnset {
  /** Seconds from the start. */
  time: number
  /** Strength of the onset relative to the threshold, 0..1. */
  strength: number
  /** Loudest frame level within 50 ms of the onset, in dBFS: a tap and a rustle can have the same flux. */
  level: number
}

/** Frames after an onset whose level counts as its own. */
const ONSET_LEVEL_SECONDS = 0.05

export interface OnsetDetectorOptions {
  /** Threshold above the recent mean flux. */
  sensitivity?: number
  /** Minimum time between two onsets, in seconds. */
  minGap?: number
  /** Frames below this RMS level (dBFS) are silent and cannot start an onset. */
  silenceDb?: number
}

/** Incremental onset detector: push samples, read onsets and the level. */
export class OnsetDetector {
  readonly onsets: DetectedOnset[] = []
  /** RMS level of the last frame, in dBFS. */
  level = -120
  private readonly window = new Float64Array(FRAME_SIZE)
  private readonly buffer = new Float32Array(FRAME_SIZE)
  private filled = 0
  private frames = 0
  private previous: Float64Array | undefined
  private readonly history: number[] = []
  private readonly fluxes: number[] = []
  private lastOnset = -Infinity
  private previousLevel = -120
  private readonly sensitivity: number
  private readonly minGap: number
  private readonly silenceDb: number

  constructor(
    readonly sampleRate: number,
    options: OnsetDetectorOptions = {},
  ) {
    for (let i = 0; i < FRAME_SIZE; i++) this.window[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / FRAME_SIZE)
    this.sensitivity = options.sensitivity ?? 1.5
    this.minGap = options.minGap ?? 0.06
    this.silenceDb = options.silenceDb ?? -50
  }

  push(samples: Float32Array): void {
    let offset = 0
    while (offset < samples.length) {
      const count = Math.min(samples.length - offset, FRAME_SIZE - this.filled)
      this.buffer.set(samples.subarray(offset, offset + count), this.filled)
      this.filled += count
      offset += count
      if (this.filled === FRAME_SIZE) {
        this.frame()
        this.buffer.copyWithin(0, HOP)
        this.filled = FRAME_SIZE - HOP
      }
    }
  }

  private frame(): void {
    const re = new Float64Array(FRAME_SIZE)
    const im = new Float64Array(FRAME_SIZE)
    let energy = 0
    for (let i = 0; i < FRAME_SIZE; i++) {
      re[i] = this.buffer[i] * this.window[i]
      energy += this.buffer[i] * this.buffer[i]
    }
    this.level = 10 * Math.log10(energy / FRAME_SIZE + 1e-12)
    fft(re, im)
    const bins = FRAME_SIZE / 2
    const magnitude = new Float64Array(bins)
    for (let k = 0; k < bins; k++) magnitude[k] = Math.log1p(1000 * Math.hypot(re[k], im[k]))
    // SuperFlux: compare with the maximum of the neighbouring bins of the previous frame, so that a
    // vibrato (energy moving between close bins) does not look like a new note.
    let flux = 0
    if (this.previous) {
      for (let k = 1; k < bins; k++) {
        let reference = 0
        for (let j = Math.max(0, k - VIBRATO_BINS); j <= Math.min(bins - 1, k + VIBRATO_BINS); j++) {
          reference = Math.max(reference, this.previous[j])
        }
        flux += Math.max(0, magnitude[k] - reference)
      }
    }
    this.previous = magnitude
    // The frame is centred on its middle sample.
    const time = (this.frames * HOP + FRAME_SIZE / 2) / this.sampleRate
    this.frames += 1
    this.fluxes.push(flux)
    // A peak is confirmed one frame later: the previous frame is an onset when it is a local maximum
    // above the adaptive threshold (mean of the recent past, scaled).
    const n = this.fluxes.length
    if (n >= 3) {
      const candidate = this.fluxes[n - 2]
      const past = this.history.slice(-12)
      const mean = past.length ? past.reduce((a, b) => a + b, 0) / past.length : 0
      const threshold = mean * this.sensitivity + FLUX_FLOOR
      const peak = candidate > this.fluxes[n - 3] && candidate >= flux
      const peakTime = time - HOP / this.sampleRate
      if (peak && candidate > threshold && peakTime - this.lastOnset >= this.minGap && this.level > this.silenceDb) {
        this.onsets.push({
          time: peakTime,
          strength: Math.min(1, (candidate - threshold) / (threshold + 1)),
          level: Math.max(this.previousLevel, this.level),
        })
        this.lastOnset = peakTime
      }
      this.history.push(candidate)
    }
    const last = this.onsets.at(-1)
    if (last && time - last.time <= ONSET_LEVEL_SECONDS) last.level = Math.max(last.level, this.level)
    this.previousLevel = this.level
  }

  /** Seconds of audio analysed so far. */
  get time(): number {
    return (this.frames * HOP) / this.sampleRate
  }
}

/** A tap this far under the typical tap is a rustle, a bounce of the finger or the table ringing (dB). */
const QUIET_TAP_DB = 15

/**
 * The onsets of a tapped rhythm: those within `QUIET_TAP_DB` of the median onset level. André's taps on
 * a table were all within 7 dB of each other; the extra "taps" found between them were 20 to 30 dB under.
 */
export function loudOnsets(onsets: DetectedOnset[]): DetectedOnset[] {
  if (onsets.length < 3) return onsets
  const levels = onsets.map((onset) => onset.level).sort((a, b) => a - b)
  const median = levels[Math.floor(levels.length / 2)]
  return onsets.filter((onset) => onset.level >= median - QUIET_TAP_DB)
}

/** Onsets of a whole signal. */
export function detectOnsets(
  samples: Float32Array,
  sampleRate: number,
  options?: OnsetDetectorOptions,
): DetectedOnset[] {
  const detector = new OnsetDetector(sampleRate, options)
  detector.push(samples)
  // Flush the last frames with silence.
  detector.push(new Float32Array(FRAME_SIZE * 2))
  return detector.onsets
}
