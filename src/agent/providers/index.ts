import type { LLMProvider } from '../provider'
import { CLAUDE_MODELS, ClaudeProvider, type ClaudeEffort } from './claude'
import { OPENAI_PRESETS, OpenAICompatibleProvider, type RetryInfo } from './openai'

export type ProviderKind = 'gemini' | 'ollama' | 'openai' | 'claude'

export interface ProviderSettings {
  kind: ProviderKind
  apiKey: string
  /** Empty: the provider's default (Claude Haiku 5.5, Ollama's preset model). */
  model: string
  /** OpenAI-compatible providers only; empty means the preset URL. */
  baseUrl: string
  /** Claude only. */
  effort: ClaudeEffort
}

export const DEFAULT_SETTINGS: ProviderSettings = {
  kind: 'claude',
  apiKey: '',
  model: '',
  baseUrl: '',
  effort: 'medium',
}

export const PROVIDER_LABELS: Record<ProviderKind, string> = {
  gemini: OPENAI_PRESETS.gemini.label,
  claude: 'Claude (API Anthropic)',
  ollama: OPENAI_PRESETS.ollama.label,
  openai: OPENAI_PRESETS.openai.label,
}

export function needsKey(kind: ProviderKind): boolean {
  return kind === 'claude' || OPENAI_PRESETS[kind].needsKey
}

/** Why the settings cannot be used yet, in French, or undefined when they can. */
export function settingsProblem(settings: ProviderSettings): string | undefined {
  if (needsKey(settings.kind) && !settings.apiKey.trim())
    return `Ajoutez une clé API ${PROVIDER_LABELS[settings.kind]} dans les réglages.`
  if (settings.kind !== 'claude' && !settings.model.trim() && !('defaultModel' in OPENAI_PRESETS[settings.kind])) {
    return 'Choisissez un modèle dans les réglages.'
  }
  return undefined
}

export interface ProviderOptions {
  fetch?: typeof fetch
  /** OpenAI-compatible providers: called before each retry after a 429, a 503 or a timeout. */
  onRetry?: (retry: RetryInfo) => void
}

function openAIProvider(settings: ProviderSettings, options: ProviderOptions = {}): OpenAICompatibleProvider {
  const preset = OPENAI_PRESETS[settings.kind as Exclude<ProviderKind, 'claude'>]
  const model = settings.model.trim() || ('defaultModel' in preset ? preset.defaultModel : '')
  return new OpenAICompatibleProvider({
    baseUrl: settings.baseUrl.trim() || preset.baseUrl,
    apiKey: settings.apiKey.trim() || undefined,
    model,
    label: `${preset.label} · ${model}`,
    dropSchemaKeywords: preset.dropSchemaKeywords,
    fetch: options.fetch,
    onRetry: options.onRetry,
  })
}

export function createProvider(settings: ProviderSettings, options: ProviderOptions = {}): LLMProvider {
  const problem = settingsProblem(settings)
  if (problem) throw new Error(problem)
  if (settings.kind === 'claude') {
    return new ClaudeProvider({
      apiKey: settings.apiKey.trim(),
      model: settings.model.trim() || CLAUDE_MODELS[0],
      effort: settings.effort,
      fetch: options.fetch,
    })
  }
  return openAIProvider(settings, options)
}

/** Models to offer in the settings: asked to the provider (for Claude, without a key: the ones known here). */
export async function availableModels(settings: ProviderSettings, fetchFn?: typeof fetch): Promise<string[]> {
  if (settings.kind === 'claude') {
    const apiKey = settings.apiKey.trim()
    return apiKey ? new ClaudeProvider({ apiKey, fetch: fetchFn }).listModels() : [...CLAUDE_MODELS]
  }
  return openAIProvider({ ...settings, model: settings.model || 'list' }, { fetch: fetchFn }).listModels()
}
