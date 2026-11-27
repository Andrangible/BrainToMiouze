/**
 * Hard-coded test score for milestone 1. It follows corpus commands 1, 2, 3, 6, 7, 8 and 12 and
 * exercises every notation element the MVP exports: tuplets, slurs, ties, trills with a wavy line
 * and an auxiliary accidental, mordent, tremolo, chord, articulations, dynamics, hairpin, rests
 * added to complete measures, accidentals outside the key, alto clef.
 */
import {
  addDynamic,
  addHairpin,
  addSlur,
  addStaff,
  createScore,
  note,
  setTrillLine,
  triplet,
  writeMeasure,
} from '../build'
import { frac, ZERO } from '../model/fraction'
import type { Score, Staff } from '../model/types'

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

  return score
}
