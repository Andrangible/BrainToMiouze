/**
 * The agent's tools: one Zod schema per tool, written once. It gives the TypeScript types, the
 * runtime validation of the LLM's arguments, and the JSON Schema sent to every provider.
 */
import { z } from 'zod'
import { setStaff } from '../engine/ops/setStaff'
import { addStaff } from '../engine/ops/addStaff'
import { EngineError, type OpResult } from '../engine/ops/errors'
import { insertNotes } from '../engine/ops/insertNotes'
import { insertPattern, PATTERNS, RHYTHMS } from '../engine/ops/insertPattern'
import { setKeyTime } from '../engine/ops/setKeyTime'
import { addArticulation } from '../engine/ops/addArticulation'
import { addDynamic, DYNAMIC_MARKS } from '../engine/ops/addDynamic'
import { addOrnament } from '../engine/ops/addOrnament'
import { CHORD_GRIDS, setChordSymbols } from '../engine/ops/chordSymbols'
import { deleteSelection } from '../engine/ops/delete'
import { double } from '../engine/ops/double'
import { transpose } from '../engine/ops/transpose'
import { applyRhythm } from '../engine/ops/applyRhythm'
import { insertCapture } from '../engine/ops/insertCapture'
import { setBarline } from '../engine/ops/setBarline'
import { revoice } from '../engine/ops/revoice'
import { changeStaff, changeVoice } from '../engine/ops/manual'
import { GRIDS } from '../engine/capture/quantize'
import { CAPTURE_TIMES, KEEPS } from '../engine/capture/render'
import { INSTRUMENTS } from '../engine/model/instruments'
import { pitchInKey } from '../engine/model/pitch'
import type { DynamicMark, Score } from '../engine/model/types'
import { scoreView } from '../engine/scoreView'
import { sanitizeSchema, type JsonSchema, type ToolSpec } from './provider'

const INSTRUMENT_KEYS = Object.keys(INSTRUMENTS) as [string, ...string[]]
/**
 * Choices of add_staff that are not instruments of the table: the piano on a single staff, in treble
 * or bass clef. An enum value rather than a parameter, to keep the strict grammar small.
 */
const ONE_STAFF_CHOICES = {
  piano_one_staff: { instrument: 'piano', clef: 'treble' },
  piano_one_staff_bass: { instrument: 'piano', clef: 'bass' },
} as const
const STAFF_CHOICES = [...INSTRUMENT_KEYS, ...Object.keys(ONE_STAFF_CHOICES)] as [string, ...string[]]
const NOTE_VALUES = ['whole', 'half', 'quarter', 'eighth', '16th', '32nd'] as const

/**
 * Pitches are written as the user says them: a letter without accidental takes the key signature of
 * the measure, "n" is a natural. The engine stores real pitches, so names are made explicit here.
 */
const PITCH_RULE =
  'As the user says it: a letter without accidental takes the key signature ("B4" is Bb4 in C minor); ' +
  'write "n" for a natural ("Bn4" = si bécarre), "#" or "b" only when the user says dièse or bémol'

/** Key signature (fifths) of a 1-based measure; past the end, the key of the last measure. */
function fifthsAt(score: Score, measure: number | undefined): number {
  const index = Math.min(Math.max((measure ?? 1) - 1, 0), score.measures.length - 1)
  return score.measures[index]?.key.fifths ?? 0
}

const inKey = (names: string[] | undefined, fifths: number) => names?.map((name) => pitchInKey(name, fifths))

const staffRef = z.string().describe('Staff id from the score view, e.g. "p1"')

/**
 * Voice of the staff for the writing tools. Required in the JSON Schema (a required parameter does not
 * count in the strict-mode limits of Claude, an optional one does), 1 by default when a call omits it.
 */
const voiceInput = z
  .int()
  .default(1)
  .describe(
    'Voice of the staff, 1 to 4. 1 = the main voice: write 1 unless the command asks for another line in the same staff. ' +
      '2 = a second, lower line with its own rhythm (stems down). Writing a voice leaves the other voices as they are',
  )

const addStaffInput = z.strictObject({
  instrument: z.enum(STAFF_CHOICES).describe(
    `Instrument: ${Object.entries(INSTRUMENTS)
      .map(([key, i]) => `${key} (${i.name})`)
      .join(', ')}; piano_one_staff (piano on a single treble staff), piano_one_staff_bass (single bass staff). ` +
      'contrabass is bowed, jazz_bass is a double bass always played pizzicato',
  ),
  name: z.string().optional().describe('Name printed on the score; defaults to the French instrument name'),
})

