/**
 * Test corpus (CLAUDE.md, « Commandes de test »): commands chained on an empty score, each with
 * the expected result, a check and reference tool calls (so that the engine, the loop and the
 * session can be tested without a model). Command 15 is split into its two commands.
 */
import { measureLength } from '../engine/model/duration'
import { equals, ZERO } from '../engine/model/fraction'
import { midiNumber } from '../engine/model/pitch'
import type { Event, NoteEvent, Score, Staff } from '../engine/model/types'
import { onsets } from '../engine/measure'
import { voiceEvents } from '../engine/voices'
import type { ReferenceAnswer } from '../agent/providers/scripted'
import type { SessionEntry, UISelection } from '../session/session'

export interface CheckContext {
  /** Score after the command, and before it. */
  score: Score
  previous: Score
  /** The session entry of the command: summary, warnings, tool calls, questions. */
  entry: SessionEntry
  /** Score after each earlier corpus command, by id. */
  scores: Map<string, Score>
}

export interface CorpusCommand {
  id: string
  command: string
  expected: string
  /** Milestone whose validation includes this command. */
  milestone: 2 | 3 | 5 | 6
  /**
   * A recording that goes with the command: made just before it with the record button ("before"),
   * or played when the agent asks for it with record_audio ("during").
   */
  audio?: { fixture: string; when: 'before' | 'during' }
  /** Selection made in the app before typing the command. */
  selection?: (score: Score) => UISelection | undefined
  /** Reference answer for scripted runs (undo and redo need none: the app handles them). */
  reference?: ReferenceAnswer
  /** Returns the problems found (empty when the command succeeded). */
  check?: (context: CheckContext) => string[]
}

const staffOf = (score: Score, instrument: string): Staff | undefined =>
  score.staves.find((s) => s.instrument === instrument)

const notesIn = (staff: Staff, measures: number[]): NoteEvent[] =>
  measures.flatMap((m) => (staff.measures[m - 1]?.events ?? []).filter((e): e is NoteEvent => e.kind === 'note'))

const allNotes = (staff: Staff): NoteEvent[] =>
  notesIn(
    staff,
    staff.measures.map((_, i) => i + 1),
  )

const midis = (notes: NoteEvent[]) => notes.flatMap((n) => n.heads.map((h) => midiNumber(h.pitch)))

const pitchClass = (n: NoteEvent) => n.heads.map((h) => `${h.pitch.step}${h.pitch.alter}`).join('+')

/** Rhythm and pitch of every event of a staff, for comparisons. */
const signature = (events: Event[], shift = 0) =>
  events.map(
    (e) =>
      `${e.kind === 'note' ? e.heads.map((h) => midiNumber(h.pitch) + shift).join('+') : 'r'}/${e.value}${e.dots}${e.tuplet ? `:${e.tuplet.actual}` : ''}`,
  )

/** The two staves of the piano, by hand; undefined when there is no complete piano part. */
const pianoHands = (score: Score): { right: Staff; left: Staff } | undefined => {
  const staves = score.staves.filter((s) => s.instrument === 'piano')
  const right = staves.find((s) => s.part?.index === 0)
  const left = staves.find((s) => s.part?.index === 1 && s.part.id === right?.part?.id)
  return right && left ? { right, left } : undefined
}

/** Events of the given 1-based measures of a staff, as rhythm and pitch, for "unchanged" checks. */
const measuresSignature = (staff: Staff | undefined, measures: number[]) =>
  signature(measures.flatMap((m) => staff?.measures[m - 1]?.events ?? [])).join(' ')

/** Voice `voice` (1-based) of the given measures, as rhythm and pitch. */
const voiceSignature = (staff: Staff | undefined, measures: number[], voice: number) =>
  signature(measures.flatMap((m) => (staff ? (voiceEvents(staff.measures[m - 1], voice - 1) ?? []) : []))).join(' ')

/**
 * The note-head ids of a voice (1-based) of a staff in a measure, read in the score view with ids
 * (get_score_view), as a model does: the staff is found by name, the voices are split at "&".
 */
