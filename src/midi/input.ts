/**
 * A MIDI keyboard in the browser (Web MIDI: Chrome and Edge, not Safari), behind `MidiInput` like the
 * microphone behind `AudioInput`: every connected keyboard is listened to during a take, with an
 * optional count-in played by the speakers, and an automatic end after the last release. The rest of
 * the app only sees MIDI recordings, turned into captures by `midiCapture`.
 */
import { holdScreen } from '../audio/wakeLock'
import type { CaptureData } from '../engine/model/types'
import { heardTime } from '../audio/beat'
import { type BeatClock, click, outputStamp, PRE_ROLL, waitForOutput } from '../audio/input'
import { DEFAULT_MIDI_TAKE, MidiTake, type MidiTakeEnd, type MidiTakeOptions } from './take'

export interface MidiProgress {
  phase: 'count-in' | 'recording'
  seconds: number
  /** Notes played so far (shown like the onsets of a recording). */
  onsets: number
  /** Velocity of the key held, 0..1. */
  level: number
}

export interface MidiRecordOptions {
  /** Clicks before the take: one measure at this tempo (quarter notes per minute). */
  countIn?: { qpm: number; beats: number }
  /** Clicks go on during the take (no microphone to hear them: always possible with MIDI). */
  metronome?: boolean
  take?: Partial<MidiTakeOptions>
  onBeatClock?: (clock: BeatClock) => void
  onProgress?: (progress: MidiProgress) => void
}

/** A finished take, before it is made a capture (which needs to know whether a rhythm was asked for). */
export interface MidiRecording {
  take: MidiTake
  /** End of the take (ms, page clock). */
  now: number
  /** Start of the capture after a count-in: its downbeat less the pre-roll (ms). */
  origin?: number
  click?: { qpm: number; downbeat: number }
  /** How the take ended, and the keyboards heard (debug log). */
  end: MidiTakeEnd
  devices: string[]
}

export interface MidiTakeHandle {
  /** The take, or undefined when cancelled or when nothing was played. */
  readonly done: Promise<MidiRecording | undefined>
  /** Why there is no take: "nothing" played, "cancelled", or a message in French. */
  readonly reason?: string
  finish(): void
  cancel(): void
}

export interface MidiInput {
  /** Names of the keyboards connected now. */
  devices(): string[]
  /** Called when a keyboard is connected or disconnected; returns a function that stops listening. */
  onDevicesChange(listener: (names: string[]) => void): () => void
  start(options?: MidiRecordOptions): MidiTakeHandle
}

/** A take as capture data: notes (pitches, velocities, pedal), or a rhythm when one was asked for. */
export function midiCapture(recording: MidiRecording, kind: 'notes' | 'rhythm' | 'auto' = 'notes'): CaptureData {
  return recording.take.capture({
    now: recording.now,
    origin: recording.origin,
    click: recording.click,
    kind: kind === 'rhythm' ? 'rhythm' : 'notes',
    name: recording.devices.length === 1 ? recording.devices[0] : undefined,
  })
}

export class MidiUnavailable extends Error {}

const ACCESS_ERRORS: Record<string, string> = {
  NotAllowedError: 'Accès aux claviers MIDI refusé : autorisez-le pour ce site dans le navigateur.',
  SecurityError: 'Accès aux claviers MIDI refusé : autorisez-le pour ce site dans le navigateur.',
}

/** How often the take is checked for its end, and its progress shown (ms). */
const TICK_MS = 100

interface Scope {
  navigator?: { requestMIDIAccess?: (options?: MIDIOptions) => Promise<MIDIAccess> }
  AudioContext?: typeof AudioContext
}

const inputsOf = (access: MIDIAccess): MIDIInput[] =>
  [...access.inputs.values()].filter((input) => input.state !== 'disconnected')

/**
 * Asks the browser for the MIDI keyboards (a permission prompt the first time, in Chrome). Throws
 * `MidiUnavailable` with a message in French when the browser has no Web MIDI or refuses it.
 */
