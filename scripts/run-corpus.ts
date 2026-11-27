/**
 * Runs the test corpus with a real LLM provider and checks each result.
 *
 *   GEMINI_API_KEY=… npm run corpus -- --model gemini-… [--upto 3]
 *   npm run corpus -- --provider gemini --list-models
 *   ANTHROPIC_API_KEY=… npm run corpus -- --provider claude
 *   npm run corpus -- --provider ollama --model gemma4:e4b
 *
 * Writes the transcript and the final MusicXML to corpus-runs/<date>-<provider>/.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import type { LLMProvider } from '../src/agent/provider'
import { availableModels, createProvider, type ProviderKind, type ProviderSettings } from '../src/agent/providers/index'
import type { ClaudeEffort } from '../src/agent/providers/claude'
import { corpusUpTo } from '../src/corpus/commands'
import { runCorpus } from '../src/corpus/run'
import { toMusicXml } from '../src/engine/export/musicxml'

const { values } = parseArgs({
  options: {
    provider: { type: 'string', default: 'gemini' },
    model: { type: 'string', default: '' },
    'base-url': { type: 'string', default: '' },
    effort: { type: 'string', default: 'medium' },
    upto: { type: 'string', default: '3' },
    pause: { type: 'string', default: '0' },
    'list-models': { type: 'boolean', default: false },
    out: { type: 'string', default: '' },
  },
})

const KEY_VARIABLES: Record<ProviderKind, string | undefined> = {
  gemini: 'GEMINI_API_KEY',
  claude: 'ANTHROPIC_API_KEY',
  openai: 'OPENAI_API_KEY',
  ollama: undefined,
}

const kind = values.provider as ProviderKind
if (!(kind in KEY_VARIABLES)) {
  console.error(`Unknown provider "${kind}". Use gemini, claude, ollama or openai.`)
  process.exit(2)
}
const keyVariable = KEY_VARIABLES[kind]
const settings: ProviderSettings = {
  kind,
  apiKey: keyVariable ? (process.env[keyVariable] ?? '') : '',
  model: values.model ?? '',
  baseUrl: values['base-url'] ?? '',
  effort: values.effort as ClaudeEffort,
}
if (keyVariable && !settings.apiKey) {
  console.error(`Set ${keyVariable} in the environment (never paste a key in a chat).`)
  process.exit(2)
}

if (values['list-models']) {
  console.log((await availableModels(settings)).join('\n'))
  process.exit(0)
}

const base = createProvider(settings, {
  onRetry: ({ reason, attempt, delayMs }) =>
    console.log(
      `    retry ${attempt} after ${reason === 'timeout' ? 'a timeout' : `HTTP ${reason}`}, waiting ${(delayMs / 1000).toFixed(0)} s`,
    ),
})
let requestCount = 0
// Logs every request, so that slow models and rate-limit waits are visible while the corpus runs.
const provider: LLMProvider = {
  label: base.label,
  async send(request, signal) {
    const started = Date.now()
    const number = ++requestCount
    const response = await base.send(request, signal)
    const calls = response.toolCalls.map((call) => call.name).join(', ') || 'no tool call'
    console.log(`  · request ${number}: ${calls} (${((Date.now() - started) / 1000).toFixed(1)} s)`)
    return response
  },
}
const entries = corpusUpTo(Number(values.upto))
console.log(`Corpus 1–${entries.length} with ${provider.label}\n`)

const { results, score } = await runCorpus(provider, entries, {
  pauseMs: Number(values.pause),
  onResult: ({ entry, outcome, problems, passed }) => {
    const mark = passed === undefined ? '·' : passed ? '✓' : '✗'
    console.log(`${mark} #${entry.id} « ${entry.command} »`)
    console.log(`  attendu : ${entry.expected}`)
    console.log(`  ${outcome.status === 'done' ? 'résumé' : 'échec'} : ${outcome.summary}`)
    for (const call of outcome.calls) {
      console.log(`  ${call.ok ? '→' : '✗'} ${call.name} ${JSON.stringify(call.input)}`)
      if (!call.ok) console.log(`    ${call.result}`)
    }
    for (const warning of outcome.warnings) console.log(`  ! ${warning}`)
    for (const problem of problems ?? []) console.log(`  problème : ${problem}`)
    console.log(`  (${outcome.turns} tour(s))\n`)
  },
})

const outDir = values.out || join('corpus-runs', `${new Date().toISOString().replace(/[:.]/g, '-')}-${kind}`)
mkdirSync(outDir, { recursive: true })
writeFileSync(
  join(outDir, 'transcript.json'),
  JSON.stringify(
    {
      provider: provider.label,
      results: results.map(({ entry, outcome, problems, passed }) => ({
        id: entry.id,
        command: entry.command,
        expected: entry.expected,
        passed,
        problems,
        status: outcome.status,
        summary: outcome.summary,
        warnings: outcome.warnings,
        calls: outcome.calls,
        turns: outcome.turns,
      })),
    },
    null,
    2,
  ),
)
writeFileSync(join(outDir, 'score.musicxml'), toMusicXml(score))

const checked = results.filter((r) => r.passed !== undefined)
const passedCount = checked.filter((r) => r.passed).length
console.log(`${passedCount}/${checked.length} commandes vérifiées réussies. Transcription et MusicXML : ${outDir}`)
process.exit(passedCount === checked.length ? 0 : 1)
