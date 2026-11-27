import { describe, expect, it } from 'vitest'
import type { AgentMessage, ProviderRequest } from '../provider'
import { ProviderError } from '../provider'
import { toolSpecs } from '../tools'
import { ClaudeProvider } from './claude'
import { availableModels, createProvider, DEFAULT_SETTINGS, settingsProblem } from './index'
import { OpenAICompatibleProvider, OPENAI_PRESETS } from './openai'

interface Captured {
  url: string
  method: string
  headers: Record<string, string>
  body: Record<string, unknown> | undefined
}

/** A fetch that records requests and answers from a queue of [status, body, headers]. */
function fakeFetch(responses: [number, unknown, Record<string, string>?][]) {
  const captured: Captured[] = []
  const fn = async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init)
    const text = await request.text()
    captured.push({
      url: request.url,
      method: request.method,
      headers: Object.fromEntries(request.headers.entries()),
      body: text ? (JSON.parse(text) as Record<string, unknown>) : undefined,
    })
    const [status, body, headers] = responses.shift() ?? [500, { error: 'no more responses' }]
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json', ...headers },
    })
  }
  return { fn: fn as typeof fetch, captured }
}

const conversation: AgentMessage[] = [
  { role: 'user', text: 'Command: Flûte : do5' },
  { role: 'assistant', text: '', toolCalls: [{ id: 'call_1', name: 'insert_notes', input: { staff: 'p1' } }] },
  { role: 'tool', results: [{ callId: 'call_1', name: 'insert_notes', content: 'Error: bad', isError: true }] },
]
const request: ProviderRequest = { system: 'SYSTEM', messages: conversation, tools: toolSpecs() }

const ALLOWED = new Set([
  'type',
  'properties',
  'required',
  'additionalProperties',
  'items',
  'enum',
  'description',
  'anyOf',
])
function keywords(schema: unknown, found = new Set<string>()): Set<string> {
  if (Array.isArray(schema)) schema.forEach((item) => keywords(item, found))
  else if (schema && typeof schema === 'object') {
    for (const [key, value] of Object.entries(schema)) {
      if (key === 'properties') Object.values(value as object).forEach((sub) => keywords(sub, found))
      else if (key !== 'enum' && key !== 'required') {
        found.add(key)
        keywords(value, found)
      } else found.add(key)
    }
  }
  return found
}

describe('tool schemas', () => {
  it('use only keywords accepted by strict tool use and OpenAI-compatible APIs', () => {
    for (const spec of toolSpecs()) {
      expect(
        [...keywords(spec.inputSchema)].filter((k) => !ALLOWED.has(k)),
        spec.name,
      ).toEqual([])
      expect(spec.inputSchema).toMatchObject({ type: 'object', additionalProperties: false })
    }
  })
})

describe('OpenAI-compatible adapter (Gemini preset)', () => {
  const gemini = (fetchFn: typeof fetch, sleep: (ms: number) => Promise<void> = async () => {}) =>
    new OpenAICompatibleProvider({
      baseUrl: OPENAI_PRESETS.gemini.baseUrl + '/',
      apiKey: 'test-key',
      model: 'gemini-test',
      dropSchemaKeywords: OPENAI_PRESETS.gemini.dropSchemaKeywords,
      fetch: fetchFn,
      sleep,
    })

  it('translates the conversation and the tools', async () => {
    const { fn, captured } = fakeFetch([
      [200, { choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'Fait.' } }] }],
    ])
    const response = await gemini(fn).send(request)
    expect(response).toMatchObject({ text: 'Fait.', toolCalls: [], stopReason: 'end' })
    const [call] = captured
    expect(call.url).toBe('https://generativelanguage.googleapis.com/v1beta/openai/chat/completions')
    expect(call.headers.authorization).toBe('Bearer test-key')
    expect(call.body?.model).toBe('gemini-test')
    expect(call.body?.messages).toEqual([
      { role: 'system', content: 'SYSTEM' },
      { role: 'user', content: 'Command: Flûte : do5' },
      {
        role: 'assistant',
        content: null,
        tool_calls: [
          { id: 'call_1', type: 'function', function: { name: 'insert_notes', arguments: '{"staff":"p1"}' } },
        ],
      },
      { role: 'tool', tool_call_id: 'call_1', name: 'insert_notes', content: 'Error: bad' },
    ])
    const tools = call.body?.tools as { function: { name: string; parameters: object } }[]
    expect(tools.map((t) => t.function.name)).toContain('insert_pattern')
    expect(JSON.stringify(tools)).not.toContain('additionalProperties')
  })

  it('parses tool calls and replays the raw message (signatures included)', async () => {
    const message = {
      role: 'assistant',
      content: null,
      tool_calls: [
        {
          id: 'abc',
          type: 'function',
          function: { name: 'add_staff', arguments: '{"instrument":"flute"}' },
          extra_content: { google: { thought_signature: 'SIG' } },
        },
        { function: { name: 'add_staff', arguments: '{not json' } },
      ],
    }
    const { fn } = fakeFetch([[200, { choices: [{ finish_reason: 'tool_calls', message }] }]])
    const response = await gemini(fn).send(request)
    expect(response.stopReason).toBe('tool_use')
    expect(response.toolCalls[0]).toEqual({ id: 'abc', name: 'add_staff', input: { instrument: 'flute' } })
    expect(response.toolCalls[1].input).toEqual({ invalid_json: '{not json' })
    expect(response.toolCalls[1].id).toMatch(/^call_/)
    expect(JSON.stringify(response.raw)).toContain('thought_signature')
  })

  it('waits and retries on rate limits, then maps errors', async () => {
    const waits: number[] = []
    const { fn } = fakeFetch([
      [429, [{ error: { message: 'quota', details: [{ retryDelay: '7s' }] } }]],
      [429, { error: { message: 'quota' } }, { 'retry-after': '2' }],
      [200, { choices: [{ message: { content: 'ok' } }] }],
    ])
    const response = await gemini(fn, async (ms) => void waits.push(ms)).send(request)
    expect(response.text).toBe('ok')
    expect(waits).toEqual([7000, 2000])

    const auth = fakeFetch([[400, [{ error: { message: 'API key not valid' } }]]])
    await expect(gemini(auth.fn).send(request)).rejects.toMatchObject({
      kind: 'bad_request',
      message: /API key not valid/,
    })
    const denied = fakeFetch([[401, { error: { message: 'denied' } }]])
    await expect(gemini(denied.fn).send(request)).rejects.toMatchObject({ kind: 'auth' })
    const offline = (async () => {
      throw new TypeError('Failed to fetch')
    }) as typeof fetch
    await expect(gemini(offline).send(request)).rejects.toBeInstanceOf(ProviderError)
  })

  it('lists models without the "models/" prefix', async () => {
    const { fn, captured } = fakeFetch([[200, { data: [{ id: 'models/gemini-b' }, { id: 'models/gemini-a' }] }]])
    expect(await availableModels({ ...DEFAULT_SETTINGS, apiKey: 'k' }, fn)).toEqual(['gemini-a', 'gemini-b'])
    expect(captured[0].url).toBe('https://generativelanguage.googleapis.com/v1beta/openai/models')
  })
})

