/**
 * Runs the test corpus with a real LLM provider and checks each result.
 *
 *   GEMINI_API_KEY=… npm run corpus -- --model gemini-3.5-flash [--upto 3]
 *   npm run corpus -- --provider gemini --list-models
 *   ANTHROPIC_API_KEY=… npm run corpus -- --provider claude --budget 4
 *   npm run corpus -- --provider ollama --model gemma4:e4b
 *   npm run corpus -- --resume corpus-runs/<dir> [--from 10]   (continue a stopped run)
 *   npm run corpus -- --corpus audio   (milestone 5: recordings transcribed under Node, see src/corpus/audio.ts)
 *
 * Writes progress.json (session and scores after each command), transcript.json and the
 * final MusicXML to corpus-runs/<date>-<provider>/.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { addUsage, EMPTY_USAGE, type LLMProvider, type TokenUsage } from '../src/agent/provider'
import { CLAUDE_MODELS, type ClaudeEffort } from '../src/agent/providers/claude'
import { availableModels, createProvider, type ProviderKind, type ProviderSettings } from '../src/agent/providers/index'
import { AUDIO_CORPUS, audioCorpusStart } from '../src/corpus/audio'
import { fixtureRecording, transcribedFixture } from '../src/corpus/audioFixtures'
import { CORPUS } from '../src/corpus/commands'
import { type CorpusProgress, type CorpusResult, runCorpus } from '../src/corpus/run'
import { toMusicXml } from '../src/engine/export/musicxml'

const { values } = parseArgs({
  options: {
    provider: { type: 'string', default: 'claude' },
    model: { type: 'string', default: '' },
    'base-url': { type: 'string', default: '' },
    effort: { type: 'string', default: 'medium' },
    corpus: { type: 'string', default: 'main' },
    upto: { type: 'string', default: '' },
    from: { type: 'string', default: '' },
    resume: { type: 'string', default: '' },
    budget: { type: 'string', default: '' },
    pause: { type: 'string', default: '0' },
    'list-models': { type: 'boolean', default: false },
    out: { type: 'string', default: '' },
  },
})

const KEY_VARIABLES: Record<ProviderKind, string[]> = {
  gemini: ['GEMINI_API_KEY'],
  claude: ['ANTHROPIC_API_KEY', 'BTM_ANTHROPIC_API_KEY'],
  openai: ['OPENAI_API_KEY'],
  ollama: [],
}

/** Claude prices in dollars per million tokens (input, output, cache read, cache write). */
const CLAUDE_PRICES: Record<string, [number, number, number, number]> = {
  'claude-opus-5-5': [4, 20, 0.2, 5],
  'claude-sonnet-5-5': [2, 10, 0.1, 2.5],
  'claude-haiku-5-5': [0.1, 0.5, 0.01, 0.125],
}

const audioCorpus = values.corpus === 'audio'
if (values.corpus !== 'main' && !audioCorpus) {
  console.error(`Unknown corpus "${values.corpus}". Use main or audio.`)
  process.exit(2)
}
const corpus = audioCorpus ? AUDIO_CORPUS : CORPUS
const upto = values.upto ? Number(values.upto) : corpus.length

const kind = values.provider as ProviderKind
if (!(kind in KEY_VARIABLES)) {
  console.error(`Unknown provider "${kind}". Use gemini, claude, ollama or openai.`)
  process.exit(2)
}
const keyVariables = KEY_VARIABLES[kind]
const apiKey = keyVariables.map((name) => process.env[name]).find((value) => value) ?? ''
const settings: ProviderSettings = {
  kind,
  apiKey,
  model: values.model ?? '',
  baseUrl: values['base-url'] ?? '',
  effort: values.effort as ClaudeEffort,
}
if (keyVariables.length > 0 && !apiKey) {
  console.error(`Set ${keyVariables.join(' or ')} in the environment (never paste a key in a chat).`)
  process.exit(2)
}

if (values['list-models']) {
  console.log((await availableModels(settings)).join('\n'))
  process.exit(0)
}

const model = settings.model || (kind === 'claude' ? CLAUDE_MODELS[0] : '')
const prices = kind === 'claude' ? CLAUDE_PRICES[model] : undefined
const cost = (usage: TokenUsage) =>
  prices
    ? (usage.inputTokens * prices[0] +
        usage.outputTokens * prices[1] +
        usage.cacheReadTokens * prices[2] +
        usage.cacheWriteTokens * prices[3]) /
      1e6
    : 0
const budget = values.budget ? Number(values.budget) : Infinity
let total = EMPTY_USAGE
let requestCount = 0

const base = createProvider(settings, {
  onRetry: ({ reason, attempt, delayMs }) =>
    console.log(
      `    retry ${attempt} after ${reason === 'timeout' ? 'a timeout' : `HTTP ${reason}`}, waiting ${(delayMs / 1000).toFixed(0)} s`,
    ),
})
// Logs every request (tokens, cost), so that slow models, retries and spending are visible.
const provider: LLMProvider = {
  label: base.label,
  async send(request, signal) {
    const started = Date.now()
    const number = ++requestCount
    const response = await base.send(request, signal)
    total = addUsage(total, response.usage)
    const calls = response.toolCalls.map((call) => call.name).join(', ') || 'no tool call'
    const tokens = response.usage
      ? `, ${response.usage.inputTokens + response.usage.cacheReadTokens + response.usage.cacheWriteTokens} in / ${response.usage.outputTokens} out`
      : ''
    const spent = prices ? `, total $${cost(total).toFixed(3)}` : ''
    console.log(`  · request ${number}: ${calls} (${((Date.now() - started) / 1000).toFixed(1)} s${tokens}${spent})`)
    return response
  },
}