const setStaffInput = z.strictObject({
  staff: staffRef,
  instrument: z
    .enum(STAFF_CHOICES)
    .optional()
    .describe(
      'New instrument, same choices as add_staff; notes and marks are kept. A staff becoming "piano" becomes a hand ' +
        '(left hand in bass clef, else right) with the other hand added empty',
    ),
  name: z
    .string()
    .optional()
    .describe('New printed name (for a piano, of the whole piano); with a new instrument, defaults to its name'),
  show_name: z
    .boolean()
    .optional()
    .describe(
      'false hides the name at the left of the systems, true prints it. The name of the only instrument of a score is not printed by default',
    ),
})

const setKeyTimeInput = z.strictObject({
  measure: z
    .int()
    .optional()
    .describe(
      '1-based measure where the change starts (default 1); applies up to the next change. The measure after the ' +
        'last one adds an empty measure with this key and time',
    ),
  key: z
    .strictObject({
      tonic: z.string().describe('Tonic in English letters: "C", "Eb", "F#" (do = C, mi bémol = Eb, fa dièse = F#)'),
      mode: z.enum(['major', 'minor']),
    })
    .optional(),
  time: z
    .strictObject({
      beats: z.int().describe('Upper number, e.g. 3 in 3/4'),
      beat_type: z.int().describe('Lower number: 1, 2, 4, 8, 16 or 32'),
    })
    .optional(),
})

const noteInput = z.strictObject({
  // Required key first: with strict tools, Claude writes the keys in schema order, so a note started with
  // "duration" could no longer get its pitch or chord (corpus run of 9 Dec. 2026). The dots come next, as they
  // are said ("dotted quarter"): after the pitch, a note begun "duration, dots" had lost it (23 Dec. 2026).
  duration: z.enum(NOTE_VALUES).describe('Written note value'),
  dots: z.int().optional().describe('0, 1 or 2 dots'),
  pitch: z
    .string()
    .optional()
    .describe(
      `Scientific pitch, C4 = middle C: "G5", "E3", "F#4". ${PITCH_RULE}. Without octave ("G"), the first note goes in the octave closest to the instrument central register and each next one in the octave closest to the note before it`,
    ),
  chord: z
    .array(z.string())
    .optional()
    .describe(
      'Several pitches for a chord, instead of "pitch", written like "pitch". Without octaves, the first is placed near the central register and the next ones are stacked above it',
    ),
  rest: z.boolean().optional().describe('true for a rest instead of a note'),
  tie: z
    .boolean()
    .optional()
    .describe(
      'Tie to the next note of the same pitch. Notes longer than the rest of the measure are split and tied automatically',
    ),
  tuplet: z
    .strictObject({ actual: z.int(), normal: z.int() })
    .optional()
    .describe(
      'Tuplet ratio, e.g. {actual: 3, normal: 2} for triplets. Give it on every note of the group; consecutive notes form groups of "actual" units',
    ),
  ornament: z
    .strictObject({
      type: z.enum(['trill']),
      auxiliary: z
        .string()
        .optional()
        .describe('Upper note of the trill when it is not the one given by the key: "An5" (natural) on G5 in C minor'),
    })
    .optional()
    .describe('Trill on this note; on a note tied to the next ones, the trill line lasts until the end of the tie'),
})

const insertNotesInput = z.strictObject({
  staff: staffRef,
  measure: z
    .int()
    .describe('1-based measure of the first note. The measure right after the last one extends the score'),
  beat: z.number().optional().describe('1-based beat of the first note (default 1); 2.5 = the second half of beat 2'),
  notes: z
    .array(noteInput)
    .describe('Notes in order. They overwrite what was there; the rest of the last measure is filled with rests'),
  voice: voiceInput,
})

const insertPatternInput = z.strictObject({
  staff: staffRef,
  measures: z
    .strictObject({ from: z.int(), to: z.int() })
    .describe('1-based inclusive measure range; measures past the end are created'),
  pitches: z
    .array(z.string())
    .describe(`Pitches of the pattern, e.g. ["C", "E", "G"] or ["C3", "E3", "G3"] (C minor in C minor). ${PITCH_RULE}`),
  pattern: z
    .enum(PATTERNS)
    .optional()
    .describe('up: low to high, down: high to low, up_down: up then down, as_given (default): the order given'),
  rhythm: z.enum(RHYTHMS).describe('Note value of every note; *_triplet = triplets grouped by beat'),
  octave: z
    .int()
    .optional()
    .describe(
      'Octave of the first pitch when pitches have no octave (C4 = middle C). Default: the instrument central register; next pitches go up',
    ),
  voice: voiceInput,
})

