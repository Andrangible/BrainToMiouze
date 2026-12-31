import { DOMParser } from '@xmldom/xmldom'
import { describe, expect, it } from 'vitest'
import { addInstrument, addStaff, createScore, type EventSpec, note, rest, triplet, writeMeasure } from '../build'
import { toMusicXml } from '../export/musicxml'
import { detectChord, detectChords, soundingNotes } from '../harmony'
import { fromMusicXml, type XmlDocument } from '../import/musicxml'
import { chordPitchClasses, chordText, parseChordSymbol, type ChordStyle } from '../model/chord'
import { frac } from '../model/fraction'
import { formatPitch } from '../model/pitch'
import type { KeySignature } from '../model/types'
import { scoreView } from '../scoreView'
import { validateScore } from '../validate'
import { setChordSymbols } from './chordSymbols'
import { setKeyTime } from './setKeyTime'
import { transpose } from './transpose'

const C_MINOR: KeySignature = { fifths: -3, mode: 'minor' }

function score4(measureCount = 2) {
  return createScore({ title: 'T', key: C_MINOR, time: { beats: 4, beatType: 4 }, measureCount })
}

const texts = (score: ReturnType<typeof score4>, staff = 0) =>
  score.staves[staff].measures.map((measure) => (measure.chords ?? []).map(chordText).join(' '))

