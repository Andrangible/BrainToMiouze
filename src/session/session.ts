/**
 * A writing session: the score, the command history, undo/redo snapshots and the ids changed by
 * the last command. Pure TypeScript, shared by the app and the corpus runner. States are
 * replaced, never mutated, so that the UI can keep them in a plain reactive variable.
 */
import { type AskedQuestion, type HistoryEntry, runCommand, type ToolCallLog } from '../agent/agent'
import type { LLMProvider, TokenUsage } from '../agent/provider'
import { createEmptyScore } from '../engine/empty'
import { formatPitch } from '../engine/model/pitch'
import type { Score } from '../engine/model/types'
import { renameScore } from '../engine/ops/renameScore'
import type { SelectionInput } from '../engine/ops/selection'
import { describe, locate } from '../engine/query'

/** What the user selected in the app: notes, or a measure range of one staff (1-based). */
export type UISelection =
  { kind: 'notes'; ids: string[] } | { kind: 'range'; staffId: string; from: number; to: number }

export interface SessionEntry {
  id: number
  command: string
  /** agent: sent to the model; undo/redo: handled by the app; import: the file the project was opened from. */
  kind: 'agent' | 'undo' | 'redo' | 'import'
  /** undone: applied, then undone (a redo makes it done again). */
  status: 'done' | 'failed' | 'undone'
  summary: string
  warnings: string[]
  calls: ToolCallLog[]
  questions: AskedQuestion[]
  provider: string
  selection?: string
  usage?: TokenUsage
  /** Agent commands: time from sending to the summary (answering a question included), in ms. */
  durationMs?: number
  /** Agent commands: number of requests to the model. */
  requests?: number
}

export interface Snapshot {
  entryId: number
  before: Score
  after: Score
}

export interface SessionState {
  version: 1
  score: Score
  entries: SessionEntry[]
  undoStack: Snapshot[]
  redoStack: Snapshot[]
  /** Elements written or modified by the last command, highlighted until the next one. */
  lastChangedIds: string[]
  nextEntryId: number
}

const UNDO_LIMIT = 50

export function newSession(score: Score = createEmptyScore()): SessionState {
  return { version: 1, score, entries: [], undoStack: [], redoStack: [], lastChangedIds: [], nextEntryId: 1 }
}

const normalize = (text: string) =>
  text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

const UNDO_WORDS = new Set([
  'annule',
  'annuler',
  'annule ca',
  'annule la derniere commande',
  'annule la derniere modification',
  'annule le dernier changement',
  'defais',
  'defaire',
  'retour en arriere',
  'undo',
])
const REDO_WORDS = new Set(['retablis', 'retablir', 'refais', 'refaire', 'redo'])

/** Undo and redo commands are handled by the app, without the model. */
export function localIntent(command: string): 'undo' | 'redo' | undefined {
  const text = normalize(command)
  if (UNDO_WORDS.has(text)) return 'undo'
  if (REDO_WORDS.has(text)) return 'redo'
  return undefined
}

function pushEntry(
  state: SessionState,
  entry: Omit<SessionEntry, 'id'>,
): { entries: SessionEntry[]; id: number; nextEntryId: number } {
  const id = state.nextEntryId
  return { entries: [...state.entries, { ...entry, id }], id, nextEntryId: id + 1 }
}

const localEntry = (command: string, kind: 'undo' | 'redo', status: 'done' | 'failed', summary: string) => ({
  command,
  kind,
  status,
  summary,
  warnings: [],
  calls: [],
  questions: [],
  provider: '',
})

export function undo(state: SessionState, command = 'Annuler'): SessionState {
  const snapshot = state.undoStack[state.undoStack.length - 1]
  if (!snapshot) {
    const pushed = pushEntry(state, localEntry(command, 'undo', 'failed', 'Rien à annuler.'))
    return { ...state, entries: pushed.entries, nextEntryId: pushed.nextEntryId }
  }
  const target = state.entries.find((entry) => entry.id === snapshot.entryId)
  const entries = state.entries.map((entry) =>
    entry.id === snapshot.entryId ? { ...entry, status: 'undone' as const } : entry,
  )
  const pushed = pushEntry(
    { ...state, entries },
    localEntry(command, 'undo', 'done', `Annulé : « ${target?.command ?? ''} »`),
  )
  return {
    ...state,
    score: snapshot.before,
    entries: pushed.entries,
    nextEntryId: pushed.nextEntryId,
    undoStack: state.undoStack.slice(0, -1),
    redoStack: [...state.redoStack, snapshot],
    lastChangedIds: [],
  }
}

export function redo(state: SessionState, command = 'Rétablir'): SessionState {
  const snapshot = state.redoStack[state.redoStack.length - 1]
  if (!snapshot) {
    const pushed = pushEntry(state, localEntry(command, 'redo', 'failed', 'Rien à rétablir.'))
    return { ...state, entries: pushed.entries, nextEntryId: pushed.nextEntryId }
  }
  const target = state.entries.find((entry) => entry.id === snapshot.entryId)
  const entries = state.entries.map((entry) =>
    entry.id === snapshot.entryId ? { ...entry, status: 'done' as const } : entry,
  )
  const pushed = pushEntry(
    { ...state, entries },
    localEntry(command, 'redo', 'done', `Rétabli : « ${target?.command ?? ''} »`),
  )
  return {
    ...state,
    score: snapshot.after,
    entries: pushed.entries,
    nextEntryId: pushed.nextEntryId,
    undoStack: [...state.undoStack, snapshot],
    redoStack: state.redoStack.slice(0, -1),
    lastChangedIds: [],
  }
}

/**
 * Renames the score. Not an undoable step: the title is metadata, so the snapshots take the new title
 * too, and undoing a command never brings the old title back.
 */
