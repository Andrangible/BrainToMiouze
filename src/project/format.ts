/**
 * Project file (.btm): the whole writing session (score, command history, undo/redo snapshots) as
 * JSON, to save it outside the browser and open it again elsewhere. Unlike MusicXML, nothing is lost.
 */
import { z } from 'zod'
import { CHORD_KINDS } from '../engine/model/chord'
import type { ChordKind, Score } from '../engine/model/types'
import { validateScore } from '../engine/validate'
import type { SessionState } from '../session/session'

export const PROJECT_FORMAT = 'braintomiouze-project'
/**
 * 2: history entries of kind « manual » (menu commands), which version 1 apps cannot read.
 * 3: several voices per staff (`extraVoices`), which version 2 apps would drop without a word.
 * 4: MIDI captures (`midi`, `velocity`), which version 3 apps would take for microphone recordings.
 * 5: chord symbols (`chords` of a staff measure), which version 4 apps would neither show nor export.
 * 6: double and final barlines (`barline` of a measure), hidden time signatures of free measures and grace notes, which version 5 apps would drop.
 * 7: hidden staff names (`nameHidden` of a staff) and pianos on one staff, which version 6 apps would print or add a left hand to.
 * 8: the jazz double bass (`jazz_bass`), an instrument version 7 apps do not know.
 */
export const PROJECT_VERSION = 8
export const PROJECT_EXTENSION = '.btm'
/** JSON, so that more share sheets accept it than a custom type would. */
export const PROJECT_MIME = 'application/json'

export interface ProjectFile {
  format: typeof PROJECT_FORMAT
  version: typeof PROJECT_VERSION
  /** Id of the project in the browser's list, so that opening the file again can find it. */
  id: string
  savedAt: string
  /** The device that wrote the file, in online backups only (a file given to someone does not say it). */
  device?: string
  session: SessionState
}

/*
 * Loose objects: a field the schema does not list (added to the model later) is kept, not stripped.
 * Listed fields are checked; every score is then checked by validateScore.
 */