const selectionInput = z
  .strictObject({
    notes: z
      .array(z.string())
      .optional()
      .describe('Note or rest ids, from the current selection or from get_score_view'),
    staff: z.string().optional().describe('Staff id; omit for every staff'),
    measures: z
      .strictObject({ from: z.int(), to: z.int() })
      .optional()
      .describe('1-based inclusive measure range; omit for the whole score'),
  })
  .describe('What to act on: note ids, or a staff and/or a measure range. {} means the whole score')

const DYNAMICS = DYNAMIC_MARKS as unknown as [DynamicMark, ...DynamicMark[]]

const transposeInput = z.strictObject({
  selection: selectionInput,
  interval: z
    .string()
    .describe(
      'Interval: "3m" minor third up, "-3M" major third down, "2M", "4P", "5P", "8P" octave up, "-8P" octave down',
    ),
  key: z
    .boolean()
    .optional()
    .describe('Transpose the key signature too. Default: yes when the whole score is selected'),
})

const doubleInput = z.strictObject({
  selection: selectionInput.describe('Notes of ONE staff to copy: a staff and measures, or note ids'),
  target: staffRef.describe('Staff that plays the copy; add it first with add_staff if it does not exist'),
  octaves: z.int().optional().describe('1 = an octave higher, -1 = an octave lower, 0 = same pitch (default)'),
})

const articulationInput = z.strictObject({
  selection: selectionInput,
  articulation: z
    .enum(['staccato', 'staccatissimo', 'accent', 'marcato', 'tenuto', 'slur'])
    .describe('slur = liaison (phrasing slur). A tie between equal notes is written with insert_notes'),
  slur_groups: z
    .enum(['selection', 'tuplet', 'beat', 'measure'])
    .optional()
    .describe('Slurs only: one slur per run of notes in the selection (default), per tuplet, per beat or per measure'),
  remove: z.boolean().optional().describe('true to remove the articulation or slurs instead'),
})

const ornamentInput = z.strictObject({
  selection: selectionInput,
  ornament: z
    .enum(['trill', 'mordent', 'inverted_mordent', 'turn', 'tremolo', 'none'])
    .describe('none removes ornaments and tremolos. On tied notes, a trill lasts until the end of the tie'),
  auxiliary: z
    .string()
    .optional()
    .describe(
      'Trill only: the upper note when it is not the one given by the key, e.g. "An5" (natural) on G5 in C minor',
    ),
  strokes: z.int().optional().describe('Tremolo only: 1 to 3 strokes (default 3)'),
})

const dynamicInput = z.strictObject({
  staff: z.string().describe('Staff id, or "all" for every staff'),
  measure: z.int().describe('1-based measure of the dynamic, or of the start of the hairpin'),
  beat: z.number().optional().describe('1-based beat (default 1); must be where a note or rest starts'),
  mark: z
    .enum(DYNAMICS)
    .optional()
    .describe('Dynamic at this position: p = piano, f = forte, mf, mp, pp, ff, sfz, fp…'),
  hairpin: z
    .strictObject({
      type: z.enum(['crescendo', 'diminuendo']),
      end_measure: z.int().describe('1-based measure where the hairpin ends'),
      end_beat: z.number().optional().describe('Beat where it ends (default 1)'),
      end_mark: z
        .enum(DYNAMICS)
        .optional()
        .describe('Dynamic reached at the end, e.g. "f" for "crescendo jusqu\'à forte"'),
    })
    .optional(),
})

const deleteInput = z.strictObject({
  selection: selectionInput,
  what: z
    .enum(['notes', 'measures', 'staff'])
    .optional()
    .describe(
      'notes (default): erase the notes, leaving rests; measures: remove the measures from every staff; staff: remove the staff',
    ),
})

const setVoiceInput = z.strictObject({
  notes: z
    .array(z.string())
    .describe(
      'Ids of the notes (heads or events) to move, from get_score_view, the selection or "Already in the score" of a capture',
    ),
  voice: z.int().describe('Voice to put them in, 1 to 4 (1: the upper voice, stems up)'),
  others: z
    .int()
    .optional()
    .describe(
      'Rewrite the measures of these notes in two voices: these notes (and the notes of their voice before and after them) ' +
        'in `voice`, every other note of those measures in this voice (e.g. the melody in 1, the chords in 2)',
    ),
})

