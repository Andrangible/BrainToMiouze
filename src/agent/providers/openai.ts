/**
 * OpenAI-compatible adapter (chat completions with function tools), called with fetch from the
 * browser. Works with Gemini through Google AI Studio, Ollama and llama.cpp servers.
 */
import {
  type AgentMessage,
  type LLMProvider,
  ProviderError,
  type ProviderRequest,
  type ProviderResponse,
  sanitizeSchema,
  type StopReason,
  type ToolCall,
} from '../provider'

export interface OpenAIPreset {
  label: string
  baseUrl: string
  needsKey: boolean
  /** Extra JSON Schema keywords this provider rejects. */
  dropSchemaKeywords: string[]
  defaultModel?: string
  help: string
}

export const OPENAI_PRESETS = {
  gemini: {
    label: 'Gemini (Google AI Studio)',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    needsKey: true,
    dropSchemaKeywords: ['additionalProperties'],
    // Passed corpus 1–3 twice in a row (Nov 2026); the model list changes often, "Charger la liste" shows the current one.
    defaultModel: 'gemini-3.5-flash',
    help:
      'Clé créée sur aistudio.google.com. Tier gratuit : environ 20 requêtes par jour et par modèle, et Google peut ' +
      'utiliser les requêtes pour améliorer ses produits.',
  },
  ollama: {
    label: 'Ollama (local)',
    baseUrl: 'http://localhost:11434/v1',
    needsKey: false,
    dropSchemaKeywords: [],
    defaultModel: 'gemma4:e4b',
    help: 'Lancez Ollama avec OLLAMA_ORIGINS réglé sur l’adresse de l’application pour autoriser le navigateur (CORS).',
  },
  openai: {
    label: 'Autre API compatible OpenAI',
    baseUrl: 'http://localhost:8080/v1',
    needsKey: false,
    dropSchemaKeywords: [],
    help: 'Par exemple un serveur llama.cpp. L’URL se termine en général par /v1.',
  },
} satisfies Record<string, OpenAIPreset>

export interface OpenAICompatibleOptions {
  baseUrl: string
  model: string
  apiKey?: string
  label?: string
  dropSchemaKeywords?: string[]
  fetch?: typeof fetch
  sleep?: (ms: number) => Promise<void>
  /** Retries after 429 or 503 responses and timeouts (free tiers hit rate limits quickly). */
  maxRetries?: number
  /** Time allowed for one request before it is abandoned and retried (default 120 s). */
  timeoutMs?: number
  /** Longest wait before a retry (default 60 s). A longer wait, such as a daily quota, fails at once. */
  maxRetryDelayMs?: number
  /** Called before each retry, e.g. to show that the provider is overloaded. */
  onRetry?: (retry: RetryInfo) => void
}

export interface RetryInfo {
  reason: 429 | 503 | 'timeout'
  attempt: number
  delayMs: number
}

/** Chat completions message, kept loose: assistant messages are replayed exactly as received. */
type ChatMessage = Record<string, unknown>

export function toChatMessages(system: string, messages: AgentMessage[]): ChatMessage[] {
  const result: ChatMessage[] = [{ role: 'system', content: system }]
  for (const message of messages) {
    if (message.role === 'user') {
      result.push({ role: 'user', content: message.text })
    } else if (message.role === 'assistant') {
      result.push(
        (message.raw as ChatMessage | undefined) ?? {
          role: 'assistant',
          content: message.text || null,
          ...(message.toolCalls.length > 0
            ? {
                tool_calls: message.toolCalls.map((call) => ({
                  id: call.id,
                  type: 'function',
                  function: { name: call.name, arguments: JSON.stringify(call.input ?? {}) },
                })),
              }
            : {}),
        },
      )
    } else {
      for (const r of message.results) {
        result.push({ role: 'tool', tool_call_id: r.callId, name: r.name, content: r.content })
      }
    }
  }
  return result
}

const FINISH_REASONS: Partial<Record<string, StopReason>> = {
  stop: 'end',
  tool_calls: 'tool_use',
  length: 'max_tokens',
  content_filter: 'refusal',
}

interface ChatResponse {
  usage?: { prompt_tokens?: number; completion_tokens?: number }
  choices?: {
    finish_reason?: string
    message?: {
      content?: string | null
      tool_calls?: { id?: string; function?: { name?: string; arguments?: string } }[]
    } & ChatMessage
  }[]
}

/**
 * Retry delay in ms: Retry-After or Google's RetryInfo ("retryDelay": "17s") when given, but never
 * less than an exponential backoff (Google sometimes answers "0s", which would burn the quota).
 */
