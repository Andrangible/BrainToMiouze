/**
 * Claude adapter (Anthropic SDK), called directly from the browser with the user's own API key.
 * The agent loop is ours (shared with the OpenAI-compatible adapter), so this is one request per turn.
 */
import Anthropic from '@anthropic-ai/sdk'
import {
  type AgentMessage,
  type LLMProvider,
  ProviderError,
  type ProviderRequest,
  type ProviderResponse,
  type StopReason,
} from '../provider'

export const CLAUDE_MODELS = ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'] as const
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

const STOP_REASONS: Partial<Record<string, StopReason>> = {
  end_turn: 'end',
  tool_use: 'tool_use',
  max_tokens: 'max_tokens',
  refusal: 'refusal',
}

export class ClaudeProvider implements LLMProvider {
  readonly label: string
  private readonly client: Anthropic
  private readonly model: string
  private readonly effort: ClaudeEffort

  constructor(options: ClaudeOptions) {
    this.model = options.model || CLAUDE_MODELS[0]
    this.effort = options.effort ?? 'medium'
    this.label = `Claude · ${this.model}`
    this.client = new Anthropic({
      apiKey: options.apiKey,
      baseURL: options.baseURL ?? 'https://api.anthropic.com',
      dangerouslyAllowBrowser: true,
      ...(options.fetch ? { fetch: options.fetch } : {}),
    })
  }

  async send(request: ProviderRequest, signal?: AbortSignal): Promise<ProviderResponse> {
    let response: Anthropic.Beta.Messages.BetaMessage
    try {
      response = await this.client.beta.messages.create(
        {
          model: this.model,
          max_tokens: 16000,
          // On a policy refusal, the API retries on the model's default fallback.
          betas: ['server-side-fallback-2026-07-01'],
          fallbacks: 'default',
          output_config: { effort: this.effort },
          system: [{ type: 'text', text: request.system, cache_control: { type: 'ephemeral' } }],
          tools: request.tools.map((tool) => ({
            name: tool.name,
            description: tool.description,
            input_schema: tool.inputSchema as Anthropic.Beta.Messages.BetaTool.InputSchema,
            strict: true,
          })),
          messages: toClaudeMessages(request.messages),
        },
        { signal },
      )
    } catch (error) {
      throw toProviderError(error)
    }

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
