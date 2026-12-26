/**
 * The command loop: one command = one transaction. The LLM calls tools; the engine validates and
 * applies each call on a draft; errors go back to the LLM; the draft is committed only at the end.
 */
import { captureDetails, captureView } from '../engine/captureView'
import { addCapture } from '../engine/ops/captures'
import { EngineError } from '../engine/ops/errors'
import type { Capture, CaptureData, Score } from '../engine/model/types'
import { scoreView, viewRange } from '../engine/scoreView'
import { validateScore } from '../engine/validate'
import {
  type Dictation,
  LANGUAGE_REMINDER,
  lateReadingNote,
  NO_TOOL_NOTE,
  SYSTEM_PROMPT,
  TRUNCATED_NOTE,
  userMessage,
} from './prompt'
import {
  addUsage,
  type AgentMessage,
  EMPTY_USAGE,
  type LLMProvider,
  ProviderError,
  type ProviderResponse,
  type TokenUsage,
  type ToolCall,
  type ToolResult,
} from './provider'
import { ASK_USER_TOOL, findTool, RECORD_AUDIO_TOOL, type ToolContext, toolSpecs } from './tools'

export interface HistoryEntry {
  command: string
  summary: string
  /** undone: the command was applied, then undone by the user. */
  status: 'done' | 'failed' | 'undone'
}

export interface AskedQuestion {
  question: string
  choices: string[]
  /** The user's answer, or undefined when nobody answered (scripts). Not one of the choices: their own words. */
  answer?: string
}

export interface ToolCallLog {
  name: string
  input: unknown
  ok: boolean
  result: string
}

export interface RecordRequest {
  kind: 'notes' | 'rhythm'
}

export type FailureKind = 'provider' | 'aborted' | 'refusal' | 'engine' | 'truncated' | 'turns'

export interface CommandOutcome {
  status: 'done' | 'failed'
  /** Why the command failed. */
  failure?: FailureKind
  /** The new score when done; the unchanged score when failed. */
  score: Score
  /** The agent's summary, or the reason of the failure. */
  summary: string
  changedIds: string[]
  warnings: string[]
  calls: ToolCallLog[]
  turns: number
  /** Questions asked with ask_user during the command. */
  questions: AskedQuestion[]
  /** True when a tool that writes to the score succeeded (the command can be undone). */
  changed: boolean
  /** Captures recorded during the command (record_audio), also when it failed. */
  recorded: Capture[]
  /** Tokens used by all the requests of the command. */
  usage: TokenUsage
}

export interface RunCommandOptions {
  score: Score
  command: string
  provider: LLMProvider
  /** Previous commands of the session, oldest first (gives context for "the same measures"). */
  history?: HistoryEntry[]
  /** Description of the current selection, if any. */
  selection?: string
  /** Measures to include in the view of long scores (the selection, usually). */
  focus?: { from: number; to: number }
  /**
   * Asks the person a question (ask_user): one of the choices, or their own words; undefined when nobody can
   * answer (scripts).
   */
  askUser?: (question: string, choices: string[]) => Promise<string | undefined>
  /**
   * Records what the person plays, sings or taps (record_audio) and transcribes it; undefined when
   * nothing was recorded. Without it, the model learns that recording is not available.
   */
  recordAudio?: (request: RecordRequest) => Promise<CaptureData | undefined>
  /** The app is already recording, because the command announced music (said to the model). */
  listening?: boolean | 'played'
  /** The command was dictated, with the recognizer's other readings (said to the model). */
  dictated?: Dictation
  /** The command began with « annule »: the app undid this previous command first (said to the model). */
  undid?: string
  maxTurns?: number
  /** The command is abandoned after this many failed tool calls. */
  maxFailures?: number
  signal?: AbortSignal
  /** Called after each tool call, to show progress. */
  onToolCall?: (call: ToolCallLog) => void
  /** Whisper's reading came after the command left and differs: the model is asked to check its draft. */
  onLateReading?: (second: string) => void
  /** Called after each request to the model (debug log): what was sent since the previous one, and the answer. */
  onExchange?: (exchange: Exchange) => void
}

/** How long a finished command waits for Whisper's reading before it is applied without it. */
const LATE_READING_TIMEOUT_MS = 20_000

/** The value of a promise, or undefined when it fails or takes longer than `ms`. */
function settle<T>(promise: Promise<T | undefined>, ms: number): Promise<T | undefined> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(undefined), ms)
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      () => {
        clearTimeout(timer)
        resolve(undefined)
      },
    )
  })
}

