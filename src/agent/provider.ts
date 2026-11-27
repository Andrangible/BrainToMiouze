/**
 * Provider-neutral interface between the agent loop and an LLM API. Adapters translate this common
 * format to and from their provider; the loop never sees provider-specific shapes.
 */

/** JSON Schema object, as sent to providers. */
export type JsonSchema = Record<string, unknown>

export interface ToolSpec {
  name: string
  description: string
  inputSchema: JsonSchema
}

export interface ToolCall {
  id: string
  name: string
  /** Parsed arguments; validated by the agent before use. */
  input: unknown
}

export interface ToolResult {
  callId: string
  name: string
  content: string
  isError: boolean
}

export type AgentMessage =
  | { role: 'user'; text: string }
  | {
      role: 'assistant'
      text: string
      toolCalls: ToolCall[]
      /** Provider's original message, sent back unchanged on the next request (thinking blocks, signatures). */
      raw?: unknown
    }
  | { role: 'tool'; results: ToolResult[] }

export interface ProviderRequest {
  system: string
  messages: AgentMessage[]
  tools: ToolSpec[]
}

export type StopReason = 'end' | 'tool_use' | 'max_tokens' | 'refusal' | 'other'

export interface ProviderResponse {
  text: string
  toolCalls: ToolCall[]
  stopReason: StopReason
  raw?: unknown
}

export interface LLMProvider {
  /** Short label for logs and the UI, e.g. "Gemini · gemini-flash". */
  readonly label: string
  send(request: ProviderRequest, signal?: AbortSignal): Promise<ProviderResponse>
}

export type ProviderErrorKind = 'auth' | 'rate_limit' | 'network' | 'bad_request' | 'server' | 'other'

/** Provider failure, with a kind the UI can explain (bad key, rate limit, network…). */
export class ProviderError extends Error {
  constructor(
    readonly kind: ProviderErrorKind,
    message: string,
  ) {
    super(message)
    this.name = 'ProviderError'
  }
}

const UNSUPPORTED_KEYWORDS = new Set([
  '$schema',
  'minimum',
  'maximum',
  'exclusiveMinimum',
  'exclusiveMaximum',
  'multipleOf',
  'minLength',
  'maxLength',
  'pattern',
  'format',
  'minItems',
  'maxItems',
  'default',
])

/**
 * Keeps only the JSON Schema keywords that strict tool use and OpenAI-compatible providers accept.
 * Ranges are still validated by the agent (Zod) and the engine. `drop` removes extra keywords.
 */
export function sanitizeSchema(schema: unknown, drop: readonly string[] = []): unknown {
  if (Array.isArray(schema)) return schema.map((item) => sanitizeSchema(item, drop))
  if (schema === null || typeof schema !== 'object') return schema
  const result: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(schema)) {
    if (UNSUPPORTED_KEYWORDS.has(key) || drop.includes(key)) continue
    // Inside "properties", keys are property names, not keywords.
    if (key === 'properties' && value && typeof value === 'object') {
      result[key] = Object.fromEntries(Object.entries(value).map(([name, sub]) => [name, sanitizeSchema(sub, drop)]))
    } else {
      result[key] = sanitizeSchema(value, drop)
    }
  }
  return result
}
