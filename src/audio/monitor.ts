/**
 * Follows a recording as it comes in: onsets, level, and when to stop. The recording ends a short
 * silence after the last note has ended (not after its attack: a held note is still playing), or
 * when nothing was played at all. Pure, so that it can be tested with synthetic audio.
 */
import { OnsetDetector } from './onsets'

export interface MonitorOptions {
  /** Seconds of quiet after the last sound (its release, not its attack) after which the recording stops. */
  endSilence: number
  /** Longest recording, in seconds. */
  maxSeconds: number
  /** Without any note after this many seconds, nothing is kept. */
  waitSeconds: number
}

export const DEFAULT_MONITOR: MonitorOptions = { endSilence: 2, maxSeconds: 30, waitSeconds: 12 }

/** Manual mode: only « Terminer » ends a recording, within a longer limit. */
export const MANUAL_MONITOR: MonitorOptions = { endSilence: Infinity, maxSeconds: 180, waitSeconds: Infinity }

export interface MonitorStatus {
  /** Seconds recorded. */
  seconds: number
  /** Onsets heard so far. */
  onsets: number
  /** Level of the last frame, 0..1 (from -60 to 0 dBFS). */
  level: number
}

export type MonitorDecision = 'continue' | 'finish' | 'nothing'

/** Why the monitor ended a recording (debug log). */
export type MonitorEnd = 'silence' | 'held' | 'max'

/** Frames below this are digital silence (a microphone starting up), not the room. */
const DIGITAL_SILENCE_DB = -100
/** The room's level is the median of a block this long, so that a single quiet frame does not lower it. */
const FLOOR_BLOCK = 0.25
/** A sound has ended when it falls this far under its loudest level (dB): a tap in a noisy room. */
const RELEASE_DB = 25
/** A sound still going on this long after the last attack ends the recording all the same (seconds). */
const HELD_LIMIT = 4

export class RecordingMonitor {
  private readonly detector: OnsetDetector
  /** The room's level: the quietest block median so far (dBFS). */
  private floor = Infinity
  private block: number[] = []
  private blockSamples = 0
  /** End of the last frame louder than the quiet level: the release of the last sound. */
  private lastSound = -Infinity
  /** Loudest level since the last attack. */
  private peak = -Infinity
  private onsetCount = 0
  /** Why the last decision was to finish. */
  end: MonitorEnd | undefined

  constructor(
    sampleRate: number,
    private readonly options: MonitorOptions = DEFAULT_MONITOR,
  ) {
    this.detector = new OnsetDetector(sampleRate)
  }

  push(samples: Float32Array): void {
    this.detector.push(samples)
    const level = this.detector.level
    if (this.detector.onsets.length !== this.onsetCount) {
      this.onsetCount = this.detector.onsets.length
      this.peak = this.detector.onsets.at(-1)!.level
    }
    this.peak = Math.max(this.peak, level)
    // The level of each pushed chunk (2048 samples in the app); digital silence is not the room.
    if (Number.isFinite(level) && level > DIGITAL_SILENCE_DB) {
      this.block.push(level)
      this.blockSamples += samples.length
      if (this.blockSamples >= FLOOR_BLOCK * this.detector.sampleRate) {
        const sorted = this.block.sort((a, b) => a - b)
        this.floor = Math.min(this.floor, sorted[Math.floor(sorted.length / 2)])
        this.block = []
        this.blockSamples = 0
      }
    }
    if (!this.quiet) this.lastSound = this.detector.time
  }

  /** The room's level in dBFS, once known (debug log). */
  get floorDb(): number | undefined {
    return Number.isFinite(this.floor) ? Math.round(this.floor) : undefined
  }

  /**
   * Close to the room's level, or far under the last sound: a held note or a resonating piano is not
   * quiet, the noise of a room after a tap is.
   */
  private get quiet(): boolean {
    const level = this.detector.level
    const room = Number.isFinite(this.floor) ? this.floor + 15 : -50
    return level < Math.max(room, -50) || level < this.peak - RELEASE_DB
  }

  get status(): MonitorStatus {
    return {
      seconds: this.detector.time,
      onsets: this.detector.onsets.length,
      level: Math.max(0, Math.min(1, (this.detector.level + 60) / 60)),
    }
  }

  decide(): MonitorDecision {
    const seconds = this.detector.time
    const last = this.detector.onsets.at(-1)?.time
    if (last === undefined)
      return seconds >= Math.min(this.options.waitSeconds, this.options.maxSeconds) ? 'nothing' : 'continue'
    if (seconds >= this.options.maxSeconds) return this.finish('max')
    // The silence starts when the last note ends: a note held past the end silence (a half note
    // after a quick phrase) does not stop the recording while it sounds, nor right after its release.
    if (this.quiet && seconds - Math.max(last, this.lastSound) >= this.options.endSilence) return this.finish('silence')
    // A held sound keeps it going, but not forever (noise, a resonating instrument).
    if (seconds - last >= this.options.endSilence + HELD_LIMIT) return this.finish('held')
    return 'continue'
  }

  private finish(end: MonitorEnd): MonitorDecision {
    this.end = end
    return 'finish'
  }
}
