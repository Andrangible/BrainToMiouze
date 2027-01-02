import { readFileSync } from 'node:fs'
import { Midi } from '@tonejs/midi'
import { describe, expect, it } from 'vitest'
import { captureSections } from '../engine/capture/sections'
import { captureView } from '../engine/captureView'
import { createEmptyScore } from '../engine/empty'
import type { Score } from '../engine/model/types'
import { addStaff } from '../engine/ops/addStaff'
import { addCapture, soundingNotes } from '../engine/ops/captures'
import { insertCapture } from '../engine/ops/insertCapture'
import { setKeyTime } from '../engine/ops/setKeyTime'
import { toMusicXml } from '../engine/export/musicxml'
import { scoreView } from '../engine/scoreView'
import { validateScore } from '../engine/validate'
import { measureEvents } from '../engine/voices'
import { midiNumber } from '../engine/model/pitch'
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

/**
 * André's first takes on his Roland FP-7 (debug export of 10 Dec. 2026), with a count-in at 60:
 * [midi, start, duration, velocity]. c1: a phrase in Ab major with both hands, its first chord rolled
 * and late after the count-in; c2: a melody in Eb major with a mordent, a trill and grace notes.
 */
const FP7_C1: [number, number, number, number][] = [
  [51, 0.415, 0.122, 16],
  [56, 0.452, 0.068, 17],
  [63, 0.462, 3.343, 21],
  [60, 0.515, 0.055, 30],
  [72, 0.521, 1.779, 30],
  [70, 2.323, 0.779, 51],
  [68, 3.071, 0.76, 48],
  [67, 3.799, 0.472, 49],
  [63, 3.993, 0.364, 40],
  [54, 4.296, 3.845, 39],
  [61, 4.313, 3.895, 30],
  [66, 4.314, 0.992, 49],
  [58, 4.326, 3.954, 31],
  [68, 5.248, 0.846, 45],
  [70, 6.1, 1.038, 62],
  [73, 7.139, 0.965, 48],
  [75, 8.089, 0.215, 49],
  [60, 8.287, 3.714, 21],
  [53, 8.292, 3.728, 24],
  [72, 8.294, 3.702, 45],
]
const FP7_C1_PEDAL: [number, number][] = [
  [0.438, 4.275],
  [4.303, 4.347],
  [8.136, 8.184],
]
const FP7_C2: [number, number, number, number][] = [
  [65, 0.313, 1.052, 46],
  [67, 1.371, 1.048, 33],
  [68, 2.862, 0.559, 63],
  [72, 3.366, 0.755, 76],
  [75, 4.14, 0.252, 47],
  [74, 4.406, 0.671, 56],
  [70, 5.375, 0.805, 37],
  [82, 6.398, 0.091, 32],
  [80, 8.074, 0.092, 32],
  [79, 8.174, 0.143, 39],
  [80, 8.357, 0.842, 47],
  [82, 9.165, 0.193, 47],
  [79, 9.37, 0.258, 55],
  [80, 9.597, 0.197, 42],
  [77, 9.817, 0.243, 49],
  [79, 10.053, 0.294, 49],
  [75, 10.317, 0.349, 61],
  [77, 10.682, 0.314, 35],
  [74, 11.034, 0.445, 28],
  [75, 11.451, 0.527, 34],
  [72, 11.976, 0.999, 56],
  [77, 12.976, 0.511, 35],
  [79, 13.509, 0.842, 30],
  [75, 14.341, 0.092, 37],
  [74, 14.499, 1.875, 32],
  [75, 16.402, 0.222, 34],
  [77, 16.64, 0.151, 33],
  [75, 16.806, 0.064, 45],
  [77, 16.91, 0.084, 20],
  [75, 16.989, 0.092, 43],
  [77, 17.106, 0.064, 25],
  [75, 17.162, 0.106, 63],
  [77, 17.272, 0.12, 36],
  [75, 17.347, 0.361, 65],
  [74, 17.685, 0.216, 38],
  [72, 17.933, 0.358, 38],
  [77, 18.303, 0.908, 30],
  [80, 19.29, 0.079, 20],
  [79, 19.429, 0.877, 45],
  [75, 20.331, 0.152, 32],
  [74, 20.475, 1.425, 37],
  [70, 21.967, 0.483, 28],
  [74, 22.514, 0.056, 36],
  [72, 22.593, 1.931, 32],
]
const FP7_C2_PEDAL: [number, number][] = [
  [2.032, 4.432],
  [4.45, 4.475],
  [4.768, 8.286],
  [8.314, 8.338],
  [14.32, 14.397],
]