const changeStaffInput = z.strictObject({
  notes: z
    .array(z.string())
    .describe(
      'Ids of the notes (heads or events) to move, from get_score_view, the selection or "Already in the score" of a capture; ' +
        'a head id moves that note of a chord only',
    ),
  staff: z.string().describe('Staff to move them to: id or name, e.g. the other hand of the piano'),
  voice: z
    .int()
    .optional()
    .describe('Voice of that staff, 1 to 4, only when the user names one. Default: the first voice where they fit'),
})

const captureRef = z
  .string()
  .describe('Capture id from the "Captures" list, e.g. "c1"; the last one listed is the most recent')

const gridInput = z
  .enum(GRIDS)
  .describe(
    'Rhythm grid. auto: sixteenths, or eighth-note triplets in the beats where they fit better (default for a rhythm kept as played). ' +
      'In 6/8, 9/8 and 12/8, auto also writes duplets where they are clear. eighth_duplet (compound times only): each beat of the ' +
      'melody in eighths or in a duplet, sixteenths only where they are obvious, the accompaniment in eighths. ' +
      'eighth, sixteenth, eighth_triplet…: only that grid',
  )

const tempoInput = z
  .number()
  .optional()
  .describe(
    'Tempo of the recording in quarter notes per minute, only when the user gives it. Default: count-in or estimate',
  )

const setBarlineInput = z.strictObject({
  measure: z
    .int()
    .describe('1-based measure whose END gets the barline (a double barline between measures 12 and 13: 12)'),
  style: z
    .enum(['double', 'final', 'regular'])
    .describe(
      'double: two thin lines (between sections); final: thin-thick (end of a piece); regular: a plain barline again',
    ),
})

const insertCaptureInput = z.strictObject({
  capture: captureRef,
  staff: staffRef,
  measure: z
    .int()
    .describe(
      '1-based measure of the first note (of the count-in downbeat if there was one). The measure right after the last one extends the score',
    ),
  beat: z
    .number()
    .optional()
    .describe('1-based beat of the first note (default 1), in units of the lower number of the time signature'),
  grid: gridInput.describe(
    'Rhythm grid. keep "both" or "rhythm": auto (sixteenths, or eighth-note triplets where they fit; the default), or one grid. ' +
      'keep "pitches": the value given to every note, e.g. "eighth" for "en croches" (auto is not allowed)',
  ),
  keep: z
    .enum(KEEPS)
    .describe(
      'both: pitches and rhythm as played; pitches: the pitches only, one grid value each ("transcris ces notes en croches"); ' +
        'rhythm: the rhythm only, on the given pitches (for a tapped rhythm)',
    ),
  pitches: z
    .array(z.string())
    .optional()
    .describe(`keep "rhythm" only: pitches used in turn for the notes, e.g. ["C", "E", "G"] or ["C3"]. ${PITCH_RULE}`),
  octave: z
    .int()
    .optional()
    .describe('Octaves added to the pitches, e.g. 1 to bring a sung or hummed melody into the flute range'),
  tempo: tempoInput,
  chords: z
    .enum(['all', 'top', 'bottom', 'split'])
    .optional()
    .describe(
      'Chords played: all notes (default), only the highest (the melody, for a one-line instrument), only the lowest, ' +
        'or "split" for the piano: the engine shares the notes between the right hand (top staff) and the left hand, ' +
        'and writes the notes a hand holds under or over its other notes in the next voice of its staff',
    ),
  voice: voiceInput,
  from: z
    .number()
    .optional()
    .describe(
      'Seconds in the capture: write only its part from this time, as a take of its own (own tempo, time, beats). ' +
        'For a take in sections (the "sections" of the capture view, or the parts the user names)',
    ),
  to: z.number().optional().describe('Seconds in the capture: write only its part before this time'),
  time: z
    .enum(CAPTURE_TIMES)
    .optional()
    .describe(
      'Measures for a free part (from beat 1 of measure, on empty measures): "free" = measures of the lengths ' +
        'played, 2 to 6 beats, a time signature each, only when the user asks for it ("mesures libres", ' +
        '"rubato"); "cadenza" = one measure as long as its notes, time signature not printed (a run or a ' +
        'passage without pulse, when the user asks for it). Neither after the user chose a time. ' +
        'Default: the time signature of the score',
    ),
})

