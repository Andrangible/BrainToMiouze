import { Midi } from '@tonejs/midi'
import { describe, expect, it } from 'vitest'
import { captureView } from '../engine/captureView'
import { createEmptyScore } from '../engine/empty'
import type { Score } from '../engine/model/types'
import { addStaff } from '../engine/ops/addStaff'
import { addCapture, soundingNotes } from '../engine/ops/captures'
import { insertCapture } from '../engine/ops/insertCapture'
import { setKeyTime } from '../engine/ops/setKeyTime'
import { scoreView } from '../engine/scoreView'
import { validateScore } from '../engine/validate'
import { captureToMidiFile, isMidiFile, onGrid, readMidiFile } from './file'
import { DEFAULT_MIDI_TAKE, MidiTake } from './take'

const on = (key: number, velocity = 80) => [0x90, key, velocity]
const off = (key: number) => [0x80, key, 0]
const pedal = (value: number) => [0xb0, 64, value]

/** A take fed with [time in ms, message] pairs, listening from time 0. */
function take(messages: [number, number[]][], options = DEFAULT_MIDI_TAKE): MidiTake {
  const recorder = new MidiTake(0, options)
  for (const [time, data] of messages) recorder.push(data, time)
  return recorder
}

function score(time: [number, number] = [4, 4]): Score {
  const result = createEmptyScore()
  addStaff(result, { instrument: 'piano' })
  setKeyTime(result, { key: { tonic: 'C', mode: 'major' }, time: { beats: time[0], beatType: time[1] } })
  return result
}

/** The view of the right hand, measures from 1. */
function rightHand(result: Score): string {
  const line = scoreView(result)
    .split('\n')
    .find((text) => text.startsWith(`${result.staves[0].id} m1:`))!
  return line.slice(line.indexOf('m1:'))
}

/** A .mid file of one piano track; notes as [midi, start, duration] in quarter notes. */
function midiFile(
  notes: [number, number, number][],
  options: { qpm?: number; time?: [number, number]; jitter?: number[]; tracks?: [number, number, number][][] } = {},
) {
  const midi = new Midi()
  const qpm = options.qpm ?? 120
  midi.header.setTempo(qpm)
  if (options.time) midi.header.timeSignatures.push({ ticks: 0, timeSignature: options.time })
  midi.header.update()
  for (const list of options.tracks ?? [notes]) {
    const track = midi.addTrack()
    list.forEach(([key, start, duration], index) => {
      const shift = (options.jitter?.[index % options.jitter.length] ?? 0) / 1000
      track.addNote({ midi: key, time: (start * 60) / qpm + shift, duration: (duration * 60) / qpm, velocity: 0.6 })
    })
  }
  return midi.toArray()
}

