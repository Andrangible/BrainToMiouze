/**
 * A MIDI take as it comes in: note-on and note-off messages paired into notes, the sustain pedal
 * (CC64) into intervals, and when to stop. Pure (messages and times are given), so that it can be
 * tested without a keyboard; `input.ts` feeds it from Web MIDI.
 *
 * MIDI gives the exact keys, attacks, releases and velocities: nothing is heard or guessed here. The
 * notation (tempo, grid, voices) is the engine's work, as for a microphone capture.
 */
import type { CaptureData, CaptureMidi, CaptureNote } from '../engine/model/types'

export interface MidiTakeOptions {
  /** Seconds after the last key and the pedal are released after which the take stops. */
  endSilence: number
  /** Longest take, in seconds from its first note. */
  maxSeconds: number
  /** Without any note after this many seconds, nothing is kept. */
  waitSeconds: number
}

/** A take ends 2 s after the last release, like a recording; much longer takes than with the microphone. */
export const DEFAULT_MIDI_TAKE: MidiTakeOptions = { endSilence: 2, maxSeconds: 600, waitSeconds: 20 }

/** Manual mode: only « Terminer » ends a take. */
export const MANUAL_MIDI_TAKE: MidiTakeOptions = { endSilence: Infinity, maxSeconds: 1800, waitSeconds: Infinity }

/** The pedal is down from this CC64 value (the MIDI convention for an on/off pedal). */
const PEDAL_DOWN = 64

export interface MidiTakeStatus {
  /** Seconds since the first note (0 before it). */
  seconds: number
  /** Notes played so far. */
  notes: number
  /** Keys held down now. */
  held: number
  /** Velocity of the last note, 0..1, while a key is held; 0 otherwise. */
  level: number
}

export type MidiTakeDecision = 'continue' | 'finish' | 'nothing'

/** Why a take ended (debug log). */
export type MidiTakeEnd = 'silence' | 'max' | 'button'

interface Played {
  midi: number
  start: number
  end?: number
  velocity: number
}

/** Messages in, notes out. Times are in milliseconds on one clock (`performance.now()` in the app). */
export class MidiTake {
  private readonly notes: Played[] = []
  private readonly sounding = new Map<number, Played>()
  private readonly pedal: { start: number; end?: number }[] = []
  /** Last key or pedal release, or the last attack while something is held. */
  private lastActivity = -Infinity
  private lastVelocity = 0
  private latest = 0
  /** Messages read, of any kind (debug log). */
  messages = 0
  end: MidiTakeEnd | undefined

  constructor(
    /** When listening started (ms). */
    private readonly startedAt: number,
    private readonly options: MidiTakeOptions = DEFAULT_MIDI_TAKE,
  ) {}

  /** One MIDI message (status byte first). Other messages than notes and the sustain pedal are ignored. */
  push(data: ArrayLike<number>, time: number): void {
    this.messages += 1
    this.latest = Math.max(this.latest, time)
    const status = data[0] & 0xf0
    if (status === 0x90 && data[2] > 0) this.noteOn(data[1], data[2], time)
    else if (status === 0x80 || status === 0x90) this.noteOff(data[1], time)
    else if (status === 0xb0 && data[1] === 64) this.pedalValue(data[2], time)
  }

  private noteOn(midi: number, velocity: number, time: number): void {
    // The same key struck again without a release (some keyboards): the first note ends here.
    this.noteOff(midi, time)
    const note: Played = { midi, start: time, velocity }
    this.notes.push(note)
    this.sounding.set(midi, note)
    this.lastVelocity = velocity
    this.lastActivity = time
  }

  private noteOff(midi: number, time: number): void {
    const note = this.sounding.get(midi)
    if (!note) return
    note.end = time
    this.sounding.delete(midi)
    this.lastActivity = time
  }

  private pedalValue(value: number, time: number): void {
    const open = this.pedal.at(-1)
    const down = open !== undefined && open.end === undefined
    if (value >= PEDAL_DOWN && !down) this.pedal.push({ start: time })
    if (value < PEDAL_DOWN && down) {
      open.end = time
      this.lastActivity = time
    }
  }

  /** Something still sounds: a key held, or the pedal down after a note. */
  private get busy(): boolean {
    const open = this.pedal.at(-1)
    return this.sounding.size > 0 || (open !== undefined && open.end === undefined && this.notes.length > 0)
  }

  /** When the first note was struck (ms), if one was. */
  firstNote(): number | undefined {
    return this.notes[0]?.start
  }

  status(now = this.latest): MidiTakeStatus {
    const first = this.notes[0]?.start
    return {
      seconds: first === undefined ? 0 : Math.max(0, now - first) / 1000,
      notes: this.notes.length,
      held: this.sounding.size,
      level: this.sounding.size > 0 ? this.lastVelocity / 127 : 0,
    }
  }

  /** What to do at `now` (ms): go on, stop and keep the take, or stop with nothing played. */
  decide(now: number): MidiTakeDecision {
    const first = this.notes[0]?.start
    if (first === undefined) return now - this.startedAt >= this.options.waitSeconds * 1000 ? 'nothing' : 'continue'
    if (now - first >= this.options.maxSeconds * 1000) {
      this.end = 'max'
      return 'finish'
    }
    if (!this.busy && now - this.lastActivity >= this.options.endSilence * 1000) {
      this.end = 'silence'
      return 'finish'
    }
    return 'continue'
  }

  /**
   * The take as capture data. Times in seconds from `origin` (ms): the first note by default, or the
   * count-in's downbeat less its pre-roll; notes before it are dropped. Keys and the pedal still down
   * end at `now`. A rhythm keeps the attacks only, without pitches.
   */
  capture(options: {
    now: number
    origin?: number
    click?: { qpm: number; downbeat: number }
    kind?: 'notes' | 'rhythm'
    name?: string
  }): CaptureData {
    const origin = options.origin ?? this.notes[0]?.start ?? options.now
    const seconds = (time: number) => Math.round(((time - origin) / 1000) * 1000) / 1000
    const kept = this.notes.filter((note) => note.start >= origin)
    const notes: CaptureNote[] = kept.map((note) => ({
      ...(options.kind === 'rhythm' ? {} : { midi: note.midi }),
      start: seconds(note.start),
      duration: Math.max(0, Math.round((seconds(note.end ?? options.now) - seconds(note.start)) * 1000) / 1000),
      confidence: 1,
      velocity: note.velocity,
    }))
    const pedal = this.pedal
      .filter((interval) => (interval.end ?? options.now) > origin)
      .map((interval): [number, number] => [Math.max(0, seconds(interval.start)), seconds(interval.end ?? options.now)])
    const last = Math.max(0, ...notes.map((note) => note.start + note.duration), ...pedal.map(([, end]) => end))
    const midi: CaptureMidi = {
      from: 'keyboard',
      ...(options.name ? { name: options.name } : {}),
      ...(pedal.length > 0 && options.kind !== 'rhythm' ? { pedal } : {}),
    }
    return {
      kind: options.kind ?? 'notes',
      duration: Math.round(last * 1000) / 1000,
      ...(options.click ? { click: options.click } : {}),
      notes,
      midi,
    }
  }
}