const applyRhythmInput = z.strictObject({
  capture: captureRef,
  selection: selectionInput.describe(
    'ONE staff and its measures whose notes get the rhythm; their pitches and chords are used in turn',
  ),
  grid: gridInput,
  tempo: tempoInput,
  voice: z
    .int()
    .optional()
    .describe(
      'Staff and measures only: the voice whose notes get the rhythm (default 1). With note ids, their own voice',
    ),
})

const chordSymbolsInput = z.strictObject({
  staff: staffRef.describe(
    'Staff id from the score view: the symbols are printed above it (a piano: above its right hand). Without a staff named, the top staff',
  ),
  measures: z
    .strictObject({ from: z.int(), to: z.int() })
    .describe('1-based measures acted on. Their chord symbols are replaced: repeat those to keep'),
  chords: z
    .array(
      z.strictObject({
        measure: z.int(),
        beat: z.number().optional().describe('1-based beat (default 1), any beat even without a note there'),
        symbol: z
          .string()
          .describe(
            'Chord symbol with the root spelled in full, the key signature does not apply ("Eb7", never "E7" for mi bémol 7): ' +
              '"A7", "C-" or "Cm" (as the user says it), "Bbmaj7" or "Bb^7", "F#ø" or "F#h7", "Co7", "Gsus4", "G7sus", ' +
              '"C6", "C69", "C9", "C7b9", "C7#11", "C13", "G7alt", "C+", "A7/E" (bass after "/"). iReal Pro suffixes are read as written',
          ),
      }),
    )
    .optional()
    .describe('The symbols to write. Omit chords and detect to remove the symbols of the measures'),
  detect: z
    .enum(CHORD_GRIDS)
    .optional()
    .describe(
      'Instead of chords: the engine names the chords from the notes of every staff, once a measure, every half measure or every beat ' +
        '(a chord that goes on is not repeated)',
    ),
  style: z
    .enum(['standard', 'jazz'])
    .optional()
    .describe('detect: standard (Cm, Cm7, Cmaj7; the default) or jazz (C-, C-7, CΔ7)'),
  respell: z
    .boolean()
    .optional()
    .describe(
      'Also rewrite the notes under the symbols as the chords spell them (enharmonics: F# rather than Gb under D7, ' +
        'B rather than Cb under G): "réécris les notes selon les accords"',
    ),
})

const scoreViewInput = z.strictObject({
  from: z.int().optional().describe('First measure (default 1)'),
  to: z.int().optional().describe('Last measure (default: the last one)'),
})

export const recordAudioInput = z.strictObject({
  kind: z
    .enum(['notes', 'rhythm'])
    .describe('notes: the user plays or sings (pitches and rhythm); rhythm: the user taps or claps a rhythm'),
})

export const askUserInput = z.strictObject({
  question: z.string().describe('Short question, in the language of the command'),
  choices: z.array(z.string()).describe('2 to 4 short answers the user can pick'),
})

/** What a tool gives back: an engine result, or text for the model (read tools). */
export type ToolOutput = OpResult & { raw?: boolean }

export interface ToolDefinition<S extends z.ZodType = z.ZodType> {
  name: string
  description: string
  schema: S
  /** Read-only tools do not change the score. */
  readOnly?: boolean
  /**
   * Never strict for Claude: the strict tools together must stay under the size limit of the API's
   * compiled grammar (see `strictTools`). A flat schema the model rarely gets wrong gives way first.
   */
  notStrict?: boolean
  run(score: Score, input: z.infer<S>, context?: ToolContext): ToolOutput
}

/** What the agent loop knows about the command around a tool call. */
export interface ToolContext {
  /** The score when the command started (before any call of it). */
  origin: Score
  /** The user answered a question (ask_user) during this command. */
  confirmed: boolean
  /** The command, and the user's answers to the questions of this command (optional for tests and scripts). */
  command?: string
  answers?: string[]
}

const ASKS_FREE = /libre|rubato|cadence|cadenza|free|sans mesure|ad lib/i
const TIME_SIGNATURE = /\b\d{1,2}\/\d{1,2}\b/

/**
 * Free measures and a cadenza only when the user asks for them: once the user has chosen a time in answer
 * to a question, Haiku still wrote free measures because the capture view called a section "free"
 * (15 Dec. 2026), then looped on set_key_time.
 */
