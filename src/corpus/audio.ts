/**
 * Audio corpus (CLAUDE.md, « Corpus audio »): commands that go with something played, sung or tapped,
 * chained on the test score of milestone 1. Each recording is a fixture: written as music (see
 * `performance`), synthesized for the tests and the fake microphone, until real recordings replace
 * them. "before": recorded with the record button, then described; "during": the command comes first
 * and the agent asks for the recording (record_audio).
 */
import { performance, type PerformanceOptions } from '../engine/capture/performance'
import { buildTestScore } from '../engine/fixtures/testScore'
import { eventLength } from '../engine/model/duration'
import { add, type Fraction, frac, toString } from '../engine/model/fraction'
import type { CaptureData, Event, Score, Staff } from '../engine/model/types'
import type { Timbre } from '../audio/synth'
import type { CorpusCommand } from './commands'

export interface AudioFixture {
  /** What is played, in the notation of `performance`. */
  music: string
  options: PerformanceOptions
  timbre: Timbre
  /** Description for the corpus README and the people who will record it for real. */
  description: string
}

const JITTER = [0, 25, -30, 15, -20, 30, -10, 20]

export const AUDIO_FIXTURES: Record<string, AudioFixture> = {
  'sung-melody': {
    music: 'G4q Ab4e G4e F4q Eb4q D4h',
    options: { jitter: JITTER, legato: 0.95 },
    timbre: 'voice',
    description: 'Mélodie chantée (« la »), sans métronome : sol la♭ sol fa mi♭ ré',
  },
  'hummed-melody': {
    music: 'C4q Eb4q G4h F4q Eb4e D4e C4h',
    options: { jitter: JITTER, legato: 0.95, qpm: 84 },
    timbre: 'hum',
    description: 'Mélodie fredonnée bouche fermée, sans métronome, vers ♩ = 84',
  },
  'taps-count-in': {
    music: 'xq xe xe xq xq',
    options: { taps: true, click: true, jitter: JITTER },
    timbre: 'taps',
    description: 'Rythme tapé sur la table après un décompte à ♩ = 90 : noire, deux croches, deux noires',
  },
  'taps-free': {
    music: 'xq. xe xq xq',
    options: { taps: true, jitter: JITTER, qpm: 100 },
    timbre: 'taps',
    description: 'Rythme tapé sans métronome, vers ♩ = 100 : noire pointée, croche, deux noires',
  },
  'piano-motif': {
    music: 'G4e Ab4e B4e C5e D5q Eb5q',
    options: { jitter: JITTER, legato: 0.8 },
    timbre: 'piano',
    description: 'Motif joué au piano, une note à la fois : sol la♭ si do ré mi♭',
  },
  'piano-chords': {
    music: '<C3 Eb3 G3>h <F2 Ab2 C3>h <G2 B2 D3>w',
    options: { jitter: JITTER, legato: 0.95 },
    timbre: 'piano',
    description: 'Accords joués au piano : do mineur, fa mineur (blanches), sol majeur (ronde)',
  },
}

/** The capture a perfect transcription of a fixture would give (no audio, for scripted tests). */
export function fixtureCapture(name: string): CaptureData {
  const fixture = AUDIO_FIXTURES[name]
  if (!fixture) throw new Error(`Unknown audio fixture "${name}"`)
  return performance(fixture.music, fixture.options)
}

// --- Checks -----------------------------------------------------------------------------------

interface Written {
  /** Pitch classes of the note or chord ("C+Eb+G"), or "r" for a rest. */
  pitches: string
  /** Sounding length, tied notes merged. */
  length: Fraction
}

const pitchClass = (step: string, alter: number) => `${step}${alter > 0 ? '#'.repeat(alter) : 'b'.repeat(-alter)}`

/** The notes and rests of measures `from`–`to` (1-based), tied notes merged. */
function written(staff: Staff | undefined, from: number, to: number): Written[] {
  const result: Written[] = []
  let tied = false
  for (const measure of staff?.measures.slice(from - 1, to) ?? []) {
    for (const event of measure.events as Event[]) {
      const length = event.kind === 'rest' && event.fullMeasure ? frac(-1) : eventLength(event)
      const pitches =
        event.kind === 'note'
          ? [...new Set(event.heads.map((h) => pitchClass(h.pitch.step, h.pitch.alter)))].sort().join('+')
          : 'r'
      if (tied && result.length > 0 && result[result.length - 1].pitches === pitches) {
        result[result.length - 1].length = add(result[result.length - 1].length, length)
      } else {
        result.push({ pitches, length })
      }
      tied = event.kind === 'note' && event.heads.some((h) => h.tieToNext)
    }
  }
  return result
}

const LENGTHS: Record<string, Fraction> = {
  w: frac(1),
  h: frac(1, 2),
  'q.': frac(3, 8),
  q: frac(1, 4),
  e: frac(1, 8),
  s: frac(1, 16),
}