describe('MidiTake', () => {
  it('pairs note-on and note-off into notes, with their velocities', () => {
    const recorder = take([
      [1000, on(60, 100)],
      [1400, off(60)],
      [1500, on(64, 50)],
      [1500, on(67, 60)],
      [1700, [0xfe]], // active sensing: ignored
      [2000, [0x90, 64, 0]], // note-on with velocity 0 is a release
      [2100, off(67)],
    ])
    const data = recorder.capture({ now: 3000 })
    expect(data.kind).toBe('notes')
    expect(data.midi).toEqual({ from: 'keyboard' })
    expect(data.click).toBeUndefined()
    expect(data.notes).toEqual([
      { midi: 60, start: 0, duration: 0.4, confidence: 1, velocity: 100 },
      { midi: 64, start: 0.5, duration: 0.5, confidence: 1, velocity: 50 },
      { midi: 67, start: 0.5, duration: 0.6, confidence: 1, velocity: 60 },
    ])
    expect(data.duration).toBe(1.1)
  })

  it('ends a key struck again without a release, and keys still down when the take stops', () => {
    const data = take([
      [0, on(60)],
      [300, on(60)],
      [500, on(62)],
    ]).capture({ now: 800 })
    expect(data.notes.map((note) => [note.midi, note.start, note.duration])).toEqual([
      [60, 0, 0.3],
      [60, 0.3, 0.5],
      [62, 0.5, 0.3],
    ])
  })

  it('keeps the sustain pedal as intervals, and the notes sound until it is lifted', () => {
    const recorder = take([
      [0, on(48)],
      [100, pedal(127)],
      [200, off(48)],
      [1000, on(52)],
      [1010, pedal(0)],
      [1020, pedal(100)],
      [1100, off(52)],
      [2000, pedal(0)],
    ])
    const data = recorder.capture({ now: 2500 })
    expect(data.midi?.pedal).toEqual([
      [0.1, 1.01],
      [1.02, 2],
    ])
    const sc = score()
    const capture = addCapture(sc, data)
    expect(soundingNotes(capture).map((note) => note.duration)).toEqual([1.01, 1])
    expect(captureView(sc)).toContain('c1: MIDI keyboard, 2 pitched note(s)')
    expect(captureView(sc)).toContain('sustain pedal pressed 2 time(s)')
  })

  it('stops a while after the last release, not while a key or the pedal holds the sound', () => {
    const recorder = take([
      [500, on(60)],
      [900, off(60)],
    ])
    expect(recorder.decide(2800)).toBe('continue')
    expect(recorder.decide(2900)).toBe('finish')
    expect(recorder.end).toBe('silence')

    const held = take([
      [500, on(60)],
      [600, pedal(127)],
      [900, off(60)],
    ])
    expect(held.decide(5000)).toBe('continue')
    held.push(pedal(0), 5000)
    expect(held.decide(6999)).toBe('continue')
    expect(held.decide(7000)).toBe('finish')
  })

  it('gives up when nothing is played, and stops a very long take', () => {
    expect(take([]).decide(DEFAULT_MIDI_TAKE.waitSeconds * 1000)).toBe('nothing')
    // The pedal alone is not a note.
    expect(take([[100, pedal(127)]]).decide(DEFAULT_MIDI_TAKE.waitSeconds * 1000)).toBe('nothing')
    const long = take([[0, on(60)]], { ...DEFAULT_MIDI_TAKE, maxSeconds: 10 })
    expect(long.decide(10_000)).toBe('finish')
    expect(long.end).toBe('max')
  })

  it('starts at the count-in downbeat less the pre-roll, dropping what came before', () => {
    const data = take([
      [100, on(40)],
      [200, off(40)],
      [2000, on(60)],
      [2400, off(60)],
    ]).capture({ now: 3000, origin: 1750, click: { qpm: 120, downbeat: 0.25 } })
    expect(data.click).toEqual({ qpm: 120, downbeat: 0.25 })
    expect(data.notes.map((note) => [note.midi, note.start])).toEqual([[60, 0.25]])
  })

  it('makes a rhythm of the attacks when the agent asked for one', () => {
    const data = take([
      [0, on(60)],
      [0, pedal(127)],
      [100, off(60)],
      [500, on(62)],
      [600, off(62)],
    ]).capture({ now: 1000, kind: 'rhythm' })
    expect(data.kind).toBe('rhythm')
    expect(data.notes.every((note) => note.midi === undefined)).toBe(true)
    expect(data.midi?.pedal).toBeUndefined()
  })

  it('reports its progress', () => {
    const recorder = take([
      [1000, on(60, 127)],
      [1500, off(60)],
      [1600, on(62, 64)],
    ])
    expect(recorder.status(2000)).toEqual({ seconds: 1, notes: 2, held: 1, level: 64 / 127 })
  })
})

