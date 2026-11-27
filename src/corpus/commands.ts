/**
 * Test corpus (CLAUDE.md, « Commandes de test »): commands chained on an empty score, each with
 * the expected result. Checks are written for the commands of the current milestone; the
 * reference tool calls let the engine and the loop be tested without a model.
 */
import type { CommandOutcome } from '../agent/agent'
import { midiNumber } from '../engine/model/pitch'
import type { NoteEvent, Score, Staff } from '../engine/model/types'

export interface CorpusCommand {
  id: number
  command: string
  expected: string
  /** Milestone whose validation includes this command. */
  milestone: 2 | 3
  /** Reference answer for scripted runs. */
  reference?: { toolCalls: { name: string; input: unknown }[]; summary: string }
  /** Returns the problems found (empty when the command succeeded). */
  check?: (score: Score, outcome: CommandOutcome) => string[]
}

function staffOf(score: Score, instrument: string): Staff | undefined {
  return score.staves.find((staff) => staff.instrument === instrument)
}

function notesIn(staff: Staff, measures: number[]): NoteEvent[] {
  return measures.flatMap((m) => (staff.measures[m - 1]?.events ?? []).filter((e): e is NoteEvent => e.kind === 'note'))
}

export const CORPUS: CorpusCommand[] = [
  {
    id: 1,
    command: 'Partition pour flûte et violoncelles, do mineur, 4/4',
    expected: '2 portées, 3 bémols, 4/4',
    milestone: 2,
    reference: {
      toolCalls: [
        { name: 'add_staff', input: { instrument: 'flute' } },
        { name: 'add_staff', input: { instrument: 'cello' } },
        { name: 'set_key_time', input: { key: { tonic: 'C', mode: 'minor' }, time: { beats: 4, beat_type: 4 } } },
      ],
      summary: 'Partition créée : flûte et violoncelles, do mineur, 4/4.',
    },
    check: (score) => {
      const problems: string[] = []
      const instruments = score.staves.map((s) => s.instrument)
      if (instruments.join(',') !== 'flute,cello')
        problems.push(`staves are [${instruments.join(', ')}], expected [flute, cello]`)
      const { key, time } = score.measures[0]
      if (key.fifths !== -3 || key.mode !== 'minor')
        problems.push(`key is ${key.fifths} ${key.mode}, expected -3 minor`)
      if (time.beats !== 4 || time.beatType !== 4) problems.push(`time is ${time.beats}/${time.beatType}, expected 4/4`)
      return problems
    },
  },
  {
    id: 2,
    command: 'Violoncelles : arpèges do-mib-sol en triolets pendant 2 mesures',
    expected: 'Mesures 1–2, triolets de croches, registre do3',
    milestone: 2,
    reference: {
      toolCalls: [
        {
          name: 'insert_pattern',
          input: {
            staff: 'cello',
            measures: { from: 1, to: 2 },
            pitches: ['C', 'Eb', 'G'],
            pattern: 'up',
            rhythm: 'eighth_triplet',
          },
        },
      ],
      summary: 'Arpèges do-mib-sol en triolets de croches aux violoncelles, mesures 1–2, à partir de do3.',
    },
    check: (score) => {
      const cello = staffOf(score, 'cello')
      if (!cello) return ['no cello staff']
      const problems: string[] = []
      for (const m of [1, 2]) {
        const events = cello.measures[m - 1]?.events ?? []
        if (events.some((e) => e.kind !== 'note')) problems.push(`measure ${m} contains rests`)
        if (events.length !== 12) problems.push(`measure ${m} has ${events.length} events, expected 12 triplet eighths`)
        if (events.some((e) => e.value !== 'eighth' || e.tuplet?.actual !== 3 || e.tuplet?.normal !== 2)) {
          problems.push(`measure ${m} is not all eighth-note triplets`)
        }
      }
      const notes = notesIn(cello, [1, 2])
      const names = new Set(notes.flatMap((n) => n.heads.map((h) => `${h.pitch.step}${h.pitch.alter}`)))
      if ([...names].sort().join(',') !== 'C0,E-1,G0')
        problems.push(`pitch classes are ${[...names].join(', ')}, expected C, Eb, G`)
      const midis = notes.flatMap((n) => n.heads.map((h) => midiNumber(h.pitch)))
      if (midis.some((midi) => midi < 48 || midi > 67)) problems.push('notes outside the C3–G4 register')
      return problems
    },
  },
  {
    id: 3,
    command: 'Flûte : trille sur sol pendant les mêmes 2 mesures',
    expected: 'Sol ronde liée sur 2 mesures, trille',
    milestone: 2,
    reference: {
      toolCalls: [
        {
          name: 'insert_notes',
          input: {
            staff: 'flute',
            measure: 1,
            notes: [
              { pitch: 'G5', duration: 'whole', tie: true, ornament: { type: 'trill' } },
              { pitch: 'G5', duration: 'whole' },
            ],
          },
        },
      ],
      summary: 'Trille sur sol5 à la flûte, ronde liée sur les mesures 1–2.',
    },
    check: (score) => {
      const flute = staffOf(score, 'flute')
      if (!flute) return ['no flute staff']
      const problems: string[] = []
      const m1 = flute.measures[0]?.events ?? []
      const m2 = flute.measures[1]?.events ?? []
      if ([...m1, ...m2].some((e) => e.kind !== 'note')) problems.push('measures 1–2 of the flute contain rests')
      const notes = notesIn(flute, [1, 2])
      if (notes.some((n) => n.heads.some((h) => h.pitch.step !== 'G' || h.pitch.alter !== 0)))
        problems.push('not every note is a G')
      const first = m1[0]
      if (first?.kind !== 'note' || first.ornament?.type !== 'trill')
        problems.push('no trill on the first note of measure 1')
      const lastOfM1 = m1[m1.length - 1]
      if (lastOfM1?.kind !== 'note' || !lastOfM1.heads.every((h) => h.tieToNext))
        problems.push('measure 1 is not tied to measure 2')
      if (m1.length !== 1 || m2.length !== 1)
        problems.push(`expected one whole note per measure, got ${m1.length} and ${m2.length}`)
      if (
        first?.kind === 'note' &&
        first.ornament?.type === 'trill' &&
        first.ornament.lineEnd !== m2[m2.length - 1]?.id
      ) {
        problems.push('the trill line does not last until the end of measure 2')
      }
      return problems
    },
  },
  {
    id: 4,
    command: 'Trille de flûte sol–fa# pendant 2 mesures',
    expected: 'Exécuté + signalé dans le résumé avec l’autre lecture',
    milestone: 3,
  },
  {
    id: 5,
    command: 'Ajoute un piano aux violoncelles sur la mesure 1',
    expected: 'Nuance p sur m. 1 des violoncelles, pas un instrument piano',
    milestone: 3,
  },
  {
    id: 6,
    command: 'Crescendo jusqu’à forte à la mesure 2',
    expected: 'Soufflet sur m. 1, f au premier temps de m. 2',
    milestone: 3,
  },
  { id: 7, command: 'Lie chaque groupe de triolets', expected: 'Une liaison par triolet', milestone: 3 },
  {
    id: 8,
    command: 'Ajoute des altos qui doublent les violoncelles une octave plus haut',
    expected: 'Nouvelle portée, clé d’ut 3e, mêmes notes +8ve',
    milestone: 3,
  },
  {
    id: 9,
    command: 'Transpose tout une tierce mineure plus haut',
    expected: 'Armure de mib mineur, toutes les notes une tierce mineure plus haut',
    milestone: 3,
  },
  { id: 10, command: 'Annule', expected: 'Retour à l’état avant la commande 9', milestone: 3 },
  { id: 11, command: 'Efface la mesure 2 des altos', expected: 'Mesure 2 des altos = silence', milestone: 3 },
  {
    id: 12,
    command: 'Mets ça staccato',
    expected: '(sélection : mesure 1 flûte) Staccato sur les notes sélectionnées',
    milestone: 3,
  },
  {
    id: 13,
    command: 'Violoncelles : do-ré-mib-fa-sol en doubles croches, mesure 3',
    expected: '5 doubles + complément de silence',
    milestone: 3,
  },
  { id: 14, command: 'Flûte : do7 en ronde', expected: 'Exécuté + avertissement d’ambitus', milestone: 3 },
  { id: 15, command: 'Ajoute un hautbois', expected: 'Portée hautbois (puis « il double la flûte »)', milestone: 3 },
  {
    id: 16,
    command: 'Fais quelque chose de joli',
    expected: 'Question courte ou proposition explicitement présentée comme telle',
    milestone: 3,
  },
]

export function corpusUpTo(lastId: number): CorpusCommand[] {
  return CORPUS.filter((entry) => entry.id <= lastId)
}
