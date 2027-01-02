import { describe, expect, it } from 'vitest'
import { createScore } from '../build'
import { addCapture } from '../ops/captures'
import type { Score } from '../model/types'
import { groupOnsets } from './chords'
import { QUARTER, Timeline } from './meter'
import { performance, type PerformanceOptions } from './performance'
import { type Grid, GridPlan, quantizeOnsets } from './quantize'
import { type Keep, renderCapture } from './render'
import { inputsText } from './spell'

const JITTER = [0, 25, -30, 15, -20, 30, -10, 20]

function score(beats = 4, beatType = 4, fifths = 0): Score {
  return createScore({
    title: 't',
    key: { fifths, mode: 'major' },
    time: { beats, beatType },
    measureCount: 1,
  })
}

interface Case {
  grid?: Grid
  keep?: Keep
  time?: [number, number]
  qpm?: number
  sequence?: string[][]
  anchor?: number
}

/** Renders a performance at measure 1 and returns its text and tempo. */
function render(text: string, perf: PerformanceOptions = {}, options: Case = {}) {
  const s = score(...(options.time ?? [4, 4]))
  const capture = addCapture(s, performance(text, perf))
  const timeline = new Timeline(s)
  const rendered = renderCapture({
    capture,
    timeline,
    anchor: options.anchor ?? 0,
    grid: options.grid ?? 'auto',
    keep: options.keep ?? 'both',
    qpm: options.qpm,
    sequence: options.sequence,
  })
  return {
    text: inputsText(rendered.notes, timeline, rendered.regionStart),
    qpm: Math.round(rendered.qpm ?? 0),
    rendered,
  }
}

describe('groupOnsets', () => {
  const note = (midi: number, start: number, duration = 0.5, confidence = 0.9) => ({
    midi,
    start,
    duration,
    confidence,
  })

  it('groups notes that start together into chords', () => {
    const onsets = groupOnsets([note(60, 0), note(64, 0.02), note(67, 0.045), note(62, 1)])
    expect(onsets.map((o) => o.midis)).toEqual([[60, 64, 67], [62]])
  })

  it('anchors the chord window on its first note', () => {
    const run = [note(60, 0, 0.06), note(64, 0.05, 0.06), note(67, 0.1, 0.06)]
    expect(groupOnsets(run).map((o) => o.midis)).toEqual([[60, 64], [67]])
  })

  it('groups a rolled chord whose notes keep sounding (André, FP-7)', () => {
    // Ab major rolled from the bass over 106 ms under the pedal, then the melody.
    const rolled = [note(51, 0.415, 3.9), note(56, 0.452, 3.8), note(63, 0.462, 3.3), note(60, 0.515, 3.7)]
    const onsets = groupOnsets([...rolled, note(72, 0.521, 1.8), note(70, 2.32, 0.7)])
    expect(onsets.map((o) => o.midis)).toEqual([[51, 56, 60, 63, 72], [70]])
    expect(onsets[0].time).toBe(0.415)
  })

  it('folds a trill, a mordent and grace notes', () => {
    const trill = [63, 65, 63, 65, 63, 65, 63, 65, 63].map((midi, i) =>
      note(midi, 16.4 + [0, 0.238, 0.404, 0.508, 0.587, 0.704, 0.76, 0.87, 0.945][i], 0.08),
    )
    const onsets = groupOnsets(
      [
        note(70, 6.4, 1.7),
        note(68, 8.074, 0.1), // mordent Ab G Ab
        note(67, 8.174, 0.14),
        note(68, 8.357, 0.8),
        note(63, 14.341, 0.09), // grace note before D5
        note(62, 14.499, 1.9),
        ...trill,
        note(62, 17.685, 0.2),
      ],
      'all',
      60,
    )
    expect(onsets.map((o) => o.midis)).toEqual([[70], [68], [62], [63], [62]])
    expect(onsets[1]).toMatchObject({ time: 8.174, ornament: { type: 'mordent' } })
    expect(onsets[1].folded?.map((f) => f.number)).toEqual([3, 4])
    expect(onsets[2].graces?.map((g) => g.number)).toEqual([5])
    expect(onsets[3]).toMatchObject({ time: 16.4, ornament: { type: 'trill', upper: 65 } })
    expect(onsets[3].folded).toHaveLength(8)
    // A quick note far below (a bass of the other hand) is not a grace note.
    const far = groupOnsets([note(70, 6.4, 1.7), note(44, 14.341, 0.09), note(72, 14.499, 1.9)], 'all', 60)
    expect(far.map((o) => o.midis)).toEqual([[70], [44], [72]])
  })

  it('keeps fast scales, dotted rhythms and chords with a second', () => {
    const scale = [60, 62, 64, 65, 67, 69].map((midi, i) => note(midi, i * 0.1, 0.1))
    expect(groupOnsets(scale)).toHaveLength(6)
    expect(groupOnsets(scale).some((o) => o.ornament || o.graces)).toBe(false)
    // Dotted eighth and sixteenth at quarter = 60, played straight.
    const dotted = [note(60, 0, 0.75), note(62, 0.75, 0.25), note(64, 1, 1)]
    expect(groupOnsets(dotted, 'all', 60)).toHaveLength(3)
    expect(groupOnsets([note(60, 0), note(62, 0.01)]).map((o) => o.midis)).toEqual([[60, 62]])
  })

  it('removes duplicates, reduces to the top or bottom voice and clips ends', () => {
    const notes = [note(60, 0, 2), note(60, 0.01, 1, 0.5), note(64, 0), note(62, 1), note(65, 1)]
    expect(groupOnsets(notes).map((o) => o.midis)).toEqual([
      [60, 64],
      [62, 65],
    ])
    expect(groupOnsets(notes, 'top').map((o) => o.midis)).toEqual([[64], [65]])
    expect(groupOnsets(notes, 'bottom').map((o) => o.midis)).toEqual([[60], [62]])
    expect(groupOnsets(notes)[0].end).toBe(1)
  })
})