describe('long MIDI takes', () => {
  it('writes 400 eighths played with a slowly drifting tempo, quickly and on the beats', () => {
    // C major scale up and down in eighths, from quarter = 100 slowing to 94, with a little jitter.
    const keys = [60, 62, 64, 65, 67, 69, 71, 72, 71, 69, 67, 65, 64, 62]
    const recorder = new MidiTake(0)
    let time = 1000
    for (let i = 0; i < 400; i++) {
      const qpm = 100 - (6 * i) / 400
      const jitter = ((i * 37) % 31) - 15
      recorder.push(on(keys[i % keys.length]), time + jitter)
      recorder.push(off(keys[i % keys.length]), time + jitter + 200)
      time += 30_000 / qpm
    }
    const sc = score()
    addCapture(sc, recorder.capture({ now: time }))
    const started = Date.now()
    captureView(sc)
    insertCapture(sc, { capture: 'c1', staff: sc.staves[0].id, measure: 1, grid: 'auto', keep: 'both' })
    expect(Date.now() - started).toBeLessThan(5000)
    expect(validateScore(sc)).toEqual([])
    expect(sc.measures).toHaveLength(50)
    const view = rightHand(sc)
    expect(view.match(/[A-G]\d?e/g)).toHaveLength(400)
    expect(view).not.toMatch(/\dt|\ds|3\[|r/)
  })
})

describe('rubato', () => {
  it('follows a tempo that breathes by 5 % over each phrase, with quarters and eighths', () => {
    // Four-measure phrases: quarter, two eighths, quarter, quarter; the tempo swells and relaxes.
    const keys = [60, 64, 67, 72, 67, 64, 62, 65, 69, 71]
    const pattern = [1, 0.5, 0.5, 1, 1]
    const recorder = new MidiTake(0)
    let [time, beat] = [500, 0]
    for (let i = 0; i < 200; i++) {
      const length = pattern[i % pattern.length]
      const qpm = 84 * (1 + 0.05 * Math.sin((2 * Math.PI * beat) / 16))
      const key = keys[i % keys.length]
      const jitter = ((i * 37) % 17) - 8
      recorder.push(on(key), time + jitter)
      recorder.push(off(key), time + jitter + (length * 60_000) / qpm - 40)
      time += (length * 60_000) / qpm
      beat += length
    }
    const sc = score()
    addCapture(sc, recorder.capture({ now: time }))
    insertCapture(sc, { capture: 'c1', staff: sc.staves[0].id, measure: 1, grid: 'auto', keep: 'both' })
    expect(validateScore(sc)).toEqual([])
    expect(sc.measures).toHaveLength(40)
    const measures = rightHand(sc).split(' | ')
    for (const measure of measures.slice(0, 40))
      expect(measure).toMatch(
        /^m\d+: (\S+q \S+e \S+e \S+q|\S+q \S+q \S+q \S+e \S+e|\S+e \S+q \S+q \S+q \S+e|\S+e \S+e \S+q \S+q \S+q|\S+q \S+e \S+e \S+q \S+q)/,
      )
  })
})

describe('MIDI files', () => {
  const scale: [number, number, number][] = [60, 62, 64, 65, 67, 69, 71, 72].map((key, i) => [key, 3 + i / 2, 0.5])

  it('recognizes a Standard MIDI File by its first bytes', () => {
    expect(isMidiFile(midiFile(scale))).toBe(true)
    expect(isMidiFile(new TextEncoder().encode('<?xml version="1.0"?><score-partwise/>'))).toBe(false)
  })

  it('tells a written file from a performance by its grid of ticks', () => {
    expect(onGrid([0, 480, 960, 1200, 1360], 480)).toBe(true)
    expect(onGrid([0, 473, 967, 1189, 1371], 480)).toBe(false)
    expect(onGrid([0, 480], 480)).toBe(false)
  })

  it('reads a written file with its tempo and meter, from the measure of its first note', () => {
    // 3/4 at 100: the scale starts on beat 1 of measure 2 (quarter 3).
    const read = readMidiFile(midiFile(scale, { qpm: 100, time: [3, 4] }), 'gamme.mid')
    expect(read.written).toBe(true)
    expect(read.warnings).toEqual([])
    const [data] = read.captures
    expect(data.click).toEqual({ qpm: 100, downbeat: 0 })
    expect(data.midi).toEqual({ from: 'file', name: 'gamme', time: { beats: 3, beatType: 4 } })
    expect(data.notes[0]).toEqual({ midi: 60, start: 0, duration: 0.3, confidence: 1, velocity: 76 })

    const sc = score([3, 4])
    addCapture(sc, data)
    expect(captureView(sc)).toContain('c1: MIDI file "gamme", 8 pitched note(s)')
    expect(captureView(sc)).toContain('written at quarter = 100 in 3/4')
    insertCapture(sc, { capture: 'c1', staff: sc.staves[0].id, measure: 1, grid: 'auto', keep: 'both' })
    expect(validateScore(sc)).toEqual([])
    expect(rightHand(sc)).toMatch(/^m1: C4e D4e E4e F4e G4e A4e \| m2: B4e C5e r[^|]*\|/)
  })

  it('reads a performance from its first note, the tempo left to the engine', () => {
    const jitter = [0, 18, -22, 12, -15, 25, -8, 14]
    const read = readMidiFile(midiFile(scale, { qpm: 96, jitter }), 'joué.mid')
    expect(read.written).toBe(false)
    const [data] = read.captures
    expect(data.click).toBeUndefined()
    expect(data.midi?.time).toBeUndefined()
    expect(data.notes[0].start).toBe(0)
    const sc = score()
    addCapture(sc, data)
    insertCapture(sc, { capture: 'c1', staff: sc.staves[0].id, measure: 1, grid: 'auto', keep: 'both' })
    expect(rightHand(sc)).toMatch(/^m1: C4e D4e E4e F4e G4e A4e B4e C5e \|/)
  })

  it('makes a capture of each track, named after the file and the track', () => {
    const bass: [number, number, number][] = [
      [36, 0, 2],
      [43, 2, 2],
    ]
    const read = readMidiFile(midiFile([], { tracks: [scale, bass] }), 'deux.mid')
    expect(read.captures.map((data) => data.midi?.name)).toEqual(['deux · piste 1', 'deux · piste 2'])
    // Same origin for both tracks: they stay together.
    expect(read.captures[1].notes[0].start).toBe(0)
    expect(read.captures[0].notes[0].start).toBe(1.5)
  })

  it('writes a capture back as a MIDI file, notes and pedal kept', () => {
    const sc = score()
    const capture = addCapture(
      sc,
      take([
        [0, on(60, 90)],
        [50, pedal(127)],
        [400, off(60)],
        [500, on(64, 70)],
        [900, off(64)],
        [1200, pedal(0)],
      ]).capture({ now: 1500 }),
    )
    const bytes = captureToMidiFile(capture)
    expect(isMidiFile(bytes)).toBe(true)
    const [again] = readMidiFile(bytes, 'prise.mid').captures
    expect(again.notes.map((note) => [note.midi, note.start, note.duration, note.velocity])).toEqual([
      [60, 0, 0.4, 90],
      [64, 0.5, 0.4, 70],
    ])
    expect(again.midi?.pedal).toEqual([[0.05, 1.2]])
  })
})
