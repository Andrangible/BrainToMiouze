/**
 * Microphone recording for captures, behind `AudioInput` (like `SpeechInput`): getUserMedia without
 * the voice processing that spoils music (echo cancellation, noise suppression, automatic gain), an
 * AudioWorklet that copies the samples, an optional count-in, and an automatic end after a silence.
 * The rest of the app only sees recordings.
 */
import { holdScreen } from './wakeLock'
import type { Recording } from './analyze'
import { heardTime, type OutputStamp, outputRunning } from './beat'
import { MAX_LAG, measureClickLatency } from './latency'
import { DEFAULT_MONITOR, type MonitorOptions, type MonitorStatus, RecordingMonitor } from './monitor'

export interface RecordingProgress extends MonitorStatus {
  phase: 'count-in' | 'recording'
}

/**
 * When the clicks of a count-in are heard, on the page's clock: the first click at `start`
 * (`performance.now()` milliseconds), then one beat every `beatMs`, `beats` to a measure. The visual
 * beat marker follows it during the count-in and the recording, with or without audible clicks.
 */
export interface BeatClock {
  start: number
  beatMs: number
  beats: number
}

export interface RecordOptions {
  /** Clicks before the recording: one measure at this tempo (quarter notes per minute). */
  countIn?: { qpm: number; beats: number }
  /** Clicks go on during the recording (with headphones: the microphone would hear them). */
  metronome?: boolean
  monitor?: Partial<MonitorOptions>
  /** Called once the count-in is scheduled. */
  onBeatClock?: (clock: BeatClock) => void
  onProgress?: (progress: RecordingProgress) => void
}

export interface RecordingHandle {
  /** The recording, or undefined when cancelled or when nothing was played. */
  readonly done: Promise<Recording | undefined>
  /** Why there is no recording: "nothing" heard, "cancelled", or an error message in French. */
  readonly reason?: string
  /** Stops now and keeps what was played. */
  finish(): void
  /** Stops now and keeps nothing. */
  cancel(): void
}

export interface AudioInput {
  start(options?: RecordOptions): RecordingHandle
}

/** Copies the input samples to the main thread, 2048 at a time, with the frame of the first one. */
const WORKLET = `
class BtmRecorder extends AudioWorkletProcessor {
  constructor() {
    super()
    this.buffer = new Float32Array(2048)
    this.filled = 0
    this.first = 0
  }
  process(inputs) {
    const input = inputs[0] && inputs[0][0]
    if (input) {
      if (this.filled === 0) this.first = currentFrame
      this.buffer.set(input, this.filled)
      this.filled += input.length
      if (this.filled + 128 > this.buffer.length) {
        this.port.postMessage({ frame: this.first, samples: this.buffer.slice(0, this.filled) })
        this.filled = 0
      }
    }
    return true
  }
}
registerProcessor('btm-recorder', BtmRecorder)
`

/** Time kept before the downbeat of a count-in, for notes played slightly early (seconds). */
export const PRE_ROLL = 0.25

const ERRORS: Record<string, string> = {
  NotAllowedError: 'Micro refusé : autorisez-le pour ce site dans le navigateur.',
  SecurityError: 'Micro refusé : autorisez-le pour ce site dans le navigateur.',
  NotFoundError: 'Aucun micro trouvé.',
  NotReadableError: 'Le micro est utilisé par une autre application.',
}

interface Scope {
  navigator?: { mediaDevices?: { getUserMedia?: (constraints: MediaStreamConstraints) => Promise<MediaStream> } }
  AudioContext?: typeof AudioContext
  AudioWorkletNode?: typeof AudioWorkletNode
}

