import type { LLMProvider } from '../agent/provider'
import type { CaptureData, Score } from '../engine/model/types'
import { newSession, recordCapture, runSessionCommand, type SessionEntry, type SessionState } from '../session/session'
import { expectsRecording, PLAYED_MARK } from '../audio/anticipate'
import type { CorpusCommand } from './commands'
import { looksEnglish } from './language'

export interface CorpusResult {
  entry: CorpusCommand
  /** The session entry of the command (summary, warnings, calls, questions, usage). */
  session: SessionEntry
  /** Problems found by the check; undefined when the command has no check. */
  problems?: string[]
  passed?: boolean
}

export interface CorpusProgress {
  state: SessionState
  /** Score after each corpus command already run, by id. */
  scores: Record<string, Score>
}

export interface RunCorpusOptions {
  /** Continue a previous run instead of starting from an empty score. */
  resume?: CorpusProgress
  onResult?: (result: CorpusResult, progress: CorpusProgress) => void | Promise<void>
  /** Checked before each command: true stops the run (budget, quota). */
  shouldStop?: () => boolean
  pauseMs?: number
  /** Score to start from instead of an empty one (when not resuming). */
  start?: () => Score
  /** Gives the capture of an audio fixture: its transcription, or a capture written in code. */
  audio?: (fixture: string) => Promise<CaptureData>
}

/** The corpus commands are in French: the summary and the questions must be too. */
export function languageProblems(session: SessionEntry): string[] {
  const texts = [session.summary, ...session.questions.map((q) => [q.question, ...q.choices].join(' '))]
  return texts.some(looksEnglish) ? ['the summary or the question is in English, not in French like the command'] : []
}

/** Runs commands in order through a session, as typed in the app (undo, selection included). */
export async function runCorpus(
  provider: LLMProvider,
  entries: CorpusCommand[],
  options: RunCorpusOptions = {},
): Promise<{ results: CorpusResult[]; progress: CorpusProgress }> {
  let state = options.resume?.state ?? newSession(options.start?.())
  const scores = new Map<string, Score>(Object.entries(options.resume?.scores ?? {}))
  const results: CorpusResult[] = []
  for (const entry of entries) {
    if (options.shouldStop?.()) break
    const audio = entry.audio
    const capture = async () => {
      if (!audio || !options.audio) throw new Error(`No audio for corpus command ${entry.id}`)
      return options.audio(audio.fixture)
    }
    // Played first with the record button, then described by the command.
    if (audio?.when === 'before') state = recordCapture(state, await capture())
    const previous = state.score
    const selection = entry.selection?.(state.score)
    // As in the app: a command that announces music starts the recording, and the model is told.
    const listening: boolean | 'played' =
      audio?.when === 'during' && entry.command.includes(PLAYED_MARK)
        ? 'played'
        : audio?.when === 'during' &&
          expectsRecording(entry.command, {
            hasSelection: !!selection,
            justRecorded: state.entries.at(-1)?.kind === 'capture',
          })
    state = await runSessionCommand(state, entry.command, {
      provider: () => provider,
      selection,
      recordAudio: audio?.when === 'during' ? capture : undefined,
      listening,
    })
    // The command's entry (a failed command may be followed by the capture entries it keeps).
    const session = state.entries.findLast((candidate) => candidate.kind !== 'capture')!
    scores.set(entry.id, state.score)
    const problems = entry.check
      ? [
          ...(session.status === 'failed' ? [`command failed: ${session.summary}`] : []),
          ...entry.check({ score: state.score, previous, entry: session, scores }),
          ...languageProblems(session),
        ]
      : undefined
    const result: CorpusResult = { entry, session, problems, passed: problems ? problems.length === 0 : undefined }
    results.push(result)
    await options.onResult?.(result, { state, scores: Object.fromEntries(scores) })
    // A provider error (key, network, quota) would repeat on every command: stop here.
    if (session.status === 'failed' && session.summary.startsWith('Le fournisseur LLM')) break
    if (options.pauseMs) await new Promise((resolve) => setTimeout(resolve, options.pauseMs))
  }
  return { results, progress: { state, scores: Object.fromEntries(scores) } }
}
