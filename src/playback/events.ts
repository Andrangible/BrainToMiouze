/**
 * Control listening: the notes of the score as timed events (seconds), for a sample player.
 * Pure: reads the score only. Tied notes are merged, tuplets are exact, dynamics set the velocity.
 */
import { onsets } from '../engine/measure'
import { staffVoiceCount, voiceEvents } from '../engine/voices'
import { eventLength, measureLength } from '../engine/model/duration'
import { add, type Fraction, ZERO } from '../engine/model/fraction'
import { midiNumber } from '../engine/model/pitch'
import type { DynamicMark, Score } from '../engine/model/types'

/** Length of a grace note when played, in seconds. */
const GRACE_SECONDS = 0.06

export interface PlaybackNote {
  /** Key of the instrument table (flute, piano…). */
  instrument: string
  midi: number
  /** Start and length in seconds, from the first played measure. */
  time: number
  duration: number
  /** MIDI velocity, 1–127. */
  velocity: number
}

export interface PlaybackOptions {
  /** Quarter notes per minute (the application passes the tempo of the ♩ button). */
  tempo?: number
  /** 1-based measure to start from. */
  fromMeasure?: number
}

export const DEFAULT_TEMPO = 90

const VELOCITY: Record<DynamicMark, number> = {
  ppp: 20,
  pp: 35,
  p: 50,
  mp: 64,
  mf: 78,
  f: 92,
  ff: 106,
  fff: 120,
  sfz: 110,
  fp: 92,
}

const seconds = (value: Fraction, wholeNote: number): number => (value.n / value.d) * wholeNote

export function playbackNotes(
  score: Score,
  options: PlaybackOptions = {},
): { notes: PlaybackNote[]; duration: number } {
  const wholeNote = (4 * 60) / (options.tempo ?? DEFAULT_TEMPO)
  const first = Math.min(Math.max((options.fromMeasure ?? 1) - 1, 0), Math.max(score.measures.length - 1, 0))
  // Start of each measure, from the first played one.
  const starts: Fraction[] = []
  let position = ZERO
  score.measures.forEach((info, index) => {
    starts.push(position)
    if (index >= first) position = add(position, measureLength(info.time))
  })
  const total = seconds(position, wholeNote)

  const notes: PlaybackNote[] = []
  for (const staff of score.staves) {
    // Each voice is played on its own: dynamics apply to all, ties follow their voice.
    for (let voice = 0; voice < staffVoiceCount(staff); voice++) {
      let velocity = VELOCITY.mf
      // Notes still sounding because of a tie, by MIDI number.
      let tied = new Map<number, PlaybackNote>()
      staff.measures.forEach((measure, index) => {
        const dynamics = [...measure.dynamics].sort((a, b) => a.offset.n / a.offset.d - b.offset.n / b.offset.d)
        const events = voiceEvents(measure, voice)
        if (index < first || !events) {
          // Dynamics before the start, or where the voice rests, still set the level.
          for (const dynamic of dynamics) velocity = VELOCITY[dynamic.mark]
          tied = new Map()
          return
        }
        const eventStarts = onsets(events)
        events.forEach((event, i) => {
          const onset = eventStarts[i]
          for (const dynamic of dynamics) {
            if (dynamic.offset.n / dynamic.offset.d <= onset.n / onset.d) velocity = VELOCITY[dynamic.mark]
          }
          const length = seconds(eventLength(event), wholeNote)
          const next = new Map<number, PlaybackNote>()
          if (event.kind === 'note') {
            // Grace notes: short, just before the beat of their note.
            const graces = event.graces ?? []
            const start = seconds(add(starts[index], onset), wholeNote)
            graces.forEach((grace, g) => {
              const time = Math.max(0, start - (graces.length - g) * GRACE_SECONDS)
              notes.push({
                instrument: staff.instrument,
                midi: midiNumber(grace.pitch),
                time,
                duration: GRACE_SECONDS,
                velocity,
              })
            })
            const staccato = event.articulations.includes('staccato') || event.articulations.includes('staccatissimo')
            const accent = event.articulations.includes('accent') || event.articulations.includes('marcato')
            for (const head of event.heads) {
              const midi = midiNumber(head.pitch)
              const continued = tied.get(midi)
              let note: PlaybackNote
              if (continued) {
                continued.duration += length
                note = continued
              } else {
                note = {
                  instrument: staff.instrument,
                  midi,
                  time: seconds(add(starts[index], onset), wholeNote),
                  duration: staccato ? length / 2 : length,
                  velocity: Math.min(127, velocity + (accent ? 15 : 0)),
                }
                notes.push(note)
              }
              if (head.tieToNext) next.set(midi, note)
            }
          }
          tied = next
        })
      })
    }
  }
  notes.sort((a, b) => a.time - b.time)
  return { notes, duration: total }
}

/** A note already started is played again only if at least this much of it is left, in seconds. */
const MIN_REMAINDER = 0.15

/** What is left to play from a position (seconds): later notes, and the end of the held ones. */
export function notesFrom(notes: PlaybackNote[], position: number): PlaybackNote[] {
  return notes.flatMap((note) => {
    if (note.time >= position) return [{ ...note, time: note.time - position }]
    const left = note.time + note.duration - position
    return left >= MIN_REMAINDER ? [{ ...note, time: 0, duration: left }] : []
  })
}