// Resume a stopped run: progress.json holds the session and the scores after each command.
let resume: CorpusProgress | undefined
let previousResults: unknown[] = []
const outDir =
  values.out ||
  values.resume ||
  join('corpus-runs', `${new Date().toISOString().replace(/[:.]/g, '-')}-${audioCorpus ? 'audio-' : ''}${kind}`)
mkdirSync(outDir, { recursive: true })
if (values.resume) {
  const file = join(values.resume, 'progress.json')
  if (!existsSync(file)) {
    console.error(`No progress.json in ${values.resume}`)
    process.exit(2)
  }
  const saved = JSON.parse(readFileSync(file, 'utf8')) as CorpusProgress & { results: unknown[] }
  resume = { state: saved.state, scores: saved.scores }
  previousResults = saved.results ?? []
}
const start = values.from ? Number(values.from) - 1 : previousResults.length
const entries = corpus.slice(start, upto)
console.log(
  `Corpus ${entries[0]?.id ?? '-'}–${entries.at(-1)?.id ?? '-'} (${entries.length} commands) with ${provider.label}\n`,
)

const summarize = ({ entry, session, problems, passed }: CorpusResult) => ({
  id: entry.id,
  command: entry.command,
  expected: entry.expected,
  passed,
  problems,
  status: session.status,
  summary: session.summary,
  warnings: session.warnings,
  questions: session.questions,
  calls: session.calls,
  usage: session.usage,
  provider: session.provider,
  durationMs: session.durationMs,
  requests: session.requests,
})
const results: ReturnType<typeof summarize>[] = previousResults as ReturnType<typeof summarize>[]
// A resumed run counts the commands already done with the same provider, so that the cost and the
// budget cover the whole run, not just this process.
for (const result of results) if (result.provider === provider.label) total = addUsage(total, result.usage)
if (results.length > 0 && prices) console.log(`Already spent on this run: $${cost(total).toFixed(3)}\n`)

if (audioCorpus) {
  for (const entry of entries) {
    if (entry.audio)
      console.log(`  ${entry.id}: ${entry.audio.fixture} (${fixtureRecording(entry.audio.fixture).source})`)
  }
  console.log('')
}

const { progress } = await runCorpus(provider, entries, {
  resume,
  ...(audioCorpus ? { start: audioCorpusStart, audio: transcribedFixture } : {}),
  pauseMs: Number(values.pause),
  shouldStop: () => {
    if (cost(total) < budget) return false
    console.log(
      `Budget of $${budget} reached ($${cost(total).toFixed(3)} spent): stopping. Resume with --resume ${outDir}`,
    )
    return true
  },
  onResult: (result, current) => {
    const { entry, session, problems, passed } = result
    // A provider failure (quota, key, network) is not a result: it is not saved, so that a resumed
    // run retries the command from the state before it.
    const providerFailure = session.status === 'failed' && session.summary.startsWith('Le fournisseur LLM')
    if (providerFailure) {
      console.log(`■ #${entry.id} « ${entry.command} » interrompu : ${session.summary.split('\n')[0]}`)
      console.log(`  Reprendre avec : npm run corpus -- --provider ${kind} --model <modèle> --resume ${outDir}\n`)
      return
    }
    const mark = passed === undefined ? '·' : passed ? '✓' : '✗'
    console.log(`${mark} #${entry.id} « ${entry.command} »`)
    console.log(`  attendu : ${entry.expected}`)
    console.log(`  ${session.status === 'failed' ? 'échec' : 'résumé'} : ${session.summary}`)
    for (const call of session.calls) {
      console.log(`  ${call.ok ? '→' : '✗'} ${call.name} ${JSON.stringify(call.input)}`)
      if (!call.ok) console.log(`    ${call.result}`)
    }
    for (const question of session.questions) console.log(`  ? ${question.question} [${question.choices.join(' | ')}]`)
    for (const warning of session.warnings) console.log(`  ! ${warning}`)
    for (const problem of problems ?? []) console.log(`  problème : ${problem}`)
    console.log('')
    results.push(summarize(result))
    writeFileSync(join(outDir, 'progress.json'), JSON.stringify({ ...current, results }))
  },
})

writeFileSync(
  join(outDir, 'transcript.json'),
  JSON.stringify(
    {
      provider: provider.label,
      usage: total,
      cost: cost(total),
      results,
      ...(audioCorpus ? { captures: progress.state.score.captures ?? [] } : {}),
    },
    null,
    2,
  ),
)
writeFileSync(join(outDir, 'score.musicxml'), toMusicXml(progress.state.score))

const checked = results.filter((r) => r.passed !== undefined)
const passedCount = checked.filter((r) => r.passed).length
const spent = prices ? ` Coût estimé de ce passage : $${cost(total).toFixed(3)}.` : ''
console.log(
  `${passedCount}/${checked.length} commandes vérifiées réussies (sur ${corpus.length}).${spent} Dossier : ${outDir}`,
)
process.exit(passedCount === checked.length && checked.length === corpus.slice(0, upto).length ? 0 : 1)