describe('chord symbols: reading', () => {
  it('reads the usual ways of writing a chord, and keeps the text as written', () => {
    const cases: [string, string, number[]][] = [
      ['A7', 'dominant', [9, 1, 4, 7]],
      ['C-', 'minor', [0, 3, 7]],
      ['Cm7', 'minor-seventh', [0, 3, 7, 10]],
      ['Bbmaj7', 'major-seventh', [10, 2, 5, 9]],
      ['F#ø', 'half-diminished', [6, 9, 0, 4]],
      ['Bdim7', 'diminished-seventh', [11, 2, 5, 8]],
      ['Gsus4', 'suspended-fourth', [7, 0, 2]],
      ['D7sus4', 'suspended-fourth', [2, 7, 9, 0]],
      ['C6/9', 'major-sixth', [0, 4, 7, 9, 2]],
      ['E', 'major', [4, 8, 11]],
      ['sib7', 'dominant', [10, 2, 5, 8]],
      ['do mineur', 'minor', [0, 3, 7]],
      ['mi bémol maj7', 'major-seventh', [3, 7, 10, 2]],
    ]
    for (const [text, kind, pcs] of cases) {
      const chord = parseChordSymbol(text)
      expect(chord.kind, text).toBe(kind)
      expect(chordPitchClasses(chord), text).toEqual(pcs)
    }
    expect(parseChordSymbol('C-').text).toBe('-')
    expect(chordText(parseChordSymbol('Bb7(b9)'))).toBe('Bb7(♭9)')
    expect(chordPitchClasses(parseChordSymbol('C7(b9)'))).toEqual([0, 4, 7, 10, 1])
    expect(chordPitchClasses(parseChordSymbol('C7b5'))).toEqual([0, 4, 6, 10])
    const slash = parseChordSymbol('G7/B')
    expect(slash.bass).toEqual({ step: 'B', alter: 0 })
    expect(chordText(slash)).toBe('G7/B')
  })

  it('reads roots and basses typed in lowercase, French names first', () => {
    const cases: [string, string][] = [
      ['f-', 'F-'],
      ['c', 'C'],
      ['b7', 'B7'],
      ['bb7', 'Bb7'],
      ['ab^7', 'AbΔ7'],
      ['f#h7', 'F#ø7'],
      ['ebmaj7/bb', 'Ebmaj7/Bb'],
      ['c/e', 'C/E'],
      ['d-7/g', 'D-7/G'],
      // French names win over a letter…
      ['fa-', 'F-'],
      ['fa', 'F'],
      ['do7', 'C7'],
      ['fa#m7/do', 'F#m7/C'],
      ['c/fa', 'C/F'],
      ['C/Do', 'C/C'],
      ['sib/ré', 'Bb/D'],
      // … unless they leave something that is no chord.
      ['faug', 'Faug'],
      ['ddim7', 'Ddim7'],
      ['Fa-', 'F-'],
      // An uppercase letter is always the English one: D diminished.
      ['Do7', 'D°7'],
    ]
    for (const [text, read] of cases) expect(chordText(parseChordSymbol(text)), text).toBe(read)
  })

  it('reads the chord qualities of iReal Pro, with its characters', () => {
    // Every quality iReal Pro offers, on C: the notes they mean.
    const cases: [string, number[]][] = [
      ['C5', [0, 7]],
      ['C2', [0, 4, 7, 2]],
      ['Cadd9', [0, 4, 7, 2]],
      ['C+', [0, 4, 8]],
      ['Co', [0, 3, 6]],
      ['Ch', [0, 3, 6, 10]],
      ['Csus', [0, 5, 7]],
      ['C^', [0, 4, 7, 11]],
      ['C-', [0, 3, 7]],
      ['C^7', [0, 4, 7, 11]],
      ['C-7', [0, 3, 7, 10]],
      ['C7', [0, 4, 7, 10]],
      ['C7sus', [0, 5, 7, 10]],
      ['Ch7', [0, 3, 6, 10]],
      ['Co7', [0, 3, 6, 9]],
      ['C^9', [0, 4, 7, 11, 2]],
      ['C^13', [0, 4, 7, 11, 2, 9]],
      ['C6', [0, 4, 7, 9]],
      ['C69', [0, 4, 7, 9, 2]],
      ['C^7#11', [0, 4, 7, 11, 6]],
      ['C^9#11', [0, 4, 7, 11, 2, 6]],
      ['C^7#5', [0, 4, 8, 11]],
      ['C-6', [0, 3, 7, 9]],
      ['C-69', [0, 3, 7, 9, 2]],
      ['C-^7', [0, 3, 7, 11]],
      ['C-^9', [0, 3, 7, 11, 2]],
      ['C-9', [0, 3, 7, 10, 2]],
      ['C-11', [0, 3, 7, 10, 2, 5]],
      ['C-7b5', [0, 3, 6, 10]],
      ['Ch9', [0, 3, 6, 10, 2]],
      ['C-b6', [0, 3, 7, 8]],
      ['C-#5', [0, 3, 8]],
      ['C9', [0, 4, 7, 10, 2]],
      ['C7b9', [0, 4, 7, 10, 1]],
      ['C7#9', [0, 4, 7, 10, 3]],
      ['C7#11', [0, 4, 7, 10, 6]],
      ['C7b5', [0, 4, 6, 10]],
      ['C7#5', [0, 4, 8, 10]],
      ['C9#11', [0, 4, 7, 10, 2, 6]],
      ['C9b5', [0, 4, 6, 10, 2]],
      ['C9#5', [0, 4, 8, 10, 2]],
      ['C7b13', [0, 4, 7, 10, 8]],
      ['C7#9#5', [0, 4, 8, 10, 3]],
      ['C7#9b5', [0, 4, 6, 10, 3]],
      ['C7#9#11', [0, 4, 7, 10, 3, 6]],
      ['C7b9#11', [0, 4, 7, 10, 1, 6]],
      ['C7b9b5', [0, 4, 6, 10, 1]],
      ['C7b9#5', [0, 4, 8, 10, 1]],
      ['C7b9#9', [0, 4, 7, 10, 1, 3]],
      ['C7b9b13', [0, 4, 7, 10, 1, 8]],
      ['C7alt', [0, 4, 7, 10, 1, 3, 6, 8]],
      ['C13', [0, 4, 7, 10, 2, 9]],
      ['C13#11', [0, 4, 7, 10, 2, 9, 6]],
      ['C13b9', [0, 4, 7, 10, 1, 9]],
      ['C13#9', [0, 4, 7, 10, 3, 9]],
      ['C7b9sus', [0, 5, 7, 10, 1]],
      ['C7susadd3', [0, 5, 7, 10, 4]],
      ['C9sus', [0, 5, 7, 10, 2]],
      ['C13sus', [0, 5, 7, 10, 2, 9]],
      ['C7b13sus', [0, 5, 7, 10, 8]],
      ['C11', [0, 4, 7, 10, 2, 5]],
      // And the ways people say them: 9/6, a flat ninth over a minor seventh, a bass.
      ['C9/6', [0, 4, 7, 9, 2]],
      ['C-7b9', [0, 3, 7, 10, 1]],
      ['C°7', [0, 3, 6, 9]],
    ]
    for (const [text, pcs] of cases) expect(chordPitchClasses(parseChordSymbol(text)), text).toEqual(pcs)
    // The characters of iReal Pro are shown as printed: triangle, half-diminished, diminished.
    expect(chordText(parseChordSymbol('Bb^7'))).toBe('BbΔ7')
    expect(chordText(parseChordSymbol('F#h7'))).toBe('F#ø7')
    expect(chordText(parseChordSymbol('Co7'))).toBe('C°7')
    expect(chordText(parseChordSymbol('C-^7'))).toBe('C-Δ7')
    expect(chordText(parseChordSymbol('G7b9#11'))).toBe('G7♭9♯11')
    // A bass after "/", even after a suffix with a slash of its own.
    const slash = parseChordSymbol('A7/E')
    expect(slash.bass).toEqual({ step: 'E', alter: 0 })
    expect(chordPitchClasses(slash)).toEqual([9, 1, 4, 7])
    expect(parseChordSymbol('C6/9/E')).toMatchObject({ kind: 'major-sixth', bass: { step: 'E', alter: 0 } })
    expect(parseChordSymbol('C9/6').bass).toBeUndefined()
    // What is shown reads back the same.
    for (const text of ['Bb^7', 'Ch7', 'Co7', 'C7alt', 'C-69', 'C9/6']) {
      const chord = parseChordSymbol(text)
      expect(parseChordSymbol(chordText(chord)), text).toEqual(chord)
    }
  })

  it('explains in French what it cannot read', () => {
    expect(() => parseChordSymbol('H7')).toThrow(/commence par une note/)
    expect(() => parseChordSymbol('Cxyz')).toThrow(/suffixe « xyz » inconnu/)
    expect(() => parseChordSymbol('fxyz')).toThrow(/suffixe « xyz » inconnu/)
    expect(() => parseChordSymbol('h7')).toThrow(/commence par une note/)
    expect(() => parseChordSymbol('C/Q')).toThrow(/Basse/)
  })
})