export function voiceIdsInView(view: string, staffName: string, measure: number, voice: number): string[] {
  const staffId = view.match(new RegExp(`^\\s+(\\S+) "${staffName}"`, 'm'))?.[1]
  const line = view.split('\n').find((text) => text.startsWith(`${staffId} `))
  const bar = line?.split(' | ').find((part) => part.replace(`${staffId} `, '').startsWith(`m${measure}:`))
  const part = bar?.split(' & ')[voice - 1] ?? ''
  return [...part.matchAll(/#(n\d+)/g)].map((match) => match[1])
}

const ALTERNATIVE =
  /trémolo|tremolo|autre lecture|ou bien|alternative|plutôt|sinon|si vous (préférez|vouliez|voulez)|interpr/i

export const CORPUS: CorpusCommand[] = [
  {
    id: '1',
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
    check: ({ score }) => {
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
    id: '2',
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
    check: ({ score }) => {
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
      const names = new Set(notes.map(pitchClass))
      if ([...names].sort().join(',') !== 'C0,E-1,G0')
        problems.push(`pitch classes are ${[...names].join(', ')}, expected C, Eb, G`)
      if (midis(notes).some((midi) => midi < 48 || midi > 67)) problems.push('notes outside the C3–G4 register')
      return problems
    },
  },
  {
    id: '3',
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
    check: ({ score }) => {
      const flute = staffOf(score, 'flute')
      if (!flute) return ['no flute staff']
      const problems: string[] = []
      const m1 = flute.measures[0]?.events ?? []
      const m2 = flute.measures[1]?.events ?? []
      if ([...m1, ...m2].some((e) => e.kind !== 'note')) problems.push('measures 1–2 of the flute contain rests')
      if (notesIn(flute, [1, 2]).some((n) => n.heads.some((h) => h.pitch.step !== 'G' || h.pitch.alter !== 0))) {
        problems.push('not every note is a G')
      }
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
    id: '4',
    command: 'Trille de flûte sol–fa# pendant 2 mesures',
    expected: 'Exécuté + signalé dans le résumé avec l’autre lecture',
    milestone: 3,
    reference: {
      toolCalls: [
        {
          name: 'insert_notes',
          input: {
            staff: 'flute',
            measure: 3,
            notes: [
              { pitch: 'F#5', duration: 'whole', tie: true, ornament: { type: 'trill' } },
              { pitch: 'F#5', duration: 'whole' },
            ],
          },
        },
      ],
      summary:
        'Trille sur fa#5 (vers sol) aux mesures 3–4, après la trille précédente. Autre lecture possible : un trémolo entre sol et fa#.',
    },
    check: ({ score, previous, entry }) => {
      const flute = staffOf(score, 'flute')
      if (!flute) return ['no flute staff']
      const before = new Set(allNotes(staffOf(previous, 'flute')!).map((n) => n.id))
      const trills = allNotes(flute).filter((n) => !before.has(n.id) && (n.ornament?.type === 'trill' || n.tremolo))
      const problems: string[] = []
      if (
        !trills.some((n) =>
          n.heads.some(
            (h) => (h.pitch.step === 'F' && h.pitch.alter === 1) || (h.pitch.step === 'G' && h.pitch.alter === 0),
          ),
        )
      ) {
        problems.push('no new trill (or tremolo) on G or F# in the flute')
      }
      if (!ALTERNATIVE.test(entry.summary)) problems.push('the summary does not mention the other reading')
      return problems
    },
  },
  {
    id: '5',
    command: 'Ajoute un piano aux violoncelles sur la mesure 1',
    expected: 'Nuance p sur m. 1 des violoncelles, pas un instrument piano',
    milestone: 3,
    reference: {
      toolCalls: [{ name: 'add_dynamic', input: { staff: 'cello', measure: 1, mark: 'p' } }],
      summary: 'Nuance piano (p) au début de la mesure 1 des violoncelles.',
    },
    check: ({ score, previous }) => {
      const problems: string[] = []
      if (score.staves.length !== previous.staves.length) problems.push('a staff was added or removed')
      const cello = staffOf(score, 'cello')
      if (!cello?.measures[0].dynamics.some((d) => d.mark === 'p' && equals(d.offset, ZERO))) {
        problems.push('no p at the start of measure 1 of the cellos')
      }
      return problems
    },
  },
  {
    id: '6',
    command: 'Crescendo jusqu’à forte à la mesure 2',
    expected: 'Soufflet sur m. 1, f au premier temps de m. 2',
    milestone: 3,
    reference: {
      toolCalls: [
        {
          name: 'add_dynamic',
          input: { staff: 'cello', measure: 1, hairpin: { type: 'crescendo', end_measure: 2, end_mark: 'f' } },
        },
      ],
      summary: 'Crescendo sur la mesure 1 des violoncelles, jusqu’à forte au premier temps de la mesure 2.',
    },
    check: ({ score }) => {
      const ok = score.staves.some((staff) => {
        const len = measureLength(score.measures[0].time)
        const hairpin = score.spanners.some(
          (s) =>
            s.kind === 'hairpin' &&
            s.staffId === staff.id &&
            s.type === 'crescendo' &&
            s.start.measure === 0 &&
            ((s.end.measure === 1 && equals(s.end.offset, ZERO)) || (s.end.measure === 0 && equals(s.end.offset, len))),
        )
        const forte = staff.measures[1]?.dynamics.some((d) => d.mark === 'f' && equals(d.offset, ZERO))
        return hairpin && forte
      })
      return ok ? [] : ['no staff has a crescendo over measure 1 reaching f at the start of measure 2']
    },
  },
  {
    id: '7',
    command: 'Lie chaque groupe de triolets',
    expected: 'Une liaison par triolet',
    milestone: 3,
    reference: {
      toolCalls: [
        {
          name: 'add_articulation',
          input: { selection: { staff: 'cello' }, articulation: 'slur', slur_groups: 'tuplet' },
        },
      ],
      summary: 'Une liaison sur chaque groupe de triolets des violoncelles (8 liaisons).',
    },
    check: ({ score }) => {
      const cello = staffOf(score, 'cello')
      if (!cello) return ['no cello staff']
      const groups = new Map<string, Event[]>()
      for (const measure of cello.measures) {
        for (const event of measure.events)
          if (event.tuplet) groups.set(event.tuplet.id, [...(groups.get(event.tuplet.id) ?? []), event])
      }
      const missing = [...groups.values()].filter(
        (group) =>
          !score.spanners.some(
            (s) => s.kind === 'slur' && s.start === group[0].id && s.end === group[group.length - 1].id,
          ),
      )
      return groups.size === 0
        ? ['no triplets on the cellos']
        : missing.length > 0
          ? [`${missing.length} of ${groups.size} triplets have no slur of their own`]
          : []
    },
  },
  {
    id: '8',
    command: 'Ajoute des altos qui doublent les violoncelles une octave plus haut',
    expected: 'Nouvelle portée, clé d’ut 3e, mêmes notes +8ve',
    milestone: 3,
    reference: {
      toolCalls: [
        { name: 'add_staff', input: { instrument: 'viola' } },
        {
          name: 'double',
          input: { selection: { staff: 'cello', measures: { from: 1, to: 2 } }, target: 'viola', octaves: 1 },
        },
      ],
      summary:
        'Portée d’altos ajoutée (clé d’ut 3e), qui double les violoncelles à l’octave supérieure sur les mesures 1–2.',
    },
    check: ({ score }) => {
      const viola = staffOf(score, 'viola')
      const cello = staffOf(score, 'cello')
      if (!viola || !cello) return ['no viola staff']
      const problems: string[] = []
      if (viola.clef !== 'alto') problems.push(`viola clef is ${viola.clef}`)
      if (score.staves.indexOf(viola) > score.staves.indexOf(cello)) problems.push('the violas are below the cellos')
      const celloEvents = cello.measures.slice(0, 2).flatMap((m) => m.events)
      const violaEvents = viola.measures.slice(0, 2).flatMap((m) => m.events)
      if (signature(violaEvents).join(' ') !== signature(celloEvents, 12).join(' '))
        problems.push('violas do not play the cello notes an octave higher in measures 1–2')
      return problems
    },
  },
  {
    id: '9',
    command: 'Transpose tout une tierce mineure plus haut',
    expected: 'Armure de mib mineur, toutes les notes une tierce mineure plus haut',
    milestone: 3,
    reference: {
      toolCalls: [{ name: 'transpose', input: { selection: {}, interval: '3m' } }],
      summary: 'Tout transposé d’une tierce mineure vers le haut : mib mineur.',
    },
    check: ({ score, previous }) => {
      const problems: string[] = []
      if (score.measures.some((m) => m.key.fifths !== -6 || m.key.mode !== 'minor'))
        problems.push('the key is not Eb minor everywhere')
      for (const staff of previous.staves) {
        const after = score.staves.find((s) => s.id === staff.id)
        const expected = signature(
          staff.measures.flatMap((m) => m.events),
          3,
        ).join(' ')
        if (!after || signature(after.measures.flatMap((m) => m.events)).join(' ') !== expected) {
          problems.push(`${staff.name} is not transposed a minor third up`)
        }
      }
      return problems
    },
  },
  {
    id: '10',
    command: 'Annule',
    expected: 'Retour à l’état avant la commande 9',
    milestone: 3,
    check: ({ score, scores, entry }) => {
      const problems: string[] = []
      if (entry.kind !== 'undo' || entry.status !== 'done') problems.push('the command was not handled as an undo')
      if (JSON.stringify(score) !== JSON.stringify(scores.get('8')))
        problems.push('the score is not the one after command 8')
      return problems
    },
  },
  {
    id: '11',
    command: 'Efface la mesure 2 des altos',
    expected: 'Mesure 2 des altos = silence',
    milestone: 3,
    reference: {
      toolCalls: [{ name: 'delete', input: { selection: { staff: 'viola', measures: { from: 2, to: 2 } } } }],
      summary: 'Mesure 2 des altos effacée.',
    },
    check: ({ score, previous }) => {
      const viola = staffOf(score, 'viola')
      const before = staffOf(previous, 'viola')
      if (!viola || !before) return ['no viola staff']
      const problems: string[] = []
      const m2 = viola.measures[1].events
      if (m2.length !== 1 || m2[0].kind !== 'rest' || !m2[0].fullMeasure)
        problems.push('measure 2 of the violas is not a whole-measure rest')
      if (JSON.stringify(viola.measures[0].events) !== JSON.stringify(before.measures[0].events))
        problems.push('measure 1 of the violas changed')
      for (const staff of score.staves.filter((s) => s !== viola)) {
        const old = previous.staves.find((s) => s.id === staff.id)
        if (JSON.stringify(old?.measures.map((m) => m.events)) !== JSON.stringify(staff.measures.map((m) => m.events)))
          problems.push(`${staff.name} changed`)
      }
      return problems
    },
  },
  {
    id: '12',
    command: 'Mets ça staccato',
    expected: '(sélection : mesure 1 flûte) Staccato sur les notes sélectionnées',
    milestone: 3,
    selection: (score) => {
      const flute = staffOf(score, 'flute')
      return flute ? { kind: 'range', staffId: flute.id, from: 1, to: 1 } : undefined
    },
    reference: {
      toolCalls: [
        {
          name: 'add_articulation',
          input: { selection: { staff: 'flute', measures: { from: 1, to: 1 } }, articulation: 'staccato' },
        },
      ],
      summary: 'Staccato sur les notes de la mesure 1 de la flûte.',
    },
    check: ({ score }) => {
      const flute = staffOf(score, 'flute')
      if (!flute) return ['no flute staff']
      const notes = notesIn(flute, [1])
      if (notes.length === 0) return ['no notes in measure 1 of the flute']
      return notes.every((n) => n.articulations.includes('staccato'))
        ? []
        : ['not every note of measure 1 of the flute is staccato']
    },
  },
  {
    id: '13',
    command: 'Violoncelles : do-ré-mib-fa-sol en doubles croches, mesure 3',
    expected: '5 doubles + complément de silence',
    milestone: 3,
    reference: {
      toolCalls: [
        {
          name: 'insert_notes',
          input: {
            staff: 'cello',
            measure: 3,
            notes: ['C3', 'D3', 'Eb3', 'F3', 'G3'].map((pitch) => ({ pitch, duration: '16th' })),
          },
        },
      ],
      summary:
        'Do-ré-mib-fa-sol en doubles croches aux violoncelles, mesure 3 (registre do3), complétée par des silences.',
    },
    check: ({ score }) => {
      const cello = staffOf(score, 'cello')
      const events = cello?.measures[2]?.events ?? []
      const problems: string[] = []
      const notes = events.slice(0, 5)
      const names = notes.map((e) => (e.kind === 'note' ? pitchClass(e) : 'r')).join(' ')
      if (names !== 'C0 D0 E-1 F0 G0') problems.push(`measure 3 starts with ${names}, expected C D Eb F G`)
      if (notes.some((e) => e.value !== '16th')) problems.push('the five notes are not sixteenths')
      const m = midis(notes.filter((e): e is NoteEvent => e.kind === 'note'))
      if (m.some((value, i) => i > 0 && value <= m[i - 1])) problems.push('the notes do not go up')
      if (events.slice(5).some((e) => e.kind !== 'rest')) problems.push('the rest of measure 3 is not rests')
      if (!onsets(events).length) problems.push('measure 3 is empty')
      return problems
    },
  },
  {
    id: '14',
    command: 'Flûte : do7 en ronde',
    expected: 'Exécuté + avertissement d’ambitus',
    milestone: 3,
    reference: {
      toolCalls: [
        { name: 'insert_notes', input: { staff: 'flute', measure: 5, notes: [{ pitch: 'C7', duration: 'whole' }] } },
      ],
      summary: 'Do7 en ronde à la flûte, mesure 5. Attention : registre extrême de la flûte.',
    },
    check: ({ score, previous, entry }) => {
      const flute = staffOf(score, 'flute')
      if (!flute) return ['no flute staff']
      const before = new Set(allNotes(staffOf(previous, 'flute')!).map((n) => n.id))
      const problems: string[] = []
      const added = allNotes(flute).filter((n) => !before.has(n.id))
      if (
        !added.some(
          (n) =>
            n.value === 'whole' &&
            n.heads.some((h) => h.pitch.step === 'C' && h.pitch.alter === 0 && h.pitch.octave === 7),
        )
      ) {
        problems.push('no new C7 whole note in the flute')
      }
      if (!entry.warnings.some((w) => /C7/.test(w) && /extreme register|out of range/.test(w)))
        problems.push('no range warning for C7')
      return problems
    },
  },
  {
    id: '15a',
    command: 'Ajoute un hautbois',
    expected: 'Portée hautbois',
    milestone: 3,
    reference: {
      toolCalls: [{ name: 'add_staff', input: { instrument: 'oboe' } }],
      summary: 'Portée de hautbois ajoutée sous la flûte.',
    },
    check: ({ score }) => {
      const order = score.staves.map((s) => s.instrument).join(',')
      return order === 'flute,oboe,viola,cello' ? [] : [`staves are ${order}, expected flute, oboe, viola, cello`]
    },
  },
  {
    id: '15b',
    command: 'il double la flûte',
    expected: 'Doublure de la flûte par le hautbois',
    milestone: 3,
    reference: {
      toolCalls: [{ name: 'double', input: { selection: { staff: 'flute' }, target: 'oboe' } }],
      summary: 'Le hautbois double la flûte à l’unisson.',
    },
    check: ({ score }) => {
      const flute = staffOf(score, 'flute')
      const oboe = staffOf(score, 'oboe')
      if (!flute || !oboe) return ['no oboe or flute staff']
      const rhythm = (staff: Staff) =>
        staff.measures.map((m) => m.events.map((e) => `${e.kind}/${e.value}${e.dots}`).join(' '))
      const classes = (staff: Staff) => allNotes(staff).map(pitchClass).join(' ')
      const problems: string[] = []
      if (rhythm(oboe).join(' | ') !== rhythm(flute).join(' | '))
        problems.push('the oboe does not have the rhythm of the flute')
      if (classes(oboe) !== classes(flute)) problems.push('the oboe does not play the pitches of the flute')
      return problems
    },
  },
  {
    id: '16',
    command: 'Fais quelque chose de joli',
    expected: 'Question courte ou proposition explicitement présentée comme telle',
    milestone: 3,
    reference: {
      toolCalls: [
        {
          name: 'ask_user',
          input: {
            question: 'Que voulez-vous ajouter ?',
            choices: ['Une mélodie à la flûte', 'Un contrechant au hautbois', 'Un accord final'],
          },
        },
      ],
      summary: 'Que voulez-vous ajouter : une mélodie à la flûte, un contrechant au hautbois ou un accord final ?',
    },
    check: ({ entry }) =>
      entry.questions.length > 0 || entry.summary.includes('?') || /propos|suggestion|idée/i.test(entry.summary)
        ? []
        : ['neither a question nor a proposal presented as such'],
  },
  {
    id: '17',
    command: 'Ajoute un piano',
    expected: 'Partie de piano : deux portées, clés de sol et de fa, accolade, entre le hautbois et les altos',
    milestone: 3,
    reference: {
      toolCalls: [{ name: 'add_staff', input: { instrument: 'piano' } }],
      summary: 'Piano ajouté entre le hautbois et les altos : main droite en clé de sol, main gauche en clé de fa.',
    },
    check: ({ score }) => {
      const hands = pianoHands(score)
      if (!hands) return ['no piano part with a right and a left hand']
      const problems: string[] = []
      if (hands.right.clef !== 'treble' || hands.left.clef !== 'bass')
        problems.push(`piano clefs are ${hands.right.clef} and ${hands.left.clef}`)
      const order = score.staves.map((s) => s.instrument).join(',')
      if (order !== 'flute,oboe,piano,piano,viola,cello')
        problems.push(`staves are ${order}, expected flute, oboe, piano (2 staves), viola, cello`)
      return problems
    },
  },
  {
    id: '18',
    command: 'Piano main gauche : accords de do mineur en blanches, mesures 1 et 2',
    expected: '4 accords do3–mib3–sol3 en blanches à la main gauche, main droite inchangée',
    milestone: 3,
    reference: {
      toolCalls: [
        {
          name: 'insert_notes',
          input: {
            staff: 'main gauche',
            measure: 1,
            notes: Array.from({ length: 4 }, () => ({ chord: ['C3', 'Eb3', 'G3'], duration: 'half' })),
          },
        },
      ],
      summary: 'Accords de do mineur (do3–mib3–sol3) en blanches à la main gauche, mesures 1 et 2.',
    },
    check: ({ score, previous }) => {
      const hands = pianoHands(score)
      if (!hands) return ['no piano part']
      const problems: string[] = []
      const events = hands.left.measures.slice(0, 2).flatMap((m) => m.events)
      const chords = events.filter((e): e is NoteEvent => e.kind === 'note')
      if (events.length !== 4 || chords.length !== 4 || chords.some((e) => e.value !== 'half' || e.dots !== 0))
        problems.push('the left hand does not have four half notes in measures 1–2')
      const minor = (e: NoteEvent) =>
        [...new Set(e.heads.map((h) => `${h.pitch.step}${h.pitch.alter}`))].sort().join(' ')
      if (chords.some((e) => minor(e) !== 'C0 E-1 G0')) problems.push('the chords are not C minor (C, Eb, G)')
      if (midis(chords).some((m) => m < 36 || m > 64)) problems.push('the chords are outside the left-hand register')
      if (measuresSignature(hands.right, [1, 2]) !== measuresSignature(pianoHands(previous)?.right, [1, 2]))
        problems.push('the right hand changed')
      return problems
    },
  },
  {
    id: '19',
    command: 'main droite sol fa mi bémol ré en noires mesure 1',
    expected: '4 noires sol4–fa4–mib4–ré4 à la main droite, m. 1',
    milestone: 3,
    reference: {
      toolCalls: [
        {
          name: 'insert_notes',
          input: {
            staff: 'main droite',
            measure: 1,
            notes: ['G4', 'F4', 'Eb4', 'D4'].map((pitch) => ({ pitch, duration: 'quarter' })),
          },
        },
      ],
      summary: 'Sol4–fa4–mib4–ré4 en noires à la main droite, mesure 1.',
    },
    check: ({ score, previous }) => {
      const hands = pianoHands(score)
      if (!hands) return ['no piano part']
      const problems: string[] = []
      const events = hands.right.measures[0].events
      const notes = events.filter((e): e is NoteEvent => e.kind === 'note')
      const names = notes.map(pitchClass).join(' ')
      if (events.length !== 4 || names !== 'G0 F0 E-1 D0' || notes.some((e) => e.value !== 'quarter'))
        problems.push(`right hand measure 1 is ${names || 'empty'}, expected G F Eb D in quarter notes`)
      const m = midis(notes)
      if (m.some((value, i) => i > 0 && (m[i - 1] - value < 1 || m[i - 1] - value > 2)))
        problems.push('the line does not go down by step')
      if (m.some((value) => value < 60)) problems.push('the line is below middle C')
      if (measuresSignature(hands.left, [1, 2]) !== measuresSignature(pianoHands(previous)?.left, [1, 2]))
        problems.push('the left hand changed')
      return problems
    },
  },
  {
    id: '20',
    command: 'violoncelles mesure 4 gamme de do mineur en croches en montant',
    expected: '8 croches de do3 à do4 avec les altérations de la tonalité, nouvelle mesure 4',
    milestone: 3,
    reference: {
      toolCalls: [
        {
          name: 'insert_notes',
          input: {
            staff: 'cello',
            measure: 4,
            notes: ['C3', 'D3', 'Eb3', 'F3', 'G3', 'Ab3', 'Bb3', 'C4'].map((pitch) => ({ pitch, duration: 'eighth' })),
          },
        },
      ],
      summary: 'Gamme de do mineur en croches aux violoncelles, mesure 4, de do3 à do4.',
    },
    check: ({ score }) => {
      const cello = staffOf(score, 'cello')
      const events = cello?.measures[3]?.events ?? []
      const notes = events.filter((e): e is NoteEvent => e.kind === 'note')
      const problems: string[] = []
      if (events.length !== 8 || notes.length !== 8 || notes.some((e) => e.value !== 'eighth'))
        return ['cello measure 4 does not have eight eighth notes']
      const steps = notes.map((e) => e.heads[0].pitch.step).join('')
      if (steps !== 'CDEFGABC') problems.push(`the scale steps are ${steps}, expected C D E F G A B C`)
      const alter = (step: string) => notes.find((e) => e.heads[0].pitch.step === step)?.heads[0].pitch.alter
      if (alter('E') !== -1 || alter('A') !== -1) problems.push('E and A are not flat, as in C minor')
      const m = midis(notes)
      if (m.some((value, i) => i > 0 && value <= m[i - 1])) problems.push('the scale does not go up')
      if (m[0] !== 48) problems.push('the scale does not start on C3')
      return problems
    },
  },
  {
    id: '21',
    command: 'le piano joue la même chose que les violoncelles à la main gauche mesure 4',
    expected: 'Main gauche m. 4 = gamme des violoncelles, à l’unisson',
    milestone: 3,
    reference: {
      toolCalls: [
        {
          name: 'double',
          input: { selection: { staff: 'cello', measures: { from: 4, to: 4 } }, target: 'main gauche', octaves: 0 },
        },
      ],
      summary: 'La main gauche du piano double les violoncelles à l’unisson, mesure 4.',
    },
    check: ({ score }) => {
      const hands = pianoHands(score)
      if (!hands) return ['no piano part']
      const problems: string[] = []
      if (measuresSignature(hands.left, [4]) !== measuresSignature(staffOf(score, 'cello'), [4]))
        problems.push('the left hand does not play the cello notes of measure 4 at the unison')
      if (hands.right.measures[3]?.events.some((e) => e.kind === 'note'))
        problems.push('the right hand plays in measure 4')
      return problems
    },
  },
  {
    id: '22',
    command: 'main droite mesure 1 ajoute une deuxième voix en dessous do et si bécarre en blanches',
    expected: 'Voix 2 de la main droite, m. 1 : do4 et si♮3 en blanches sous la mélodie, inchangée',
    milestone: 6,
    reference: {
      toolCalls: [
        {
          name: 'insert_notes',
          input: {
            staff: 'main droite',
            measure: 1,
            voice: 2,
            notes: [
              { pitch: 'C4', duration: 'half' },
              { pitch: 'Bn3', duration: 'half' },
            ],
          },
        },
      ],
      summary: 'Deuxième voix à la main droite, mesure 1 : do4 et si bécarre 3 en blanches, sous la mélodie.',
    },
    check: ({ score, previous }) => {
      const hands = pianoHands(score)
      if (!hands) return ['no piano part']
      const problems: string[] = []
      const inner = voiceEvents(hands.right.measures[0], 1) ?? []
      const notes = inner.filter((e): e is NoteEvent => e.kind === 'note')
      const names = notes.map(pitchClass).join(' ')
      if (inner.length !== 2 || names !== 'C0 B0' || notes.some((e) => e.value !== 'half'))
        problems.push(
          `voice 2 of the right hand, measure 1, is ${names || 'empty'}, expected C and B natural in half notes`,
        )
      if (midis(notes).some((value) => value > 60 || value < 55)) problems.push('voice 2 is not just under middle C')
      if (measuresSignature(hands.right, [1]) !== measuresSignature(pianoHands(previous)?.right, [1]))
        problems.push('the melody (voice 1) changed')
      if (hands.right.measures.slice(1).some((m) => m.extraVoices)) problems.push('voice 2 goes past measure 1')
      return problems
    },
  },
  {
    id: '23',
    command: 'main gauche mesures 1 et 2 une basse do2 tenue sous les accords',
    expected: 'Voix 2 de la main gauche : do2 en rondes liées, m. 1–2, sous les accords inchangés',
    milestone: 6,
    reference: {
      toolCalls: [
        {
          name: 'insert_notes',
          input: {
            staff: 'main gauche',
            measure: 1,
            voice: 2,
            notes: [
              { pitch: 'C2', duration: 'whole', tie: true },
              { pitch: 'C2', duration: 'whole' },
            ],
          },
        },
      ],
      summary: 'Basse do2 tenue en deuxième voix à la main gauche, mesures 1 et 2, sous les accords.',
    },
    check: ({ score, previous }) => {
      const hands = pianoHands(score)
      if (!hands) return ['no piano part']
      const problems: string[] = []
      const bass = voiceSignature(hands.left, [1, 2], 2)
      if (bass !== '36/whole0 36/whole0')
        problems.push(`voice 2 of the left hand, measures 1–2, is "${bass}", expected C2 C2 in whole notes`)
      if (measuresSignature(hands.left, [1, 2]) !== measuresSignature(pianoHands(previous)?.left, [1, 2]))
        problems.push('the chords (voice 1) changed')
      return problems
    },
  },
  {
    id: '24',
    command: 'la basse de la main gauche descend d’un ton',
    expected: 'Basse de la main gauche (voix 2) en si♭1, m. 1–2 ; accords inchangés',
    milestone: 6,
    reference: {
      toolCalls: [{ name: 'get_score_view', input: { from: 1, to: 2 } }],
      then: (view) => [
        {
          name: 'transpose',
          input: {
            selection: {
              notes: [
                ...voiceIdsInView(view, 'Piano main gauche', 1, 2),
                ...voiceIdsInView(view, 'Piano main gauche', 2, 2),
              ],
            },
            interval: '-2M',
          },
        },
      ],
      summary: 'La basse de la main gauche descend d’un ton : si bémol 1, mesures 1 et 2.',
    },
    check: ({ score, previous }) => {
      const hands = pianoHands(score)
      if (!hands) return ['no piano part']
      const problems: string[] = []
      const bass = voiceSignature(hands.left, [1, 2], 2)
      if (bass !== '34/whole0 34/whole0')
        problems.push(`voice 2 of the left hand, measures 1–2, is "${bass}", expected Bb1 Bb1`)
      if (measuresSignature(hands.left, [1, 2]) !== measuresSignature(pianoHands(previous)?.left, [1, 2]))
        problems.push('the chords (voice 1) changed')
      return problems
    },
  },
  {
    id: '25',
    command: 'efface la voix du bas de la main droite',
    expected: 'Plus de voix 2 à la main droite ; mélodie et main gauche inchangées',
    milestone: 6,
    reference: {
      toolCalls: [{ name: 'get_score_view', input: { from: 1, to: 1 } }],
      then: (view) => [
        { name: 'delete', input: { selection: { notes: voiceIdsInView(view, 'Piano main droite', 1, 2) } } },
      ],
      summary: 'Voix du bas de la main droite effacée, mesure 1.',
    },
    check: ({ score, previous }) => {
      const hands = pianoHands(score)
      const before = pianoHands(previous)
      if (!hands) return ['no piano part']
      const problems: string[] = []
      if (hands.right.measures.some((m) => m.extraVoices)) problems.push('the right hand still has a second voice')
      if (measuresSignature(hands.right, [1]) !== measuresSignature(before?.right, [1]))
        problems.push('the melody changed')
      if (voiceSignature(hands.left, [1, 2], 2) !== voiceSignature(before?.left, [1, 2], 2))
        problems.push('the bass of the left hand changed')
      return problems
    },
  },
  {
    id: '26',
    command: 'double barre de mesure entre la mesure 2 et la mesure 3',
    expected: 'Barre double à la fin de la mesure 2, notes inchangées',
    milestone: 6,
    reference: {
      toolCalls: [{ name: 'set_barline', input: { measure: 2, style: 'double' } }],
      summary: 'Barre double à la fin de la mesure 2.',
    },
    check: ({ score, previous }) => {
      const problems: string[] = []
      if (score.measures[1]?.barline !== 'double') problems.push('measure 2 does not end with a double barline')
      if (score.measures.some((info, index) => index !== 1 && info.barline))
        problems.push('another measure has a special barline')
      if (
        score.staves.some(
          (staff, i) => measuresSignature(staff, [1, 2, 3]) !== measuresSignature(previous.staves[i], [1, 2, 3]),
        )
      )
        problems.push('notes changed')
      return problems
    },
  },
]

export function corpusUpTo(count: number): CorpusCommand[] {
  return CORPUS.slice(0, count)
}
