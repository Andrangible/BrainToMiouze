/** Sample-rate conversion with a windowed-sinc filter (anti-aliasing when the rate goes down). */

/** Sample rate of the transcription model (Basic Pitch). */
export const ANALYSIS_RATE = 22050

const HALF_WIDTH = 16

export function resample(samples: Float32Array, from: number, to: number): Float32Array {
  if (from === to) return samples
  const ratio = to / from
  const length = Math.floor(samples.length * ratio)
  const output = new Float32Array(length)
  // Cut-off below the lower Nyquist frequency; the kernel widens accordingly when downsampling.
  const cutoff = Math.min(1, ratio) * 0.95
  const width = Math.ceil(HALF_WIDTH / Math.min(1, ratio))
  for (let i = 0; i < length; i++) {
    const center = i / ratio
    const first = Math.max(0, Math.ceil(center - width))
    const last = Math.min(samples.length - 1, Math.floor(center + width))
    let total = 0
    let weights = 0
    for (let j = first; j <= last; j++) {
      const x = j - center
      const sinc = x === 0 ? 1 : Math.sin(Math.PI * cutoff * x) / (Math.PI * cutoff * x)
      const window = 0.5 + 0.5 * Math.cos((Math.PI * x) / (width + 1))
      const weight = sinc * window
      total += samples[j] * weight
      weights += weight
    }
    output[i] = weights !== 0 ? total / weights : 0
  }
  return output
}