describe('chord symbols: recognition', () => {
  const name = (pitches: string[][], key = C_MINOR) => {
    const score = createScore({ title: 'T', key, time: { beats: 4, beatType: 4 }, measureCount: 1 })
    const staff = addStaff(score, 'piano')
    writeMeasure(
      score,
      staff,
      1,
      pitches.map((chord) => note(chord, 'quarter')),
    )
    const chord = detectChord(soundingNotes(score.staves, 0, frac(0), frac(1)), key)
    return chord && chordText(chord)
  }

  it('names triads, seventh chords and inversions', () => {
    expect(name([['C3', 'Eb3', 'G3']])).toBe('Cm')
    expect(name([['A2'], ['C#4', 'E4', 'G4']], { fifths: 0, mode: 'major' })).toBe('A7')
    expect(name([['G2', 'B3', 'D4', 'F4']])).toBe('G7')
    expect(name([['B2', 'D4', 'G4']])).toBe('G/B')
    expect(name([['Bb2', 'D3', 'F3', 'A3']])).toBe('Bbmaj7')
    expect(name([['D3', 'F3', 'Ab3', 'C4']])).toBe('Dø7')
    expect(name([['B2', 'D3', 'F3', 'Ab3']])).toBe('B°7')
    // An arpeggio counts as the chord it spells; a passing note does not change it.
    expect(name([['C3'], ['Eb3'], ['G3'], ['F3']])).toBe('Cm')
  })

  it('names sixths, ninths and suspensions, but not for a melody passing over a chord', () => {
    expect(name([['C3', 'E3', 'G3', 'A3']], { fifths: 0, mode: 'major' })).toBe('C6')
    expect(name([['C3', 'E3', 'G3', 'Bb3', 'D4']], { fifths: 0, mode: 'major' })).toBe('C9')
    expect(name([['C3', 'E3', 'G3', 'D4']], { fifths: 0, mode: 'major' })).toBe('Cadd9')
    expect(name([['C3', 'E3', 'A3', 'D4', 'G4']], { fifths: 0, mode: 'major' })).toBe('C6/9')
    expect(name([['G2', 'C3', 'D3', 'F3']])).toBe('G7sus4')
    expect(name([['C3', 'Eb3', 'G3'], ['G4'], ['D4'], ['F4']])).toBe('Cm')
  })

  it('offers the other chords the notes could be', () => {
    const readings = (pitches: string[], key: KeySignature = { fifths: 0, mode: 'major' }) => {
      const score = createScore({ title: 'T', key, time: { beats: 4, beatType: 4 }, measureCount: 1 })
      writeMeasure(score, addStaff(score, 'piano'), 1, [note(pitches, 'whole')])
      return detectChords(soundingNotes(score.staves, 0, frac(0), frac(1)), key).map(chordText)
    }
    expect(readings(['A2', 'C3', 'E3', 'G3'])).toEqual(['Am7', 'C6/A'])
    expect(readings(['C3', 'E3', 'G3', 'A3'])).toEqual(['C6', 'Am7/C'])
    // A diminished seventh has four names; the bass names it first (G♯ rather than A♭: A♭°7 needs E𝄫).
    expect(readings(['B2', 'D3', 'F3', 'Ab3'], C_MINOR)).toEqual(['B°7', 'D°7/B', 'F°7/B', 'G#°7/B'])
    expect(readings(['C3', 'E3', 'G3'])).toEqual(['C'])
  })

  it('writes no chord for a single note or a cluster', () => {
    expect(name([['C4']])).toBeUndefined()
    expect(name([['C4', 'Db4', 'D4', 'Eb4', 'E4', 'F4']])).toBeUndefined()
  })

  it('spells the root as the notes write it, and in the jazz style when asked', () => {
    const score = createScore({ title: 'T', key: C_MINOR, time: { beats: 4, beatType: 4 }, measureCount: 1 })
    writeMeasure(score, addStaff(score, 'piano'), 1, [note(['C3', 'Eb3', 'G3', 'Bb3'], 'whole')])
    const chord = detectChord(soundingNotes(score.staves, 0, frac(0), frac(1)), C_MINOR, 'jazz')
    expect(chord && chordText(chord)).toBe('C-7')
  })
})

