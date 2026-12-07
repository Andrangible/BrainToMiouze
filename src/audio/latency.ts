/**
 * Round-trip latency of the count-in, measured on the recording itself: the microphone hears the
 * clicks it played, so the delay between a click's scheduled time and its arrival in the input is the
 * output latency plus the input latency, exactly the offset of a note played on the beat. Browsers
 * under-report it (Chrome on Windows gave 10 ms for about 120 ms heard), which wrote every note of a
 * count-in take a sixteenth late. With headphones the clicks are not heard: no measure.
 */

/** Frequencies of the clicks (`click` in input.ts): accented first beat, other beats. */
export const CLICK_HZ = [1760, 1320]
/** Longest round trip searched after each click, in seconds. */
const MAX_LAG = 0.35
/** Detection window and hop, in seconds. */
const WINDOW = 0.003
const STEP = 0.001
/** Rise of the click band over the quiet before the click, in dB. */
const RISE_DB = 15
/** Measures of different clicks must agree within this, in seconds. */
const SPREAD = 0.02

/** Energy at a frequency over a window (Goertzel). */
function goertzel(samples: Float32Array, from: number, length: number, frequency: number, rate: number): number {
  const coefficient = 2 * Math.cos((2 * Math.PI * frequency) / rate)
  let [s1, s2] = [0, 0]
  for (let i = from; i < from + length; i++) {
    const s = samples[i] + coefficient * s1 - s2
    s2 = s1
    s1 = s
  }
  return (s1 * s1 + s2 * s2 - coefficient * s1 * s2) / (length * length)
}

/** Delay of one click, in seconds, or undefined when it is not heard. */
function clickLag(samples: Float32Array, rate: number, at: number, frequency: number): number | undefined {
  const length = Math.round(WINDOW * rate)
  const step = Math.max(1, Math.round(STEP * rate))
  const energy = (from: number) => goertzel(samples, from, length, frequency, rate)
  // The quiet before the click: the median of the 80 ms before its scheduled time.
  const before: number[] = []
  for (let from = at - Math.round(0.08 * rate); from + length <= at; from += step) {
    if (from >= 0) before.push(energy(from))
  }
  if (before.length < 10) return undefined
  before.sort((a, b) => a - b)
  const quiet = before[Math.floor(before.length / 2)]
  const loud = Math.max(quiet * 10 ** (RISE_DB / 10), 1e-9)
  const end = Math.min(samples.length - length, at + Math.round(MAX_LAG * rate))
  for (let from = at; from <= end; from += step) {
    // The click starts within the window: count from its middle.
    if (energy(from) > loud) return (from + length / 2 - at) / rate
  }
  return undefined
}

/**
 * Round-trip latency from the count-in: `samples` start at frame `first` of the audio clock, `clicks`
 * are the frames where the clicks were scheduled (the first one accented). Undefined unless at least
 * two clicks are heard and agree.
 */
export function measureClickLatency(
  samples: Float32Array,
  rate: number,
  first: number,
  clicks: number[],
): number | undefined {
  const lags: number[] = []
  clicks.forEach((frame, k) => {
    const lag = clickLag(samples, rate, frame - first, CLICK_HZ[k === 0 ? 0 : 1])
    if (lag !== undefined) lags.push(lag)
  })
  if (lags.length < 2) return undefined
  lags.sort((a, b) => a - b)
  const median = lags[Math.floor(lags.length / 2)]
  const agree = lags.filter((lag) => Math.abs(lag - median) <= SPREAD / 2)
  if (agree.length < Math.max(2, Math.ceil(lags.length / 2))) return undefined
  return Math.round((agree.reduce((a, b) => a + b, 0) / agree.length) * 1000) / 1000
}
