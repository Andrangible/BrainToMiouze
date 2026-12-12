/**
 * Captures written as music, for tests and the scripted corpus: "G4q A4e B4e 3[C5e D5e E5e] zq <C4 E4>h"
 * ("z" or "r" a rest, "x" a tap without pitch) becomes the notes a player would produce at a tempo, with optional timing jitter and articulation.
 */
import { midiNumber, parsePitch } from '../model/pitch'
import type { CaptureData, CaptureNote } from '../model/types'

const QUARTERS: Record<string, number> = { w: 4, h: 2, q: 1, e: 0.5, s: 0.25 }

export interface PerformanceOptions {
  /** Quarter notes per minute (default 90). */
  qpm?: number
  /** Time of the first note, in seconds (default 0.5). */
  start?: number
  /** Sounding part of each note (default 0.9: legato); 0.3 is staccato. */
  legato?: number
  /** Timing errors in milliseconds, used in turn for the onsets. */
  jitter?: number[]
  /** A tapped rhythm: no pitches, short sounds. */
  taps?: boolean
  /** Count-in before the recording: the downbeat is then at `start`. */
  click?: boolean
  confidence?: number
}

export function performance(text: string, options: PerformanceOptions = {}): CaptureData {
  const qpm = options.qpm ?? 90
  const beat = 60 / qpm
  const legato = options.legato ?? 0.9
  const jitter = options.jitter ?? [0]
  const notes: CaptureNote[] = []
  let time = options.start ?? 0.5
  let triplet = false
  let index = 0
  for (const raw of text
    .trim()
    .split(/\s+(?![^<]*>)/)
    .filter((token) => token !== '|')) {
    let token = raw
    if (token.startsWith('3[')) {
      triplet = true
      token = token.slice(2)
    }
    const closes = token.endsWith(']')
    if (closes) token = token.slice(0, -1)
    const match = /^(r|z|x|<[^>]+>|[A-G][#b]?\d)([whqes])(\.?)$/.exec(token)
    if (!match) throw new Error(`Bad performance token "${raw}"`)
    const [, body, letter, dot] = match
    let quarters = QUARTERS[letter] * (dot ? 1.5 : 1)
    if (triplet) quarters = (quarters * 2) / 3
    const length = quarters * beat
    if (body !== 'r' && body !== 'z') {
      const offset = jitter[index % jitter.length] / 1000
      index += 1
      const pitches =
        body === 'x' || options.taps ? [undefined] : body.startsWith('<') ? body.slice(1, -1).split(' ') : [body]
      for (const name of pitches) {
        notes.push({
          ...(name ? { midi: midiNumber(parsePitch(name)) } : {}),
          start: Math.max(0, time + offset),
          duration: options.taps ? 0.05 : length * legato,
          confidence: options.confidence ?? 0.9,
        })
      }
    }
    time += length
    if (closes) triplet = false
  }
  notes.sort((a, b) => a.start - b.start)
  return {
    kind: options.taps ? 'rhythm' : 'notes',
    duration: time + 1,
    ...(options.click ? { click: { qpm, downbeat: options.start ?? 0.5 } } : {}),
    notes,
  }
}
