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
    help: 'Clé créée sur aistudio.google.com. Au tier gratuit, Google peut utiliser les requêtes pour améliorer ses produits.',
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
  /** Retries after 429 or 503 responses (free tiers hit rate limits quickly). */
  maxRetries?: number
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
  choices?: {
    finish_reason?: string
    message?: {
      content?: string | null
      tool_calls?: { id?: string; function?: { name?: string; arguments?: string } }[]
    } & ChatMessage
  }[]
}

/** Retry delay from Retry-After or from Google's RetryInfo ("retryDelay": "17s"), in ms. */
function retryDelay(response: Response, body: string, attempt: number): number {
  const header = Number(response.headers.get('retry-after'))
  if (header > 0) return header * 1000
  const google = body.match(/"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/)
  if (google) return Math.ceil(Number(google[1]) * 1000)
  return Math.min(60_000, 2000 * 2 ** attempt)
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
    const maxRetries = this.options.maxRetries ?? 4
    for (let attempt = 0; ; attempt++) {
      let response: Response
      try {
        response = await this.fetchFn(`${this.baseUrl}${path}`, { ...init, headers: this.headers(), signal })
      } catch (error) {
        if (signal?.aborted) throw error
        throw new ProviderError('network', `Impossible de joindre ${this.baseUrl} (réseau, adresse ou CORS).`)
      }
      const body = await response.text()
      if (response.ok) return body
      if ((response.status === 429 || response.status === 503) && attempt < maxRetries) {
        await this.sleep(retryDelay(response, body, attempt))
        continue
      }
      const detail = errorMessage(body)
      if (response.status === 401 || response.status === 403) {
        throw new ProviderError('auth', `Clé API refusée par ${this.baseUrl} : ${detail}`)
      }
      if (response.status === 429) throw new ProviderError('rate_limit', `Limite de débit atteinte : ${detail}`)
      if (response.status >= 500)
        throw new ProviderError('server', `Erreur du serveur (${response.status}) : ${detail}`)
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
    return { text: message.content ?? '', toolCalls, stopReason, raw }
  }

  /** Model ids offered by the provider (Gemini's "models/" prefix removed). */
  async listModels(signal?: AbortSignal): Promise<string[]> {
    const text = await this.request('/models', { method: 'GET' }, signal)
    const parsed = JSON.parse(text) as { data?: { id?: string }[] }
    return (parsed.data ?? []).flatMap((model) => (model.id ? [model.id.replace(/^models\//, '')] : [])).sort()
  }
}