describe('Claude adapter', () => {
  it('sends strict tools, cached system prompt, effort and fallbacks, and parses the answer', async () => {
    const content = [
      { type: 'thinking', thinking: '', signature: 'sig' },
      { type: 'text', text: 'Je corrige.' },
      { type: 'tool_use', id: 'toolu_1', name: 'add_staff', input: { instrument: 'cello' } },
    ]
    const { fn, captured } = fakeFetch([
      [
        200,
        {
          id: 'msg_1',
          type: 'message',
          role: 'assistant',
          model: 'claude-opus-5-5',
          content,
          stop_reason: 'tool_use',
          usage: { input_tokens: 1, output_tokens: 1 },
        },
      ],
    ])
    const provider = new ClaudeProvider({ apiKey: 'sk-test', fetch: fn })
    const response = await provider.send(request)
    expect(response).toMatchObject({
      text: 'Je corrige.',
      toolCalls: [{ id: 'toolu_1', name: 'add_staff', input: { instrument: 'cello' } }],
      stopReason: 'tool_use',
      raw: content,
    })
    const [call] = captured
    expect(call.url).toBe('https://api.anthropic.com/v1/messages')
    // The SDK sends the key as a bearer token (API version 2026-10-21).
    expect(call.headers['authorization'] ?? `Bearer ${call.headers['x-api-key']}`).toBe('Bearer sk-test')
    expect(call.headers['anthropic-beta']).toContain('server-side-fallback-2026-07-01')
    expect(call.headers['anthropic-dangerous-direct-browser-access']).toBe('true')
    expect(call.body).toMatchObject({
      model: 'claude-opus-5-5',
      fallbacks: 'default',
      output_config: { effort: 'medium' },
      system: [{ type: 'text', text: 'SYSTEM', cache_control: { type: 'ephemeral' } }],
    })
    expect((call.body?.tools as { strict: boolean }[]).every((tool) => tool.strict)).toBe(true)
    expect(call.body?.messages).toEqual([
      { role: 'user', content: 'Command: Flûte : do5' },
      {
        role: 'assistant',
        content: [{ type: 'tool_use', id: 'call_1', name: 'insert_notes', input: { staff: 'p1' } }],
      },
      {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 'call_1', content: 'Error: bad', is_error: true }],
      },
    ])
  })

  it('maps API errors to provider errors', async () => {
    const { fn } = fakeFetch([
      [401, { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }],
    ])
    await expect(new ClaudeProvider({ apiKey: 'bad', fetch: fn }).send(request)).rejects.toMatchObject({ kind: 'auth' })
  })
})

describe('provider settings', () => {
  it('explains what is missing', () => {
    expect(settingsProblem(DEFAULT_SETTINGS)).toMatch(/clé API Gemini/)
    expect(settingsProblem({ ...DEFAULT_SETTINGS, apiKey: 'k' })).toMatch(/modèle/)
    expect(settingsProblem({ ...DEFAULT_SETTINGS, kind: 'ollama' })).toBeUndefined()
    expect(() => createProvider(DEFAULT_SETTINGS)).toThrow(/clé API/)
    expect(createProvider({ ...DEFAULT_SETTINGS, kind: 'claude', apiKey: 'k' }).label).toBe('Claude · claude-opus-5-5')
    expect(createProvider({ ...DEFAULT_SETTINGS, kind: 'ollama' }).label).toBe('Ollama (local) · gemma4:e4b')
  })
})