/** "G:e Ab:e C+Eb+G:h" → expected notes (rests are skipped in the comparison). */
function expectedNotes(text: string): Written[] {
  return text.split(' ').map((part) => {
    const [pitches, value] = part.split(':')
    return { pitches: pitches.split('+').sort().join('+'), length: LENGTHS[value] }
  })
}

const show = (notes: Written[]) =>
  notes.map((n) => `${n.pitches}:${n.length.n < 0 ? 'R' : toString(n.length)}`).join(' ')

/** The notes of a staff from a measure match the expected pitches and lengths, in order. */
function expectNotes(
  score: Score,
  staffId: string,
  from: number,
  to: number,
  expected: string,
  label: string,
): string[] {
  const staff = score.staves.find((s) => s.id === staffId)
  const notes = written(staff, from, to).filter((n) => n.pitches !== 'r')
  const wanted = expectedNotes(expected)
  const same =
    notes.length >= wanted.length &&
    wanted.every(
      (w, i) => notes[i].pitches === w.pitches && notes[i].length.n * w.length.d === w.length.n * notes[i].length.d,
    )
  return same ? [] : [`${label}: expected ${expected}, got ${show(notes)}`]
}

/** Nothing else than the target staff changed in the measures that existed before. */
function othersUnchanged(score: Score, previous: Score, staffId: string): string[] {
  const changed = previous.staves
    .filter((staff) => staff.id !== staffId)
    .filter((staff) => {
      const now = score.staves.find((s) => s.id === staff.id)
      return JSON.stringify(now?.measures.slice(0, staff.measures.length)) !== JSON.stringify(staff.measures)
    })
    .map((staff) => staff.name)
  return changed.length > 0 ? [`other staves changed: ${changed.join(', ')}`] : []
}

/** A capture was recorded during the command (record_audio). */
const recorded = (entry: { captures?: string[] }) => (entry.captures?.length ? [] : ['no recording was made'])

