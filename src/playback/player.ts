/**
 * Control listening in the browser: General MIDI samples (FluidR3 soundfont, loaded by smplr from
 * gleitz.github.io and kept by the service worker for offline use). Behind `Player`, so that tests
 * use a fake and the sample bank can change (VSCO 2 Community Edition, Versilian…).
 */
import { getInstrument } from '../engine/model/instruments'
import type { PlaybackNote } from './events'

export interface Player {
  /** Loads the sounds of these notes, then plays them; resolves when playback is scheduled. */
  play(notes: PlaybackNote[], duration: number, onEnd: () => void): Promise<void>
  stop(): void
}

type Instrument = {
  ready: Promise<void>
  start(event: { note: number; time: number; duration: number; velocity: number }): unknown
  stop(): void
}

/** Sample player with smplr; the AudioContext is created on the first play (a user gesture). */
export function soundfontPlayer(): Player {
  let context: AudioContext | undefined
  const instruments = new Map<string, Instrument>()
  let endTimer: ReturnType<typeof setTimeout> | undefined
  let session = 0

  const stopAll = () => {
    clearTimeout(endTimer)
    for (const instrument of instruments.values()) instrument.stop()
  }

  return {
    async play(notes, duration, onEnd) {
      stopAll()
      const current = ++session
      context ??= new AudioContext()
      await context.resume()
      const { Soundfont } = await import('smplr')
      const sounds = [...new Set(notes.map((note) => getInstrument(note.instrument).soundfont))]
      for (const sound of sounds) {
        if (!instruments.has(sound))
          instruments.set(sound, Soundfont(context, { instrument: sound, kit: 'FluidR3_GM' }) as Instrument)
      }
      await Promise.all(sounds.map((sound) => instruments.get(sound)!.ready))
      if (current !== session) return
      const start = context.currentTime + 0.1
      for (const note of notes) {
        instruments.get(getInstrument(note.instrument).soundfont)!.start({
          note: note.midi,
          time: start + note.time,
          duration: note.duration,
          velocity: note.velocity,
        })
      }
      endTimer = setTimeout(onEnd, (duration + 0.6) * 1000)
    },
    stop() {
      session++
      stopAll()
    },
  }
}

/** A silent player that records what it was asked to play (tests, ?player=fake in development). */
export function fakePlayer(record: (notes: PlaybackNote[]) => void): Player {
  let timer: ReturnType<typeof setTimeout> | undefined
  return {
    async play(notes, _duration, onEnd) {
      clearTimeout(timer)
      record(notes)
      timer = setTimeout(onEnd, 300)
    },
    stop() {
      clearTimeout(timer)
    },
  }
}