describe('tempo estimation', () => {
  const estimate = (text: string, perf: PerformanceOptions = {}, time: [number, number] = [4, 4]) => {
    const s = score(...time)
    const onsets = groupOnsets(performance(text, perf).notes)
    const plan = new GridPlan('auto', new Timeline(s))
    return quantizeOnsets(
      onsets.map((o) => o.time),
      { plan, anchor: 0 },
    )
  }

  it.each([
    ['quarters at 90', 'C4q D4q E4q F4q G4q', 90],
    ['quarters at 120', 'C4q D4q E4q F4q G4q', 120],
    ['eighths at 90', 'C4e D4e E4e F4e G4e A4e B4e C5e', 90],
    ['dotted rhythm at 90', 'C4q. D4e E4q F4q G4h A4h', 90],
    ['dotted rhythm at 72', 'C4q. D4e E4q F4q G4h A4h', 72],
  ])('%s', (_, text, qpm) => {
    expect(Math.abs(estimate(text, { qpm }).qpm - qpm)).toBeLessThan(1.5)
    expect(Math.abs(estimate(text, { qpm, jitter: JITTER }).qpm - qpm)).toBeLessThan(3)
  })

  it('prefers the reading closest to quarter = 90', () => {
    // Quarters at 160 read as eighths at 80.
    expect(Math.round(estimate('C4q D4q E4q F4q G4q A4q', { qpm: 160 }).qpm)).toBe(80)
  })

  it('finds triplets in one beat', () => {
    const result = estimate('C4q 3[D4e E4e F4e] G4q A4q', { qpm: 90, jitter: JITTER })
    expect(Math.abs(result.qpm - 90)).toBeLessThan(2.5)
    expect([...result.ternary]).toEqual([QUARTER])
    expect(result.ticks).toEqual([0, 12, 16, 20, 24, 36].map((tick) => (tick * QUARTER) / 12))
  })

  it('handles one or two onsets', () => {
    expect(estimate('C4q').qpm).toBe(90)
    expect(estimate('C4q D4q', { qpm: 100 }).ticks).toEqual([0, QUARTER])
  })
})

