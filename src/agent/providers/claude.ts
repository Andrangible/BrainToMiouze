/**
 * Claude adapter (Anthropic SDK), called directly from the browser with the user's own API key.
 * The agent loop is ours (shared with the OpenAI-compatible adapter), so this is one request per turn.
 */
import Anthropic from '@anthropic-ai/sdk'
import { claudeLabel } from '../cost'
import {
  addUsage,
  type AgentMessage,
  type LLMProvider,
  ProviderError,
  type ProviderRequest,
  type ProviderResponse,
  type StopReason,
} from '../provider'

/** The first one is the default: Haiku 5.5 passes the corpus for about 2 cents a run (Opus 5.5: 55 cents). */
export const CLAUDE_MODELS = [
  'claude-haiku-5-5',
  'claude-sonnet-5-6',
  'claude-opus-5-6',
  'claude-sonnet-5-5',
  'claude-opus-5-5',
] as const
export const CLAUDE_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const
export type ClaudeEffort = (typeof CLAUDE_EFFORTS)[number]

export interface ClaudeOptions {
  apiKey: string
  model?: string
  effort?: ClaudeEffort
  /** Always explicit: never inherit ANTHROPIC_BASE_URL from the environment. */
  baseURL?: string
  fetch?: typeof fetch
}

type MessageParam = Anthropic.Beta.Messages.BetaMessageParam
type ContentBlockParam = Anthropic.Beta.Messages.BetaContentBlockParam

export function toClaudeMessages(messages: AgentMessage[]): MessageParam[] {
  const result: MessageParam[] = []
  for (const message of messages) {
    if (message.role === 'user') {
      result.push({ role: 'user', content: message.text })
    } else if (message.role === 'assistant') {
      // Replay the original content unchanged: it carries the thinking blocks of the turn.
      const content: ContentBlockParam[] = (message.raw as ContentBlockParam[] | undefined) ?? [
        ...(message.text ? [{ type: 'text' as const, text: message.text }] : []),
        ...message.toolCalls.map((call) => ({
          type: 'tool_use' as const,
          id: call.id,
          name: call.name,
          input: (call.input ?? {}) as Record<string, unknown>,
        })),
      ]
      if (content.length > 0) result.push({ role: 'assistant', content })
    } else {
      result.push({
        role: 'user',
        content: message.results.map((r) => ({
          type: 'tool_result' as const,
          tool_use_id: r.callId,
          content: r.content,
          is_error: r.isError,
        })),
      })
    }
  }
  return result
}

/**
 * Limits of strict tool use, summed over all strict tools of a request (the API answers 400 beyond):
 * parameters missing from `required` (nested ones included), parameters with `anyOf` or a type array,
 * and the number of strict tools.
 */
export const STRICT_LIMITS = { optional: 24, unions: 16, tools: 20 } as const

/** Optional and union-typed parameters of a schema, counted the way the API counts them. */
export function schemaComplexity(schema: unknown): { optional: number; unions: number } {
  const count = { optional: 0, unions: 0 }
  const visit = (node: unknown) => {
    if (Array.isArray(node)) return node.forEach(visit)
    if (node === null || typeof node !== 'object') return
    const object = node as Record<string, unknown>
    // Counted on every schema node, array items included: overcounting only makes fewer tools strict.
    if (Array.isArray(object.anyOf) || Array.isArray(object.oneOf) || Array.isArray(object.type)) count.unions++
    const properties = object.properties as Record<string, unknown> | undefined
    if (properties && typeof properties === 'object') {
      const required = new Set(Array.isArray(object.required) ? object.required : [])
      for (const [name, property] of Object.entries(properties)) {
        if (!required.has(name)) count.optional++
        visit(property)
      }
    }
    for (const [key, value] of Object.entries(object)) if (key !== 'properties') visit(value)
  }
  visit(schema)
  return count
}

/**
 * Which tools are sent with `strict: true`. The tools come in order of importance; each one is strict
 * while the totals stay within STRICT_LIMITS, otherwise it relies on the agent's Zod validation. A tool
 * marked `notStrict` never is. The API also limits the size of the grammar compiled from the strict
 * schemas ("The compiled grammar is too large"), which these counts do not predict: `drop` takes the
 * last ones of the strict tools out of strict mode, after such a refusal.
 */
export function strictTools(tools: readonly ProviderRequest['tools'][number][], drop = 0): boolean[] {
  const total = { optional: 0, unions: 0, tools: 0 }
  const strict = tools.map((tool) => {
    if (tool.notStrict) return false
    const { optional, unions } = schemaComplexity(tool.inputSchema)
    const fits =
      total.tools + 1 <= STRICT_LIMITS.tools &&
      total.optional + optional <= STRICT_LIMITS.optional &&
      total.unions + unions <= STRICT_LIMITS.unions
    if (fits) {
      total.tools++
      total.optional += optional
      total.unions += unions
    }
    return fits
  })
  for (let index = strict.length - 1, left = drop; index >= 0 && left > 0; index--) {
    if (strict[index]) {
      strict[index] = false
      left--
    }
  }
  return strict
}

/**
 * Strict tools taken out after a grammar refusal, by list of tools: kept for the page's life, so that
 * only the first request pays for the refusal.
 */
const grammarDrops = new Map<string, number>()

const isGrammarRefusal = (error: unknown) =>
  error instanceof Anthropic.BadRequestError && /grammar is too large/i.test(error.message)