const id = z.string().min(1)
const fraction = z.looseObject({ n: z.number().int(), d: z.number().int().positive() })
const pitch = z.looseObject({
  step: z.enum(['C', 'D', 'E', 'F', 'G', 'A', 'B']),
  alter: z.number().int(),
  octave: z.number().int(),
})
const noteValue = z.enum(['whole', 'half', 'quarter', 'eighth', '16th', '32nd'])
const pitchClass = z.looseObject({ step: z.enum(['C', 'D', 'E', 'F', 'G', 'A', 'B']), alter: z.number().int() })
const tuplet = z.looseObject({ id, actual: z.number().int().positive(), normal: z.number().int().positive() })
const ornament = z.discriminatedUnion('type', [
  z.looseObject({ type: z.literal('trill'), auxiliary: pitch.optional(), lineEnd: id.optional() }),
  z.looseObject({ type: z.literal('mordent') }),
  z.looseObject({ type: z.literal('inverted-mordent') }),
  z.looseObject({ type: z.literal('turn') }),
])
const eventBase = { id, value: noteValue, dots: z.number().int().nonnegative(), tuplet: tuplet.optional() }
const event = z.discriminatedUnion('kind', [
  z.looseObject({
    ...eventBase,
    kind: z.literal('note'),
    heads: z.array(z.looseObject({ id, pitch, tieToNext: z.boolean() })).min(1),
    articulations: z.array(z.enum(['staccato', 'staccatissimo', 'accent', 'marcato', 'tenuto'])),
    ornament: ornament.optional(),
    tremolo: z.number().int().optional(),
    graces: z.array(z.looseObject({ pitch })).optional(),
  }),
  z.looseObject({
    ...eventBase,
    kind: z.literal('rest'),
    fullMeasure: z.boolean().optional(),
    hidden: z.boolean().optional(),
  }),
])
const capture = z.looseObject({
  id,
  kind: z.enum(['notes', 'rhythm']),
  duration: z.number(),
  click: z.looseObject({ qpm: z.number(), downbeat: z.number() }).optional(),
  notes: z.array(
    z.looseObject({
      midi: z.number().int().optional(),
      start: z.number(),
      duration: z.number(),
      confidence: z.number(),
      alt: z.number().int().optional(),
      velocity: z.number().int().optional(),
    }),
  ),
  ignored: z.number().int().optional(),
  file: z.string().optional(),
  midi: z
    .looseObject({
      from: z.enum(['keyboard', 'file']),
      name: z.string().optional(),
      pedal: z.array(z.tuple([z.number(), z.number()])).optional(),
      time: z.looseObject({ beats: z.number().int().positive(), beatType: z.number().int().positive() }).optional(),
    })
    .optional(),
})
const anchor = z.looseObject({ measure: z.number().int().nonnegative(), offset: fraction })
const scoreSchema = z.looseObject({
  title: z.string(),
  nextId: z.number().int().positive(),
  measures: z
    .array(
      z.looseObject({
        key: z.looseObject({ fifths: z.number().int(), mode: z.enum(['major', 'minor']) }),
        time: z.looseObject({ beats: z.number().int().positive(), beatType: z.number().int().positive() }),
        barline: z.enum(['double', 'final']).optional(),
        timeHidden: z.literal(true).optional(),
      }),
    )
    .min(1),
  staves: z.array(
    z.looseObject({
      id,
      instrument: z.string(),
      name: z.string(),
      abbreviation: z.string(),
      nameHidden: z.literal(true).optional(),
      nameShown: z.literal(true).optional(),
      clef: z.enum(['treble', 'bass', 'alto', 'tenor']),
      measures: z.array(
        z.looseObject({
          id,
          events: z.array(event),
          extraVoices: z.array(z.array(event)).optional(),
          dynamics: z.array(
            z.looseObject({
              id,
              mark: z.enum(['ppp', 'pp', 'p', 'mp', 'mf', 'f', 'ff', 'fff', 'sfz', 'fp']),
              offset: fraction,
            }),
          ),
          chords: z
            .array(
              z.looseObject({
                id,
                offset: fraction,
                root: pitchClass,
                kind: z.enum(CHORD_KINDS as [ChordKind, ...ChordKind[]]),
                text: z.string(),
                degrees: z
                  .array(
                    z.looseObject({
                      value: z.number().int(),
                      alter: z.number().int(),
                      type: z.enum(['add', 'alter', 'subtract']),
                    }),
                  )
                  .optional(),
                bass: pitchClass.optional(),
              }),
            )
            .optional(),
        }),
      ),
      part: z.looseObject({ id, index: z.number().int().nonnegative(), name: z.string() }).optional(),
    }),
  ),
  captures: z.array(capture).optional(),
  spanners: z.array(
    z.discriminatedUnion('kind', [
      z.looseObject({ kind: z.literal('slur'), id, staffId: id, start: id, end: id }),
      z.looseObject({
        kind: z.literal('hairpin'),
        id,
        staffId: id,
        type: z.enum(['crescendo', 'diminuendo']),
        start: anchor,
        end: anchor,
      }),
    ]),
  ),
}) satisfies z.ZodType<Score>

const uiSelection = z.union([
  z.object({ kind: z.literal('notes'), ids: z.array(z.string()) }),
  z.object({
    kind: z.literal('range'),
    staffId: z.string(),
    lastStaffId: z.string().optional(),
    from: z.number().int(),
    to: z.number().int(),
  }),
])