/**
 * A take of the next export (10 Dec. 2026, count-in at 90): a chord held in the right hand; in the left
 * hand, F2 struck again and held under dyads.
 */
const FP7_HELD_BASS: [number, number, number, number][] = [
  [72, 0.346, 8.007, 39],
  [68, 0.352, 8.012, 39],
  [75, 0.369, 7.999, 39],
  [41, 1.759, 1.831, 36],
  [41, 3.729, 4.639, 36],
  [44, 4.136, 0.182, 30],
  [48, 4.147, 0.16, 29],
  [46, 4.609, 0.195, 32],
  [50, 4.617, 0.164, 21],
  [44, 5.119, 0.176, 34],
  [48, 5.146, 0.137, 15],
  [51, 5.634, 0.584, 32],
  [48, 5.649, 0.557, 38],
  [46, 6.859, 1.476, 32],
  [50, 6.878, 1.461, 21],
]

function fp7(
  notes: [number, number, number, number][],
  pedal: [number, number][],
  qpm = 60,
  oneStaff?: 'treble' | 'bass',
): Score {
  const sc = createEmptyScore()
  addStaff(sc, { instrument: 'piano', oneStaff })
  addCapture(sc, {
    kind: 'notes',
    duration: 24.6,
    click: { qpm, downbeat: 0.25 },
    notes: notes.map(([midi, start, duration, velocity]) => ({ midi, start, duration, confidence: 1, velocity })),
    midi: { from: 'keyboard', name: 'Roland FP Series', pedal },
  })
  return sc
}

