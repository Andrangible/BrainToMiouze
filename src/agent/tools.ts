/**
 * The agent's tools: one Zod schema per tool, written once. It gives the TypeScript types, the
 * runtime validation of the LLM's arguments, and the JSON Schema sent to every provider.
 */
import { z } from 'zod'
import { addStaff } from '../engine/ops/addStaff'
import type { OpResult } from '../engine/ops/errors'
import { insertNotes } from '../engine/ops/insertNotes'
import { insertPattern, PATTERNS, RHYTHMS } from '../engine/ops/insertPattern'
import { setKeyTime } from '../engine/ops/setKeyTime'
import { INSTRUMENTS } from '../engine/model/instruments'
import type { Score } from '../engine/model/types'
import { sanitizeSchema, type JsonSchema, type ToolSpec } from './provider'

const INSTRUMENT_KEYS = Object.keys(INSTRUMENTS) as [string, ...string[]]
const NOTE_VALUES = ['whole', 'half', 'quarter', 'eighth', '16th', '32nd'] as const

const staffRef = z.string().describe('Staff id from the score view, e.g. "p1"')

const addStaffInput = z.strictObject({
  instrument: z.enum(INSTRUMENT_KEYS).describe(
    `Instrument: ${Object.entries(INSTRUMENTS)
      .map(([key, i]) => `${key} (${i.name})`)
      .join(', ')}`,
  ),
  name: z.string().optional().describe('Name printed on the score; defaults to the French instrument name'),
})

const setKeyTimeInput = z.strictObject({
  measure: z
    .int()
    .optional()
    .describe('1-based measure where the change starts (default 1); applies up to the next change'),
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
  pitch: z
    .string()
    .optional()
    .describe(
      'Scientific pitch, C4 = middle C: "G5", "Eb3", "F#4". Without octave ("G"), the octave closest to the instrument central register is used',
    ),
  pitches: z.array(z.string()).optional().describe('Several pitches for a chord, instead of "pitch"'),
  rest: z.boolean().optional().describe('true for a rest instead of a note'),
  duration: z.enum(NOTE_VALUES).describe('Written note value'),
  dots: z.int().optional().describe('0, 1 or 2 dots'),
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
        .describe('Upper note of the trill when it is not the one given by the key, e.g. "A5"'),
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
})

const insertPatternInput = z.strictObject({
  staff: staffRef,
  measures: z
    .strictObject({ from: z.int(), to: z.int() })
    .describe('1-based inclusive measure range; measures past the end are created'),
  pitches: z.array(z.string()).describe('Pitches of the pattern, e.g. ["C", "Eb", "G"] or ["C3", "Eb3", "G3"]'),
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
})

export interface ToolDefinition<S extends z.ZodType = z.ZodType> {
  name: string
  description: string
  schema: S
  run(score: Score, input: z.infer<S>): OpResult
}

function defineTool<S extends z.ZodType>(tool: ToolDefinition<S>): ToolDefinition {
  return tool as unknown as ToolDefinition
}

export const TOOLS: ToolDefinition[] = [
  defineTool({
    name: 'add_staff',
    description:
      'Add a staff (one instrument) at the bottom of the score. Call it for every instrument the user asks for, ' +
      'in score order (woodwinds before strings). Returns the new staff id.',
    schema: addStaffInput,
    run: (score, input) => addStaff(score, input),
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
      'Use it for melodies, held notes, chords, and notes with a trill. Long notes are split and tied across barlines.',
    schema: insertNotesInput,
    run: (score, input) => insertNotes(score, input),
  }),
  defineTool({
    name: 'insert_pattern',
    description:
      'Repeat a pitch pattern (arpeggio, ostinato) in one rhythm over a range of measures, filling each measure. ' +
      'Prefer it to insert_notes for repeated figures such as "arpèges do-mib-sol en triolets pendant 2 mesures".',
    schema: insertPatternInput,
    run: (score, input) => insertPattern(score, input),
  }),
]

export function findTool(name: string): ToolDefinition | undefined {
  return TOOLS.find((tool) => tool.name === name)
}

/** Tool specs for providers: JSON Schema generated from Zod, reduced to widely supported keywords. */
export function toolSpecs(): ToolSpec[] {
  return TOOLS.map((tool) => ({
    name: tool.name,
    description: tool.description,
    inputSchema: sanitizeSchema(z.toJSONSchema(tool.schema)) as JsonSchema,
  }))
}
