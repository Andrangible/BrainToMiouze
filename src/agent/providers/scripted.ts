/**
 * Scripted provider for tests and offline demos: answers come from a script, not from a model.
 */
import { commandOf } from '../prompt'
import type { LLMProvider, ProviderRequest, ProviderResponse } from '../provider'

export interface ScriptStep {
  text?: string
  toolCalls?: { name: string; input: unknown }[]
}

export type Script = ScriptStep[] | ((request: ProviderRequest, index: number) => ScriptStep)

export class ScriptedProvider implements LLMProvider {
  readonly label = 'Scripté (tests)'
  readonly requests: ProviderRequest[] = []
  private calls = 0

  constructor(private readonly script: Script) {}

  async send(request: ProviderRequest): Promise<ProviderResponse> {
    this.requests.push(structuredClone(request))
    const index = this.requests.length - 1
    const step = typeof this.script === 'function' ? this.script(request, index) : this.script[index]
    if (!step) throw new Error(`Script has no step ${index + 1}`)
    const toolCalls = (step.toolCalls ?? []).map((call) => ({ id: `call_${++this.calls}`, ...call }))
    return { text: step.text ?? '', toolCalls, stopReason: toolCalls.length > 0 ? 'tool_use' : 'end' }
  }
}

/** Reference answer to a command: tool calls, then a summary. */
export interface ReferenceAnswer {
  toolCalls: { name: string; input: unknown }[]
  /**
   * A second round of calls, written from the results of the first one (note ids read with
   * get_score_view, as a model does).
   */
  then?: (results: string) => { name: string; input: unknown }[]
  summary: string
}

/**
 * A provider that answers each command with reference tool calls, then with a summary once the
 * tool results come back. Commands without a reference get a short reply and no change.
 */
export function referenceProvider(lookup: (command: string) => ReferenceAnswer | undefined): ScriptedProvider {
  return new ScriptedProvider((request) => {
    const last = request.messages[request.messages.length - 1]
    const firstUser = [...request.messages].reverse().find((message) => message.role === 'user')
    const reference = firstUser?.role === 'user' ? lookup(commandOf(firstUser.text)) : undefined
    const current = request.messages.findLastIndex(
      (message) => message.role === 'user' && message.text.startsWith('Current score:'),
    )
    if (last.role === 'tool') {
      const rounds = request.messages.slice(current + 1).filter((message) => message.role === 'assistant').length
      if (reference?.then && rounds === 1 && !last.results.some((result) => result.isError))
        return { toolCalls: reference.then(last.results.map((result) => result.content).join('\n')) }
      return { text: reference?.summary ?? 'Fait.' }
    }
    // A note after the model's draft (Whisper's late reading, the no-tool reminder): the draft stands.
    if (request.messages.slice(current + 1).some((message) => message.role === 'assistant'))
      return { text: reference?.summary ?? 'Je ne sais pas faire cela pour le moment.' }
    return reference ? { toolCalls: reference.toolCalls } : { text: 'Je ne sais pas faire cela pour le moment.' }
  })
}