export function webAudioInput(scope: object = globalThis): AudioInput | undefined {
  const global = scope as Scope
  const mediaDevices = global.navigator?.mediaDevices
  if (!mediaDevices?.getUserMedia || !global.AudioContext || !global.AudioWorkletNode) return undefined
  const Context = global.AudioContext
  const WorkletNode = global.AudioWorkletNode

  return {
    start(options: RecordOptions = {}): RecordingHandle {
      // Changed by finish() and cancel() while the recording runs.
      const status: { value: 'running' | 'finish' | 'cancel' } = { value: 'running' }
      const cancelled = () => status.value === 'cancel'
      let wake: (() => void) | undefined
      const handle: { reason?: string; finish(): void; cancel(): void; done: Promise<Recording | undefined> } = {
        finish: () => {
          if (status.value === 'running') status.value = 'finish'
          wake?.()
        },
        cancel: () => {
          status.value = 'cancel'
          handle.reason = 'cancelled'
          wake?.()
        },
        done: Promise.resolve(undefined),
      }

      handle.done = (async (): Promise<Recording | undefined> => {
        let stream: MediaStream | undefined
        let context: AudioContext | undefined
        let resync: ReturnType<typeof setInterval> | undefined
        let clockStart: number | undefined
        let lastStart: number | undefined
        const releaseScreen = holdScreen(scope)
        try {
          stream = await mediaDevices.getUserMedia!({
            audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 },
          })
          if (cancelled()) return undefined
          context = new Context()
          await context.resume()
          const url = URL.createObjectURL(new Blob([WORKLET], { type: 'application/javascript' }))
          await context.audioWorklet.addModule(url)
          URL.revokeObjectURL(url)
          const source = context.createMediaStreamSource(stream)
          const node = new WorkletNode(context, 'btm-recorder')
          const silent = context.createGain()
          silent.gain.value = 0
          source.connect(node).connect(silent).connect(context.destination)
          keepOutputAwake(context)

          // A sound card just woken up plays nothing for a while although the context's clock runs: clicks
          // scheduled then were heard late, after the beat marker (André, first take after a while).
          const outputWait = options.countIn ? await waitForOutput(context) : 0
          if (cancelled()) return undefined

          // Count-in: clicks scheduled on the audio clock; the recording keeps a little before the downbeat.
          const rate = context.sampleRate
          const beat = options.countIn ? 60 / options.countIn.qpm : 0
          const clickStart = context.currentTime + 0.15
          const downbeat = clickStart + (options.countIn ? options.countIn.beats * beat : 0)
          // What the browser says; often far too little (10 ms reported for about 120 ms heard on Windows).
          // `latency` (input) is in Chrome's track settings but not yet in the DOM types.
          const settings = stream.getAudioTracks()[0]?.getSettings?.() as { latency?: number } | undefined
          const inputLatency = settings?.latency
          const reported =
            (context.outputLatency || 0) +
            (context.baseLatency || 0) +
            (typeof inputLatency === 'number' && Number.isFinite(inputLatency) ? inputLatency : 0)
          if (options.countIn) {
            const clicks = options.metronome ? options.countIn.beats + 120 : options.countIn.beats
            for (let k = 0; k < clicks; k++) click(context, clickStart + k * beat, k % options.countIn.beats === 0)
            // The marker flashes when a click is heard: the first click on the page's clock, read again while
            // recording, as the output timestamp becomes known or the sound card drifts.
            const beats = options.countIn.beats
            const audio = context
            const sync = () => {
              const start = heardTime(clickStart, outputStamp(audio), {
                currentTime: audio.currentTime,
                now: performance.now(),
                outputLatency: audio.outputLatency || 0,
              })
              clockStart ??= start
              if (lastStart !== undefined && Math.abs(start - lastStart) < 4) return
              lastStart = start
              options.onBeatClock?.({ start, beatMs: beat * 1000, beats })
            }
            sync()
            resync = setInterval(sync, 250)
          }
          const keepFrom = options.countIn ? Math.round((downbeat - PRE_ROLL) * rate) : 0
          // The count-in as the microphone heard it, to measure the real latency on its clicks.
          const clickFrames = options.countIn
            ? Array.from({ length: options.countIn.beats }, (_, k) => Math.round((clickStart + k * beat) * rate))
            : []
          const heardUntil = Math.round((downbeat + MAX_LAG + 0.1) * rate)
          const heard: Float32Array[] = []
          let heardFrom: number | undefined

          const monitor = new RecordingMonitor(rate, { ...DEFAULT_MONITOR, ...options.monitor })
          const chunks: Float32Array[] = []
          let kept = 0
          // Against the page's clock: the first kept sample, the frames filled with silence, the last block.
          let startedAt: number | undefined
          let nextFrame: number | undefined
          let filled = 0
          let lastArrival = 0
          node.port.onmessage = (event: MessageEvent<{ frame: number; samples: Float32Array }>) => {
            const arrival = performance.now()
            const { frame } = event.data
            let { samples } = event.data
            // Frames the worklet never saw (no input for a while) become silence, to keep the timing.
            if (nextFrame !== undefined && frame > nextFrame && kept > 0) {
              const gap = Math.min(frame - nextFrame, rate * 10)
              const padded = new Float32Array(gap + samples.length)
              padded.set(samples, gap)
              filled += gap
              samples = padded
            }
            nextFrame = frame + event.data.samples.length
            const blockStart = frame + event.data.samples.length - samples.length
            if (clickFrames.length > 0 && blockStart < heardUntil) {
              heardFrom ??= blockStart
              heard.push(samples.slice())
            }
            const skip = Math.max(0, keepFrom - blockStart)
            if (skip >= samples.length) {
              options.onProgress?.({ ...monitor.status, phase: 'count-in' })
              return
            }
            const part = samples.subarray(skip)
            startedAt ??= arrival - (part.length / rate) * 1000
            lastArrival = arrival
            chunks.push(part.slice())
            kept += part.length
            monitor.push(part)
            options.onProgress?.({ ...monitor.status, phase: 'recording' })
            const decision = monitor.decide()
            if (decision === 'finish') handle.finish()
            if (decision === 'nothing') {
              handle.reason = 'nothing'
              status.value = 'cancel'
              wake?.()
            }
          }

          await new Promise<void>((resolve) => {
            wake = resolve
            if (status.value !== 'running') resolve()
          })
          node.port.onmessage = null
          clearInterval(resync)
          if (cancelled() || kept === 0) return undefined
          const samples = concat(chunks, kept)
          const end: Recording['end'] = { by: monitor.end ?? 'button', floor: monitor.floorDb }
          const clock: Recording['clock'] = {
            startedAt: Math.round(startedAt ?? 0),
            filled: round3(filled / rate),
            short: round3((lastArrival - (startedAt ?? lastArrival)) / 1000 - kept / rate),
            muted: round3(mutedSeconds(samples, rate)),
          }
          if (!options.countIn) return { samples, sampleRate: rate, end, clock }
          const measured =
            heardFrom === undefined ? undefined : measureClickLatency(concat(heard), rate, heardFrom, clickFrames)
          const latency = measured ?? reported
          return {
            samples,
            sampleRate: rate,
            click: { qpm: options.countIn.qpm, downbeat: PRE_ROLL + latency },
            latency: {
              seconds: latency,
              source: measured === undefined ? 'reported' : 'clicks',
              reported,
              // How long the sound card took to play, and how far the marker moved once it did.
              output: {
                waitedMs: Math.round(outputWait),
                correctionMs: Math.round((lastStart ?? 0) - (clockStart ?? 0)),
              },
            },
            end,
            clock,
          }
        } catch (error) {
          const name = error instanceof DOMException || error instanceof Error ? error.name : ''
          handle.reason =
            ERRORS[name] ?? `Enregistrement impossible : ${error instanceof Error ? error.message : String(error)}`
          return undefined
        } finally {
          releaseScreen()
          clearInterval(resync)
          stream?.getTracks().forEach((track) => track.stop())
          void context?.close()
        }
      })()
      return handle
    },
  }
}