export async function webMidiInput(scope: object = globalThis): Promise<MidiInput> {
  const global = scope as Scope
  if (!global.navigator?.requestMIDIAccess) {
    throw new MidiUnavailable(
      'Ce navigateur ne donne pas accès aux claviers MIDI (Web MIDI) : utilisez Chrome ou Edge.',
    )
  }
  let access: MIDIAccess
  try {
    access = await global.navigator.requestMIDIAccess({ sysex: false })
  } catch (error) {
    const name = error instanceof DOMException || error instanceof Error ? error.name : ''
    throw new MidiUnavailable(
      ACCESS_ERRORS[name] ?? `Claviers MIDI inaccessibles : ${error instanceof Error ? error.message : String(error)}`,
    )
  }
  const names = () => inputsOf(access).map((input) => input.name || 'Clavier MIDI')
  const Context = global.AudioContext

  return {
    devices: names,
    onDevicesChange(listener) {
      const handler = () => listener(names())
      access.addEventListener('statechange', handler)
      return () => access.removeEventListener('statechange', handler)
    },
    start(options: MidiRecordOptions = {}): MidiTakeHandle {
      const status: { value: 'running' | 'finish' | 'cancel' } = { value: 'running' }
      let wake: (() => void) | undefined
      const handle: { reason?: string; finish(): void; cancel(): void; done: Promise<MidiRecording | undefined> } = {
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

      handle.done = (async (): Promise<MidiRecording | undefined> => {
        let context: AudioContext | undefined
        const releaseScreen = holdScreen(scope)
        let timer: ReturnType<typeof setInterval> | undefined
        const listened = new Set<MIDIInput>()
        const heardFrom = new Set<string>()
        let take: MidiTake | undefined
        const onMessage = (event: Event) => {
          const message = event as MIDIMessageEvent
          if (!take || !message.data) return
          const input = message.target as MIDIInput | null
          if (input?.name && (message.data[0] & 0xf0) === 0x90) heardFrom.add(input.name)
          take.push(message.data, message.timeStamp || performance.now())
        }
        const listen = () => {
          for (const input of inputsOf(access)) {
            if (listened.has(input)) continue
            input.addEventListener('midimessage', onMessage)
            listened.add(input)
          }
        }
        try {
          if (inputsOf(access).length === 0) {
            handle.reason = 'Aucun clavier MIDI branché : branchez-le (USB), puis réessayez.'
            return undefined
          }
          listen()
          access.addEventListener('statechange', listen)

          // Count-in: clicks on the audio clock, the downbeat on the page's clock where the keys are stamped.
          let downbeat: number | undefined
          let beatMs = 0
          if (options.countIn && Context) {
            context = new Context()
            await context.resume()
            await waitForOutput(context)
            if (status.value === 'cancel') return undefined
            const beat = 60 / options.countIn.qpm
            beatMs = beat * 1000
            const clickStart = context.currentTime + 0.15
            const clicks = options.metronome ? options.countIn.beats + 600 : options.countIn.beats
            for (let k = 0; k < clicks; k++) click(context, clickStart + k * beat, k % options.countIn.beats === 0)
            const audio = context
            const first = heardTime(clickStart, outputStamp(audio), {
              currentTime: audio.currentTime,
              now: performance.now(),
              outputLatency: audio.outputLatency || 0,
            })
            options.onBeatClock?.({ start: first, beatMs, beats: options.countIn.beats })
            downbeat = first + options.countIn.beats * beatMs
          }
          const origin = downbeat === undefined ? undefined : downbeat - PRE_ROLL * 1000
          take = new MidiTake(downbeat ?? performance.now(), { ...DEFAULT_MIDI_TAKE, ...options.take })
          const current = take

          timer = setInterval(() => {
            const now = performance.now()
            const progress = current.status(now)
            const counting = downbeat !== undefined && now < downbeat
            options.onProgress?.({
              phase: counting ? 'count-in' : 'recording',
              seconds: progress.seconds,
              onsets: progress.notes,
              level: progress.level,
            })
            if (counting) return
            const decision = current.decide(now)
            if (decision === 'finish') handle.finish()
            if (decision === 'nothing') {
              handle.reason = 'nothing'
              status.value = 'cancel'
              wake?.()
            }
          }, TICK_MS)

          await new Promise<void>((resolve) => {
            wake = resolve
            if (status.value !== 'running') resolve()
          })
          if (status.value === 'cancel') return undefined
          const now = performance.now()
          if (current.status(now).notes === 0) {
            handle.reason = 'nothing'
            return undefined
          }
          return {
            take: current,
            now,
            ...(origin !== undefined ? { origin, click: { qpm: options.countIn!.qpm, downbeat: PRE_ROLL } } : {}),
            end: current.end ?? 'button',
            devices: heardFrom.size > 0 ? [...heardFrom] : names(),
          }
        } catch (error) {
          handle.reason = `Prise MIDI impossible : ${error instanceof Error ? error.message : String(error)}`
          return undefined
        } finally {
          releaseScreen()
          clearInterval(timer)
          access.removeEventListener('statechange', listen)
          for (const input of listened) input.removeEventListener('midimessage', onMessage)
          void context?.close()
        }
      })()
      return handle
    },
  }
}
