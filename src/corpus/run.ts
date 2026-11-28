import type { LLMProvider } from '../agent/provider'
import type { Score } from '../engine/model/types'
import { newSession, runSessionCommand, type SessionEntry, type SessionState } from '../session/session'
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
  let state = options.resume?.state ?? newSession()
  const scores = new Map<string, Score>(Object.entries(options.resume?.scores ?? {}))
  const results: CorpusResult[] = []
  for (const entry of entries) {
    if (options.shouldStop?.()) break
    const previous = state.score
    state = await runSessionCommand(state, entry.command, {
      provider: () => provider,
      selection: entry.selection?.(state.score),
    })
    const session = state.entries[state.entries.length - 1]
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