describe('chord symbols: proposals and enharmonics', () => {
  /** The readings of a measure of piano: right hand, left hand. */
  const readings = (right: EventSpec[], left: EventSpec[], key: KeySignature = C_MINOR, style: ChordStyle = 'jazz') => {
    const score = createScore({ title: 'T', key, time: { beats: 4, beatType: 4 }, measureCount: 1 })
    const [rh, lh] = addInstrument(score, 'piano')
    writeMeasure(score, rh, 1, right)
    writeMeasure(score, lh, 1, left)
    return detectChords(soundingNotes(score.staves, 0, frac(0), frac(1)), key, style).map(chordText)
  }

  it('recommends the simpler chord when a tone only passes, and offers the others', () => {
    // G♭ and D♭ held under B, E, and an A♭ that passes: F♯7sus, under its easier name (G♭7sus needs C♭ and
    // F♭), then G♭7sus; E6/9 over F♯ is offered too.
    const found = readings(
      [
        note(['B3', 'E4'], 'half'),
        note(['Ab3', 'B3'], 'eighth'),
        note(['B3', 'Db4'], 'eighth'),
        note(['B3', 'E4'], 'quarter'),
      ],
      [note(['Gb2', 'Db3'], 'whole')],
    )
    expect(found.slice(0, 2)).toEqual(['F#7sus', 'Gb7sus'])
    expect(found).toContain('E69/F#')
  })

  it('names a tone held in the chord a semitone from the simple chord, rather than leaving it out', () => {
    // B♮ held with B♭ D F (André's measure 9): B♭7♭9, and not B♭ or B♭add♭9 for the A♭ that passes.
    const found = readings(
      [note('Bb4', 'half'), note('Ab4', 'quarter'), note('Bb4', 'quarter')],
      [note(['Bb2', 'F3', 'Bb3', 'B3', 'D4'], 'whole')],
    )
    expect(found[0]).toBe('Bb7♭9')
    expect(found).toContain('Bb')
  })

  it('offers the other name of a black-key root, unless it makes seven sharps', () => {
    expect(readings([note(['Bb3', 'Db4', 'F4'], 'whole')], [note('Gb2', 'whole')]).slice(0, 2)).toEqual([
      'GbΔ7',
      'F#Δ7',
    ])
    // D♭ in C minor: C♯ major would have seven sharps.
    expect(readings([note(['Ab3', 'Db4', 'F4'], 'whole')], [note('Db2', 'whole')])).toEqual(['Db'])
  })

  it('offers a first bass note heard briefly as the bass of the recommended chord', () => {
    const found = readings(
      [note(['G3', 'Bb3', 'Eb4', 'F4'], 'half'), note('D4', 'half')],
      [note('D2', 'eighth'), note('G2', 'eighth'), note('G2', 'half', { dots: 1 })],
    )
    // The E♭ struck in the chord, a semitone from D, is named: G-7(♭6).
    expect(found.slice(0, 2)).toEqual(['G-7(♭6)', 'G-7(♭6)/D'])
    // The notes of an arpeggio do not take the bass from its first note.
    const arpeggio = triplet([note('C3', 'eighth'), note('Eb3', 'eighth'), note('G3', 'eighth')])
    expect(readings([note('G4', 'whole')], [arpeggio, arpeggio, arpeggio, arpeggio])[0]).toBe('C-')
  })

  it('rewrites the notes as the chords spell them, tied notes with them, and leaves the others', () => {
    const score = createScore({
      title: 'T',
      key: { fifths: 0, mode: 'major' },
      time: { beats: 4, beatType: 4 },
      measureCount: 2,
    })
    const flute = addStaff(score, 'flute')
    writeMeasure(score, flute, 1, [note('Gb4', 'quarter'), note('Bb4', 'quarter'), note('Gb4', 'half', { tie: true })])
    writeMeasure(score, flute, 2, [note('Gb4', 'half'), note('Gb4', 'half')])
    const result = setChordSymbols(score, {
      staff: flute.id,
      measures: { from: 1, to: 1 },
      chords: [{ measure: 1, symbol: 'D7' }],
      respell: {},
    })
    expect(validateScore(score)).toEqual([])
    const pitches = (index: number) =>
      flute.measures[index].events.flatMap((event) =>
        event.kind === 'note' ? event.heads.map((h) => formatPitch(h.pitch)) : [],
      )
    // B♭ is not in D7: it stays. The G♭ tied into measure 2 follows; the next one, out of the range, does not.
    expect(pitches(0)).toEqual(['F#4', 'Bb4', 'F#4'])
    expect(pitches(1)).toEqual(['F#4', 'Gb4'])
    expect(result.respelled).toBe(3)
    expect(result.summary).toContain('3 note(s) respelled')
  })
})

