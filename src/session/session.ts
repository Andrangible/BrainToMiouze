/**
 * A writing session: the score, the command history, undo/redo snapshots and the ids changed by
 * the last command. Pure TypeScript, shared by the app and the corpus runner. States are
 * replaced, never mutated, so that the UI can keep them in a plain reactive variable.
 */
import {
  type AskedQuestion,
  type Exchange,
  type HistoryEntry,
  type RecordRequest,
  runCommand,
  type ToolCallLog,
} from '../agent/agent'
import type { Dictation } from '../agent/prompt'
import type { LLMProvider, TokenUsage } from '../agent/provider'
import { createEmptyScore } from '../engine/empty'
import { spellingKey } from '../engine/capture/key'
import { spellMidi } from '../engine/model/pitch'
import type { Capture, CaptureData, Pitch, Score } from '../engine/model/types'
import { addCapture } from '../engine/ops/captures'
import { renameScore } from '../engine/ops/renameScore'
import { describeSelection, selectionFocus, type UISelection } from './selection'

export {
  describeSelection,
  rangeStaves,
  selectionFocus,
  selectionFromIds,
  selectionStart,
  selectionLabel,
  type UISelection,
} from './selection'

export interface SessionEntry {
  id: number
  command: string
  /**
   * agent: sent to the model; undo/redo: handled by the app; capture: a recording added to the score;
   * import: the file the project was opened from; manual: a command of the menu or the keyboard, without the model.
   */
  kind: 'agent' | 'undo' | 'redo' | 'capture' | 'import' | 'manual'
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
  /** Ids of the captures recorded by this entry (capture entries, and agent commands that recorded). */
  captures?: string[]
  /**
   * Manual pitch moves made one after the other on the same selection: one entry and one undo step,
   * with the net move (semitones and octaves).
   */
  pitchRun?: { selection: UISelection; semitones: number; octaves: number }
  /**
   * Manual nudges made one after the other on the same selection, in the same mode: one entry and one
   * undo step, with the net move in 32nd notes (positive: later).
   */
  nudgeRun?: { selection: UISelection; mode: 'insert' | 'overwrite'; net: number }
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

export const UNDO_LIMIT = 50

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

/** Words after « annule » that name the last change ("annule cette modification"). */
const UNDO_OBJECT =
  /^(?:annule|annuler|annulez|defais|defaire|defaites)(?: (?:ca|cela|tout ca|cette modification|ce changement|cette commande|ta modification|la derniere (?:commande|modification|action|chose)|le dernier changement))?(?: (.*))?$/
/** How a correction goes on after a bare « annule » ("annule je parlais du 3e temps"). */
const CORRECTION =
  /^(?:et|puis|je|j ai|non|c est|ce n est|ce n etait|pas|plutot|en fait|il s agit|il s agissait|il fallait|tu as|mais)\b/

/**
 * « Annule » followed by more ("annuler cette modification je parlais du triolet du 3e temps"): the
 * app undoes the last command, then sends the whole command to the model, which carries out the rest.
 * A bare « annule » followed by other words is not one ("annule le crescendo" removes a crescendo).
 */
export function undoThenCommand(command: string): boolean {
  const text = normalize(command)
  if (localIntent(command)) return false
  const match = UNDO_OBJECT.exec(text)
  if (!match || !match[1]) return false
  const named = text.split(' ').length - match[1].split(' ').length > 1
  return named || CORRECTION.test(match[1])
}

export function pushEntry(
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

/**
 * The commands sent to the model so far, for its context, and the manual commands (menu, keyboard),
 * so that « encore » or « annule ça » after them makes sense to the model.
 */
export function agentHistory(state: SessionState): HistoryEntry[] {
  return state.entries
    .filter((entry) => entry.kind === 'agent' || (entry.kind === 'manual' && entry.status !== 'failed'))
    .map((entry) => ({
      command:
        entry.kind === 'manual'
          ? `(done by the user from the menu, without you) ${entry.command}${entry.selection ? `; selection: ${entry.selection}` : ''}${captureCalls(entry)}`
          : `${entry.command}${entry.selection ? ` [selection: ${entry.selection}]` : ''}`,
      summary: entry.summary,
      status: entry.status,
    }))
}

/**
 * The captures written without the model (`transcribe.ts`), as calls: « Corrige le rythme » writes them
 * again with the same staff, chords and tempo.
 */
function captureCalls(entry: SessionEntry): string {
  const calls = entry.calls.filter((call) => call.ok && call.name === 'insert_capture')
  return calls.map((call) => `; insert_capture ${JSON.stringify(call.input)}`).join('')
}

const FRENCH_STEPS: Record<Pitch['step'], string> = { C: 'do', D: 'ré', E: 'mi', F: 'fa', G: 'sol', A: 'la', B: 'si' }

/** "sol4", "si♭3", "fa♯5". */
export function frenchPitch(pitch: Pitch): string {
  const accidental = pitch.alter > 0 ? '♯'.repeat(pitch.alter) : '♭'.repeat(-pitch.alter)
  return `${FRENCH_STEPS[pitch.step]}${accidental}${pitch.octave}`
}

/** French description of a capture for the history: "c1 : 7 notes en 4,1 s (sol4 la4 si♭4…)". */
/** "clavier MIDI", "fichier MIDI « valse »"; nothing for the microphone. */
function captureSource(capture: Capture): string {
  const midi = capture.midi
  if (capture.file !== undefined) return `fichier audio « ${capture.file} », `
  if (!midi) return ''
  return `${midi.from === 'file' ? 'fichier' : 'clavier'} MIDI${midi.name ? ` « ${midi.name} »` : ''}, `
}

export function captureSummary(score: Score, capture: Capture): string {
  const seconds = capture.duration.toFixed(1).replace('.', ',')
  const key = score.measures[score.measures.length - 1].key
  const tempo = capture.click
    ? capture.midi?.time
      ? `, écrit à ${Math.round(capture.click.qpm)} en ${capture.midi.time.beats}/${capture.midi.time.beatType}`
      : `, décompte à ${Math.round(capture.click.qpm)}`
    : ''
  if (capture.kind === 'rhythm') {
    return `${capture.id} : ${captureSource(capture)}rythme de ${capture.notes.length} frappes en ${seconds} s${tempo}`
  }
  const spelling = spellingKey(capture, key)
  const names = capture.notes.slice(0, 8).map((note) => frenchPitch(spellMidi(note.midi ?? 60, spelling)))
  const more = capture.notes.length > 8 ? '…' : ''
  const ignored = capture.ignored
    ? ` · ${capture.ignored} son${capture.ignored > 1 ? 's' : ''} écarté${capture.ignored > 1 ? 's' : ''} comme bruit`
    : ''
  const pedal = capture.midi?.pedal?.length ? ` · pédale ×${capture.midi.pedal.length}` : ''
  return `${capture.id} : ${captureSource(capture)}${capture.notes.length} notes en ${seconds} s${tempo} (${names.join(' ')}${more})${pedal}${ignored}`
}

/**
 * Adds a recording to the score as a step of its own ("jouer d'abord, puis décrire"): it can be
 * undone like a command, and the next commands can refer to it. A MIDI file can give several
 * captures (one per track) in one step.
 */
export function recordCapture(
  state: SessionState,
  data: CaptureData | CaptureData[],
  command = 'Enregistrement',
  warnings: string[] = [],
): SessionState {
  const score = structuredClone(state.score)
  const captures = (Array.isArray(data) ? data : [data]).map((one) => addCapture(score, one))
  const pushed = pushEntry(state, {
    command,
    kind: 'capture',
    status: 'done',
    summary: captures.map((capture) => captureSummary(score, capture)).join(' ; '),
    warnings,
    calls: [],
    questions: [],
    provider: '',
    captures: captures.map((capture) => capture.id),
  })
  return {
    ...state,
    score,
    entries: pushed.entries,
    nextEntryId: pushed.nextEntryId,
    undoStack: [...state.undoStack, { entryId: pushed.id, before: state.score, after: score }].slice(-UNDO_LIMIT),
    redoStack: [],
    lastChangedIds: [],
  }
}

export interface SessionCommandOptions {
  /** Creates the provider; not called for undo/redo. Errors are recorded as a failed entry. */
  provider: () => LLMProvider
  selection?: UISelection
  askUser?: (question: string, choices: string[]) => Promise<string | undefined>
  /** Records and transcribes what the user plays (record_audio). */
  recordAudio?: (request: RecordRequest) => Promise<CaptureData | undefined>
  /** The app started recording because the command announced music to come. */
  listening?: boolean | 'played'
  /** The command was dictated, with the recognizer's other readings and Whisper's. */
  dictated?: Dictation
  signal?: AbortSignal
  onToolCall?: (call: ToolCallLog) => void
  /** Each request to the model and its answer (debug log). */
  onExchange?: (exchange: Exchange) => void
  /** Whisper's reading came after the command left and differs: the model checks its draft. */
  onLateReading?: (second: string) => void
  /** The command began with « annule » and the app undid the last command first (debug log). */
  onUndo?: (before: SessionState, after: SessionState) => void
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
  // « Annule ça, je parlais du 3e temps »: undo here, then the model does the rest.
  let undid: string | undefined
  // The selection the undone command was sent with: « annule, je parlais du 3e temps » is about it.
  let undoneSelection: string | undefined
  const last = state.undoStack.at(-1)
  if (last && undoThenCommand(command)) {
    const entry = state.entries.find((entry) => entry.id === last.entryId)
    undid = entry?.command ?? ''
    undoneSelection = entry?.selection
    const before = state
    state = undo(state)
    options.onUndo?.(before, state)
  }

  const selectionText = describeSelection(state.score, options.selection) ?? undoneSelection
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
    recordAudio: options.recordAudio,
    listening: options.listening,
    dictated: options.dictated,
    undid,
    signal: options.signal,
    onToolCall: options.onToolCall,
    onExchange: options.onExchange,
    onLateReading: options.onLateReading,
  })
  const recorded = outcome.recorded.map((capture) => capture.id)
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
    ...(recorded.length > 0 ? { captures: recorded } : {}),
  })
  if (outcome.status !== 'done' || !outcome.changed) {
    let next: SessionState = { ...state, entries: pushed.entries, nextEntryId: pushed.nextEntryId, lastChangedIds: [] }
    // A failed command does not lose what the user played: its recordings stay, as steps of their own.
    for (const capture of outcome.recorded) {
      const { id: _id, ...data } = capture
      next = recordCapture(next, data, `Enregistrement (${command})`)
    }
    return next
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
