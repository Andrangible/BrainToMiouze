/**
 * Hard-coded test score for milestone 1. It follows corpus commands 1, 2, 3, 6, 7, 8 and 12 and
 * exercises every notation element the MVP exports: tuplets, slurs, ties, trills with a wavy line
 * and an auxiliary accidental, mordent, tremolo, chord, articulations, dynamics, hairpin, rests
 * added to complete measures, accidentals outside the key, alto clef, and a piano: two braced staves
 * with chords, a tie and directions on each hand (corpus commands 17 to 19), and a second voice in the
 * right hand (milestone 6): a hidden rest, a tie across the barline and accidentals shared by the voices; chord
 * symbols above the piano.
 */
import {
  addDynamic,
  addHairpin,
  addInstrument,
  addSlur,
  addStaff,
  createScore,
  note,
  rest,
  setTrillLine,
  triplet,
  writeMeasure,
} from '../build'
import { frac, ZERO } from '../model/fraction'
import { setBarline } from '../ops/setBarline'
import { setChordSymbols } from '../ops/chordSymbols'
import type { Event, Score, Staff } from '../model/types'
import { parsePitch } from '../model/pitch'

/** Four triplets of eighths on the given arpeggio, one slur per triplet. */
function arpeggioMeasure(score: Score, staff: Staff, measureNumber: number, pitches: [string, string, string]) {
  const group = () => triplet(pitches.map((pitch) => note(pitch, 'eighth')))
  const events = writeMeasure(score, staff, measureNumber, [group(), group(), group(), group()])
  for (let i = 0; i < events.length; i += 3) addSlur(score, staff, events[i], events[i + 2])
}

