import { describe, expect, it } from 'vitest'
import { createEmptyScore } from '../engine/empty'
import { performance } from '../engine/capture/performance'
import { addStaff } from '../engine/ops/addStaff'
import { addCapture } from '../engine/ops/captures'
import { cleanSummary, readingKey, runCommand } from './agent'
import { commandOf, lateReadingNote, NO_TOOL_NOTE, TRUNCATED_NOTE, userMessage } from './prompt'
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
    expect(first.tools.map((t) => t.name)).toEqual([
      'add_staff',
      'set_staff',
      'set_key_time',
      'insert_notes',
      'insert_pattern',
      'transpose',
      'double',
      'add_articulation',
      'add_ornament',
      'add_dynamic',
      'delete',
      'set_voice',
      'change_staff',
      'set_chord_symbols',
      'set_barline',
      'get_score_view',
      'insert_capture',
      'apply_rhythm',
      'ask_user',
      'record_audio',
    ])
    expect(first.messages[0]).toMatchObject({ role: 'user' })
    expect(first.messages[0].role === 'user' && first.messages[0].text).toMatch(
      /p1 m1: Z \|[\s\S]*Command: Flûte : do5 en ronde\n\nWrite your final summary, and any ask_user question, in the language of this command/,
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

  it('asks the user and passes the answer back to the model', async () => {
    const asked: string[][] = []
    const provider = new ScriptedProvider([
      { toolCalls: [{ name: 'ask_user', input: { question: 'Quel style ?', choices: ['Valse', 'Marche'] } }] },
      { toolCalls: [{ name: 'insert_notes', input: wholeNote }] },
      { text: 'Valse écrite.' },
    ])
    const outcome = await runCommand({
      score: scoreWithFlute(),
      command: 'Fais quelque chose de joli',
      provider,
      askUser: async (question, choices) => {
        asked.push([question, ...choices])
        return 'Valse'
      },
    })
    expect(asked).toEqual([['Quel style ?', 'Valse', 'Marche']])
    expect(outcome).toMatchObject({ status: 'done', questions: [{ question: 'Quel style ?', answer: 'Valse' }] })
    const toolMessage = provider.requests[1].messages.at(-1)
    expect(toolMessage?.role === 'tool' && toolMessage.results[0].content).toMatch(
      /^The user answered: "Valse"\. Write your final summary/,
    )
  })

  it("tells the model when the answer is in the user's own words, none of the choices", async () => {
    const provider = new ScriptedProvider([
      { toolCalls: [{ name: 'ask_user', input: { question: 'Quel style ?', choices: ['Valse', 'Marche'] } }] },
      { text: 'Compris.' },
    ])
    const outcome = await runCommand({
      score: scoreWithFlute(),
      command: 'Fais quelque chose de joli',
      provider,
      askUser: async () => 'un choral',
    })
    expect(outcome).toMatchObject({ questions: [{ answer: 'un choral' }] })
    const toolMessage = provider.requests[1].messages.at(-1)
    expect(toolMessage?.role === 'tool' && toolMessage.results[0].content).toMatch(
      /^The user answered in their own words, none of your choices: "un choral"\. Do what it says/,
    )
  })

  it('checks its draft against Whisper’s reading when it comes, before anything is applied', async () => {
    // Whisper en renfort: the command left with Chrome's reading; Whisper heard the notes better.
    const provider = new ScriptedProvider([
      { toolCalls: [{ name: 'insert_notes', input: wholeNote }] },
      { text: 'J’ai écrit fa.' },
      { toolCalls: [{ name: 'insert_notes', input: { ...wholeNote, notes: [{ pitch: 'En5', duration: 'whole' }] } }] },
      { text: 'Compris : mi bécarre.' },
    ])
    const outcome = await runCommand({
      score: scoreWithFlute(),
      command: 'famille bécarre en ronde',
      provider,
      dictated: { alternatives: [], later: Promise.resolve('Mi bécarre en ronde.') },
    })
    expect(provider.requests).toHaveLength(4)
    expect(provider.requests[2].messages.at(-1)).toMatchObject({
      role: 'user',
      text: lateReadingNote('Mi bécarre en ronde.'),
    })
    expect(outcome).toMatchObject({ status: 'done', summary: 'Compris : mi bécarre.' })
    expect(outcome.calls).toHaveLength(2)

    // Whisper heard the same words (punctuation and case aside), nothing, or failed: no extra request.
    for (const later of [
      Promise.resolve('Famille, bécarre en ronde !'),
      Promise.resolve(undefined),
      Promise.reject(new Error('x')),
    ]) {
      const same = new ScriptedProvider([
        { toolCalls: [{ name: 'insert_notes', input: wholeNote }] },
        { text: 'Fait.' },
      ])
      const done = await runCommand({
        score: scoreWithFlute(),
        command: 'famille bécarre en ronde',
        provider: same,
        dictated: { alternatives: [], later },
      })
      expect(same.requests).toHaveLength(2)
      expect(done).toMatchObject({ status: 'done', summary: 'Fait.' })
    }
  })

  it('reminds the model once when it answers without calling any tool', async () => {
    // Haiku once said it had written a trill without calling any tool.
    const provider = new ScriptedProvider([
      { text: 'J’ai écrit la trille.' },
      { toolCalls: [{ name: 'insert_notes', input: wholeNote }] },
      { text: 'Trille écrite.' },
    ])
    const outcome = await runCommand({ score: scoreWithFlute(), command: 'Trille sur sol', provider })
    expect(provider.requests[1].messages.at(-1)).toMatchObject({ role: 'user', text: NO_TOOL_NOTE })
    expect(outcome).toMatchObject({ status: 'done', changed: true, summary: 'Trille écrite.' })

    // A command that needs no tool: answered again, and the second answer ends it.
    const quiet = new ScriptedProvider([{ text: 'Il y a un sol.' }, { text: 'La mesure 1 contient un sol.' }])
    const answered = await runCommand({ score: scoreWithFlute(), command: 'Qu’y a-t-il mesure 1 ?', provider: quiet })
    expect(quiet.requests).toHaveLength(2)
    expect(answered).toMatchObject({ status: 'done', changed: false, summary: 'La mesure 1 contient un sol.' })
  })

  it('tells the model when nobody can answer, and checks the choices', async () => {
    const provider = new ScriptedProvider([
      { toolCalls: [{ name: 'ask_user', input: { question: 'Seul choix ?', choices: ['A'] } }] },
      { toolCalls: [{ name: 'ask_user', input: { question: 'Quel style ?', choices: ['Valse', 'Marche'] } }] },
      { text: 'Quel style voulez-vous : valse ou marche ?' },
    ])
    const outcome = await runCommand({ score: scoreWithFlute(), command: 'Fais quelque chose de joli', provider })
    expect(outcome.calls.map((c) => c.ok)).toEqual([false, true])
    expect(outcome.calls[1].result).toMatch(/^No answer/)
    expect(outcome.questions).toEqual([{ question: 'Quel style ?', choices: ['Valse', 'Marche'], answer: undefined }])
  })

  it('records what the user plays and writes it (record_audio)', async () => {
    const requests: string[] = []
    const provider = new ScriptedProvider([
      { toolCalls: [{ name: 'record_audio', input: { kind: 'notes' } }] },
      {
        toolCalls: [
          { name: 'insert_capture', input: { capture: 'c1', staff: 'p1', measure: 2, grid: 'auto', keep: 'both' } },
        ],
      },
      { text: 'Motif écrit mesure 2.' },
    ])
    const score = scoreWithFlute()
    const outcome = await runCommand({
      score,
      command: 'insère ce motif à la mesure 2 à la flûte',
      provider,
      recordAudio: async (request) => {
        requests.push(request.kind)
        return performance('C5q D5q E5h')
      },
    })
    expect(requests).toEqual(['notes'])
    expect(outcome).toMatchObject({ status: 'done', changed: true })
    expect(outcome.recorded.map((capture) => capture.id)).toEqual(['c1'])
    expect(outcome.score.captures).toHaveLength(1)
    expect(score.captures).toBeUndefined()
    expect(outcome.calls[0].result).toMatch(/^Recorded c1:\n- c1|^Recorded c1:\nc1: microphone, 3 pitched note/)
    expect(outcome.calls[1].ok).toBe(true)
    expect(outcome.score.staves[0].measures[1].events.map((e) => e.kind)).toEqual(['note', 'note', 'note'])
  })

  it('tells the model when nothing can be recorded, and lists captures in the message', async () => {
    const provider = new ScriptedProvider([
      { toolCalls: [{ name: 'record_audio', input: { kind: 'rhythm' } }] },
      { text: "Je n'ai rien pu enregistrer." },
    ])
    const score = scoreWithFlute()
    addCapture(score, performance('G4q A4q'))
    const outcome = await runCommand({ score, command: 'écoute ce rythme', provider })
    expect(outcome).toMatchObject({ status: 'done', changed: false, recorded: [] })
    expect(outcome.calls[0].result).toMatch(/^Recording is not available/)
    const first = provider.requests[0].messages[0]
    expect(first.role === 'user' && first.text).toMatch(
      /Captures \(recordings[\s\S]*- c1: microphone, 2 pitched note[\s\S]*Command: écoute/,
    )
  })

  it('tells the model when the music was played in the middle of the command', async () => {
    const provider = new ScriptedProvider([{ text: 'Rien à faire.' }])
    await runCommand({
      score: scoreWithFlute(),
      command: 'transcris ceci (musique jouée) à la flûte',
      provider,
      listening: 'played',
    })
    const first = provider.requests[0].messages[0]
    expect(first.role === 'user' && first.text).toMatch(
      /played music in the middle of this command[\s\S]*Command: transcris ceci \(musique jouée\)/,
    )
  })

  it('returns the detailed view as text and sums token usage', async () => {
    const usage = { inputTokens: 100, outputTokens: 10, cacheReadTokens: 50, cacheWriteTokens: 0 }
    const provider = {
      label: 'x',
      calls: 0,
      async send() {
        this.calls += 1
        return this.calls === 1
          ? {
              text: '',
              toolCalls: [{ id: 'c1', name: 'get_score_view', input: { from: 1, to: 1 } }],
              stopReason: 'tool_use' as const,
              usage,
            }
          : { text: 'Lu.', toolCalls: [], stopReason: 'end' as const, usage }
      },
    }
    const outcome = await runCommand({ score: scoreWithFlute(), command: 'Lis la mesure 1', provider })
    expect(outcome.calls[0].result).toMatch(/^Score "Sans titre"[\s\S]*p1 m1: Z#e\d+ \|$/)
    expect(outcome.usage).toEqual({ inputTokens: 200, outputTokens: 20, cacheReadTokens: 100, cacheWriteTokens: 0 })
  })

  it('runs no call of an answer cut off at the length limit, and asks once for smaller calls', async () => {
    const cut = {
      text: '',
      toolCalls: [{ id: 'c1', name: 'insert_notes', input: wholeNote }],
      stopReason: 'max_tokens' as const,
    }
    const requests: ProviderRequest[] = []
    const provider = (answers: Awaited<ReturnType<ScriptedProvider['send']>>[]) => ({
      label: 'x',
      send: (request: ProviderRequest) => {
        requests.push({ ...request, messages: [...request.messages] })
        return Promise.resolve(answers.shift()!)
      },
    })
    const run = (answers: Awaited<ReturnType<ScriptedProvider['send']>>[]) =>
      runCommand({ score: scoreWithFlute(), command: 'Réécris tout', provider: provider(answers) })
    const outcome = await run([
      cut,
      { text: '', toolCalls: [{ id: 'c2', name: 'insert_notes', input: wholeNote }], stopReason: 'tool_use' },
      { text: 'Réécrit.', toolCalls: [], stopReason: 'end' },
    ])
    expect(outcome).toMatchObject({ status: 'done', summary: 'Réécrit.', turns: 3 })
    expect(outcome.calls).toHaveLength(1)
    // The cut answer is not sent back: the note follows the command.
    expect(requests[1].messages.map((message) => message.role)).toEqual(['user', 'user'])
    expect(requests[1].messages[1]).toMatchObject({ text: TRUNCATED_NOTE })
    expect(await run([cut, cut])).toMatchObject({ status: 'failed', failure: 'truncated', changed: false })
  })

  it('marks undone commands in the context', async () => {
    const provider = new ScriptedProvider([{ text: 'Ok.' }])
    await runCommand({
      score: scoreWithFlute(),
      command: 'x',
      provider,
      history: [{ command: 'Transpose tout', summary: 'Transposé.', status: 'undone' }],
    })
    expect(provider.requests[0].messages[1]).toMatchObject({
      role: 'assistant',
      text: '(Undone by the user, no longer in the score: Transposé.)',
    })
  })
})

describe('summary', () => {
  it('drops a repetition of the command line before the summary', () => {
    expect(cleanSummary('Command: Efface la mesure 2\n\nJ’ai effacé la mesure 2.')).toBe('J’ai effacé la mesure 2.')
    expect(cleanSummary('  J’ai ajouté un hautbois.  ')).toBe('J’ai ajouté un hautbois.')
    expect(cleanSummary('Command: annule')).toBe('')
  })
})

describe('user message', () => {
  it('ends with the language reminder, and the command can still be read back', () => {
    const text = userMessage({ view: 'VIEW', command: 'Ajoute un hautbois', selection: 'p1 m1' })
    expect(text.endsWith('not in English unless the command is in English.')).toBe(true)
    expect(commandOf(text)).toBe('Ajoute un hautbois')
    expect(commandOf('Command: Annule')).toBe('Annule')
    expect(text).not.toContain('dictated')
  })

  it('says when the command was dictated, with the other readings, before the command', () => {
    const text = userMessage({
      view: 'VIEW',
      command: "family d'écart en noires",
      dictated: { alternatives: ['fa mi bécarre en noires'] },
    })
    expect(text).toContain('This command was dictated')
    expect(text).toContain('Other readings it heard:\n- fa mi bécarre en noires')
    expect(text.indexOf('Other readings')).toBeLessThan(text.indexOf('Command:'))
    expect(commandOf(text)).toBe("family d'écart en noires")
    const plain = userMessage({ view: 'VIEW', command: 'annule', dictated: { alternatives: [] } })
    expect(plain).toContain('This command was dictated')
    expect(plain).not.toContain('Other readings')
  })
})

describe('readingKey', () => {
  const k = readingKey
  it('ignores what recognizers change without changing the command', () => {
    expect(k('Violoncelles, do, ré, mi, bémol, fa, sol, double croche, mesure 3.')).toBe(
      k('violoncelle do ré mi bémol fa sol en double croche mesure 3'),
    )
    expect(k('Rébémol, mi bécarre, fa dièse, sol, en croche pointée.')).toBe(
      k('ré bémol mi bécarre fa dièse sol en croche pointée'),
    )
    expect(k('trille de flûte sol fa dièse pendant 2 mesures')).toBe(
      k('trille de flûte sol fa dièse pendant deux mesures'),
    )
    expect(k('une mesure')).toBe(k('1 mesure'))
  })
  it('keeps note names, even short ones', () => {
    expect(k('fa mi bécarre ré')).not.toBe(k('famille Baker riz'))
    expect(k('la do mi')).not.toBe(k('do mi'))
    expect(k('si la sol')).not.toBe(k('la sol'))
  })
})
