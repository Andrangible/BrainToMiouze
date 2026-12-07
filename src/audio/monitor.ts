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

export class RecordingMonitor {
  private readonly detector: OnsetDetector
  private floor = Infinity
  /** End of the last frame louder than the quiet level: the release of the last sound. */
  private lastSound = -Infinity

  constructor(
    sampleRate: number,
    private readonly options: MonitorOptions = DEFAULT_MONITOR,
  ) {
    this.detector = new OnsetDetector(sampleRate)
  }

  push(samples: Float32Array): void {
    this.detector.push(samples)
    if (Number.isFinite(this.detector.level)) this.floor = Math.min(this.floor, this.detector.level)
    if (!this.quiet) this.lastSound = this.detector.time
  }

  /** Close to the room's level: a held note or a resonating piano is not quiet. */
  private get quiet(): boolean {
    return this.detector.level < Math.max(this.floor + 15, -50)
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
    if (seconds >= this.options.maxSeconds) return 'finish'
    // The silence starts when the last note ends: a note held past the end silence (a half note
    // after a quick phrase) does not stop the recording while it sounds, nor right after its release.
    if (this.quiet && seconds - Math.max(last, this.lastSound) >= this.options.endSilence) return 'finish'
    // A held sound keeps it going, but not forever (noise, a resonating instrument).
    if (seconds - last >= this.options.endSilence + 6) return 'finish'
    return 'continue'
  }
}