/** The view of a staff from measure 1, without ids. */
function staffLine(sc: Score, index: number): string {
  const id = sc.staves[index].id
  const line = scoreView(sc)
    .split('\n')
    .find((text) => text.startsWith(`${id} m1:`))!
  return line.slice(line.indexOf('m1:')).replace(/#[a-z]\d+/g, '')
}

describe("André's first takes on the FP-7", () => {
  it('writes a rolled chord on the beat, late after the count-in, shared between the hands, in Ab major', () => {
    const sc = fp7(FP7_C1, FP7_C1_PEDAL)
    expect(captureView(sc)).toContain('likely key Ab major (its notes are spelled in it; the score is in C major)')
    const result = insertCapture(sc, {
      capture: 'c1',
      staff: sc.staves[0].id,
      measure: 1,
      grid: 'auto',
      keep: 'both',
      chords: 'split',
    })
    expect(validateScore(sc)).toEqual([])
    expect(result.summary).toContain('shared between the hands')
    expect(result.warnings.join('\n')).toMatch(/c1 note 17 \(Eb5 at 8\.09 s\) written as a grace note before C5/)
    expect(result.warnings.join('\n')).not.toMatch(/dropped/)
    const right = staffLine(sc, 0)
    expect(right).toMatch(/^m1: <C4 Eb4 C5>h Bb4e\. Ab4/)
    // Bb3 and Db4 are held under the melody: a second voice.
    expect(right).toContain('| m2: Gb4q Ab4q Bb4q Db5q~ & <Bb3 Db4>w~')
    expect(staffLine(sc, 1)).toMatch(/^m1: <Eb3 Ab3>w \| m2: Gb3w/)
  })

  it('folds the mordent, the trill and the grace notes of a melody, and keeps every other note', () => {
    const sc = fp7(FP7_C2, FP7_C2_PEDAL)
    expect(captureView(sc)).toContain('likely key Eb major')
    const result = insertCapture(sc, {
      capture: 'c1',
      staff: sc.staves[0].id,
      measure: 1,
      grid: 'auto',
      keep: 'both',
      chords: 'split',
    })
    expect(validateScore(sc)).toEqual([])
    const warnings = result.warnings.join('\n')
    expect(warnings).toContain('c1 notes 9–11 (Ab5 G5 from 8.07 s) written as a mordent on Ab5')
    expect(warnings).toContain('c1 notes 26–34 (Eb5 F5 from 16.40 s) written as a trill on Eb5')
    expect(warnings.match(/written as a grace note/g)).toHaveLength(4)
    expect(staffLine(sc, 0).match(/gr\([A-G][b#n]?\d\)/g)).toHaveLength(4)
    expect(warnings).not.toMatch(/dropped/)
    expect(result.summary).toContain('nothing for the left hand')
    const right = staffLine(sc, 0)
    expect(right).toMatch(/^m1: F4q G4q~ G4e Ab4e C5e\. Eb5s \| m2: D5q Bb4q Bb5h \| m3: Ab5q\+mordent/)
    expect(right).toContain('+mordent')
    expect(right).toMatch(/Eb5[a-z.]*~?tr/)
  })
})

describe('a piano on one staff', () => {
  it('takes the whole capture on its staff, in the voices of a hand, even with chords "split"', () => {
    for (const chords of ['all', 'split'] as const) {
      const sc = fp7(FP7_C1, FP7_C1_PEDAL, 60, 'treble')
      expect(sc.staves.length).toBe(1)
      const result = insertCapture(sc, {
        capture: 'c1',
        staff: sc.staves[0].id,
        measure: 1,
        grid: 'auto',
        keep: 'both',
        chords,
      })
      expect(validateScore(sc)).toEqual([])
      expect(result.summary).not.toContain('shared between the hands')
      expect(result.summary).not.toContain('right hand')
      expect(result.summary).toContain('on p1 "Piano" (upper voice)')
      // The melody above, the chords of both hands below.
      expect(staffLine(sc, 0)).toMatch(/^m1: C5h Bb4e\. Ab4s~ Ab4e G4e & <Eb3 Ab3 C4 Eb4>h\.~/)
      expect(staffLine(sc, 0)).toContain('| m2: zq Ab4q Bb4q Db5q~ & <Gb3 Bb3 Db4 Gb4>w~')
    }
  })
})

describe('two voices in a hand', () => {
  const split = (sc: Score) =>
    insertCapture(sc, {
      capture: 'c1',
      staff: sc.staves[0].id,
      measure: 1,
      grid: 'auto',
      keep: 'both',
      chords: 'split',
    })

  it('writes a bass held under dyads in voice 2 of the left hand, the rest before it shown', () => {
    const sc = fp7(FP7_HELD_BASS, [], 90)
    const result = split(sc)
    expect(validateScore(sc)).toEqual([])
    expect(result.summary).toContain('(left hand, upper voice)')
    expect(result.summary).toContain('voice 2 (left hand, lower voice)')
    expect(staffLine(sc, 0)).toBe('m1: <Ab4 C5 Eb5>w~ | m2: <Ab4 C5 Eb5>w~ | m3: <Ab4 C5 Eb5>w |')
    const left = staffLine(sc, 1)
    expect(left).toMatch(/^m1: zh F2h~ \| m2: F2q ze <Ab2 C3>e~ .* & zq F2h\.~ \| m3: .* & F2w \|$/)
    // The dyads stay in voice 1; F2 struck again is only in voice 2.
    expect(
      left
        .split(' | ')[1]
        .split(' & ')[0]
        .replace(/^m2: F2q /, ''),
    ).not.toContain('F2')
  })

  it('writes a top note held over moving notes in voice 1, the moving ones in voice 2', () => {
    const sc = createEmptyScore()
    addStaff(sc, { instrument: 'piano' })
    const notes = [
      [72, 0, 3.95],
      [64, 0.01, 0.95],
      [65, 1, 0.95],
      [67, 2, 0.95],
      [69, 3, 0.95],
    ].map(([midi, start, duration]) => ({ midi, start, duration, confidence: 1, velocity: 60 }))
    addCapture(sc, { kind: 'notes', duration: 4.5, click: { qpm: 60, downbeat: 0 }, notes })
    split(sc)
    expect(validateScore(sc)).toEqual([])
    expect(staffLine(sc, 0)).toMatch(/^m1: C5w & E4q F4q G4q A4q \|/)
  })

  it('keeps one voice for legato notes that barely overlap', () => {
    const sc = createEmptyScore()
    addStaff(sc, { instrument: 'piano' })
    const notes = [60, 62, 64, 65].map((midi, i) => ({ midi, start: i, duration: 1.06, confidence: 1, velocity: 60 }))
    addCapture(sc, { kind: 'notes', duration: 4.5, click: { qpm: 60, downbeat: 0 }, notes })
    split(sc)
    expect(staffLine(sc, 0)).toMatch(/^m1: C4q D4q E4q F4q \|/)
  })
})

describe('rubato', () => {
  it('follows the downbeats of a free rubato take without a count-in (FP-7, 10 Dec. 2026)', () => {
    const take = JSON.parse(readFileSync(new URL('./fixtures/fp7-rubato.json', import.meta.url), 'utf8')) as {
      duration: number
      notes: [number, number, number, number][]
      pedal: [number, number][]
    }
    const sc = createEmptyScore()
    addStaff(sc, { instrument: 'piano' })
    addCapture(sc, {
      kind: 'notes',
      duration: take.duration,
      notes: take.notes.map(([midi, start, duration, velocity]) => ({
        midi,
        start,
        duration,
        confidence: 1,
        velocity,
      })),
      midi: { from: 'keyboard', name: 'Roland FP Series', pedal: take.pedal },
    })
    const result = insertCapture(sc, {
      capture: 'c1',
      staff: sc.staves[0].id,
      measure: 1,
      grid: 'auto',
      keep: 'both',
      chords: 'split',
    })
    expect(validateScore(sc)).toEqual([])
    // About 17 measures of 4/4 near quarter = 70 (the step follower wrote 29 measures at 132).
    expect(sc.measures).toHaveLength(17)
    const tempo = Number(/quarter = (\d+) \(estimated\)/.exec(result.summary)?.[1])
    expect(tempo).toBeGreaterThan(62)
    expect(tempo).toBeLessThan(78)
    // The bass notes fall on the downbeats.
    const left = staffLine(sc, 1).split(' | ')
    const bass: [number, string][] = [
      [1, 'C2'],
      [4, 'Db2'],
      [5, 'C2'],
      [9, 'Bb1'],
      [16, 'Db2'],
      [17, '<C2'],
    ]
    for (const [measure, note] of bass) expect(left[measure - 1]).toMatch(new RegExp(`^m${measure}: ${note}`))
    // Chromatic notes in Db major are spelled B and E, not Cb and Fb.
    expect(scoreView(sc)).not.toMatch(/\b[CF]b\d/)
  })

  it('writes the melody of the right hand in voice 1, over held chords, as André corrected it (« Sursis », 12 Dec.)', () => {
    const sc = fixtureScore('fp7-rubato.json')
    insertCapture(sc, {
      capture: 'c1',
      staff: sc.staves[0].id,
      measure: 1,
      grid: 'auto',
      keep: 'both',
      chords: 'split',
    })
    expect(validateScore(sc)).toEqual([])
    const right = staffLine(sc, 0).split(' | ')
    const voices = (measure: number) => right[measure - 1].replace(/^m\d+: /, '').split(' & ')
    // M. 2: the last beat in triplets in the upper voice (D♭4 was a quarter in voice 2).
    expect(voices(2)[0]).toMatch(/3\[Db4e E4e Gb4e\]$/)
    // M. 12: the chord held in voice 2, ending where the melody strikes its notes again; F4 B4 E♭5 in voice 1.
    expect(voices(12)[0]).toMatch(/^zh 3\[ze F5e Eb5e\] F4. B4. Eb5./)
    expect(voices(12)[1]).toBe('<F4 B4 Eb5>h. xq')
  })

  it('keeps a melody played legato in one voice (« Test O & F », 18 Dec.)', () => {
    const sc = fixtureScore('fp7-oaf.json')
    insertCapture(sc, {
      capture: 'c1',
      staff: sc.staves[0].id,
      measure: 1,
      grid: 'auto',
      keep: 'both',
      chords: 'split',
      tempo: 121,
    })
    expect(validateScore(sc)).toEqual([])
    const right = staffLine(sc, 0).split(' | ')
    const upper = (n: number) => right[n - 1].replace(/^m\d+: /, '').split(' & ')[0]
    // The motif André played again to show it (D5 E♭5 D5 C5 E♭5), then G4 A♭4 G4 F4 A♭4 G4: all in voice 1.
    expect(upper(2).match(/[A-G][#bn]?5/g)).toEqual(['D5', 'Eb5', 'D5', 'C5', 'Eb5'])
    expect(upper(4)).toMatch(/Ab4e G4e F4e Ab4e$/)
    // Left hand: the figuration held by the pedal ends at the next bass, which stays in the same voice.
    const left = staffLine(sc, 1).split(' | ')
    const leftMeasure = (n: number) => left[n - 1].replace(/^m\d+: /, '')
    expect(leftMeasure(4)).toBe('Ab2q Eb3h Eb3q')
    expect(leftMeasure(19)).toBe('Bb2h Eb3q Bb2q')
    expect(leftMeasure(20)).toBe('Gb2q Db3q Gb3q Db3q')
  })

  describe('a take in 6/8 with a steady left hand and duplets (23 Dec.)', () => {
    const write = (grid: 'auto' | 'eighth_duplet') => {
      const sc = fixtureScore('fp7-duplets.json', [6, 8], 'Bb')
      insertCapture(sc, {
        capture: 'c1',
        staff: sc.staves[0].id,
        measure: 1,
        grid,
        keep: 'both',
        chords: 'split',
        tempo: 135,
      })
      expect(validateScore(sc)).toEqual([])
      const measures = (staff: number) =>
        staffLine(sc, staff)
          .split(' | ')
          .map((m) => m.replace(/^m\d+: /, ''))
      return { right: measures(0), left: measures(1), sc }
    }

    it.each(['auto', 'eighth_duplet'] as const)('writes duplets over eighths (%s)', (grid) => {
      const { right, left } = write(grid)
      // The melody released E♭4 after A♭4: legato, not a bass held under it.
      expect(right[27]).toMatch(/^<Db4 F4>q\. 2:3\[Eb4e Ab4e\]/)
      expect(right[36]).toBe('2:3[Ab4e Bb4e] 2:3[F4e Ab4e]')
      // C4, over middle C, stays in the figure of the left hand.
      expect(left[36]).toBe('Db3e Ab3e C4e Ab3e F3e Ab3e')
      // Eighths missing one after the other, given to the right hand with the melody or over middle C.
      expect(left.slice(12, 14)).toEqual(Array(2).fill('Bb2e Ab3e C4e Ab3e C4e Ab3e'))
      // Nearly every measure of the left hand is six eighths, without a tied sixteenth.
      expect(left.filter((m) => /\ds/.test(m)).length).toBeLessThanOrEqual(4)
    })

    it('says when writing the take again changes nothing', () => {
      const { sc } = write('auto')
      const again = (measure: number) =>
        insertCapture(sc, {
          capture: 'c1',
          staff: sc.staves[0].id,
          measure,
          grid: 'eighth_duplet',
          keep: 'both',
          chords: 'split',
          tempo: 135,
        }).summary
      expect(again(1)).toContain('Nothing changed')
      expect(again(2)).not.toContain('Nothing changed')
    })

    it('exports the duplets as 2 in the time of 3, read back alike', () => {
      const xml = toMusicXml(write('auto').sc)
      expect(xml).toContain('<actual-notes>2</actual-notes>')
      expect(xml).toContain('<normal-notes>3</normal-notes>')
    })
  })

  it("keeps the left hand's melody in the left hand where it climbs into the chords (Chopin, prelude no. 6)", () => {
    const sc = fixtureScore('fp7-prelude.json', [3, 4], 'B')
    insertCapture(sc, {
      capture: 'c1',
      staff: sc.staves[0].id,
      measure: 1,
      grid: 'auto',
      keep: 'both',
      chords: 'split',
      tempo: 45,
    })
    expect(validateScore(sc)).toEqual([])
    const measures = (staff: number) =>
      staffLine(sc, staff)
        .split(' | ')
        .map((m) => m.replace(/^m\d+: /, ''))
    const [right, left] = [measures(0), measures(1)]
    // D4 and C♯4, struck with the chords F♯4 B4, go on with the arpeggio B2 D3 F♯3 B3.
    expect(left[0]).toBe('B2s D3s F#3s B3s D4q C#4e. D4s')
    expect(right[0]).toBe('<D4 F#4 B4>e B4e <F#4 B4>e B4e <F#4 B4>e B4e')
    // M. 2: D4 is the right hand's, in each chord; B3 the left hand's.
    expect(left[1]).toBe('B3q. F#3e D3e C#3e')
    expect(right[1]).toBe('<D4 F#4 B4>e B4e <D4 F#4 B4>e B4e <D4 F#4 B4>e B4e')
    // M. 4: F♯4 stays in the right hand's chords; m. 6: the chromatic descent of the left hand.
    expect(left[3]).toBe('D4q. B3e F#3e D3e')
    expect(left[5]).toBe('F#4q Fn4q E4e D4e')
  })

  it('writes the bass of the left hand in voice 2 only where the finger holds it (« Sursis »)', () => {
    const sc = fixtureScore('fp7-rubato.json')
    insertCapture(sc, {
      capture: 'c1',
      staff: sc.staves[0].id,
      measure: 1,
      grid: 'auto',
      keep: 'both',
      chords: 'split',
    })
    expect(validateScore(sc)).toEqual([])
    const left = staffLine(sc, 1).split(' | ')
    const measure = (n: number) => left[n - 1].replace(/^m\d+: /, '')
    // G♭2 held three beats under the figuration: a voice of its own; the inner D♭3 no longer.
    expect(measure(2)).toBe('ze Db3e Gb3e Gb3e~ Gb3h & Gb2h. xq')
    // D♭2 released soon after A♭2: one voice.
    expect(measure(4)).toBe('Db2e Ab2e <Db3 F3>h.')
    expect(measure(13)).toBe('C2e G2e Eb3h.')
  })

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
    expect(rightHand(sc)).toMatch(/^m1: C4e D4e E4e F4e G4e A4e \| m2: B4e C5e z[^|]*\|/)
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

/** A take recopied from a debug export (`src/midi/fixtures/`), in a new score with a piano, from `from` to `to` s. */
function fixtureScore(file: string, time?: [number, number], tonic = 'Bb'): Score {
  const take = JSON.parse(readFileSync(new URL(`./fixtures/${file}`, import.meta.url), 'utf8')) as {
    duration: number
    notes: [number, number, number, number][]
    pedal: [number, number][]
  }
  const sc = createEmptyScore()
  if (time) setKeyTime(sc, { key: { tonic, mode: 'minor' }, time: { beats: time[0], beatType: time[1] } })
  addStaff(sc, { instrument: 'piano' })
  addCapture(sc, {
    kind: 'notes',
    duration: take.duration,
    notes: take.notes.map(([midi, start, duration, velocity]) => ({ midi, start, duration, confidence: 1, velocity })),
    midi: { from: 'keyboard', name: 'Roland FP Series', pedal: take.pedal },
  })
  return sc
}

/** Measures of a staff whose voice 1 only rests while another voice plays notes. */
function emptyUpperVoice(sc: Score, staff: number): number[] {
  return sc.staves[staff].measures.flatMap((measure, index) =>
    measure.events.every((event) => event.kind === 'rest') &&
    (measure.extraVoices ?? []).some((voice) => voice.some((event) => event.kind === 'note'))
      ? [index + 1]
      : [],
  )
}

describe('two-part take (FP-7, 13 Dec. 2026)', () => {
  it('writes the melody and its chords in voice 1 of the right hand, a second voice only where it is needed', () => {
    const sc = fixtureScore('fp7-two-parts.json', [4, 4])
    const result = insertCapture(sc, {
      capture: 'c1',
      staff: sc.staves[0].id,
      measure: 1,
      grid: 'auto',
      keep: 'both',
      chords: 'split',
      tempo: 69,
    })
    expect(validateScore(sc)).toEqual([])
    // Runs and turns get 32nd notes: 22 notes were dropped in sixteenths only.
    expect(result.warnings.filter((warning) => /dropped/.test(warning)).length).toBeLessThan(8)
    expect(scoreView(sc)).toMatch(/[A-G][b#n]?\d+t\b/)
    // The run over the keyboard changes hands once: its low notes (A2, C3) stay in the left hand.
    const lowest = Math.min(
      ...sc.staves[0].measures.flatMap((measure) =>
        measureEvents(measure).flatMap((event) =>
          event.kind === 'note' ? event.heads.map((h) => midiNumber(h.pitch)) : [],
        ),
      ),
    )
    expect(lowest).toBeGreaterThanOrEqual(50)
    expect(emptyUpperVoice(sc, 0)).toEqual([])
    expect(emptyUpperVoice(sc, 1)).toEqual([])
    // Voice 1 carries most of the right hand: the second voice is only for notes held under or over others.
    const count = (staff: number, voice: number) =>
      sc.staves[staff].measures
        .flatMap((measure) => (voice === 1 ? measure.events : (measure.extraVoices?.[voice - 2] ?? [])))
        .filter((event) => event.kind === 'note').length
    expect(count(0, 2)).toBeLessThan(count(0, 1) / 3)
  })

  it('finds where the playing becomes regular, and writes each section as a take of its own', () => {
    const sc = fixtureScore('fp7-two-parts.json', [4, 4])
    const sections = captureSections(sc.captures![0])!
    expect(sections).toHaveLength(2)
    expect(sections[1].from).toBeGreaterThan(40)
    expect(sections[1].from).toBeLessThan(52)
    expect(sections[1].time?.clear).toBe(true)
    expect(captureView(sc)).toMatch(
      /sections where the playing changes: 0\.00–\d+\.\d+ s free.*; from \d+\.\d+ s regular, likely 4\/4/,
    )
    // A take clear as a whole has no sections.
    expect(captureSections(fixtureScore('fp7-rubato.json').captures![0])).toBeUndefined()

    const first = insertCapture(sc, {
      capture: 'c1',
      staff: sc.staves[0].id,
      measure: 1,
      grid: 'auto',
      keep: 'both',
      chords: 'split',
      to: 50.4,
    })
    expect(first.summary).toMatch(/^Wrote c1 up to 50\.40 s/)
    const next = sc.measures.length + 1
    const second = insertCapture(sc, {
      capture: 'c1',
      staff: sc.staves[0].id,
      measure: next,
      grid: 'auto',
      keep: 'both',
      chords: 'split',
      from: 50.4,
    })
    expect(second.summary).toMatch(/^Wrote c1 from 50\.40 s .*tempo quarter = (6\d|7[0-4]) \(estimated\)/)
    expect(validateScore(sc)).toEqual([])
    // The regular part: Db2 or F2 on its downbeats, measure after measure.
    const left = staffLine(sc, 1)
      .split(' | ')
      .slice(next - 1)
    expect(left.length).toBeGreaterThanOrEqual(10)
    for (const measure of left.slice(0, 8)) expect(measure).toMatch(/^m\d+: (3\[)?(<)?Db2/)
    expect(() =>
      insertCapture(sc, { capture: 'c1', staff: sc.staves[0].id, measure: 1, grid: 'auto', keep: 'both', from: 95 }),
    ).toThrow(/c1 has no note from 95\.00 s/)
  })

  it('writes the free part in measures of their own lengths, the run as a cadenza, then the regular part', () => {
    const sc = fixtureScore('fp7-two-parts.json', [4, 4])
    const staff = sc.staves[0].id
    const base = { capture: 'c1', staff, grid: 'auto', keep: 'both', chords: 'split' } as const
    const free = insertCapture(sc, { ...base, measure: 1, to: 43.37, time: 'free' })
    expect(free.summary).toMatch(/measures 1–\d+ in free time: \d\/4 \(m1/)
    const freeCount = sc.measures.length
    const times = sc.measures.map((info) => info.time)
    expect(freeCount).toBeGreaterThanOrEqual(8)
    for (const time of times) {
      expect(time.beatType).toBe(4)
      expect(time.beats).toBeGreaterThanOrEqual(2)
      expect(time.beats).toBeLessThanOrEqual(6)
    }
    expect(new Set(times.map((time) => time.beats)).size).toBeGreaterThan(1)
    expect(validateScore(sc)).toEqual([])

    const cadenza = insertCapture(sc, { ...base, measure: freeCount + 1, from: 43.37, to: 50.4, time: 'cadenza' })
    expect(cadenza.summary).toMatch(
      new RegExp(`measure ${freeCount + 1} as a cadenza: \\d+/4, time signature not printed`),
    )
    const run = sc.measures[freeCount]
    expect(run.timeHidden).toBe(true)
    expect(sc.measures).toHaveLength(freeCount + 1)
    expect(run.time.beats).toBeLessThanOrEqual(32)
    expect(scoreView(sc)).toMatch(new RegExp(`m${freeCount + 1}: [^;]*, \\d+/4 not printed`))
    expect(toMusicXml(sc)).toContain('<time print-object="no">')

    expect(cadenza.summary).toMatch(new RegExp(`set_key_time at measure ${freeCount + 2} \\(this adds the measure\\)`))
    expect(setKeyTime(sc, { measure: freeCount + 2, time: { beats: 4, beatType: 4 } }).summary).toMatch(/added, empty/)
    expect(sc.measures[freeCount + 1]).toMatchObject({ time: { beats: 4, beatType: 4 } })
    expect(sc.measures[freeCount + 1].timeHidden).toBeUndefined()
    insertCapture(sc, { ...base, measure: freeCount + 2, from: 50.4 })
    expect(sc.measures.slice(freeCount + 1).every((info) => info.time.beats === 4)).toBe(true)
    expect(validateScore(sc)).toEqual([])
    expect(() => insertCapture(sc, { ...base, measure: freeCount + 2, from: 43.37, time: 'free', beat: 2 })).toThrow(
      /write it on beat 1/,
    )
  })

  it('refuses free measures over notes already written', () => {
    const sc = fixtureScore('fp7-two-parts.json', [4, 4])
    const staff = sc.staves[0].id
    insertCapture(sc, { capture: 'c1', staff, measure: 1, grid: 'auto', keep: 'both', chords: 'split', from: 50.4 })
    expect(() =>
      insertCapture(sc, { capture: 'c1', staff, measure: 1, grid: 'auto', keep: 'both', to: 43.37, time: 'free' }),
    ).toThrow(/must be empty on every staff/)
    expect(() =>
      insertCapture(sc, {
        capture: 'c1',
        staff,
        measure: sc.measures.length + 1,
        grid: 'eighth',
        keep: 'pitches',
        time: 'cadenza',
      }),
    ).toThrow(/keeps the rhythm played/)
  })
})