/** Server-side refusal fallback exists for Opus, Sonnet and Fable, not for Haiku. */
export function hasServerFallback(model: string): boolean {
  return !model.startsWith('claude-haiku')
}

const STOP_REASONS: Partial<Record<string, StopReason>> = {
  end_turn: 'end',
  tool_use: 'tool_use',
  max_tokens: 'max_tokens',
  refusal: 'refusal',
  schema_enforcement_failed: 'schema_failed',
}

export class ClaudeProvider implements LLMProvider {
  readonly label: string
  private readonly client: Anthropic
  private readonly model: string
  private readonly effort: ClaudeEffort

  constructor(options: ClaudeOptions) {
    this.model = options.model || CLAUDE_MODELS[0]
    this.effort = options.effort ?? 'medium'
    this.label = claudeLabel(this.model)
    this.client = new Anthropic({
      apiKey: options.apiKey,
      baseURL: options.baseURL ?? 'https://api.anthropic.com',
      dangerouslyAllowBrowser: true,
      ...(options.fetch ? { fetch: options.fetch } : {}),
    })
  }

  /**
   * Models the account can use, the ones known here first. Only those that take an effort, which every
   * request sends.
   */
  async listModels(): Promise<string[]> {
    const usable: string[] = []
    try {
      for await (const model of this.client.models.list({}, { maxRetries: 0 })) {
        if (model.lifecycle !== 'retired' && model.capabilities?.effort?.supported) usable.push(model.id)
      }
    } catch (error) {
      throw toProviderError(error)
    }
    const known: string[] = CLAUDE_MODELS.filter((model) => usable.includes(model))
    return [...known, ...usable.filter((model) => !known.includes(model))]
  }

  async send(request: ProviderRequest, signal?: AbortSignal): Promise<ProviderResponse> {
    const key = request.tools.map((tool) => tool.name).join(',')
    for (;;) {
      const drop = grammarDrops.get(key) ?? 0
      const strict = strictTools(request.tools, drop)
      try {
        const response = await this.request(request, strict, signal)
        if (response.stopReason !== 'schema_failed') return response
        // An answer that does not follow the strict schemas: none of its calls is run, and it is asked
        // again once (the same request can succeed).
        const second = await this.request(request, strict, signal)
        if (second.stopReason === 'schema_failed') {
          throw new ProviderError('other', 'Réponse du modèle mal formée, deux fois de suite : réessayez la commande.')
        }
        return { ...second, usage: addUsage(second.usage!, response.usage) }
      } catch (error) {
        // Too large a strict grammar: one strict tool less, and again (the score is not changed yet).
        if (!isGrammarRefusal(error) || !strict.some(Boolean)) throw toProviderError(error)
        grammarDrops.set(key, drop + 1)
        console.warn(`Claude: strict grammar too large, ${drop + 1} strict tool(s) left out`)
      }
    }
  }

  private async request(
    request: ProviderRequest,
    strict: boolean[],
    signal: AbortSignal | undefined,
  ): Promise<ProviderResponse> {
    const response = await this.client.beta.messages.create(
      {
        model: this.model,
        max_tokens: 16000,
        // On a policy refusal, the API retries on the model's default fallback. Haiku has none.
        ...(hasServerFallback(this.model)
          ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const }
          : {}),
        output_config: { effort: this.effort },
        // Two cache breakpoints: tools and system prompt, the same for every request; and the end of
        // the messages, so that the next request of the command reads the conversation from cache.
        cache_control: { type: 'ephemeral' },
        system: [{ type: 'text', text: request.system, cache_control: { type: 'ephemeral' } }],
        tools: request.tools.map((tool, index) => ({
          name: tool.name,
          description: tool.description,
          input_schema: tool.inputSchema as Anthropic.Beta.Messages.BetaTool.InputSchema,
          ...(strict[index] ? { strict: true } : {}),
        })),
        messages: toClaudeMessages(request.messages),
      },
      { signal },
    )

    let text = ''
    const toolCalls: ProviderResponse['toolCalls'] = []
    for (const block of response.content) {
      if (block.type === 'text') text += block.text
      else if (block.type === 'tool_use') toolCalls.push({ id: block.id, name: block.name, input: block.input })
    }
    return {
      text,
      toolCalls,
      stopReason: STOP_REASONS[response.stop_reason ?? ''] ?? 'other',
      raw: response.content,
      usage: {
        inputTokens: response.usage.input_tokens,
        outputTokens: response.usage.output_tokens,
        cacheReadTokens: response.usage.cache_read_input_tokens ?? 0,
        cacheWriteTokens: response.usage.cache_creation_input_tokens ?? 0,
      },
    }
  }
}

function toProviderError(error: unknown): unknown {
  if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) {
    return new ProviderError('auth', 'Clé API Claude refusée : vérifiez-la dans les réglages.')
  }
  if (error instanceof Anthropic.RateLimitError) {
    return new ProviderError('rate_limit', 'Limite de débit de l’API Claude atteinte : réessayez dans un moment.')
  }
  if (error instanceof Anthropic.BadRequestError || error instanceof Anthropic.NotFoundError) {
    return new ProviderError('bad_request', `Requête refusée par l’API Claude : ${error.message}`)
  }
  if (error instanceof Anthropic.APIConnectionError) {
    return new ProviderError('network', 'Impossible de joindre l’API Claude (réseau).')
  }
  if (error instanceof Anthropic.APIError) {
    return new ProviderError('server', `Erreur de l’API Claude (${error.status ?? '?'}) : ${error.message}`)
  }
  return error
}