export function buildTestScore(): Score {
  // 1. « Partition pour flûte et violoncelles, do mineur, 4/4 » (+ altos, command 8)
  const score = createScore({
    title: 'Partition de test — jalon 1',
    key: { fifths: -3, mode: 'minor' },
    time: { beats: 4, beatType: 4 },
    measureCount: 4,
  })
  const flute = addStaff(score, 'flute')
  const viola = addStaff(score, 'viola')
  const cello = addStaff(score, 'cello')

  // 3. « Flûte : trille sur sol pendant les mêmes 2 mesures »: tied whole notes, trill and wavy line.
  const [trillStart] = writeMeasure(score, flute, 1, [note('G5', 'whole', { tie: true, ornament: { type: 'trill' } })])
  const [trillEnd] = writeMeasure(score, flute, 2, [note('G5', 'whole')])
  setTrillLine(trillStart, trillEnd)
  addDynamic(score, flute, 1, ZERO, 'mf')

  // Trill whose upper note (A natural) differs from the key (A flat), then a mordent; rest added.
  writeMeasure(score, flute, 3, [
    note('G5', 'half', { ornament: { type: 'trill', auxiliary: 'A5' } }),
    note('Eb5', 'quarter', { ornament: { type: 'mordent' } }),
  ])

  // 12. « Mets ça staccato »; F sharp then F natural in the same measure, final accent.
  writeMeasure(score, flute, 4, [
    note('C5', 'eighth', { articulations: ['staccato'] }),
    note('D5', 'eighth', { articulations: ['staccato'] }),
    note('Eb5', 'eighth', { articulations: ['staccato'] }),
    note('F#5', 'eighth', { articulations: ['staccato'] }),
    note('G5', 'eighth'),
    note('F5', 'eighth'),
    note('Eb5', 'quarter', { articulations: ['accent', 'tenuto'] }),
  ])

  // 2. and 7. « Violoncelles : arpèges do-mib-sol en triolets pendant 2 mesures », one slur per triplet.
  arpeggioMeasure(score, cello, 1, ['C3', 'Eb3', 'G3'])
  arpeggioMeasure(score, cello, 2, ['C3', 'Eb3', 'G3'])
  // 13. « do-ré-mib-fa-sol en doubles croches, mesure 3 »: completed with rests.
  writeMeasure(
    score,
    cello,
    3,
    ['C3', 'D3', 'Eb3', 'F3', 'G3'].map((pitch) => note(pitch, '16th')),
  )
  // B natural (leading tone) twice: the accidental is printed once.
  writeMeasure(score, cello, 4, [
    note('G2', 'quarter'),
    note('B2', 'quarter'),
    note('B2', 'quarter'),
    note('C3', 'quarter'),
  ])

  // 8. « Altos qui doublent les violoncelles une octave plus haut »: alto clef.
  arpeggioMeasure(score, viola, 1, ['C4', 'Eb4', 'G4'])
  arpeggioMeasure(score, viola, 2, ['C4', 'Eb4', 'G4'])
  // Double stop with a measured tremolo; rest added.
  writeMeasure(score, viola, 3, [note(['G3', 'Eb4'], 'half', { tremolo: 3 })])
  writeMeasure(score, viola, 4, [note('B3', 'half'), note('C4', 'half')])

  // 6. « Crescendo jusqu'à forte à la mesure 2 », from p in measure 1 (command 5).
  for (const staff of [viola, cello]) {
    addDynamic(score, staff, 1, ZERO, 'p')
    addHairpin(score, staff, 'crescendo', { measureNumber: 1, offset: ZERO }, { measureNumber: 2, offset: ZERO })
    addDynamic(score, staff, 2, ZERO, 'f')
    addDynamic(score, staff, 4, frac(1, 2), 'mp')
  }

  // 17–19. Piano: a slurred melody in the right hand over chords in the left hand. Added last, so that
  // the ids of the other staves stay those of the reviewed file; it is placed in score order all the same.
  const [right, left] = addInstrument(score, 'piano')
  const line = writeMeasure(
    score,
    right,
    1,
    ['G4', 'F4', 'Eb4', 'D4'].map((pitch) => note(pitch, 'quarter')),
  )
  addSlur(score, right, line[0], line[3])
  writeMeasure(score, right, 2, [note('C4', 'half', { dots: 1 })])
  writeMeasure(score, right, 3, [note('Eb5', 'quarter'), note('D5', 'quarter'), note('C5', 'half')])
  writeMeasure(score, right, 4, [note('B4', 'half'), note('C5', 'half')])
  addDynamic(score, right, 1, ZERO, 'mp')
  writeMeasure(score, left, 1, [note(['C3', 'Eb3', 'G3'], 'half'), note(['C3', 'Eb3', 'G3'], 'half')])
  writeMeasure(score, left, 2, [note(['Ab2', 'C3', 'Eb3'], 'half'), note(['G2', 'B2', 'D3'], 'half')])
  writeMeasure(score, left, 3, [note('C3', 'whole', { tie: true })])
  writeMeasure(score, left, 4, [note('C3', 'whole')])
  addDynamic(score, left, 1, ZERO, 'p')
  addHairpin(score, left, 'crescendo', { measureNumber: 3, offset: ZERO }, { measureNumber: 4, offset: ZERO })
  addDynamic(score, left, 4, ZERO, 'f')

  // Milestone 6: an inner voice under the melody of the right hand, stems down, tied across the barline;
  // its first rest is hidden (print-object="no"), as MuseScore writes a voice that starts late.
  writeMeasure(
    score,
    right,
    3,
    [rest('quarter', 0, { hidden: true }), note('G4', 'quarter'), note('F4', 'half', { tie: true })],
    {
      voice: 2,
    },
  )
  writeMeasure(score, right, 4, [note('F4', 'half'), note('Eb4', 'half')], { voice: 2 })

  // Chord symbols above the piano: on attacks, between two attacks (Gsus4 on beat 4 of measure 3), with a
  // bass (G7/B) and in the jazz way (C-).
  setChordSymbols(score, {
    staff: right.id,
    measures: { from: 1, to: 4 },
    chords: [
      { measure: 1, symbol: 'Cm' },
      { measure: 2, symbol: 'Ab' },
      { measure: 2, beat: 3, symbol: 'G7' },
      { measure: 3, symbol: 'Cm' },
      { measure: 3, beat: 4, symbol: 'Gsus4' },
      { measure: 4, symbol: 'G7/B' },
      { measure: 4, beat: 3, symbol: 'C-' },
    ],
  })

  // Grace notes (written from a take, 13 Dec. 2026): an acciaccatura with an accidental before the flute's
  // staccato run, and two beamed ones before the right hand's dotted half note.
  const withGraces = (event: Event, names: string[]) => {
    if (event.kind === 'note') event.graces = names.map((name) => ({ pitch: parsePitch(name) }))
  }
  withGraces(flute.measures[3].events[0], ['Db5'])
  withGraces(right.measures[1].events[0], ['Eb4', 'D4'])

  // A double barline between the two halves (two sections of a take, 13 Dec. 2026).
  setBarline(score, { measure: 2, style: 'double' })

  return score
}