/** Little words recognizers add or drop without changing the command (never a note name: « la », « si »). */
const FILLER = new Set(['en', 'de', 'des', 'du', 'd', 'l', 'le', 'les', 'un', 'une', 'au', 'aux', 'a', 'et', 'puis'])
const NUMBERS: Record<string, string> = {
  un: '1',
  une: '1',
  deux: '2',
  trois: '3',
  quatre: '4',
  cinq: '5',
  six: '6',
  sept: '7',
  huit: '8',
  neuf: '9',
  dix: '10',
  onze: '11',
  douze: '12',
}

/**
 * What a reading says, for comparing two readings: case, accents, punctuation, spacing, plurals,
 * numbers in words and little words do not count (« Violoncelles, do, ré » = « violoncelle do ré »).
 */
export function readingKey(text: string): string {
  const words = text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
  return words
    .map((word, index) => {
      // « un » and « une » are numbers before « mesure(s) » or a value, otherwise articles.
      if (word in NUMBERS && !(FILLER.has(word) && !/^mesure/.test(words[index + 1] ?? ''))) return NUMBERS[word]
      if (FILLER.has(word)) return ''
      return word.length > 3 ? word.replace(/[sx]$/, '') : word
    })
    .join('')
}

/** Whisper read something the browser's readings do not already say. */
function differs(second: string, readings: string[]): boolean {
  const key = readingKey(second)
  return key.length > 0 && !readings.some((reading) => readingKey(reading) === key)
}

/** One request to the model, for the debug log. The system prompt and the tools never change. */
export interface Exchange {
  turn: number
  /** Messages added since the previous request (the whole history on the first). */
  sent: AgentMessage[]
  response?: ProviderResponse
  error?: string
  ms: number
}

const HISTORY_LIMIT = 12

function historyMessages(history: HistoryEntry[]): AgentMessage[] {
  return history.slice(-HISTORY_LIMIT).flatMap((entry): AgentMessage[] => [
    { role: 'user', text: `Command: ${entry.command}` },
    {
      role: 'assistant',
      text:
        entry.status === 'done'
          ? entry.summary
          : entry.status === 'undone'
            ? `(Undone by the user, no longer in the score: ${entry.summary})`
            : `(Command failed and was not applied: ${entry.summary})`,
      toolCalls: [],
    },
  ])
}

/**
 * The final text without a repetition of the command: Haiku 5.5 sometimes starts with the line
 * "Command: …" of the user message before its summary.
 */
export function cleanSummary(text: string): string {
  return text.replace(/^\s*(Command: [^\n]*(\n|$)\s*)+/, '').trim()
}

function formatResult(summary: string, warnings: string[], extra: string[] = []): string {
  return [`OK. ${summary}.`, ...warnings.map((w) => `Warning: ${w}`), ...extra].join('\n')
}

/**
 * Runs one tool call on a copy of the draft, so that a failing call leaves the draft untouched. Shared by the
 * command loop below and the MCP server (src/mcp), where Claude itself is the loop.
 */
export function executeTool(
  draft: Score,
  call: ToolCall,
  context?: ToolContext,
): { score: Score; result: ToolResult; changedIds: string[]; warnings: string[] } {
  const tool = findTool(call.name)
  const fail = (message: string) => ({
    score: draft,
    result: { callId: call.id, name: call.name, content: `Error: ${message}`, isError: true },
    changedIds: [],
    warnings: [],
  })
  if (!tool) return fail(`unknown tool "${call.name}"`)
  const parsed = tool.schema.safeParse(call.input)
  if (!parsed.success) {
    const issues = parsed.error.issues.map((issue) => `${issue.path.join('.') || 'input'}: ${issue.message}`)
    return fail(`invalid arguments: ${issues.join('; ')}`)
  }
  const attempt = structuredClone(draft)
  try {
    const outcome = tool.run(attempt, parsed.data, context)
    if (!tool.readOnly) {
      const problems = validateScore(attempt)
      if (problems.length > 0)
        return fail(`internal engine error, the change was not applied: ${problems.slice(0, 3).join('; ')}`)
    }
    return {
      score: tool.readOnly ? draft : attempt,
      result: {
        callId: call.id,
        name: call.name,
        content: outcome.raw ? outcome.summary : formatResult(outcome.summary, outcome.warnings),
        isError: false,
      },
      changedIds: outcome.changedIds,
      warnings: outcome.warnings,
    }
  } catch (error) {
    if (error instanceof EngineError) return fail(error.message)
    return fail(`internal engine error: ${error instanceof Error ? error.message : String(error)}`)
  }
}

