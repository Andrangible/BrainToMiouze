/**
 * From the frame-by-frame outputs of Onsets & Frames to notes, as magenta decodes them
 * (pianorollToNoteSequence of @magenta/music 1.23.1, src/transcription/transcription_utils.ts, Apache 2.0):
 * a note starts on a frame whose onset probability passes the threshold, lasts while its frame
 * probability does, and starts again on a new onset after a frame without one.
 */
import type { PitchNote } from '../transcribe'
import { FRAME_SECONDS } from './mel'

export const OAF_PITCHES = 88
const LOWEST_MIDI = 21

/** Frame-by-frame outputs of the model, `frames × 88` values each. */
export interface OafOutputs {
  onsets: Float32Array
  frames: Float32Array
  /** 0..1, the loudness of a note struck on this frame. */
  velocities: Float32Array
}

export interface DecodeOptions {
  onsetThreshold?: number
  frameThreshold?: number
  /**
   * Seconds added to every start. The model's onsets come about 56 ms before the key is struck
   * (measured against the MIDI of the same takes, 13 and 18 Dec. 2026): the 32 ms frames, plus the
   * centred analysis window, put an onset in the frame where the sound starts rising.
   */
  shift?: number
}

/** Shift of the model's onsets against the struck keys (see DecodeOptions.shift). */
export const OAF_SHIFT = 0.056

/** Notes in seconds, sorted by start then pitch; `velocity` 10..90 as magenta, `onset` the onset probability. */
export function decodeNotes(outputs: OafOutputs, options: DecodeOptions = {}): (PitchNote & { velocity: number })[] {
  const onsetThreshold = options.onsetThreshold ?? 0.5
  const frameThreshold = options.frameThreshold ?? 0.5
  const shift = options.shift ?? OAF_SHIFT
  const count = outputs.onsets.length / OAF_PITCHES
  const notes: (PitchNote & { velocity: number })[] = []
  // Per pitch: frame after the note's start (0: no note), its velocity, its strongest onset, and whether
  // the previous frame had an onset.
  const start = new Int32Array(OAF_PITCHES)
  const velocity = new Float32Array(OAF_PITCHES)
  const strength = new Float32Array(OAF_PITCHES)
  const previous = new Uint8Array(OAF_PITCHES)
  const end = (pitch: number, frame: number) => {
    notes.push({
      midi: pitch + LOWEST_MIDI,
      start: round((start[pitch] - 1) * FRAME_SECONDS + shift),
      duration: round((frame - start[pitch] + 1) * FRAME_SECONDS),
      amplitude: round(velocity[pitch] / 127),
      onset: round(strength[pitch]),
      velocity: velocity[pitch],
    })
    start[pitch] = 0
  }
  // One frame past the end closes the notes still sounding.
  for (let frame = 0; frame <= count; frame++) {
    for (let pitch = 0; pitch < OAF_PITCHES; pitch++) {
      const i = frame * OAF_PITCHES + pitch
      const onsetProbability = frame < count ? outputs.onsets[i] : 0
      const onset = onsetProbability > onsetThreshold
      const sounding = frame < count && (onset || outputs.frames[i] > frameThreshold)
      if (onset) {
        if (start[pitch] && !previous[pitch]) end(pitch, frame)
        if (!start[pitch]) {
          start[pitch] = frame + 1
          velocity[pitch] = Math.trunc(outputs.velocities[i] * 80 + 10)
          strength[pitch] = onsetProbability
        } else strength[pitch] = Math.max(strength[pitch], onsetProbability)
      } else if (!sounding && start[pitch]) end(pitch, frame)
      previous[pitch] = onset ? 1 : 0
    }
  }
  return notes.sort((a, b) => a.start - b.start || a.midi - b.midi)
}

function round(value: number): number {
  return Math.round(value * 1000) / 1000
}