/** A level far under the quietest sound a sound card can play (about -120 dBFS), but not zero. */
const AWAKE_LEVEL = 1e-6

/**
 * Keeps the context's output from being silent: after about 30 s of zeros, Chrome moves a silent
 * context to a fake output whose clock is not the sound card's, and the microphone then lost about 4 %
 * of its samples, a little at a time (André's takes along MIDI on the Surface, 18 Dec. 2026).
 */
function keepOutputAwake(context: AudioContext): void {
  if (typeof context.createConstantSource !== 'function') return
  const source = context.createConstantSource()
  source.offset.value = AWAKE_LEVEL
  source.connect(context.destination)
  source.start()
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000
}

export function outputStamp(context: AudioContext): OutputStamp | undefined {
  return typeof context.getOutputTimestamp === 'function' ? context.getOutputTimestamp() : undefined
}

/**
 * Waits until the sound card really plays (output timestamp past 0), at most `maxMs`; returns the
 * milliseconds waited. Without the output timestamp (older browsers), returns at once.
 */
export async function waitForOutput(context: AudioContext, maxMs = 1500): Promise<number> {
  const started = performance.now()
  if (typeof context.getOutputTimestamp !== 'function') return 0
  while (!outputRunning(context.getOutputTimestamp()) && performance.now() - started < maxMs) {
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  return performance.now() - started
}

/**
 * Seconds of exact zeros in runs of half a second or more: a real microphone always hears a little
 * noise, and Chrome under Android gives zeros once the screen is off (20 déc.: 35 s of a 99 s take).
 */
export function mutedSeconds(samples: Float32Array, rate: number): number {
  const shortest = Math.round(rate / 2)
  let muted = 0
  let run = 0
  for (let i = 0; i <= samples.length; i++) {
    if (i < samples.length && samples[i] === 0) {
      run++
      continue
    }
    if (run >= shortest) muted += run
    run = 0
  }
  return muted / rate
}

function concat(chunks: Float32Array[], length = chunks.reduce((sum, chunk) => sum + chunk.length, 0)): Float32Array {
  const all = new Float32Array(length)
  let offset = 0
  for (const chunk of chunks) {
    all.set(chunk, offset)
    offset += chunk.length
  }
  return all
}

/** A short click (higher on the first beat of the measure). */
export function click(context: AudioContext, time: number, accent: boolean): void {
  const oscillator = context.createOscillator()
  const gain = context.createGain()
  oscillator.frequency.value = accent ? 1760 : 1320
  gain.gain.setValueAtTime(0, time)
  gain.gain.linearRampToValueAtTime(0.4, time + 0.002)
  gain.gain.exponentialRampToValueAtTime(0.001, time + 0.05)
  oscillator.connect(gain).connect(context.destination)
  oscillator.start(time)
  oscillator.stop(time + 0.06)
}
