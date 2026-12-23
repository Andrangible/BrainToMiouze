import { describe, expect, it } from 'vitest'
import type { AgentMessage, ProviderRequest } from '../provider'
import { ProviderError } from '../provider'
import { toolSpecs } from '../tools'
import { ClaudeProvider, schemaComplexity, STRICT_LIMITS, strictTools } from './claude'
import { availableModels, createProvider, DEFAULT_SETTINGS, settingsProblem } from './index'
import { OpenAICompatibleProvider, OPENAI_PRESETS, stripThoughts } from './openai'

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

  it('have no property name that starts another one in the same object', () => {
    // With strict tool use, Claude could not write "pitches" next to "pitch": it wrote other keys
    // with made-up values instead (a trill, a 1:1 tuplet), in every run of corpus command 18.
    const clashes: string[] = []
    const visit = (node: unknown, path: string) => {
      if (Array.isArray(node)) return node.forEach((item) => visit(item, path))
      if (node === null || typeof node !== 'object') return
      const properties = (node as { properties?: Record<string, unknown> }).properties ?? {}
      const names = Object.keys(properties)
      for (const a of names) for (const b of names) if (a !== b && b.startsWith(a)) clashes.push(`${path}: ${a}/${b}`)
      for (const [key, value] of Object.entries(node)) {
        if (key === 'properties') Object.entries(properties).forEach(([name, sub]) => visit(sub, `${path}.${name}`))
        else visit(value, path)
      }
    }
    for (const spec of toolSpecs()) visit(spec.inputSchema, spec.name)
    expect(clashes).toEqual([])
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
    const retries: unknown[] = []
    const { fn } = fakeFetch([
      [429, [{ error: { message: 'quota', details: [{ retryDelay: '7s' }] } }]],
      [429, { error: { message: 'quota' } }, { 'retry-after': '2' }],
      [200, { choices: [{ message: { content: 'ok' } }] }],
    ])
    const provider = new OpenAICompatibleProvider({
      baseUrl: OPENAI_PRESETS.gemini.baseUrl,
      model: 'gemini-test',
      fetch: fn,
      sleep: async (ms) => void waits.push(ms),
      onRetry: (retry) => retries.push(retry),
    })
    const response = await provider.send(request)
    expect(response.text).toBe('ok')
    // At least the exponential backoff (2 s, 4 s…), even when the server asks for less.
    expect(waits).toEqual([7000, 4000])
    expect(retries).toEqual([
      { reason: 429, attempt: 1, delayMs: 7000 },
      { reason: 429, attempt: 2, delayMs: 4000 },
    ])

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

  it('removes reasoning written in the content (Gemma, Qwen)', () => {
    expect(stripThoughts('<thought>The user wants…</thought>J’ai ajouté la flûte.')).toBe('J’ai ajouté la flûte.')
    expect(stripThoughts('<thought><thought>Plan.\nSummary:\nFait.\n</thought>Fait.</thought>')).toBe('Fait.')
    expect(stripThoughts('<think>hmm</think>\n\nOK')).toBe('OK')
    expect(stripThoughts('Pas de balise.')).toBe('Pas de balise.')
    expect(stripThoughts('<thought>never closed')).toBe('never closed')
  })

  it('fails at once when the quota resets in hours', async () => {
    const waits: number[] = []
    const { fn, captured } = fakeFetch([
      [
        429,
        [
          {
            error: {
              message: 'Quota exceeded: requests per day. Please retry in 10h19m5s.',
              details: [{ retryDelay: '37145s' }],
            },
          },
        ],
      ],
    ])
    const provider = new OpenAICompatibleProvider({
      baseUrl: 'http://x/v1',
      model: 'm',
      fetch: fn,
      sleep: async (ms) => void waits.push(ms),
    })
    await expect(provider.send(request)).rejects.toMatchObject({
      kind: 'rate_limit',
      message: /requests per day.*10h19m/,
    })
    expect(waits).toEqual([])
    expect(captured).toHaveLength(1)
  })

  it('abandons a hanging request after the timeout and retries it', async () => {
    let attempts = 0
    const hanging = ((_input: RequestInfo | URL, init?: RequestInit) => {
      attempts += 1
      if (attempts === 2) {
        return Promise.resolve(
          new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }), { status: 200 }),
        )
      }
      return new Promise<Response>((_resolve, reject) =>
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason)),
      )
    }) as typeof fetch
    const provider = new OpenAICompatibleProvider({ baseUrl: 'http://x/v1', model: 'm', fetch: hanging, timeoutMs: 20 })
    expect((await provider.send(request)).text).toBe('ok')
    expect(attempts).toBe(2)

    const never = ((_input: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) =>
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason)),
      )) as typeof fetch
    const stuck = new OpenAICompatibleProvider({
      baseUrl: 'http://x/v1',
      model: 'm',
      fetch: never,
      timeoutMs: 20,
      maxRetries: 1,
    })
    await expect(stuck.send(request)).rejects.toMatchObject({ kind: 'network', message: /Pas de réponse.*0.02 s/ })
  })

  it('lists models without the "models/" prefix', async () => {
    const { fn, captured } = fakeFetch([[200, { data: [{ id: 'models/gemini-b' }, { id: 'models/gemini-a' }] }]])
    expect(await availableModels({ ...DEFAULT_SETTINGS, kind: 'gemini', apiKey: 'k' }, fn)).toEqual([
      'gemini-a',
      'gemini-b',
    ])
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
    const provider = new ClaudeProvider({ apiKey: 'sk-test', model: 'claude-opus-5-5', fetch: fn })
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
      cache_control: { type: 'ephemeral' },
      system: [{ type: 'text', text: 'SYSTEM', cache_control: { type: 'ephemeral' } }],
    })
    const tools = call.body?.tools as { name: string; strict?: boolean }[]
    expect(tools.map((tool) => tool.strict === true)).toEqual(strictTools(request.tools))
    expect(tools.find((tool) => tool.name === 'insert_notes')?.strict).toBe(true)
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

  it('marks tools strict in order while the strict schema limits allow it', () => {
    expect(schemaComplexity({ type: 'object', properties: { a: {}, b: {} }, required: ['a'] })).toEqual({
      optional: 1,
      unions: 0,
    })
    const nested = {
      type: 'object',
      properties: { x: { type: 'array', items: { type: 'object', properties: { y: { type: ['string', 'null'] } } } } },
      required: ['x'],
    }
    expect(schemaComplexity(nested)).toEqual({ optional: 1, unions: 1 })

    // All the tools together exceed the API's limit of 24 optional parameters (it answers 400).
    const all = request.tools.map((tool) => schemaComplexity(tool.inputSchema))
    expect(all.reduce((sum, c) => sum + c.optional, 0)).toBeGreaterThan(STRICT_LIMITS.optional)
    const strict = strictTools(request.tools)
    const chosen = all.filter((_, index) => strict[index])
    expect(chosen.reduce((sum, c) => sum + c.optional, 0)).toBeLessThanOrEqual(STRICT_LIMITS.optional)
    expect(chosen.reduce((sum, c) => sum + c.unions, 0)).toBeLessThanOrEqual(STRICT_LIMITS.unions)
    expect(chosen.length).toBeLessThanOrEqual(STRICT_LIMITS.tools)
    // The writing tools of the corpus's first commands come first, so they are strict. insert_pattern
    // never is: with it, the strict grammar was too large for the API (measured on 9 Dec. 2026).
    const names = request.tools.filter((_, index) => strict[index]).map((tool) => tool.name)
    expect(names).toEqual([
      'add_staff',
      'set_key_time',
      'insert_notes',
      'transpose',
      'double',
      'get_score_view',
      'ask_user',
      'record_audio',
    ])
    // After a grammar refusal, the last strict tools are left out one by one.
    const fewer = strictTools(request.tools, 2)
    expect(request.tools.filter((_, index) => fewer[index]).map((tool) => tool.name)).toEqual(names.slice(0, -2))
  })

  it('leaves one strict tool out and tries again when the strict grammar is too large', async () => {
    const answer = {
      id: 'msg_3',
      type: 'message',
      role: 'assistant',
      model: 'claude-haiku-5-5',
      content: [{ type: 'text', text: 'Fait.' }],
      stop_reason: 'end_turn',
      usage: { input_tokens: 1, output_tokens: 1 },
    }
    const refusal = {
      type: 'error',
      error: {
        type: 'invalid_request_error',
        message: 'The compiled grammar is too large, which would cause performance issues.',
      },
    }
    const tools = [
      ...request.tools,
      {
        name: 'grammar_test',
        description: 'x',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      },
    ]
    const { fn, captured } = fakeFetch([
      [400, refusal],
      [200, answer],
      [200, answer],
    ])
    const provider = new ClaudeProvider({ apiKey: 'sk-test', model: 'claude-haiku-5-5', fetch: fn })
    const strictCount = (index: number) =>
      (captured[index].body?.tools as { strict?: boolean }[]).filter((tool) => tool.strict).length
    expect((await provider.send({ ...request, tools })).text).toBe('Fait.')
    expect(strictCount(1)).toBe(strictCount(0) - 1)
    // Remembered: the next request does not ask again with the larger grammar.
    await provider.send({ ...request, tools })
    expect(captured).toHaveLength(3)
    expect(strictCount(2)).toBe(strictCount(1))
  })

  it('sends no fallback to Haiku, which has none', async () => {
    const answer = {
      id: 'msg_2',
      type: 'message',
      role: 'assistant',
      model: 'claude-haiku-5-5',
      content: [{ type: 'text', text: 'Fait.' }],
      stop_reason: 'end_turn',
      usage: { input_tokens: 1, output_tokens: 1 },
    }
    const { fn, captured } = fakeFetch([[200, answer]])
    await new ClaudeProvider({ apiKey: 'sk-test', model: 'claude-haiku-5-5', fetch: fn }).send(request)
    expect(captured[0].body).not.toHaveProperty('fallbacks')
    expect(captured[0].headers['anthropic-beta'] ?? '').not.toContain('server-side-fallback')
    expect(captured[0].body).toMatchObject({ model: 'claude-haiku-5-5', cache_control: { type: 'ephemeral' } })
  })

  it('asks again when the answer breaks a strict schema, without running its calls', async () => {
    const answer = (stop_reason: string, content: unknown[]) => ({
      id: 'msg_4',
      type: 'message',
      role: 'assistant',
      model: 'claude-sonnet-5-6',
      content,
      stop_reason,
      usage: { input_tokens: 10, output_tokens: 5 },
    })
    const broken = answer('schema_enforcement_failed', [{ type: 'tool_use', id: 't', name: 'add_staff', input: {} }])
    const claude = (answers: [number, unknown][]) =>
      new ClaudeProvider({ apiKey: 'k', model: 'claude-sonnet-5-6', fetch: fakeFetch(answers).fn })
    const good = answer('end_turn', [{ type: 'text', text: 'Fait.' }])
    expect(
      await claude([
        [200, broken],
        [200, good],
      ]).send(request),
    ).toMatchObject({ text: 'Fait.', toolCalls: [], usage: { inputTokens: 20, outputTokens: 10 } })
    await expect(
      claude([
        [200, broken],
        [200, broken],
      ]).send(request),
    ).rejects.toThrow(/mal formée/)
  })

  it('lists the models of the account that can be used, the known ones first', async () => {
    const model = (id: string, effort: boolean, lifecycle = 'active') => ({
      type: 'model',
      id,
      lifecycle,
      capabilities: { effort: { supported: effort } },
    })
    const { fn, captured } = fakeFetch([
      [
        200,
        {
          data: [
            model('claude-sonnet-7', true),
            model('claude-sonnet-5-6', true),
            model('claude-haiku-5-5', true),
            model('claude-haiku-4-5', false),
            model('claude-old', true, 'retired'),
          ],
          has_more: false,
          first_id: 'claude-sonnet-7',
          last_id: 'claude-old',
        },
      ],
    ])
    expect(await availableModels({ ...DEFAULT_SETTINGS, apiKey: 'k' }, fn)).toEqual([
      'claude-haiku-5-5',
      'claude-sonnet-5-6',
      'claude-sonnet-7',
    ])
    expect(captured[0].url).toMatch(/\/v1\/models/)
    // Without a key, the ones known here.
    expect(await availableModels(DEFAULT_SETTINGS)).toContain('claude-opus-5-6')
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
    // Claude Haiku 5.5 is the default.
    expect(settingsProblem(DEFAULT_SETTINGS)).toMatch(/clé API Claude/)
    expect(settingsProblem({ ...DEFAULT_SETTINGS, kind: 'gemini' })).toMatch(/clé API Gemini/)
    expect(settingsProblem({ ...DEFAULT_SETTINGS, apiKey: 'k' })).toBeUndefined()
    expect(settingsProblem({ ...DEFAULT_SETTINGS, kind: 'openai' })).toMatch(/modèle/)
    expect(settingsProblem({ ...DEFAULT_SETTINGS, kind: 'ollama' })).toBeUndefined()
    expect(() => createProvider(DEFAULT_SETTINGS)).toThrow(/clé API/)
    expect(createProvider({ ...DEFAULT_SETTINGS, apiKey: 'k' }).label).toBe('Claude · claude-haiku-5-5')
    expect(createProvider({ ...DEFAULT_SETTINGS, kind: 'ollama' }).label).toBe('Ollama (local) · gemma4:e4b')
    expect(createProvider({ ...DEFAULT_SETTINGS, kind: 'gemini', apiKey: 'k' }).label).toBe(
      'Gemini (Google AI Studio) · gemini-3.5-flash',
    )
  })
})