function freeTimeRefused(time: string | undefined, context: ToolContext | undefined): string | undefined {
  if (!time || !context?.answers?.length) return undefined
  const chosen = context.answers.find((answer) => TIME_SIGNATURE.test(answer))
  if (!chosen) return undefined
  if ([context.command ?? '', ...context.answers].some((text) => ASKS_FREE.test(text))) return undefined
  return (
    `The user chose a time ("${chosen}"): write the capture in that time, without time "${time}" ` +
    `(free measures and a cadenza are only for a part the user asks to be free). Call insert_capture again without "time".`
  )
}

function defineTool<S extends z.ZodType>(tool: ToolDefinition<S>): ToolDefinition {
  return tool as unknown as ToolDefinition
}

export const TOOLS: ToolDefinition[] = [
  defineTool({
    name: 'add_staff',
    description:
      'Add an instrument. It is placed in orchestral score order automatically. Call it once per ' +
      'instrument the user asks for. Returns the new staff id; a piano gets two braced staves, right hand ' +
      '(treble clef) and left hand (bass clef), and returns both ids; piano_one_staff gets one staff.',
    schema: addStaffInput,
    run: (score, input) => {
      const oneStaff = ONE_STAFF_CHOICES[input.instrument as keyof typeof ONE_STAFF_CHOICES]
      return oneStaff
        ? addStaff(score, { instrument: oneStaff.instrument, name: input.name, oneStaff: oneStaff.clef })
        : addStaff(score, input)
    },
  }),
  defineTool({
    name: 'set_staff',
    description:
      'Change an existing staff without touching its notes: rename it, hide or show its printed name, or change its ' +
      'instrument (sound, range, clef), e.g. "c\'est une partition de piano", "renomme les violons en Violon solo", ' +
      '"n\'affiche pas le nom de l\'instrument". Prefer it to adding a staff, copying and deleting.',
    schema: setStaffInput,
    notStrict: true,
    run: (score, input) => {
      const oneStaff = input.instrument
        ? ONE_STAFF_CHOICES[input.instrument as keyof typeof ONE_STAFF_CHOICES]
        : undefined
      return setStaff(score, {
        staff: input.staff,
        instrument: oneStaff ? oneStaff.instrument : input.instrument,
        oneStaff: oneStaff?.clef,
        name: input.name,
        showName: input.show_name,
      })
    },
  }),
  defineTool({
    name: 'set_key_time',
    description:
      'Set the key signature and/or the time signature from a measure (default 1) up to the next change. ' +
      'Call it when the user names a key ("do mineur") or a meter ("4/4").',
    schema: setKeyTimeInput,
    run: (score, input) =>
      setKeyTime(score, {
        measure: input.measure,
        key: input.key,
        time: input.time ? { beats: input.time.beats, beatType: input.time.beat_type } : undefined,
      }),
  }),
  defineTool({
    name: 'insert_notes',
    description:
      'Write a list of notes, chords and rests on a staff from a measure and beat, overwriting what was there. ' +
      'Use it for melodies, held notes, chords, and notes with a trill. Long notes are split and tied across barlines. ' +
      'It refuses to erase notes it does not write again, unless a note starts at their place: delete them first ' +
      'when the command removes them.',
    schema: insertNotesInput,
    run: (score, input, context) => {
      const fifths = fifthsAt(score, input.measure)
      return insertNotes(score, {
        ...input,
        keepNotes: true,
        // The order of the notes is checked against the score before the command: deleting the notes first
        // does not get round it. A question answered by the user lifts it (a reorder the command asks for).
        orderFrom: context?.confirmed ? 'none' : context?.origin,
        notes: input.notes.map((note) => ({
          ...note,
          pitch: note.pitch === undefined ? undefined : pitchInKey(note.pitch, fifths),
          chord: inKey(note.chord, fifths),
          ornament: note.ornament && {
            ...note.ornament,
            auxiliary: note.ornament.auxiliary === undefined ? undefined : pitchInKey(note.ornament.auxiliary, fifths),
          },
        })),
      })
    },
  }),
  defineTool({
    name: 'insert_pattern',
    description:
      'Repeat a pitch pattern (arpeggio, ostinato) in one rhythm over a range of measures, filling each measure. ' +
      'Prefer it to insert_notes for repeated figures such as "arpèges do-mib-sol en triolets pendant 2 mesures".',
    schema: insertPatternInput,
    // With it, the strict tools went over the grammar limit once insert_notes got a voice (9 Dec. 2026).
    notStrict: true,
    run: (score, input) =>
      insertPattern(score, { ...input, pitches: inKey(input.pitches, fifthsAt(score, input.measures.from))! }),
  }),
  defineTool({
    name: 'transpose',
    description:
      'Transpose notes by an interval ("monte d\'une tierce", "transpose tout un ton plus bas"). With the whole score ' +
      'selected, the key signature is transposed too.',
    schema: transposeInput,
    run: (score, input) => transpose(score, input),
  }),
  defineTool({
    name: 'double',
    description:
      'Copy the notes of one staff to another staff at the same positions, optionally octaves apart ("les altos ' +
      'doublent les violoncelles à l\'octave"). Dynamics, slurs and articulations are copied too.',
    schema: doubleInput,
    run: (score, input) => double(score, input),
  }),
  defineTool({
    name: 'add_articulation',
    description:
      'Add or remove an articulation (staccato, accent, tenuto…) on the selected notes, or slurs ("lie chaque groupe de triolets").',
    schema: articulationInput,
    run: (score, input) =>
      addArticulation(score, {
        selection: input.selection,
        articulation: input.articulation,
        slurGroups: input.slur_groups,
        remove: input.remove,
      }),
  }),
  defineTool({
    name: 'add_ornament',
    description:
      'Put an ornament on the selected notes: trill, mordent, inverted mordent, turn, or a single-note tremolo. ' +
      'A trill always alternates with the note above.',
    schema: ornamentInput,
    run: (score, input) => addOrnament(score, { ...input, auxiliaryInKey: true }),
  }),
  defineTool({
    name: 'add_dynamic',
    description:
      'Write a dynamic (p, f, mf…) and/or a hairpin (crescendo, diminuendo) with the dynamic it reaches. "piano" or ' +
      '"forte" in a command is usually a dynamic, not an instrument.',
    schema: dynamicInput,
    run: (score, input) =>
      addDynamic(score, {
        staff: input.staff,
        measure: input.measure,
        beat: input.beat,
        mark: input.mark,
        hairpin: input.hairpin
          ? {
              type: input.hairpin.type,
              endMeasure: input.hairpin.end_measure,
              endBeat: input.hairpin.end_beat,
              endMark: input.hairpin.end_mark,
            }
          : undefined,
      }),
  }),
  defineTool({
    name: 'delete',
    description:
      'Erase notes (they become rests, with their dynamics and slurs), remove whole measures, or remove a staff ("efface la mesure 3").',
    schema: deleteInput,
    run: (score, input) => deleteSelection(score, input),
  }),
  defineTool({
    name: 'set_voice',
    description:
      'Move existing notes to another voice of their staff, at the same place ("ces notes doivent être dans la même voix", ' +
      '"mets la basse dans la voix du bas"). A tied note moves with its ties, a note of a tuplet with its tuplet; where the ' +
      'other voice has notes of the same values at the same places they make chords, where it has rests the rests go. ' +
      'With `others`, the measures are rewritten instead: these notes in `voice`, all the other notes of those measures in ' +
      '`others`, each note until the next one of its voice ("la mélodie à la voix aiguë, les accords à la voix grave"); use it ' +
      'when moving alone is refused. Never rewrite notes with insert_notes or insert_capture only to change their voice.',
    schema: setVoiceInput,
    notStrict: true,
    run: (score, input) => {
      if (input.others !== undefined)
        return revoice(score, { notes: input.notes, voice: input.voice, others: input.others })
      try {
        return changeVoice(score, { selection: { notes: input.notes }, voice: input.voice })
      } catch (error) {
        if (!(error instanceof EngineError)) throw error
        throw new EngineError(
          `Could not move these notes to voice ${input.voice} (message for the user: ${error.message}). ` +
            'Move fewer notes, or rewrite these measures in two voices with `others` (the other notes in another voice).',
        )
      }
    },
  }),
  defineTool({
    name: 'change_staff',
    description:
      'Move existing notes to another staff at the same place, above all to the other hand of a piano ("ces notes vont à la ' +
      'main gauche", "le sol est joué par la main droite"). A tied note moves with its ties, a note of a tuplet with its ' +
      'tuplet; where the staff has notes of the same values at the same places they make chords, where it has rests the ' +
      'rests go, in the first voice where they fit. Never rewrite notes with insert_notes or insert_capture only to change ' +
      'their staff.',
    schema: changeStaffInput,
    notStrict: true,
    run: (score, input) => {
      try {
        return changeStaff(score, {
          selection: { notes: input.notes },
          staff: input.staff,
          ...(input.voice !== undefined ? { voice: input.voice } : {}),
        })
      } catch (error) {
        if (!(error instanceof EngineError)) throw error
        throw new EngineError(
          `Could not move these notes to staff ${input.staff} (message for the user: ${error.message}). ` +
            'Move fewer notes, or give a voice of that staff that has rests there.',
        )
      }
    },
  }),
  defineTool({
    name: 'set_chord_symbols',
    description:
      'Write chord symbols above a staff ("mesure 2 : A7 au premier temps, do mineur au 3e"), let the engine name the chords ' +
      'from the notes ("trouve les accords", "chiffre les mesures 1 à 8"), or remove them. Symbols only: chords of notes are written with insert_notes.',
    schema: chordSymbolsInput,
    // Flat and rarely wrong; the strict tools are at the limit of the API's grammar (see insert_pattern).
    notStrict: true,
    run: (score, input) =>
      setChordSymbols(score, {
        staff: input.staff,
        measures: input.measures,
        chords: input.chords,
        detect: input.detect ? { grid: input.detect, style: input.style } : undefined,
        respell: input.respell ? {} : undefined,
      }),
  }),
  defineTool({
    name: 'set_barline',
    description:
      'Put a double or final barline at the end of a measure, for the whole score, or a plain one back ' +
      '("double barre entre les deux parties", "barre de fin mesure 8").',
    schema: setBarlineInput,
    notStrict: true,
    run: (score, input) => setBarline(score, input),
  }),
  defineTool({
    name: 'get_score_view',
    description: 'Read a range of measures in detail, with the note ids, when the view in the message is not enough.',
    schema: scoreViewInput,
    readOnly: true,
    run: (score, input) => ({
      changedIds: [],
      warnings: [],
      raw: true,
      summary: scoreView(score, { from: input.from, to: input.to, withIds: true }),
    }),
  }),
  defineTool({
    name: 'insert_capture',
    description:
      'Write a capture (what the user sang, played or tapped, or a MIDI take or file) on a staff: as played, its pitches only on one note value, ' +
      'or its rhythm on given pitches. Overwrites what was there; the rhythm is quantized by the engine.',
    schema: insertCaptureInput,
    run: (score, input, context) => {
      const refused = freeTimeRefused(input.time, context)
      if (refused) throw new EngineError(refused)
      return insertCapture(score, { ...input, pitches: inKey(input.pitches, fifthsAt(score, input.measure)) })
    },
  }),
  defineTool({
    name: 'apply_rhythm',
    description:
      'Give the rhythm of a capture to existing notes ("applique ce rythme aux arpèges des violoncelles"): the rhythm is ' +
      'repeated over the selected measures and the pitches of the selection are used in turn. A rhythm with fewer ' +
      'attacks than the notes of the measures, not repeated, goes to their first notes only and the next notes stay in ' +
      'place (retiming the start of a passage). With note ids, only those notes get the rhythm.',
    schema: applyRhythmInput,
    run: (score, input) => applyRhythm(score, input),
  }),
]

