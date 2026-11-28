import { Note } from 'tonal'
import { getInstrument } from '../model/instruments'
import { formatPitch, midiNumber, parsePitch } from '../model/pitch'
import type { Event, Pitch, Staff, Step } from '../model/types'
import { EngineError } from './errors'

function parseName(name: string): { step: Step; alter: number; octave?: number } {
  const note = Note.get(name.trim())
  if (note.empty || !/^[A-G]$/.test(note.letter)) {
    throw new EngineError(
      `Invalid pitch "${name}": use a letter A-G, optional # or b, and an octave, e.g. "Eb3" (C4 = middle C)`,
    )
  }
  return { step: note.letter as Step, alter: note.alt, octave: typeof note.oct === 'number' ? note.oct : undefined }
}

/** A pitch from "Eb3", or from "Eb" placed in the octave closest to `referenceMidi` (upward on ties). */
export function resolvePitch(name: string, referenceMidi: number): Pitch {
  const parsed = parseName(name)
  if (parsed.octave !== undefined) return { step: parsed.step, alter: parsed.alter, octave: parsed.octave }
  let best: Pitch | undefined
  for (let octave = 0; octave <= 9; octave++) {
    const candidate: Pitch = { step: parsed.step, alter: parsed.alter, octave }
    const distance = midiNumber(candidate) - referenceMidi
    const bestDistance = best ? midiNumber(best) - referenceMidi : Infinity
    if (
      Math.abs(distance) < Math.abs(bestDistance) ||
      (Math.abs(distance) === Math.abs(bestDistance) && distance > 0)
    ) {
      best = candidate
    }
  }
  return best!
}

/**
 * Pitches for an arpeggio or pattern. Names without octave are placed going up: the first at or above
 * `startMidi`, each next one above the previous. Names with an octave are kept as given.
 */
export function resolveAscending(names: string[], startMidi: number): Pitch[] {
  let floor = startMidi
  return names.map((name) => {
    const parsed = parseName(name)
    let pitch: Pitch
    if (parsed.octave !== undefined) {
      pitch = { step: parsed.step, alter: parsed.alter, octave: parsed.octave }
    } else {
      pitch = { step: parsed.step, alter: parsed.alter, octave: -1 }
      while (midiNumber(pitch) < floor) pitch.octave += 1
    }
    floor = midiNumber(pitch) + 1
    return pitch
  })
}

export function centerMidi(staff: Staff): number {
  return midiNumber(parsePitch(getInstrument(staff.instrument).center))
}

/**
 * Warnings for notes outside the instrument range ("out of range") or outside its comfortable
 * register ("extreme register"), at sounding pitch.
 */
export function rangeWarnings(staff: Staff, events: Event[]): string[] {
  const instrument = getInstrument(staff.instrument)
  const midi = (name: string) => midiNumber(parsePitch(name))
  const [low, high] = [midi(instrument.range.low), midi(instrument.range.high)]
  const [comfortLow, comfortHigh] = [midi(instrument.comfortable.low), midi(instrument.comfortable.high)]
  const outside = new Set<string>()
  const extreme = new Set<string>()
  for (const event of events) {
    if (event.kind !== 'note') continue
    for (const head of event.heads) {
      const value = midiNumber(head.pitch)
      if (value < low || value > high) outside.add(formatPitch(head.pitch))
      else if (value < comfortLow || value > comfortHigh) extreme.add(formatPitch(head.pitch))
    }
  }
  const warnings: string[] = []
  if (outside.size > 0) {
    warnings.push(
      `${staff.name}: ${[...outside].join(', ')} out of range (${instrument.range.low}–${instrument.range.high}): not playable`,
    )
  }
  if (extreme.size > 0) {
    warnings.push(
      `${staff.name}: ${[...extreme].join(', ')} in the extreme register (comfortable ${instrument.comfortable.low}–${instrument.comfortable.high}): difficult, check with the player`,
    )
  }
  return warnings
}