export function renameSession(state: SessionState, title: string): SessionState {
  const score = renameScore(state.score, title)
  const retitle = (snapshot: Snapshot): Snapshot => ({
    ...snapshot,
    before: { ...snapshot.before, title: score.title },
    after: { ...snapshot.after, title: score.title },
  })
  return { ...state, score, undoStack: state.undoStack.map(retitle), redoStack: state.redoStack.map(retitle) }
}

/** A new session opened from a file: its first history entry says where the score came from. */
export function importedSession(score: Score, command: string, summary: string, warnings: string[]): SessionState {
  const state = newSession(score)
  const pushed = pushEntry(state, {
    command,
    kind: 'import',
    status: 'done',
    summary,
    warnings,
    calls: [],
    questions: [],
    provider: '',
  })
  return { ...state, entries: pushed.entries, nextEntryId: pushed.nextEntryId }
}

export const canUndo = (state: SessionState) => state.undoStack.length > 0
export const canRedo = (state: SessionState) => state.redoStack.length > 0

/** The commands sent to the model so far, for its context. */
export function agentHistory(state: SessionState): HistoryEntry[] {
  return state.entries
    .filter((entry) => entry.kind === 'agent')
    .map((entry) => ({ command: entry.command, summary: entry.summary, status: entry.status }))
}

export function selectionInput(selection: UISelection): SelectionInput {
  return selection.kind === 'notes'
    ? { notes: selection.ids }
    : { staff: selection.staffId, measures: { from: selection.from, to: selection.to } }
}

/** Text given to the model and shown in the selection chip; undefined when the selection is gone. */
export function describeSelection(score: Score, selection: UISelection | undefined): string | undefined {
  if (!selection) return undefined
  if (selection.kind === 'notes') {
    const parts = selection.ids.flatMap((id) => {
      const location = locate(score, id)
      return location ? [`${id} (${describe(location)})`] : []
    })
    return parts.length > 0 ? `notes ${parts.join(', ')}` : undefined
  }
  const staff = score.staves.find((s) => s.id === selection.staffId)
  if (!staff || selection.to > score.measures.length) return undefined
  const range =
    selection.from === selection.to ? `measure ${selection.from}` : `measures ${selection.from}–${selection.to}`
  const notes = staff.measures
    .slice(selection.from - 1, selection.to)
    .flatMap((measure) =>
      measure.events.flatMap((event) =>
        event.kind === 'note' ? event.heads.map((h) => `${h.id} ${formatPitch(h.pitch)}`) : [],
      ),
    )
  const shown = notes.length > 12 ? `${notes.slice(0, 12).join(', ')}…` : notes.join(', ')
  return `staff ${staff.id} "${staff.name}", ${range}${notes.length > 0 ? ` (notes: ${shown})` : ' (rests only)'}`
}

export function selectionFocus(
  score: Score,
  selection: UISelection | undefined,
): { from: number; to: number } | undefined {
  if (!selection) return undefined
  if (selection.kind === 'range') return { from: selection.from, to: selection.to }
  const measures = selection.ids.flatMap((id) => {
    const location = locate(score, id)
    return location ? [location.measureIndex + 1] : []
  })
  return measures.length > 0 ? { from: Math.min(...measures), to: Math.max(...measures) } : undefined
}

export interface SessionCommandOptions {
  /** Creates the provider; not called for undo/redo. Errors are recorded as a failed entry. */
  provider: () => LLMProvider
  selection?: UISelection
  askUser?: (question: string, choices: string[]) => Promise<string | undefined>
  signal?: AbortSignal
  onToolCall?: (call: ToolCallLog) => void
}

/** Runs one command typed by the user: undo/redo locally, anything else through the agent. */
export async function runSessionCommand(
  state: SessionState,
  command: string,
  options: SessionCommandOptions,
): Promise<SessionState> {
  const intent = localIntent(command)
  if (intent === 'undo') return undo(state, command)
  if (intent === 'redo') return redo(state, command)

  const selectionText = describeSelection(state.score, options.selection)
  let provider: LLMProvider
  try {
    provider = options.provider()
  } catch (error) {
    const pushed = pushEntry(state, {
      command,
      kind: 'agent',
      status: 'failed',
      summary: error instanceof Error ? error.message : String(error),
      warnings: [],
      calls: [],
      questions: [],
      provider: '',
      selection: selectionText,
    })
    return { ...state, entries: pushed.entries, nextEntryId: pushed.nextEntryId }
  }
  const started = Date.now()
  const outcome = await runCommand({
    score: state.score,
    command,
    provider,
    history: agentHistory(state),
    selection: selectionText,
    focus: selectionFocus(state.score, options.selection),
    askUser: options.askUser,
    signal: options.signal,
    onToolCall: options.onToolCall,
  })
  const pushed = pushEntry(state, {
    command,
    kind: 'agent',
    status: outcome.status,
    summary: outcome.summary,
    warnings: outcome.warnings,
    calls: outcome.calls,
    questions: outcome.questions,
    provider: provider.label,
    selection: selectionText,
    usage: outcome.usage,
    durationMs: Date.now() - started,
    requests: outcome.turns,
  })
  if (outcome.status !== 'done' || !outcome.changed) {
    return { ...state, entries: pushed.entries, nextEntryId: pushed.nextEntryId, lastChangedIds: [] }
  }
  return {
    ...state,
    score: outcome.score,
    entries: pushed.entries,
    nextEntryId: pushed.nextEntryId,
    undoStack: [...state.undoStack, { entryId: pushed.id, before: state.score, after: outcome.score }].slice(
      -UNDO_LIMIT,
    ),
    redoStack: [],
    lastChangedIds: outcome.changedIds,
  }
}