/** record_audio is answered by the person, who plays into the microphone or on a MIDI keyboard: the agent loop handles it. */
export const RECORD_AUDIO_TOOL = {
  name: 'record_audio',
  description:
    'Record what the user is about to play, sing or tap (microphone or MIDI keyboard, as set in the app), when the command announces it ("insère ce motif", "écoute", ' +
    '"ce que je vais jouer", "les notes suivantes") and no capture listed fits. Returns the new capture; then write it with insert_capture or apply_rhythm.',
  schema: recordAudioInput,
}

/** ask_user is answered by the person, not by the engine: the agent loop handles it. */
export const ASK_USER_TOOL = {
  name: 'ask_user',
  description:
    'Ask the user a short question with 2 to 4 choices. Only when a default would be risky or the request is too vague ' +
    'to act on; otherwise choose a sensible default and say so in the summary. The user can also answer in their own ' +
    'words.',
  schema: askUserInput,
}

export function findTool(name: string): ToolDefinition | undefined {
  return TOOLS.find((tool) => tool.name === name)
}

/** Tool specs for providers: JSON Schema generated from Zod, reduced to widely supported keywords. */
export function toolSpecs(): ToolSpec[] {
  return [...TOOLS, ASK_USER_TOOL, RECORD_AUDIO_TOOL].map((tool) => ({
    name: tool.name,
    description: tool.description,
    inputSchema: sanitizeSchema(z.toJSONSchema(tool.schema)) as JsonSchema,
    ...('notStrict' in tool && tool.notStrict ? { notStrict: true } : {}),
  }))
}