describe('chord symbols: writing', () => {
  it('writes chords at beats, between attacks too, and replaces those of the measures', () => {
    const score = score4()
    const flute = addStaff(score, 'flute')
    writeMeasure(score, flute, 2, [note('A4', 'whole')])
    const result = setChordSymbols(score, {
      staff: 'flûte',
      measures: { from: 2, to: 2 },
      chords: [
        { measure: 2, symbol: 'A7' },
        { measure: 2, beat: 3, symbol: 'C-' },
      ],
    })
    expect(validateScore(score)).toEqual([])
    expect(texts(score)).toEqual(['', 'A7 C-'])
    expect(result.written).toEqual([
      { measure: 2, beat: '1', text: 'A7' },
      { measure: 2, beat: '3', text: 'C-' },
    ])
    expect(scoreView(score)).toContain('m2: {A7@1 C-@3} An4w')
    // Written again: the old ones go; an empty list removes them.
    setChordSymbols(score, {
      staff: flute.id,
      measures: { from: 1, to: 2 },
      chords: [{ measure: 1, beat: 2.5, symbol: 'Fm' }],
    })
    expect(texts(score)).toEqual(['Fm', ''])
    setChordSymbols(score, { staff: flute.id, measures: { from: 1, to: 2 }, chords: [] })
    expect(score.staves[0].measures.every((measure) => !measure.chords)).toBe(true)
    expect(validateScore(score)).toEqual([])
  })

  it('refuses chords outside the measures, two at one beat, and beats past the measure', () => {
    const score = score4()
    addStaff(score, 'flute')
    const set = (chords: { measure: number; beat?: number; symbol: string }[]) =>
      setChordSymbols(score, { staff: 'p1', measures: { from: 1, to: 1 }, chords })
    expect(() => set([{ measure: 2, symbol: 'C' }])).toThrow(/outside measures 1–1/)
    expect(() =>
      set([
        { measure: 1, symbol: 'C' },
        { measure: 1, beat: 1, symbol: 'D' },
      ]),
    ).toThrow(/Two chords/)
    expect(() => set([{ measure: 1, beat: 5, symbol: 'C' }])).toThrow(/beyond the end/)
  })

  it('puts the chords of a piano above its right hand', () => {
    const score = score4()
    const [right, left] = addInstrument(score, 'piano')
    const result = setChordSymbols(score, {
      staff: left.id,
      measures: { from: 1, to: 1 },
      chords: [{ measure: 1, symbol: 'Cm' }],
    })
    expect(result.staffId).toBe(right.id)
    expect(left.measures[0].chords).toBeUndefined()
    expect(validateScore(score)).toEqual([])
  })

  it('names the chords of the whole score, by measure, half measure or beat, without repeating one', () => {
    const score = score4(2)
    const flute = addStaff(score, 'flute')
    const cello = addStaff(score, 'cello')
    writeMeasure(score, flute, 1, [note('G5', 'half'), note('F5', 'half')])
    writeMeasure(score, cello, 1, [note(['C3', 'Eb3'], 'half'), note(['G2', 'B2'], 'half')])
    writeMeasure(score, flute, 2, [note('Eb5', 'whole')])
    writeMeasure(score, cello, 2, [note(['C3', 'G3'], 'whole')])
    const halves = setChordSymbols(score, { staff: flute.id, measures: { from: 1, to: 2 }, detect: { grid: 'half' } })
    expect(texts(score)).toEqual(['Cm G7', 'Cm'])
    expect(halves.unclear).toEqual([])
    setChordSymbols(score, { staff: flute.id, measures: { from: 1, to: 2 }, detect: { grid: 'beat' } })
    expect(texts(score)).toEqual(['Cm G7', 'Cm'])
    expect(score.staves[0].measures[0].chords!.map((chord) => chord.offset)).toEqual([frac(0), frac(1, 2)])
    expect(validateScore(score)).toEqual([])
  })

  it('names the chord of the selected notes only, over the stretch they cover', () => {
    const score = score4(1)
    const piano = addStaff(score, 'piano')
    const events = writeMeasure(score, piano, 1, [
      note(['C3', 'Eb3', 'G3'], 'half'),
      note(['F3', 'Ab3', 'C4'], 'quarter'),
      rest('quarter'),
    ])
    setChordSymbols(score, { staff: piano.id, measures: { from: 1, to: 1 }, chords: [{ measure: 1, symbol: 'Cm' }] })
    const ids = events[1].kind === 'note' ? events[1].heads.map((head) => head.id) : []
    setChordSymbols(score, { staff: piano.id, measures: { from: 1, to: 1 }, detect: { grid: 'measure', notes: ids } })
    // The chord of beat 3 is added; the one of beat 1, outside the selected notes, stays.
    expect(texts(score)).toEqual(['Cm Fm'])
  })

  it('reports the stretches without a clear chord', () => {
    const score = score4(1)
    const flute = addStaff(score, 'flute')
    writeMeasure(score, flute, 1, [note('G5', 'whole')])
    const result = setChordSymbols(score, {
      staff: flute.id,
      measures: { from: 1, to: 1 },
      detect: { grid: 'measure' },
    })
    expect(result.written).toEqual([])
    expect(result.unclear).toEqual([{ measure: 1, beat: '1' }])
    expect(score.staves[0].measures[0].chords).toBeUndefined()
  })
})

