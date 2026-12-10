import { spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { performance } from '../capture/performance'
import { captureView } from '../captureView'
import { createEmptyScore } from '../empty'
import { toMusicXml } from '../export/musicxml'
import type { Score } from '../model/types'
import { scoreView } from '../scoreView'
import { validateScore } from '../validate'
import { addDynamic } from './addDynamic'
import { addStaff } from './addStaff'
import { applyRhythm } from './applyRhythm'
import { addCapture } from './captures'
import { insertCapture } from './insertCapture'
import { insertNotes } from './insertNotes'
import { insertPattern } from './insertPattern'
import { setKeyTime } from './setKeyTime'

const JITTER = [0, 25, -30, 15, -20, 30, -10, 20]

/** Flute and cellos in C minor, cello arpeggios in triplets in measures 1–2. */
function start(): Score {
  const score = createEmptyScore()
  addStaff(score, { instrument: 'flute' })
  addStaff(score, { instrument: 'cello' })
  setKeyTime(score, { key: { tonic: 'C', mode: 'minor' }, time: { beats: 4, beatType: 4 } })
  insertPattern(score, {
    staff: 'cello',
    measures: { from: 1, to: 2 },
    pitches: ['C', 'Eb', 'G'],
    pattern: 'up',
    rhythm: 'eighth_triplet',
  })
  return score
}

/** The view line of a staff: "m1: … | m2: … |". */
function line(score: Score, staff: string): string {
  return scoreView(score)
    .split('\n')
    .find((text) => text.startsWith(`${staff} m1:`))!
    .slice(staff.length + 1)
}

function measureText(score: Score, staff: string, measure: number): string {
  return line(score, staff)
    .split(' | ')
    .find((part) => part.startsWith(`m${measure}:`))!
    .slice(`m${measure}: `.length)
    .replace(/ \|$/, '')
}

const expectValid = (score: Score) => expect(validateScore(score)).toEqual([])

/** Staff id of an instrument (the piano's right hand for "piano"). */
const id = (score: Score, instrument: string, index = 0) =>
  score.staves.filter((staff) => staff.instrument === instrument)[index].id

describe('addCapture', () => {
  it('numbers captures and survives JSON', () => {
    const score = start()
    expect(addCapture(score, performance('G4q A4q')).id).toBe('c1')
    expect(addCapture(score, performance('xq xq', { taps: true })).id).toBe('c2')
    expect(JSON.parse(JSON.stringify(score))).toEqual(score)
    expectValid(score)
    score.captures!.push({ ...score.captures![0] })
    expect(validateScore(score)).toContain('capture c1 is defined twice')
  })

  it('refuses invalid data', () => {
    const score = start()
    expect(() =>
      addCapture(score, { kind: 'notes', duration: 1, notes: [{ start: Number.NaN, duration: 1, confidence: 1 }] }),
    ).toThrow(/Invalid capture/)
  })
})

describe('insertCapture', () => {
  it('writes a sung melody in eighths ("transcris ces notes en croches")', () => {
    const score = start()
    addCapture(score, performance('G4q F4e Eb4e. D4s C4h', { jitter: JITTER }))
    const result = insertCapture(score, { capture: 'c1', staff: 'flute', measure: 3, grid: 'eighth', keep: 'pitches' })
    expect(measureText(score, 'p1', 3)).toBe('G4e F4e Eb4e D4e C4e re rq')
    expect(result.summary).toMatch(/c1 \(keep pitches\) on p1 "Flûte", measures 3–3: 5 note/)
    expectValid(score)
  })

  it('keeps rhythm and pitches, an octave higher, and says which tempo it used', () => {
    const score = start()
    addCapture(score, performance('C4q. D4e Eb4q F4q G4h G4h', { jitter: JITTER, qpm: 100 }))
    const result = insertCapture(score, {
      capture: 'c1',
      staff: 'flute',
      measure: 2,
      grid: 'auto',
      keep: 'both',
      octave: 1,
    })
    expect(measureText(score, 'p1', 2)).toBe('C5q. D5e Eb5q F5q')
    expect(measureText(score, 'p1', 3)).toBe('G5h G5h')
    expect(result.summary).toMatch(/tempo quarter = (99|10\d) \(estimated\); shifted \+1 octave/)
    expectValid(score)
  })

  it('writes from a beat and extends the score', () => {
    const score = start()
    addCapture(score, performance('C5q D5q E5q F5q G5w'))
    insertCapture(score, { capture: 'c1', staff: 'flute', measure: 3, beat: 3, grid: 'auto', keep: 'both' })
    expect(score.measures).toHaveLength(5)
    expect(measureText(score, 'p1', 3)).toBe('rh C5q D5q')
    expect(measureText(score, 'p1', 4)).toBe('En5q F5q G5h~')
    expect(measureText(score, 'p1', 5)).toBe('G5h rh')
    expect(measureText(score, id(score, 'cello'), 5)).toBe('R')
    expectValid(score)
  })

  it('places the notes after a count-in', () => {
    const score = start()
    // Count-in at 90, then the first note on beat 2.
    addCapture(score, performance('rq Eb4q F4e G4e Ab4q', { click: true }))
    insertCapture(score, { capture: 'c1', staff: 'flute', measure: 1, grid: 'auto', keep: 'both' })
    expect(measureText(score, 'p1', 1)).toBe('rq Eb4q F4e G4e Ab4q')
    expectValid(score)
  })

  it('writes a tapped rhythm on given pitches, and chords for the piano', () => {
    const score = start()
    addCapture(score, performance('xq xe xe xq xq', { taps: true }))
    insertCapture(score, {
      capture: 'c1',
      staff: 'cello',
      measure: 3,
      grid: 'auto',
      keep: 'rhythm',
      pitches: ['C', 'G'],
    })
    expect(measureText(score, id(score, 'cello'), 3)).toBe('C3q G2e C3e G2q C3q')
    addStaff(score, { instrument: 'piano' })
    addCapture(score, performance('<C4 Eb4 G4>h <B3 D4 F4>h', { jitter: JITTER }))
    insertCapture(score, { capture: 'c2', staff: id(score, 'piano'), measure: 1, grid: 'auto', keep: 'both' })
    expect(measureText(score, id(score, 'piano'), 1)).toBe('<C4 Eb4 G4>h <Bn3 D4 F4>h')
    insertCapture(score, { capture: 'c2', staff: 'flute', measure: 1, grid: 'auto', keep: 'both', chords: 'top' })
    expect(measureText(score, 'p1', 1)).toBe('G4h F4h')
    expectValid(score)
  })

  it('moves dynamics and hairpins it overwrites', () => {
    const score = start()
    insertNotes(score, {
      staff: 'flute',
      measure: 1,
      notes: ['C5', 'D5', 'Eb5', 'F5'].map((pitch) => ({ pitch, duration: 'quarter' as const })),
    })
    addDynamic(score, {
      staff: 'flute',
      measure: 1,
      beat: 2,
      mark: 'p',
      hairpin: { type: 'crescendo', endMeasure: 1, endBeat: 4 },
    })
    addCapture(score, performance('G4h. A4q'))
    insertCapture(score, { capture: 'c1', staff: 'flute', measure: 1, grid: 'auto', keep: 'both' })
    expect(measureText(score, 'p1', 1)).toBe('!p!!<(!G4h. !<)!An4q')
    expectValid(score)
  })

  it('refuses to cut a tuplet, and explains missing captures', () => {
    const score = start()
    expect(() =>
      insertCapture(score, { capture: 'c1', staff: 'flute', measure: 1, grid: 'auto', keep: 'both' }),
    ).toThrow(/no capture yet/)
    addCapture(score, performance('C3q D3q'))
    expect(() =>
      insertCapture(score, { capture: 'c1', staff: 'cello', measure: 1, beat: 1.5, grid: 'auto', keep: 'both' }),
    ).toThrow(/cuts a tuplet/)
    expect(() =>
      insertCapture(score, { capture: 'c9', staff: 'cello', measure: 1, grid: 'auto', keep: 'both' }),
    ).toThrow(/captures are c1/)
  })

  it('exports valid MusicXML', (context) => {
    if (spawnSync('xmllint', ['--version']).status !== 0) context.skip()
    const score = start()
    addCapture(score, performance('C5q 3[D5e Eb5e F5e] G5q. Ab5e | <G4 B4 D5>w', { jitter: JITTER }))
    insertCapture(score, { capture: 'c1', staff: 'flute', measure: 3, grid: 'auto', keep: 'both' })
    const file = join(mkdtempSync(join(tmpdir(), 'btm-')), 'capture.musicxml')
    writeFileSync(file, toMusicXml(score))
    const lint = spawnSync('xmllint', ['--noout', '--nonet', '--schema', 'tools/musicxml-xsd/musicxml.xsd', file], {
      encoding: 'utf8',
    })
    expect(lint.stderr).toContain('validates')
    expectValid(score)
  })
})

describe('applyRhythm', () => {
  it('gives a tapped rhythm to the cello arpeggios (audio corpus)', () => {
    const score = start()
    addCapture(score, performance('xq xe xe xq xq', { taps: true, jitter: JITTER }))
    const result = applyRhythm(score, {
      capture: 'c1',
      selection: { staff: 'cello', measures: { from: 1, to: 2 } },
      grid: 'auto',
    })
    expect(line(score, id(score, 'cello'))).toBe('m1: C3q Eb3e G3e C3q Eb3q | m2: G3q C3e Eb3e G3q C3q |')
    expect(result.summary).toMatch(/repeated every 4 quarter/)
    expect(result.summary).toMatch(/only the first 10 of the 24 pitches/)
    expectValid(score)
  })

  it('repeats a short rhythm and keeps chords', () => {
    const score = start()
    addStaff(score, { instrument: 'piano' })
    insertNotes(score, {
      staff: id(score, 'piano', 1),
      measure: 1,
      notes: [
        { chord: ['C3', 'Eb3', 'G3'], duration: 'half' },
        { chord: ['B2', 'D3', 'F3'], duration: 'half' },
      ],
    })
    addCapture(score, performance('xe xe xq', { taps: true }))
    applyRhythm(score, {
      capture: 'c1',
      selection: { staff: id(score, 'piano', 1), measures: { from: 1, to: 1 } },
      grid: 'auto',
    })
    expect(measureText(score, id(score, 'piano', 1), 1)).toBe(
      '<C3 Eb3 G3>e <Bn2 D3 F3>e <C3 Eb3 G3>q <Bn2 D3 F3>e <C3 Eb3 G3>e <Bn2 D3 F3>q',
    )
    expectValid(score)
  })

  it('retimes the first notes of a passage and keeps the next ones (André, 8 Dec.)', () => {
    const score = start()
    insertNotes(score, {
      staff: 'flute',
      measure: 1,
      notes: [
        { rest: true, duration: 'half' },
        { pitch: 'B4', duration: 'eighth' },
        { pitch: 'F#4', duration: 'quarter' },
        { pitch: 'G4', duration: '16th' },
        { pitch: 'D5', duration: '16th' },
      ],
    })
    // Three notes played after a count-in, the first a sixteenth before beat 3, with some timing errors:
    // the tempo stays the count-in's (three notes do not show a drift), the D5 stays on its beat.
    addCapture(score, performance('rq re rs xe xe. xe', { click: true, taps: true, jitter: [20, -25, 15] }))
    const result = applyRhythm(score, {
      capture: 'c1',
      selection: { staff: 'flute', measures: { from: 1, to: 1 } },
      grid: 'auto',
    })
    expect(measureText(score, 'p1', 1)).toBe('rq re rs Bn4s~ Bn4s F#4e. G4e. D5s')
    expect(result.summary).toMatch(/first 3 of the 4 notes got the rhythm; the notes after them were kept/)
    expect(result.summary).toMatch(/tempo quarter = 90/)
    expectValid(score)
  })

  it('gives the rhythm to the selected notes only', () => {
    const score = start()
    insertNotes(score, {
      staff: 'flute',
      measure: 1,
      notes: ['C5', 'D5', 'Eb5', 'F5'].map((pitch) => ({ pitch, duration: 'quarter' as const })),
    })
    const notes = score.staves[0].measures[0].events.map((event) => event.id)
    addCapture(score, performance('xe xs xs', { taps: true }))
    applyRhythm(score, { capture: 'c1', selection: { notes: notes.slice(1, 3) }, grid: 'auto' })
    // D5 gets an eighth; Eb5 comes a sixteenth later and lasts until F5, which stays on beat 4.
    expect(measureText(score, 'p1', 1)).toBe('C5q D5e Eb5e~ Eb5q F5q')
    expectValid(score)
    // A rhythm longer than the selection would overwrite the next note.
    addCapture(score, performance('xh xh', { taps: true }))
    const again = score.staves[0].measures[0].events.map((event) => event.id)
    expect(() => applyRhythm(score, { capture: 'c2', selection: { notes: again.slice(0, 2) }, grid: 'auto' })).toThrow(
      /longer than the selected notes/,
    )
  })

  it('needs notes to re-pitch', () => {
    const score = start()
    addCapture(score, performance('xq xq', { taps: true }))
    expect(() =>
      applyRhythm(score, { capture: 'c1', selection: { staff: 'flute', measures: { from: 1, to: 1 } }, grid: 'auto' }),
    ).toThrow(/no notes/)
  })
})

describe('captureView', () => {
  it('shows what was heard and the default reading', () => {
    const score = start()
    expect(captureView(score)).toBe('')
    addCapture(score, {
      ...performance('G4q A4e Bb4e C5h'),
      notes: performance('G4q A4e Bb4e C5h').notes.map((note, i) =>
        i === 2 ? { ...note, confidence: 0.3, alt: 71 } : note,
      ),
    })
    addCapture(score, performance('xq xe xe xq', { taps: true, click: true }))
    const view = captureView(score)
    expect(view).toContain('- c1: microphone, 4 pitched note(s), 4.17 s, no count-in, range G4–C5')
    expect(view).toContain('G4 0.50+0.60, An4 1.17+0.30, Bb4?(or Bn4) 1.50+0.30, C5 1.83+1.20')
    expect(view).toContain(
      'Default reading (grid auto, 4/4, estimated tempo quarter = 90 (first note = beat 1)): G4q An4e Bb4e C5h',
    )
    expect(view).toContain('- c2: microphone, tapped rhythm, 4 tap(s), 3.50 s, count-in at quarter = 90')
    expect(view).toContain('tempo quarter = 90 (count-in)): xq xe xe xq')
  })
})
