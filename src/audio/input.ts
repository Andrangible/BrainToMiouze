/**
 * Microphone recording for captures, behind `AudioInput` (like `SpeechInput`): getUserMedia without
 * the voice processing that spoils music (echo cancellation, noise suppression, automatic gain), an
 * AudioWorklet that copies the samples, an optional count-in, and an automatic end after a silence.
 * The rest of the app only sees recordings.
 */
import type { Recording } from './analyze'
import { measureClickLatency } from './latency'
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
            // The audio clock mapped to the page's clock, plus the output latency: the marker flashes when the click is heard.
            const heardAt = (clickStart - context.currentTime + (context.outputLatency || 0)) * 1000
            options.onBeatClock?.({
              start: performance.now() + heardAt,
              beatMs: beat * 1000,
              beats: options.countIn.beats,
            })
          }
          const keepFrom = options.countIn ? Math.round((downbeat - PRE_ROLL) * rate) : 0
          // The count-in as the microphone heard it, to measure the real latency on its clicks.
          const clickFrames = options.countIn
            ? Array.from({ length: options.countIn.beats }, (_, k) => Math.round((clickStart + k * beat) * rate))
            : []
          const heardUntil = Math.round((downbeat + 0.4) * rate)
          const heard: Float32Array[] = []
          let heardFrom: number | undefined

          const monitor = new RecordingMonitor(rate, { ...DEFAULT_MONITOR, ...options.monitor })
          const chunks: Float32Array[] = []
          let kept = 0
          node.port.onmessage = (event: MessageEvent<{ frame: number; samples: Float32Array }>) => {
            const { frame, samples } = event.data
            if (clickFrames.length > 0 && frame < heardUntil) {
              heardFrom ??= frame
              heard.push(samples.slice())
            }
            const skip = Math.max(0, keepFrom - frame)
            if (skip >= samples.length) {
              options.onProgress?.({ ...monitor.status, phase: 'count-in' })
              return
            }
            const part = samples.subarray(skip)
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
          if (cancelled() || kept === 0) return undefined
          const samples = concat(chunks, kept)
          const end: Recording['end'] = { by: monitor.end ?? 'button', floor: monitor.floorDb }
          if (!options.countIn) return { samples, sampleRate: rate, end }
          const measured =
            heardFrom === undefined ? undefined : measureClickLatency(concat(heard), rate, heardFrom, clickFrames)
          const latency = measured ?? reported
          return {
            samples,
            sampleRate: rate,
            click: { qpm: options.countIn.qpm, downbeat: PRE_ROLL + latency },
            latency: { seconds: latency, source: measured === undefined ? 'reported' : 'clicks', reported },
            end,
          }
        } catch (error) {
          const name = error instanceof DOMException || error instanceof Error ? error.name : ''
          handle.reason =
            ERRORS[name] ?? `Enregistrement impossible : ${error instanceof Error ? error.message : String(error)}`
          return undefined
        } finally {
          stream?.getTracks().forEach((track) => track.stop())
          void context?.close()
        }
      })()
      return handle
    },
  }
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
function click(context: AudioContext, time: number, accent: boolean): void {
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