/** ask_user: the person answers (UI), or the model learns that nobody can answer (scripts). */
async function ask(call: ToolCall, options: RunCommandOptions, questions: AskedQuestion[]): Promise<ToolResult> {
  const parsed = ASK_USER_TOOL.schema.safeParse(call.input)
  if (!parsed.success || parsed.data.choices.length < 2 || parsed.data.choices.length > 4) {
    return { callId: call.id, name: call.name, content: 'Error: give a question and 2 to 4 choices', isError: true }
  }
  const { question, choices } = parsed.data
  const answer = options.askUser ? await options.askUser(question, choices) : undefined
  questions.push({ question, choices, answer })
  const content =
    answer === undefined
      ? 'No answer: the user cannot answer now. Do not change the score further for this question; finish with a ' +
        'short message that asks the question or presents your proposal explicitly as a proposal. ' +
        LANGUAGE_REMINDER
      : choices.includes(answer)
        ? `The user answered: "${answer}". ${LANGUAGE_REMINDER}`
        : `The user answered in their own words, none of your choices: "${answer}". Do what it says; if it is ` +
          `still unclear, ask again. ${LANGUAGE_REMINDER}`
  return { callId: call.id, name: call.name, content, isError: false }
}

/** record_audio: the person plays into the microphone; the transcription becomes a capture of the draft. */
async function record(
  call: ToolCall,
  options: RunCommandOptions,
  draft: Score,
): Promise<{ result: ToolResult; capture?: Capture }> {
  const reply = (content: string, isError = false) => ({
    result: { callId: call.id, name: call.name, content, isError },
  })
  const parsed = RECORD_AUDIO_TOOL.schema.safeParse(call.input)
  if (!parsed.success) return reply('Error: give kind "notes" or "rhythm"', true)
  if (!options.recordAudio) {
    return reply(
      'Recording is not available here: nothing was recorded. Do not change the score for this; finish with a short ' +
        'message saying that the music could not be recorded.',
    )
  }
  const data = await options.recordAudio({ kind: parsed.data.kind })
  if (!data || data.notes.length === 0) {
    return reply(
      'Nothing was recorded or heard. Do not change the score for this; finish with a short message asking the user ' +
        'to play again.',
    )
  }
  try {
    const capture = addCapture(draft, data)
    return {
      result: {
        callId: call.id,
        name: call.name,
        content: `Recorded ${capture.id}:\n${captureDetails(draft, capture)}\nNow write it with insert_capture or apply_rhythm.`,
        isError: false,
      },
      capture,
    }
  } catch (error) {
    return reply(`Error: ${error instanceof Error ? error.message : String(error)}`, true)
  }
}