describe('chord symbols: other operations', () => {
  it('follow a transposition of whole measures, and leave when a measure gets too short', () => {
    const score = score4(1)
    addStaff(score, 'flute')
    setChordSymbols(score, {
      staff: 'p1',
      measures: { from: 1, to: 1 },
      chords: [
        { measure: 1, symbol: 'Cm' },
        { measure: 1, beat: 4, symbol: 'G7/B' },
      ],
    })
    transpose(score, { selection: { staff: 'p1', measures: { from: 1, to: 1 } }, interval: '2M' })
    expect(texts(score)).toEqual(['Dm A7/C#'])
    setKeyTime(score, { measure: 1, time: { beats: 3, beatType: 4 } })
    expect(texts(score)).toEqual(['Dm'])
    expect(validateScore(score)).toEqual([])
  })
})

describe('chord symbols: MusicXML', () => {
  const parse = (xml: string) =>
    fromMusicXml(new DOMParser().parseFromString(xml, 'application/xml') as unknown as XmlDocument)

  it('exports <harmony> before the note at its place, or with an offset, and reads it back', () => {
    const score = score4(1)
    const flute = addStaff(score, 'flute')
    writeMeasure(score, flute, 1, [note('A4', 'whole')])
    setChordSymbols(score, {
      staff: flute.id,
      measures: { from: 1, to: 1 },
      chords: [
        { measure: 1, symbol: 'A7(b9)' },
        { measure: 1, beat: 3, symbol: 'C-' },
      ],
    })
    const xml = toMusicXml(score)
    expect(xml).toMatch(
      /<harmony id="h\d+">\s*<root>\s*<root-step>A<\/root-step>\s*<\/root>\s*<kind text="7\(♭9\)">dominant<\/kind>/,
    )
    expect(xml).toMatch(
      /<degree print-object="no">\s*<degree-value>9<\/degree-value>\s*<degree-alter>-1<\/degree-alter>/,
    )
    expect(xml).toMatch(/<kind text="-">minor<\/kind>\s*<offset>2<\/offset>/)
    expect(toMusicXml(score, { noDegrees: true })).not.toContain('<degree')
    const { score: imported, warnings } = parse(xml)
    expect(warnings).toEqual([])
    expect(texts(imported)).toEqual(['A7(♭9) C-'])
    expect(imported.staves[0].measures[0].chords![1].offset).toEqual(frac(1, 2))
  })

  it('reads chords as MuseScore writes them: without text, with degrees, after a <forward>', () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list>
<part id="P1"><measure number="1"><attributes><divisions>2</divisions><key><fifths>0</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>
<harmony><root><root-step>B</root-step><root-alter>-1</root-alter></root><kind>dominant</kind><degree><degree-value>9</degree-value><degree-alter>-1</degree-alter><degree-type>add</degree-type></degree><bass><bass-step>D</bass-step></bass></harmony>
<note><pitch><step>A</step><octave>4</octave></pitch><duration>8</duration><voice>1</voice><type>whole</type></note>
<backup><duration>4</duration></backup>
<harmony><numeral><numeral-root>5</numeral-root></numeral><kind>major</kind></harmony>
<harmony><root><root-step>E</root-step></root><kind>half-diminished</kind></harmony>
</measure></part></score-partwise>`
    const { score, warnings } = parse(xml)
    expect(validateScore(score)).toEqual([])
    expect(texts(score)).toEqual(['Bb7(add♭9)/D Eø7'])
    expect(warnings.join(' ')).toMatch(/chiffres romains/)
  })
})