describe('renderCapture', () => {
  it('keeps the pitches on one grid value ("en croches")', () => {
    const played = 'G4q A4e Bb4e. C5s D5h'
    expect(render(played, {}, { keep: 'pitches', grid: 'eighth' }).text).toBe('G4e A4e Bb4e C5e D5e')
    expect(render(played, {}, { keep: 'pitches', grid: 'eighth_triplet' }).text).toBe('3[G4e A4e Bb4e] 3[C5e D5e ze]')
    expect(() => render(played, {}, { keep: 'pitches', grid: 'auto' })).toThrow(/grid such as/)
  })

  it('keeps the rhythm and the pitches, with jitter', () => {
    const played = 'C5q. D5e E5q F5q | G5h A5q B5q'.replace(' |', '')
    expect(render(played).text).toBe('C5q. D5e E5q F5q | G5h A5q B5q')
    expect(render(played, { jitter: JITTER }).text).toBe('C5q. D5e E5q F5q | G5h A5q B5q')
    expect(render(played, { jitter: JITTER, qpm: 110 }).qpm).toBeGreaterThan(105)
  })

  it('keeps rests after short notes, and fills staccato notes to the next one', () => {
    expect(render('C4q zq D4q zq E4h').text).toBe('C4q zq D4q zq | E4h')
    expect(render('C4q zq D4q zq E4h', { legato: 0.5 }).text).toBe('C4e ze zq D4e ze zq | E4q')
    expect(render('C4e D4e E4e F4e G4q', { legato: 0.3 }).text).toBe('C4e D4e E4e F4e G4e')
  })

  it('ends the last note on a beat when it is long', () => {
    expect(render('C4q D4h.').text).toBe('C4q D4h.')
    expect(render('C4h D4h E4h.').text).toBe('C4h D4h | E4h.')
  })

  it('writes chords and triplets', () => {
    expect(render('<C4 E4 G4>h <D4 F4 A4>h').text).toBe('<C4 E4 G4>h <D4 F4 A4>h')
    expect(render('C4q 3[D4e E4e F4e] G4q A4q', { jitter: JITTER }).text).toBe('C4q 3[D4e E4e F4e] G4q A4q')
  })

  it('uses the count-in for tempo and downbeat', () => {
    // First note on beat 2 after the count-in.
    const result = render('C4q D4q E4q', { click: true, start: 1 }, {})
    expect(result.text).toBe('C4q D4q E4q')
    const late = render('zq C4q D4q E4q', { click: true })
    expect(late.text).toBe('C4q D4q E4q')
    expect(late.rendered.regionStart).toBe(QUARTER)
    expect(late.rendered.tempo).toBe('click')
  })

  it('follows a player who drifts from the count-in, within a few percent', () => {
    // André's tapped rhythm after a count-in at 90, without a metronome: played at about 84.
    const rhythm = 'xe xq xe xq xq xq'
    const drifting = (qpm: number) => {
      const s = score()
      const played = performance(rhythm, { taps: true, click: true, qpm, jitter: JITTER })
      const capture = addCapture(s, { ...played, click: { qpm: 90, downbeat: played.click!.downbeat } })
      const timeline = new Timeline(s)
      const rendered = renderCapture({ capture, timeline, anchor: 0, grid: 'auto', keep: 'rhythm', sequence: [['C4']] })
      return { text: inputsText(rendered.notes, timeline, rendered.regionStart), rendered }
    }
    const slower = drifting(84)
    expect(slower.text).toBe('C4e C4q C4e C4q C4q | C4q')
    expect(slower.rendered).toMatchObject({ tempo: 'click', clickQpm: 90 })
    expect(Math.round(slower.rendered.qpm!)).toBeGreaterThan(80)
    expect(Math.round(slower.rendered.qpm!)).toBeLessThan(88)
    const steady = drifting(90)
    expect(steady.text).toBe('C4e C4q C4e C4q C4q | C4q')
    expect(Math.round(steady.rendered.qpm!)).toBe(90)
    expect(steady.rendered.clickQpm).toBeUndefined()
  })

  describe('long takes after a count-in at 90', () => {
    /** Timing errors of a player (ms), up to 40, without a pattern the music could follow. */
    const human = [12, -34, 39, -8, 27, -36, 5, 33, -21, -29, 40, 16, -38, 9, -14, 36, -40, 22, 3, -25, 31, -11, 38]
    /** Plays the measures after a count-in, `bend` giving the played time of each written time (seconds). */
    const play = (measures: string[], bend = (time: number) => time, time: [number, number] = [4, 4]) => {
      const s = score(...time)
      const played = performance(measures.join(' | '), { click: true, jitter: human })
      const notes = played.notes.map((note) => ({ ...note, start: bend(note.start) }))
      const capture = addCapture(s, { ...played, notes })
      const timeline = new Timeline(s)
      const rendered = renderCapture({ capture, timeline, anchor: 0, grid: 'auto', keep: 'both' })
      return { text: inputsText(rendered.notes, timeline, rendered.regionStart), rendered }
    }
    const repeated = (...measures: string[]) => Array.from({ length: 24 }, (_, i) => measures[i % measures.length])
    const melody = repeated('C3q E4q G4e A4e G4q', 'F3h A4q G4q', 'G3q. D4e F4q E4q', 'C3q G4q E4h')

    it('stays at the tempo of a player who stays at it', () => {
      const { text, rendered } = play(melody)
      expect(text).toBe(melody.join(' | '))
      expect(Math.abs(rendered.qpm! - 90)).toBeLessThan(2)
    })

    it('follows a tempo that breathes by phrases, or settles away from the count-in', () => {
      // ±6 % over four measures (10.7 s).
      const breathing = (time: number) => time + 0.06 * (10.67 / (2 * Math.PI)) * Math.sin((time * 2 * Math.PI) / 10.67)
      expect(play(melody, breathing).text).toBe(melody.join(' | '))
      expect(play(melody, (time) => time * 1.12).text).toBe(melody.join(' | '))
    })

    it('keeps the beat of the count-in under syncopations', () => {
      const syncopated = repeated('C3e E4q G4e A4q G4q', 'F3q. A4q. G4q')
      // The second note of 3 + 3 + 2 is written across the middle of the measure.
      const written = syncopated.join(' | ').replaceAll('A4q.', 'A4e~ A4q')
      expect(play(syncopated).text).toBe(written)
    })

    it('ends off the beat, and reads 6/8', () => {
      const offbeat = [...melody.slice(0, 23), 'C3q G4q E4e D4e C4e E4e']
      expect(play(offbeat).text).toBe(offbeat.join(' | '))
      const compound = repeated('C3e E4e G4e A4q G4e', 'F3q. A4e G4e F4e')
      expect(play(compound, undefined, [6, 8]).text).toBe(compound.join(' | '))
    })

    it('puts the barlines back on the basses after a free passage', () => {
      // One measure played much slower: the pulse of the count-in would find a beat more in it.
      const slowed = (time: number) => {
        const [from, to] = [10.5 + 0.67, 10.5 + 0.67 + 8 / 3]
        return time + 0.25 * (Math.min(Math.max(time, from), to) - from)
      }
      const text = play(melody, slowed).text.split(' | ')
      expect(text).toHaveLength(24)
      expect(text.slice(8)).toEqual(melody.slice(8))
    })
  })

  it('puts a tapped rhythm on given pitches', () => {
    const taps = render('xq xq xe xe xq', { taps: true }, { keep: 'rhythm', sequence: [['C4'], ['E4']] })
    expect(taps.text).toBe('C4q E4q C4e E4e C4q')
    expect(() => render('xq xq', { taps: true }, { keep: 'both' })).toThrow(/without pitches/)
  })

  it('reads 6/8 at a dotted quarter = 60', () => {
    const played = 'C4q. D4q E4e F4q. G4q.'
    expect(render(played, { qpm: 90 }, { time: [6, 8] }).text).toBe('C4q. D4q E4e | F4q. G4q.')
    expect(() => render(played, {}, { time: [6, 8], keep: 'pitches', grid: 'eighth_triplet' })).toThrow(/does not fit/)
  })
})