export async function runCommand(options: RunCommandOptions): Promise<CommandOutcome> {
  const { provider, command } = options
  const maxTurns = options.maxTurns ?? 12
  const maxFailures = options.maxFailures ?? 3
  let draft = structuredClone(options.score)
  const tools = toolSpecs()
  const messages: AgentMessage[] = [
    ...historyMessages(options.history ?? []),
    {
      role: 'user',
      text: userMessage({
        view: scoreView(draft, viewRange(draft, options.focus)),
        captures: captureView(draft),
        command,
        selection: options.selection,
        listening: options.listening,
        dictated: options.dictated,
        undid: options.undid,
      }),
    },
  ]
  const calls: ToolCallLog[] = []
  const changedIds = new Set<string>()
  const warnings = new Set<string>()
  const questions: AskedQuestion[] = []
  const recorded: Capture[] = []
  let usage = EMPTY_USAGE
  let failures = 0
  let changed = false

  const failed = (failure: FailureKind, summary: string, turns: number): CommandOutcome => ({
    status: 'failed',
    failure,
    score: options.score,
    summary,
    changedIds: [],
    warnings: [...warnings],
    calls,
    turns,
    questions,
    usage,
    changed: false,
    recorded,
  })

  let reported = 0
  let reminded = false
  let corrected = false
  let truncated = false
  for (let turn = 1; turn <= maxTurns; turn++) {
    let response
    const sent = messages.slice(reported)
    const started = Date.now()
    try {
      response = await provider.send({ system: SYSTEM_PROMPT, messages, tools }, options.signal)
    } catch (error) {
      const message = error instanceof ProviderError || error instanceof Error ? error.message : String(error)
      options.onExchange?.({ turn, sent, error: message, ms: Date.now() - started })
      if (options.signal?.aborted) return failed('aborted', 'Commande interrompue.', turn)
      return failed('provider', `Le fournisseur LLM a renvoyé une erreur : ${message}`, turn)
    }
    options.onExchange?.({ turn, sent, response, ms: Date.now() - started })
    usage = addUsage(usage, response.usage)
    if (options.signal?.aborted) return failed('aborted', 'Commande interrompue.', turn)
    if (response.stopReason === 'refusal') return failed('refusal', 'Le modèle a refusé cette demande.', turn)
    if (response.stopReason === 'max_tokens') {
      // Cut off at the length limit: its last call may be incomplete, so none is run and the answer is left
      // out of the conversation. The model is told once to work in smaller calls (Haiku rewrote 49 measures
      // note by note in one answer, where one insert_capture was enough).
      if (truncated || turn === maxTurns)
        return failed('truncated', 'La réponse du modèle a été tronquée (limite de longueur).', turn)
      truncated = true
      reported = messages.length
      messages.push({ role: 'user', text: TRUNCATED_NOTE })
      continue
    }
    messages.push({ role: 'assistant', text: response.text, toolCalls: response.toolCalls, raw: response.raw })
    reported = messages.length

    if (response.toolCalls.length === 0) {
      // Haiku once described a trill it had not written: an answer without any tool call gets one
      // reminder that nothing changed, then the model either calls the tools or answers again.
      if (calls.length === 0 && !reminded && turn < maxTurns) {
        reminded = true
        messages.push({ role: 'user', text: NO_TOOL_NOTE })
        continue
      }
      // Whisper en renfort: the command left with the browser's reading; Whisper's comes now. Nothing is
      // applied yet, so the model can still correct its draft, in the same command and undo step.
      if (options.dictated?.later && !corrected && turn < maxTurns) {
        corrected = true
        const second = await settle(options.dictated.later, LATE_READING_TIMEOUT_MS)
        if (options.signal?.aborted) return failed('aborted', 'Commande interrompue.', turn)
        if (second && differs(second, [command, ...options.dictated.alternatives])) {
          options.onLateReading?.(second)
          messages.push({ role: 'user', text: lateReadingNote(second) })
          continue
        }
      }
      return {
        status: 'done',
        score: draft,
        summary: cleanSummary(response.text) || 'Commande exécutée.',
        changedIds: [...changedIds],
        warnings: [...warnings],
        calls,
        turns: turn,
        questions,
        usage,
        changed,
        recorded,
      }
    }

    const results: ToolResult[] = []
    let lastError = ''
    for (const call of response.toolCalls) {
      if (call.name === RECORD_AUDIO_TOOL.name) {
        const { result, capture } = await record(call, options, draft)
        if (capture) {
          recorded.push(capture)
          changed = true
        }
        results.push(result)
        const log = { name: call.name, input: call.input, ok: !result.isError, result: result.content }
        calls.push(log)
        options.onToolCall?.(log)
        continue
      }
      if (call.name === ASK_USER_TOOL.name) {
        const result = await ask(call, options, questions)
        results.push(result)
        const log = { name: call.name, input: call.input, ok: !result.isError, result: result.content }
        calls.push(log)
        options.onToolCall?.(log)
        continue
      }
      const answers = questions.flatMap((question) => (question.answer === undefined ? [] : [question.answer]))
      const outcome = executeTool(draft, call, {
        origin: options.score,
        confirmed: answers.length > 0,
        command: options.command,
        answers,
      })
      draft = outcome.score
      results.push(outcome.result)
      const log = { name: call.name, input: call.input, ok: !outcome.result.isError, result: outcome.result.content }
      calls.push(log)
      options.onToolCall?.(log)
      if (outcome.result.isError) {
        failures += 1
        lastError = outcome.result.content
      } else {
        if (!findTool(call.name)?.readOnly) changed = true
        outcome.changedIds.forEach((id) => changedIds.add(id))
        outcome.warnings.forEach((warning) => warnings.add(warning))
      }
    }
    messages.push({ role: 'tool', results })
    if (failures >= maxFailures) {
      return failed(
        'engine',
        `Commande abandonnée après ${failures} erreurs du moteur. Dernière : ${lastError.replace(/^Error: /, '')}`,
        turn,
      )
    }
  }
  return failed('turns', `Commande abandonnée : pas de réponse finale après ${maxTurns} tours.`, maxTurns)
}
