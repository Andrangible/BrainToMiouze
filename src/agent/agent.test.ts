import { describe, expect, it } from 'vitest'
import { createEmptyScore } from '../engine/empty'
import { addStaff } from '../engine/ops/addStaff'
import { runCommand } from './agent'
import { ProviderError, type ProviderRequest } from './provider'
import { ScriptedProvider } from './providers/scripted'

function scoreWithFlute() {
  const score = createEmptyScore()
  addStaff(score, { instrument: 'flute' })
  return score
}

const wholeNote = { staff: 'p1', measure: 1, notes: [{ pitch: 'C5', duration: 'whole' }] }

describe('runCommand', () => {
  it('applies tool calls and returns the summary', async () => {
    const score = scoreWithFlute()
    const provider = new ScriptedProvider([
      { toolCalls: [{ name: 'insert_notes', input: wholeNote }] },
      { text: 'Do5 en ronde.' },
    ])
    const outcome = await runCommand({ score, command: 'Flûte : do5 en ronde', provider })
    expect(outcome).toMatchObject({ status: 'done', summary: 'Do5 en ronde.', turns: 2 })
    expect(outcome.changedIds).toHaveLength(1)
    expect(outcome.score.staves[0].measures[0].events[0].kind).toBe('note')
    // The original score is untouched: the command worked on a draft.
    expect(score.staves[0].measures[0].events[0].kind).toBe('rest')
    // The request carried the score view, the command and the tools.
    const first = provider.requests[0]
    expect(first.tools.map((t) => t.name)).toEqual(['add_staff', 'set_key_time', 'insert_notes', 'insert_pattern'])
    expect(first.messages[0]).toMatchObject({ role: 'user' })
    expect(first.messages[0].role === 'user' && first.messages[0].text).toMatch(
      /p1 m1: R \|[\s\S]*Command: Flûte : do5 en ronde$/,
    )
  })

  it('sends engine errors back and lets the model correct them', async () => {
    const provider = new ScriptedProvider([
      { toolCalls: [{ name: 'insert_notes', input: { ...wholeNote, staff: 'hautbois' } }] },
      { toolCalls: [{ name: 'insert_notes', input: wholeNote }] },
      { text: 'Corrigé.' },
    ])
    const outcome = await runCommand({ score: scoreWithFlute(), command: 'test', provider })
    expect(outcome.status).toBe('done')
    expect(outcome.calls.map((c) => c.ok)).toEqual([false, true])
    const second: ProviderRequest = provider.requests[1]
    const toolMessage = second.messages[second.messages.length - 1]
    expect(toolMessage.role === 'tool' && toolMessage.results[0]).toMatchObject({ isError: true })
    expect(toolMessage.role === 'tool' && toolMessage.results[0].content).toMatch(
      /Unknown staff "hautbois". Staves: p1 "Flûte"/,
    )
  })

  it('rejects invalid arguments before the engine', async () => {
    const provider = new ScriptedProvider([
      { toolCalls: [{ name: 'insert_notes', input: { staff: 'p1', measure: 'one', notes: [] } }] },
      { text: 'Échec.' },
    ])
    const outcome = await runCommand({ score: scoreWithFlute(), command: 'test', provider })
    expect(outcome.calls[0].result).toMatch(/invalid arguments: measure: .*number/)
  })

  it('abandons after three failures and keeps the score unchanged', async () => {
    const score = scoreWithFlute()
    const bad = { name: 'insert_notes', input: { ...wholeNote, measure: 9 } }
    const provider = new ScriptedProvider([
      { toolCalls: [{ name: 'insert_notes', input: wholeNote }, bad] },
      { toolCalls: [bad] },
      { toolCalls: [{ name: 'no_such_tool', input: {} }] },
    ])
    const outcome = await runCommand({ score, command: 'test', provider })
    expect(outcome.status).toBe('failed')
    expect(outcome.summary).toMatch(/abandonnée après 3 erreurs.*unknown tool/)
    expect(outcome.score).toBe(score)
    expect(outcome.changedIds).toEqual([])
  })

  it('leaves the draft untouched when a call fails halfway', async () => {
    const score = scoreWithFlute()
    const crossing = {
      staff: 'p1',
      measure: 1,
      beat: 4,
      notes: Array.from({ length: 3 }, () => ({ pitch: 'C5', duration: 'quarter', tuplet: { actual: 3, normal: 2 } })),
    }
    const provider = new ScriptedProvider([
      { toolCalls: [{ name: 'insert_notes', input: crossing }] },
      { text: 'Impossible.' },
    ])
    const outcome = await runCommand({ score, command: 'test', provider })
    expect(outcome.status).toBe('done')
    expect(outcome.score).toEqual(score)
  })

  it('reports provider errors, refusals and endless loops', async () => {
    const failing = { label: 'x', send: async () => Promise.reject(new ProviderError('auth', 'Clé refusée')) }
    expect(await runCommand({ score: scoreWithFlute(), command: 'x', provider: failing })).toMatchObject({
      status: 'failed',
      summary: 'Le fournisseur LLM a renvoyé une erreur : Clé refusée',
    })
    const refusing = { label: 'x', send: async () => ({ text: '', toolCalls: [], stopReason: 'refusal' as const }) }
    expect((await runCommand({ score: scoreWithFlute(), command: 'x', provider: refusing })).summary).toMatch(/refusé/)
    const looping = new ScriptedProvider(() => ({
      toolCalls: [{ name: 'set_key_time', input: { time: { beats: 3, beat_type: 4 } } }],
    }))
    expect(
      (await runCommand({ score: scoreWithFlute(), command: 'x', provider: looping, maxTurns: 3 })).summary,
    ).toMatch(/3 tours/)
  })

  it('gives the previous commands as context', async () => {
    const provider = new ScriptedProvider([{ text: 'Ok.' }])
    await runCommand({
      score: scoreWithFlute(),
      command: 'Flûte : trille sur sol pendant les mêmes 2 mesures',
      provider,
      history: [{ command: 'Violoncelles : arpèges', summary: 'Arpèges mesures 1–2.', status: 'done' }],
      selection: 'n5 (Flûte, mesure 1)',
    })
    const messages = provider.requests[0].messages
    expect(messages.slice(0, 2)).toEqual([
      { role: 'user', text: 'Command: Violoncelles : arpèges' },
      { role: 'assistant', text: 'Arpèges mesures 1–2.', toolCalls: [] },
    ])
    expect(messages[2].role === 'user' && messages[2].text).toContain('Current selection: n5 (Flûte, mesure 1)')
  })

  it('reports progress and can be interrupted', async () => {
    const controller = new AbortController()
    const seen: string[] = []
    const provider = new ScriptedProvider([
      { toolCalls: [{ name: 'insert_notes', input: wholeNote }] },
      { text: 'Fini.' },
    ])
    const outcome = await runCommand({
      score: scoreWithFlute(),
      command: 'x',
      provider,
      signal: controller.signal,
      onToolCall: (call) => {
        seen.push(call.name)
        controller.abort()
      },
    })
    expect(seen).toEqual(['insert_notes'])
    expect(outcome).toMatchObject({ status: 'failed', failure: 'aborted', summary: 'Commande interrompue.' })
  })
})
