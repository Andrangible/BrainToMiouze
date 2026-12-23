/**
 * Replays one command of a project with a real model, from the score as it was before the command,
 * to see whether another model (or the same one again) would do better.
 *
 *   npm run replay -- projet.btm --entry 24 --model claude-opus-5-5 --runs 3 --show 11-12
 *   npm run replay -- projet.btm --entry 24 --journal journal.jsonl   (dictated readings and Whisper's, from a debug export)
 *   npm run replay -- projet.btm --entry 24 --command "…"   (another wording)
 *   npm run replay -- projet.btm --entry 2 --answer "4/4 (noire ≈ 115)"   (the user's answer to ask_user)
 *
 * Prints, for each run, the tool calls, the summary and the measures of `--show` (default: those written).
 * Nothing is saved; the key comes from ANTHROPIC_API_KEY or BTM_ANTHROPIC_API_KEY (Claude), GEMINI_API_KEY…
 */
import { readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { runCommand } from '../src/agent/agent'
import { expectsRecording } from '../src/audio/anticipate'
import type { Dictation } from '../src/agent/prompt'
import { addUsage, EMPTY_USAGE, type TokenUsage } from '../src/agent/provider'
import { claudeCost } from '../src/agent/cost'
import { CLAUDE_MODELS, type ClaudeEffort } from '../src/agent/providers/claude'
import { createProvider, type ProviderKind } from '../src/agent/providers/index'
import type { Score } from '../src/engine/model/types'
import { scoreView } from '../src/engine/scoreView'
import { parseProject } from '../src/project/format'
import { agentHistory, type SessionState, undoThenCommand } from '../src/session/session'

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    entry: { type: 'string' },
    provider: { type: 'string', default: 'claude' },
    model: { type: 'string', default: '' },
    effort: { type: 'string', default: 'medium' },
    runs: { type: 'string', default: '1' },
    command: { type: 'string' },
    journal: { type: 'string' },
    show: { type: 'string' },
    answer: { type: 'string' },
  },
})

const KEYS: Record<ProviderKind, string[]> = {
  claude: ['ANTHROPIC_API_KEY', 'BTM_ANTHROPIC_API_KEY'],
  gemini: ['GEMINI_API_KEY'],
  openai: ['OPENAI_API_KEY'],
  ollama: [],
}

const [file] = positionals
if (!file || !values.entry) {
  console.error('Usage: npm run replay -- <projet.btm> --entry <n> [--model …] [--runs n] [--journal journal.jsonl]')
  process.exit(2)
}
const { session } = parseProject(readFileSync(file, 'utf8'))
const id = Number(values.entry)
const entry = session.entries.find((e) => e.id === id)
if (!entry || entry.kind !== 'agent') {
  console.error(`No agent command #${id} in this project.`)
  process.exit(2)
}

/**
 * The score just before entry `id`: its own snapshot; else (a command that changed nothing) the score before
 * the next change still applied, or the current score. Snapshots on the redo stack are undone: never used.
 */
function scoreBefore(state: SessionState, id: number): Score {
  const own = [...state.undoStack, ...state.redoStack].find((s) => s.entryId === id)
  if (own) return own.before
  const next = state.undoStack.filter((s) => s.entryId > id).sort((a, b) => a.entryId - b.entryId)[0]
  return next ? next.before : state.score
}

/** The dictated readings of the command and Whisper's late reading, from the debug journal. */
function dictation(journal: string, command: string): Dictation | undefined {
  let found: Dictation | undefined
  let late: string | undefined
  for (const line of readFileSync(journal, 'utf8').split('\n')) {
    if (!line.trim()) continue
    const event = JSON.parse(line) as { kind: string; data?: Record<string, unknown> }
    if (event.kind === 'command' && event.data?.command === command) {
      const dictated = event.data.dictated as { alternatives?: string[] } | undefined
      found = dictated ? { alternatives: dictated.alternatives ?? [] } : undefined
      late = undefined
    } else if (found && !late && event.kind === 'speech' && event.data?.phase === 'late-reading') {
      late = event.data.second as string
    }
  }
  if (found && late) found.later = Promise.resolve(late)
  return found
}

