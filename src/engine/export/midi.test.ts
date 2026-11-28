import { BasicMIDI, type NoteTime } from 'spessasynth_core'
import { describe, expect, it } from 'vitest'
import { addDynamic, addHairpin, addStaff, createScore, note, writeMeasure } from '../build'
import { buildTestScore } from '../fixtures/testScore'
import { frac, ZERO } from '../model/fraction'
import type { NoteEvent } from '../model/types'
import { clampTempo, performScore, toMidi, toSeconds } from './midi'

const score = buildTestScore()
const FLUTE = 0
const VIOLA = 1

/** Notes of each channel, read back by an independent parser (the one the player uses). */
function parse(bytes: Uint8Array): { midi: BasicMIDI; notes: NoteTime[][] } {
  const midi = BasicMIDI.fromArrayBuffer(bytes.slice().buffer)
  return { midi, notes: midi.getNoteTimes() }
}

/** At tempo 80, a quarter lasts 0.75 s and a 4/4 measure 3 s. */
const { midi, notes } = parse(toMidi(score, { tempo: 80 }))
const between = (channel: number, from: number, to: number): NoteTime[] =>
  notes[channel].filter((n) => n.start >= from - 1e-6 && n.start < to - 1e-6)

describe('MIDI export', () => {
  it('writes a format 1 file with a conductor track and one track per staff', () => {
    expect(midi.format).toBe(1)
    expect(midi.timeDivision).toBe(480)
    expect(midi.tracks).toHaveLength(1 + score.staves.length)
    expect(midi.duration).toBeCloseTo(12)
    expect(parse(toMidi(score, { tempo: 120 })).midi.duration).toBeCloseTo(8)
  })

  it('plays each staff with its instrument on its own channel', () => {
    const performance = performScore(score)
    expect(performance.parts.map((part) => [part.channel, part.program])).toEqual([
      [0, 73],
      [1, 41],
      [2, 42],
    ])
  })

  it('writes triplets at their exact length, legato under the slur', () => {
    const cello = between(2, 0, 0.75)
    expect(cello.map((n) => n.midiNote)).toEqual([48, 51, 55])
    expect(cello.map((n) => n.start)).toEqual([0, 0.25, 0.5].map((t) => expect.closeTo(t, 6)))
    // Slurred notes are held to the next one; the last of the slur is slightly detached.
    expect(cello[0].length).toBeCloseTo(0.25)
    expect(cello[2].length).toBeLessThan(0.25)
  })

  it('merges tied notes and writes out the trill over both measures', () => {
    const trill = between(FLUTE, 0, 6)
    expect(trill[0].midiNote).toBe(79)
    // G5 with the upper note of C minor: A flat.
    expect(new Set(trill.map((n) => n.midiNote))).toEqual(new Set([79, 80]))
    trill.forEach((n, i) => expect(n.midiNote).toBe(i % 2 === 0 ? 79 : 80))
    expect(trill.length).toBeGreaterThan(50)
    const last = trill.at(-1)!
    expect(last.start + last.length).toBeGreaterThan(5.8)
  })

  it('trills to the auxiliary note when it leaves the key', () => {
    expect(new Set(between(FLUTE, 6, 7.5).map((n) => n.midiNote))).toEqual(new Set([79, 81]))
  })

  it('writes out the mordent with the lower note of the key', () => {
    expect(between(FLUTE, 7.5, 8.25).map((n) => n.midiNote)).toEqual([75, 74, 75])
  })

  it('shortens staccato notes', () => {
    const [first] = between(FLUTE, 9, 9.375)
    expect(first.midiNote).toBe(72)
    expect(first.length).toBeCloseTo(0.1875)
  })

  it('repeats a tremolo double stop in thirty-seconds', () => {
    const tremolo = between(VIOLA, 6, 7.5)
    expect(tremolo.filter((n) => n.midiNote === 55)).toHaveLength(16)
    expect(tremolo.filter((n) => n.midiNote === 63)).toHaveLength(16)
  })

  it('turns dynamics and hairpins into velocities', () => {
    expect(notes[FLUTE][0].velocity).toBe(80) // mf
    const crescendo = between(VIOLA, 0, 3).map((n) => n.velocity)
    expect(crescendo[0]).toBe(49) // p
    for (let i = 1; i < crescendo.length; i++) expect(crescendo[i]).toBeGreaterThan(crescendo[i - 1])
    expect(crescendo.at(-1)).toBeLessThan(96)
    expect(between(VIOLA, 3, 3.25)[0].velocity).toBe(96) // f at measure 2
    expect(between(VIOLA, 10.5, 12)[0].velocity).toBe(64) // mp on beat 3 of measure 4
  })

  it('applies sfz and fp to their note only, and hairpins without a target', () => {
    const small = createScore({
      title: 't',
      key: { fifths: 0, mode: 'major' },
      time: { beats: 4, beatType: 4 },
      measureCount: 2,
    })
    const staff = addStaff(small, 'oboe')
    writeMeasure(
      small,
      staff,
      1,
      ['C5', 'D5', 'E5', 'F5'].map((p) => note(p, 'quarter')),
    )
    writeMeasure(
      small,
      staff,
      2,
      ['G5', 'A5', 'B5', 'C6'].map((p) => note(p, 'quarter')),
    )
    addDynamic(small, staff, 1, ZERO, 'f')
    addDynamic(small, staff, 1, frac(1, 4), 'sfz')
    addDynamic(small, staff, 1, frac(2, 4), 'fp')
    addHairpin(small, staff, 'diminuendo', { measureNumber: 2, offset: ZERO }, { measureNumber: 2, offset: frac(1, 2) })
    const velocities = parse(toMidi(small)).notes[0].map((n) => n.velocity)
    expect(velocities.slice(0, 4)).toEqual([96, 112, 96, 49])
    // Diminuendo from p with no dynamic at its end: two levels down, then held.
    expect(velocities[4]).toBe(49)
    expect(velocities[5]).toBeLessThan(49)
    expect(velocities[6]).toBe(17)
    expect(velocities[7]).toBe(17)
  })

  it('gives cues to follow the playback on the score, tied notes together', () => {
    const performance = performScore(score)
    const flute = score.staves[FLUTE].measures
    const [first, second] = [flute[0].events[0], flute[1].events[0]] as NoteEvent[]
    const cue = performance.cues.find((c) => c.ids.includes(first.heads[0].id))!
    expect(cue.ids).toEqual([first.heads[0].id, second.heads[0].id])
    expect(toSeconds(cue.end, 80)).toBeCloseTo(6)
    expect(performance.cues.some((c) => c.ids.includes(second.heads[0].id) && c !== cue)).toBe(false)
  })

  it('keeps the tempo in a playable range', () => {
    expect(clampTempo(10)).toBe(30)
    expect(clampTempo(500)).toBe(240)
    expect(clampTempo(Number.NaN)).toBe(80)
    expect(clampTempo(92.4)).toBe(92)
  })
})