const entry = z.looseObject({
  id: z.number().int(),
  command: z.string(),
  kind: z.enum(['agent', 'undo', 'redo', 'capture', 'import', 'manual']),
  status: z.enum(['done', 'failed', 'undone']),
  summary: z.string(),
  warnings: z.array(z.string()),
  calls: z.array(z.looseObject({ name: z.string(), input: z.unknown(), ok: z.boolean(), result: z.string() })),
  questions: z.array(
    z.looseObject({ question: z.string(), choices: z.array(z.string()), answer: z.string().optional() }),
  ),
  provider: z.string(),
  selection: z.string().optional(),
  usage: z
    .object({
      inputTokens: z.number(),
      outputTokens: z.number(),
      cacheReadTokens: z.number(),
      cacheWriteTokens: z.number(),
    })
    .optional(),
  durationMs: z.number().optional(),
  requests: z.number().optional(),
  captures: z.array(z.string()).optional(),
  pitchRun: z.object({ selection: uiSelection, semitones: z.number().int(), octaves: z.number().int() }).optional(),
  nudgeRun: z
    .object({ selection: uiSelection, mode: z.enum(['insert', 'overwrite']), net: z.number().int() })
    .optional(),
})
const snapshot = z.looseObject({ entryId: z.number().int(), before: scoreSchema, after: scoreSchema })
const sessionSchema = z.looseObject({
  version: z.literal(1),
  score: scoreSchema,
  entries: z.array(entry),
  undoStack: z.array(snapshot),
  redoStack: z.array(snapshot),
  lastChangedIds: z.array(z.string()),
  nextEntryId: z.number().int().positive(),
})
const projectSchema = z.looseObject({
  format: z.literal(PROJECT_FORMAT),
  version: z.literal(PROJECT_VERSION),
  id,
  savedAt: z.string(),
  device: z.string().optional(),
  session: sessionSchema,
})

/** A project file that cannot be opened; the message is meant for the user (French). */
export class ProjectError extends Error {}

export function serializeProject(session: SessionState, projectId: string, now = new Date(), device?: string): string {
  const file: ProjectFile = {
    format: PROJECT_FORMAT,
    version: PROJECT_VERSION,
    id: projectId,
    savedAt: now.toISOString(),
    ...(device ? { device } : {}),
    session,
  }
  return JSON.stringify(file, null, 1)
}

/** Brings an older project file to the current version. */
function migrateProject(raw: Record<string, unknown>): Record<string, unknown> {
  if (typeof raw.version === 'number' && raw.version > PROJECT_VERSION) {
    throw new ProjectError(
      `Ce projet vient d’une version plus récente de BrainToMiouze (format ${raw.version}) : mettez l’application à jour.`,
    )
  }
  // 1 → 2: only a new kind of history entry; then only new optional fields. Older files read as they are.
  if (typeof raw.version === 'number' && raw.version >= 1 && raw.version < PROJECT_VERSION)
    return { ...raw, version: PROJECT_VERSION }
  return raw
}

function scoreProblems(score: Score): string[] {
  try {
    return validateScore(score)
  } catch (error) {
    return [error instanceof Error ? error.message : String(error)]
  }
}

/** Reads a project file and checks every score it holds. Throws ProjectError with a French message. */
export function parseProject(text: string): { id: string; savedAt: string; device?: string; session: SessionState } {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    throw new ProjectError('Ce fichier n’est pas un projet BrainToMiouze (JSON illisible).')
  }
  if (!raw || typeof raw !== 'object' || (raw as { format?: unknown }).format !== PROJECT_FORMAT) {
    throw new ProjectError('Ce fichier n’est pas un projet BrainToMiouze.')
  }
  const parsed = projectSchema.safeParse(migrateProject(raw as Record<string, unknown>))
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    throw new ProjectError(`Projet BrainToMiouze abîmé : ${issue.path.join('.') || 'racine'} (${issue.message}).`)
  }
  const session = parsed.data.session as SessionState
  const snapshots = (label: string, stack: SessionState['undoStack']): [string, Score][] =>
    stack.flatMap((s, i): [string, Score][] => [
      [`${label} ${i + 1}`, s.before],
      [`${label} ${i + 1}`, s.after],
    ])
  const scores: [string, Score][] = [
    ['partition', session.score],
    ...snapshots('annuler', session.undoStack),
    ...snapshots('rétablir', session.redoStack),
  ]
  for (const [label, score] of scores) {
    const problems = scoreProblems(score)
    if (problems.length > 0) {
      throw new ProjectError(`Projet BrainToMiouze abîmé (${label}) : ${problems.slice(0, 3).join(' ; ')}.`)
    }
  }
  const { id, savedAt, device } = parsed.data
  return { id, savedAt, ...(device ? { device } : {}), session }
}

/** File name for a project: the score title, made safe for file systems. */
export function fileBaseName(title: string): string {
  return title.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '') || 'partition'
}
