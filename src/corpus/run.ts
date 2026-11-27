import { type HistoryEntry, runCommand, type CommandOutcome } from '../agent/agent'
import type { LLMProvider } from '../agent/provider'
import { createEmptyScore } from '../engine/empty'
import type { Score } from '../engine/model/types'
import type { CorpusCommand } from './commands'

export interface CorpusResult {
  entry: CorpusCommand
  outcome: CommandOutcome
  /** Problems found by the check; undefined when the command has no check yet. */
  problems?: string[]
  passed?: boolean
}

/** Runs commands in order on an empty score, carrying the history like the app does. */
export async function runCorpus(
  provider: LLMProvider,
  entries: CorpusCommand[],
  options: { onResult?: (result: CorpusResult) => void; pauseMs?: number } = {},
): Promise<{ results: CorpusResult[]; score: Score }> {
  let score = createEmptyScore()
  const history: HistoryEntry[] = []
  const results: CorpusResult[] = []
  for (const entry of entries) {
    const outcome = await runCommand({ score, command: entry.command, provider, history })
    if (outcome.status === 'done') score = outcome.score
    history.push({ command: entry.command, summary: outcome.summary, status: outcome.status })
    const problems = entry.check
      ? [...(outcome.status === 'failed' ? [`command failed: ${outcome.summary}`] : []), ...entry.check(score, outcome)]
      : undefined
    const result: CorpusResult = { entry, outcome, problems, passed: problems ? problems.length === 0 : undefined }
    results.push(result)
    options.onResult?.(result)
    // A provider error (key, network, quota) would repeat on every command: stop here.
    if (outcome.failure === 'provider') break
    if (options.pauseMs) await new Promise((resolve) => setTimeout(resolve, options.pauseMs))
  }
  return { results, score }
}