const kind = values.provider as ProviderKind
const apiKey = (KEYS[kind] ?? []).map((name) => process.env[name]).find(Boolean) ?? ''
const command = values.command ?? entry.command
let score = scoreBefore(session, id)
let earlier = session.entries.filter((e) => e.id < id)
// « Annule …, je parlais de … »: the app undoes the last command still applied, as runSessionCommand does.
let undid: string | undefined
if (undoThenCommand(command)) {
  // The project is saved later, when that command may have been undone by hand (and its snapshot dropped):
  // take the last command that wrote something, and the score before it.
  const READ_ONLY = new Set(['get_score_view', 'ask_user', 'record_audio'])
  const undone = [...earlier]
    .reverse()
    .find((e) => e.kind === 'agent' && e.status !== 'failed' && e.calls.some((c) => c.ok && !READ_ONLY.has(c.name)))
  if (undone) {
    undid = undone.command
    score = scoreBefore(session, undone.id)
    earlier = earlier.map((e) => (e.id === undone.id ? { ...e, status: 'undone' as const } : e))
  }
}
const history = agentHistory({ ...session, entries: earlier })
const journal = values.journal ? dictation(values.journal, entry.command) : undefined
const late = journal?.later ? await journal.later : undefined

console.log(`#${id} « ${command} »${entry.selection ? ` (selection: ${entry.selection})` : ''}`)
// As the app does: a command announcing music starts the microphone, and the model is told so.
const listening = expectsRecording(command, {
  hasSelection: !!entry.selection,
  justRecorded: earlier.at(-1)?.kind === 'capture',
})
if (listening) console.log('  the app would listen (anticipation): the model is told the microphone records')
if (undid) console.log(`  undoes « ${undid} » first`)
if (journal)
  console.log(`  dictated, ${journal.alternatives.length} other reading(s)${late ? `, Whisper: « ${late} »` : ''}`)

const model = values.model || (kind === 'claude' ? CLAUDE_MODELS[0] : '')
const dollars = (usage: TokenUsage) => (kind === 'claude' ? ` · $${claudeCost(model, usage).toFixed(3)}` : '')
let total = EMPTY_USAGE
for (let run = 1; run <= Number(values.runs); run++) {
  const provider = createProvider({
    kind,
    apiKey,
    model: values.model ?? '',
    baseUrl: '',
    effort: values.effort as ClaudeEffort,
  })
  const started = Date.now()
  const outcome = await runCommand({
    score,
    command,
    provider,
    history,
    selection: entry.selection,
    undid,
    listening,
    ...(values.answer
      ? {
          askUser: async (question: string) => {
            console.log(`  ? ${question} → « ${values.answer} »`)
            return values.answer
          },
        }
      : {}),
    ...(journal
      ? { dictated: { alternatives: journal.alternatives, ...(late ? { later: Promise.resolve(late) } : {}) } }
      : {}),
  })
  console.log(
    `\n── run ${run} · ${provider.label} · ${outcome.status} · ${outcome.turns} request(s), ${Date.now() - started} ms` +
      dollars(outcome.usage),
  )
  total = addUsage(total, outcome.usage)
  for (const call of outcome.calls) {
    console.log(
      `  → ${call.name} ${JSON.stringify(call.input)}${call.ok ? '' : `\n    ✗ ${call.result.split('\n')[0]}`}`,
    )
  }
  console.log(`  ${outcome.summary}`)
  const written = outcome.calls
    .filter((c) => c.ok)
    .flatMap((c) => {
      const input = c.input as { measure?: number; measures?: { from: number; to: number } | number[] }
      if (Array.isArray(input.measures)) return input.measures
      if (input.measures) return [input.measures.from, input.measures.to]
      return input.measure ? [input.measure, input.measure + 1] : []
    })
  const [from, to] = values.show
    ? values.show.split('-').map(Number)
    : written.length > 0
      ? [Math.min(...written), Math.max(...written)]
      : [1, 0]
  if (to >= from) {
    const view = scoreView(outcome.score, { from, to: to ?? from }).split('\n')
    // The staves of the range, without those that only rest.
    for (const line of view) if (/^p\d+ m/.test(line) && !/^p\d+ (m\d+: R \| ?)+$/.test(line)) console.log(`  ${line}`)
  }
}
if (kind === 'claude') console.log(`\nTotal${dollars(total)}`)