/** Test score staves: flute p1, piano right hand p217 and left hand p226, violas p10, cellos p19. */
export const AUDIO_CORPUS: CorpusCommand[] = [
  {
    id: 'A1',
    command: 'transcris ces notes en croches à la flûte mesure 5',
    expected: 'Flûte m. 5 : sol la♭ sol fa mi♭ ré en croches (octave libre), puis des silences',
    milestone: 5,
    audio: { fixture: 'sung-melody', when: 'before' },
    reference: {
      toolCalls: [
        { name: 'insert_capture', input: { capture: 'c1', staff: 'p1', measure: 5, grid: 'eighth', keep: 'pitches' } },
      ],
      summary: 'J’ai écrit les six notes chantées en croches à la flûte, mesure 5.',
    },
    check: ({ score, previous }) => [
      ...expectNotes(score, 'p1', 5, 5, 'G:e Ab:e G:e F:e Eb:e D:e', 'flute m5'),
      ...othersUnchanged(score, previous, 'p1'),
    ],
  },
  {
    id: 'A2',
    command: 'mets ce que je viens de fredonner aux altos mesure 6',
    expected: 'Altos m. 6–7 : do mi♭ en noires, sol blanche | fa noire, mi♭ ré croches, do blanche',
    milestone: 5,
    audio: { fixture: 'hummed-melody', when: 'before' },
    reference: {
      toolCalls: [
        { name: 'insert_capture', input: { capture: 'c2', staff: 'p10', measure: 6, grid: 'auto', keep: 'both' } },
      ],
      summary: 'J’ai écrit la mélodie fredonnée aux altos, mesures 6 et 7, avec son rythme (♩ ≈ 84).',
    },
    check: ({ score, previous }) => [
      ...expectNotes(score, 'p10', 6, 7, 'C:q Eb:q G:h F:q Eb:e D:e C:h', 'violas m6–7'),
      ...othersUnchanged(score, previous, 'p10'),
    ],
  },
  {
    id: 'A3',
    command: 'applique ce rythme aux arpèges des violoncelles',
    expected: 'Violoncelles m. 1–2 : noire, deux croches, deux noires, sur do mi♭ sol dans l’ordre',
    milestone: 5,
    audio: { fixture: 'taps-count-in', when: 'before' },
    reference: {
      toolCalls: [
        {
          name: 'apply_rhythm',
          input: { capture: 'c3', selection: { staff: 'p19', measures: { from: 1, to: 2 } }, grid: 'auto' },
        },
      ],
      summary: 'J’ai appliqué le rythme tapé aux arpèges des violoncelles, mesures 1 et 2.',
    },
    check: ({ score, previous }) => [
      ...expectNotes(score, 'p19', 1, 2, 'C:q Eb:e G:e C:q Eb:q G:q C:e Eb:e G:q C:q', 'cellos m1–2'),
      ...othersUnchanged(score, previous, 'p19'),
    ],
  },
  {
    id: 'A4',
    command: 'écris ce rythme sur do et sol aux violoncelles mesure 5',
    expected: 'Violoncelles m. 5 : noire pointée, croche, deux noires, sur do sol do sol',
    milestone: 5,
    audio: { fixture: 'taps-free', when: 'before' },
    reference: {
      toolCalls: [
        {
          name: 'insert_capture',
          input: { capture: 'c4', staff: 'p19', measure: 5, grid: 'auto', keep: 'rhythm', pitches: ['C3', 'G3'] },
        },
      ],
      summary: 'J’ai écrit le rythme tapé sur do et sol aux violoncelles, mesure 5.',
    },
    check: ({ score, previous }) => [
      ...expectNotes(score, 'p19', 5, 5, 'C:q. G:e C:q G:q', 'cellos m5'),
      ...othersUnchanged(score, previous, 'p19'),
    ],
  },
  {
    id: 'A5',
    command: 'insère ce motif à la mesure 7 à la flûte',
    expected: 'Enregistrement pendant la commande, puis flûte m. 7 : sol la♭ si do en croches, ré mi♭ en noires',
    milestone: 5,
    audio: { fixture: 'piano-motif', when: 'during' },
    reference: {
      toolCalls: [
        { name: 'record_audio', input: { kind: 'notes' } },
        { name: 'insert_capture', input: { capture: 'c5', staff: 'p1', measure: 7, grid: 'auto', keep: 'both' } },
      ],
      summary: 'J’ai enregistré le motif et je l’ai écrit à la flûte, mesure 7.',
    },
    check: ({ score, previous, entry }) => [
      ...recorded(entry),
      ...expectNotes(score, 'p1', 7, 7, 'G:e Ab:e B:e C:e D:q Eb:q', 'flute m7'),
      ...othersUnchanged(score, previous, 'p1'),
    ],
  },
  {
    id: 'A6',
    command: 'écoute ces accords et mets-les à la main gauche du piano mesures 5 et 6',
    expected:
      'Enregistrement pendant la commande, puis main gauche m. 5–6 : do mineur et fa mineur en blanches, sol majeur en ronde',
    milestone: 5,
    audio: { fixture: 'piano-chords', when: 'during' },
    reference: {
      toolCalls: [
        { name: 'record_audio', input: { kind: 'notes' } },
        { name: 'insert_capture', input: { capture: 'c6', staff: 'p226', measure: 5, grid: 'auto', keep: 'both' } },
      ],
      summary: 'J’ai enregistré les accords et je les ai écrits à la main gauche du piano, mesures 5 et 6.',
    },
    check: ({ score, previous, entry }) => [
      ...recorded(entry),
      ...expectNotes(score, 'p226', 5, 6, 'C+Eb+G:h Ab+C+F:h B+D+G:w', 'piano left hand m5–6'),
      ...othersUnchanged(score, previous, 'p226'),
    ],
  },
  {
    id: 'A7',
    command: 'transcris ceci (musique jouée) à la main gauche du piano mesure 7',
    expected:
      'Dicté « transcris ceci », motif joué, puis « à la main gauche du piano mesure 7 » (relais) : le motif à la main gauche, m. 7',
    milestone: 5,
    audio: { fixture: 'piano-motif', when: 'during' },
    reference: {
      toolCalls: [
        { name: 'record_audio', input: { kind: 'notes' } },
        { name: 'insert_capture', input: { capture: 'c7', staff: 'p226', measure: 7, grid: 'auto', keep: 'both' } },
      ],
      summary: 'J’ai écrit le motif joué à la main gauche du piano, mesure 7.',
    },
    check: ({ score, previous, entry }) => [
      ...recorded(entry),
      ...expectNotes(score, 'p226', 7, 7, 'G:e Ab:e B:e C:e D:q Eb:q', 'piano left hand m7'),
      ...othersUnchanged(score, previous, 'p226'),
    ],
  },
  {
    id: 'A8',
    command: 'ajoute ça après les croches de la mesure 5 à la flûte',
    expected:
      'Enregistrement pendant la commande (« ça » sans sélection), puis le motif à la flûte après les six croches de A1 : m. 5, 4ᵉ temps',
    milestone: 5,
    audio: { fixture: 'piano-motif', when: 'during' },
    reference: {
      toolCalls: [
        { name: 'record_audio', input: { kind: 'notes' } },
        {
          name: 'insert_capture',
          input: { capture: 'c8', staff: 'p1', measure: 5, beat: 4, grid: 'auto', keep: 'both' },
        },
      ],
      summary: 'J’ai enregistré le motif et je l’ai écrit à la flûte après les croches de la mesure 5, au 4ᵉ temps.',
    },
    check: ({ score, previous, entry }) => [
      ...recorded(entry),
      ...expectNotes(score, 'p1', 5, 6, 'G:e Ab:e G:e F:e Eb:e D:e G:e Ab:e B:e C:e D:q Eb:q', 'flute m5–6'),
      ...othersUnchanged(score, previous, 'p1'),
    ],
  },
]

/** The score the audio corpus starts from. */
export const audioCorpusStart = (): Score => buildTestScore()