function retryDelay(response: Response, body: string, attempt: number): number {
  const backoff = Math.min(60_000, 2000 * 2 ** attempt)
  const header = Number(response.headers.get('retry-after'))
  if (header > 0) return Math.max(header * 1000, backoff)
  const google = body.match(/"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/)
  if (google) return Math.max(Math.ceil(Number(google[1]) * 1000), backoff)
  return backoff
}

const THOUGHT_TAG = /<\/?(?:thought|think)>/g

/**
 * Visible answer of models that write their reasoning in the content, such as Gemma
 * ("<thought>…</thought>answer") or Qwen through Ollama ("<think>…</think>answer").
 */
export function stripThoughts(content: string): string {
  if (!/<\/(?:thought|think)>/.test(content)) return content.replace(THOUGHT_TAG, '').trim()
  const segments = content.split(/<\/(?:thought|think)>/).map((segment) => segment.replace(THOUGHT_TAG, '').trim())
  return [...segments].reverse().find((segment) => segment.length > 0) ?? ''
}

function errorMessage(body: string): string {
  try {
    const parsed = JSON.parse(body) as unknown
    const error = Array.isArray(parsed)
      ? (parsed[0] as { error?: unknown })?.error
      : (parsed as { error?: unknown }).error
    if (error && typeof error === 'object' && 'message' in error) return String((error as { message: unknown }).message)
    if (typeof error === 'string') return error
  } catch {
    // Not JSON: fall through.
  }
  return body.slice(0, 300)
}

export class OpenAICompatibleProvider implements LLMProvider {
  readonly label: string
  private readonly baseUrl: string
  private readonly fetchFn: typeof fetch
  private readonly sleep: (ms: number) => Promise<void>
  private calls = 0

  constructor(private readonly options: OpenAICompatibleOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '')
    this.label = options.label ?? `${this.baseUrl} · ${options.model}`
    this.fetchFn = options.fetch ?? ((input, init) => fetch(input, init))
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)))
  }

  private headers(): Record<string, string> {
    return {
      'content-type': 'application/json',
      ...(this.options.apiKey ? { authorization: `Bearer ${this.options.apiKey}` } : {}),
    }
  }

  private async request(path: string, init: RequestInit, signal?: AbortSignal): Promise<string> {
    const maxRetries = this.options.maxRetries ?? 6
    const timeoutMs = this.options.timeoutMs ?? 120_000
    for (let attempt = 0; ; attempt++) {
      // A request that hangs (overloaded server) is abandoned after timeoutMs and retried.
      const timeout = AbortSignal.timeout(timeoutMs)
      const attemptSignal = signal ? AbortSignal.any([signal, timeout]) : timeout
      let response: Response
      let body: string
      try {
        response = await this.fetchFn(`${this.baseUrl}${path}`, {
          ...init,
          headers: this.headers(),
          signal: attemptSignal,
        })
        body = await response.text()
      } catch (error) {
        if (signal?.aborted) throw error
        if (timeout.aborted) {
          if (attempt < maxRetries) {
            this.options.onRetry?.({ reason: 'timeout', attempt: attempt + 1, delayMs: 0 })
            continue
          }
          throw new ProviderError('network', `Pas de réponse de ${this.baseUrl} après ${timeoutMs / 1000} s.`)
        }
        throw new ProviderError('network', `Impossible de joindre ${this.baseUrl} (réseau, adresse ou CORS).`)
      }
      if (response.ok) return body
      const delayMs = retryDelay(response, body, attempt)
      const status = response.status
      if (
        (status === 429 || status === 503) &&
        attempt < maxRetries &&
        delayMs <= (this.options.maxRetryDelayMs ?? 60_000)
      ) {
        this.options.onRetry?.({ reason: status, attempt: attempt + 1, delayMs })
        await this.sleep(delayMs)
        continue
      }
      const detail = errorMessage(body)
      if (response.status === 401 || response.status === 403) {
        throw new ProviderError('auth', `Clé API refusée par ${this.baseUrl} : ${detail}`)
      }
      if (response.status === 429) throw new ProviderError('rate_limit', `Limite de débit atteinte : ${detail}`)
      if (response.status >= 500) {
        throw new ProviderError('server', `Erreur du serveur (${response.status}) : ${detail}`)
      }
      throw new ProviderError('bad_request', `Requête refusée (${response.status}) : ${detail}`)
    }
  }

  async send(request: ProviderRequest, signal?: AbortSignal): Promise<ProviderResponse> {
    const body = {
      model: this.options.model,
      messages: toChatMessages(request.system, request.messages),
      tools: request.tools.map((tool) => ({
        type: 'function',
        function: {
          name: tool.name,
          description: tool.description,
          parameters: sanitizeSchema(tool.inputSchema, this.options.dropSchemaKeywords ?? []),
        },
      })),
      tool_choice: 'auto',
    }
    const text = await this.request('/chat/completions', { method: 'POST', body: JSON.stringify(body) }, signal)
    let parsed: ChatResponse
    try {
      parsed = JSON.parse(text) as ChatResponse
    } catch {
      throw new ProviderError('server', `Réponse illisible du fournisseur : ${text.slice(0, 200)}`)
    }
    const choice = parsed.choices?.[0]
    const message = choice?.message
    if (!message) throw new ProviderError('server', `Réponse sans message : ${text.slice(0, 200)}`)

    const toolCalls: ToolCall[] = (message.tool_calls ?? []).map((call) => {
      const id = call.id || `call_${++this.calls}`
      let input: unknown
      try {
        input = JSON.parse(call.function?.arguments || '{}')
      } catch {
        input = { invalid_json: call.function?.arguments }
      }
      return { id, name: call.function?.name ?? '', input }
    })
    // Replay the message as received (some providers attach signatures to tool calls), with ids filled in.
    const raw: ChatMessage = {
      ...message,
      role: 'assistant',
      ...(message.tool_calls
        ? { tool_calls: message.tool_calls.map((call, i) => ({ ...call, id: toolCalls[i].id, type: 'function' })) }
        : {}),
    }
    const stopReason = toolCalls.length > 0 ? 'tool_use' : (FINISH_REASONS[choice?.finish_reason ?? ''] ?? 'other')
    const usage = parsed.usage
      ? {
          inputTokens: parsed.usage.prompt_tokens ?? 0,
          outputTokens: parsed.usage.completion_tokens ?? 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
        }
      : undefined
    return { text: stripThoughts(message.content ?? ''), toolCalls, stopReason, raw, usage }
  }

  /** Model ids offered by the provider (Gemini's "models/" prefix removed). */
  async listModels(signal?: AbortSignal): Promise<string[]> {
    const text = await this.request('/models', { method: 'GET' }, signal)
    const parsed = JSON.parse(text) as { data?: { id?: string }[] }
    return (parsed.data ?? []).flatMap((model) => (model.id ? [model.id.replace(/^models\//, '')] : [])).sort()
  }
}
