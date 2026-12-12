import { describe, expect, it } from 'vitest'
import { ScriptedProvider } from '../agent/providers/scripted'
import { performance } from '../engine/capture/performance'
import { addStaff } from '../engine/ops/addStaff'
import { createEmptyScore } from '../engine/empty'
import {
  agentHistory,
  canRedo,
  canUndo,
  describeSelection,
  importedSession,
  localIntent,
  newSession,
  recordCapture,
  redo,
  renameSession,
  runSessionCommand,
  selectionFocus,
  undo,
  undoThenCommand,
} from './session'

const wholeNote = (pitch: string) => ({ staff: 'p1', measure: 1, notes: [{ pitch, duration: 'whole' }] })

function session() {
  const score = createEmptyScore()
  addStaff(score, { instrument: 'flute' })
  return newSession(score)
}

const writes = (pitch: string) => () =>
  new ScriptedProvider([
    { toolCalls: [{ name: 'insert_notes', input: wholeNote(pitch) }] },
    { text: `${pitch} écrit.` },
  ])

const firstPitch = (state: ReturnType<typeof session>) => {
  const event = state.score.staves[0].measures[0].events[0]
  return event.kind === 'note' ? `${event.heads[0].pitch.step}${event.heads[0].pitch.octave}` : 'rest'
}

describe('local intents', () => {
  it('recognises undo and redo, and nothing else', () => {
    expect(['Annule', 'annuler.', 'Annule ça !', 'Défais', 'undo'].map(localIntent)).toEqual(Array(5).fill('undo'))
    expect(['Rétablis', 'refais', 'Redo'].map(localIntent)).toEqual(Array(3).fill('redo'))
    expect(localIntent('Annule la mesure 3 et mets un do')).toBeUndefined()
    expect(localIntent('Transpose tout')).toBeUndefined()
  })
})

describe('session', () => {
  it('records commands, snapshots and highlights', async () => {
    let state = await runSessionCommand(session(), 'Flûte : do5', { provider: writes('C5') })
    expect(firstPitch(state)).toBe('C5')
    expect(state.entries).toMatchObject([{ id: 1, kind: 'agent', status: 'done', summary: 'C5 écrit.', requests: 2 }])
    expect(state.entries[0].durationMs).toBeGreaterThanOrEqual(0)
    expect(state.lastChangedIds).toHaveLength(1)
    expect(canUndo(state)).toBe(true)
    state = await runSessionCommand(state, 'Flûte : ré5', { provider: writes('D5') })
    expect(firstPitch(state)).toBe('D5')
    expect(agentHistory(state).map((h) => h.status)).toEqual(['done', 'done'])
  })

  it('undoes and redoes whole commands, typed or not (corpus 10)', async () => {
    let state = await runSessionCommand(session(), 'Flûte : do5', { provider: writes('C5') })
    state = await runSessionCommand(state, 'Flûte : ré5', { provider: writes('D5') })
    const afterFirst = state.undoStack[0].after
    state = await runSessionCommand(state, 'Annule', {
      provider: () => {
        throw new Error('the model must not be called')
      },
    })
    expect(state.score).toEqual(afterFirst)
    expect(state.entries.map((e) => `${e.kind}:${e.status}`)).toEqual(['agent:done', 'agent:undone', 'undo:done'])
    expect(state.entries[2].summary).toBe('Annulé : « Flûte : ré5 »')
    expect(agentHistory(state).map((h) => h.status)).toEqual(['done', 'undone'])
    expect(state.lastChangedIds).toEqual([])
    state = redo(state)
    expect(firstPitch(state)).toBe('D5')
    expect(state.entries[1].status).toBe('done')
    state = undo(undo(state))
    expect(firstPitch(state)).toBe('rest')
    expect(undo(state).entries.at(-1)).toMatchObject({ status: 'failed', summary: 'Rien à annuler.' })
    // A new command clears what could be redone.
    state = await runSessionCommand(state, 'Flûte : mi5', { provider: writes('E5') })
    expect(canRedo(state)).toBe(false)
  })

  it('undoes, then sends the rest of « annule … » to the model (André, 8 Dec.)', async () => {
    expect(undoThenCommand('annuler cette modification je parlais du tri des notes sur le 3e temps')).toBe(true)
    expect(undoThenCommand('annule ça et mets plutôt un ré')).toBe(true)
    expect(undoThenCommand('annule je voulais dire la flûte')).toBe(true)
    expect(undoThenCommand('annule non c est au 3e temps')).toBe(true)
    // Not an undo: removing something, or « annule » alone (handled without the model).
    expect(undoThenCommand('annule le crescendo de la mesure 2')).toBe(false)
    expect(undoThenCommand('annule la mesure 3 et mets un do')).toBe(false)
    expect(undoThenCommand('annule ça')).toBe(false)

    let state = await runSessionCommand(session(), 'Flûte : do5', { provider: writes('C5') })
    state = await runSessionCommand(state, 'Flûte : ré5', { provider: writes('D5') })
    const provider = writes('E5')()
    const undone: string[] = []
    state = await runSessionCommand(state, 'annule ça je voulais un mi', {
      provider: () => provider,
      onUndo: (_before, after) => undone.push(after.entries.at(-1)!.summary),
    })
    expect(undone).toEqual(['Annulé : « Flûte : ré5 »'])
    expect(firstPitch(state)).toBe('E5')
    expect(state.entries.map((e) => `${e.kind}:${e.status}`)).toEqual([
      'agent:done',
      'agent:undone',
      'undo:done',
      'agent:done',
    ])
    const sent = provider.requests[0].messages.at(-1)
    expect(sent?.role === 'user' && sent.text).toMatch(
      /already undone it.*"Flûte : ré5"|"Flûte : ré5"\): the app has already undone it/,
    )
    // One undo brings back the score before « annule… », that is with C5.
    expect(firstPitch(undo(state))).toBe('C5')
  })

  it('tells the model the selection of earlier commands, and gives it back after « annule … » (André, 11 Dec.)', async () => {
    const start = session()
    const staffId = start.score.staves[0].id
    let state = await runSessionCommand(start, 'Flûte : do5', { provider: writes('C5') })
    state = await runSessionCommand(state, "Fais durer l'accord final", {
      provider: writes('D5'),
      selection: { kind: 'range', staffId, from: 1, to: 1 },
    })
    expect(agentHistory(state).map((h) => h.command)).toEqual([
      'Flûte : do5',
      'Fais durer l\'accord final [selection: staff p1 "Flûte", measure 1 (notes: n5 C5)]',
    ])
    // « Annule, je parlais de… » without a selection: the undone command's selection is sent again.
    const provider = writes('E5')()
    state = await runSessionCommand(state, 'annule je parlais de la mesure sélectionnée', { provider: () => provider })
    const sent = provider.requests[0].messages.at(-1)
    expect(sent?.role === 'user' && sent.text).toContain(
      'Current selection: staff p1 "Flûte", measure 1 (notes: n5 C5)',
    )
  })

  it('does not record an undo step for a command that only asks or reads', async () => {
    const asking = await runSessionCommand(session(), 'Fais quelque chose de joli', {
      provider: () =>
        new ScriptedProvider([
          { toolCalls: [{ name: 'ask_user', input: { question: 'Quoi ?', choices: ['A', 'B'] } }] },
          { toolCalls: [{ name: 'get_score_view', input: {} }] },
          { text: 'Quoi ?' },
        ]),
    })
    expect(asking.entries[0].status).toBe('done')
    expect(canUndo(asking)).toBe(false)
  })

  it('keeps the score when a command fails or changes nothing', async () => {
    const start = session()
    const failing = await runSessionCommand(start, 'x', {
      provider: () =>
        new ScriptedProvider([
          { toolCalls: [{ name: 'insert_notes', input: { ...wholeNote('C5'), measure: 9 } }] },
          { text: 'Non.' },
        ]),
    })
    expect(failing.score).toBe(start.score)
    expect(canUndo(failing)).toBe(false)
    const missingKey = await runSessionCommand(start, 'x', {
      provider: () => {
        throw new Error('Ajoutez une clé API')
      },
    })
    expect(missingKey.entries[0]).toMatchObject({ status: 'failed', summary: 'Ajoutez une clé API' })
  })

  it('describes the selection for the model and the chip (corpus 12)', async () => {
    const state = await runSessionCommand(session(), 'Flûte : do5', { provider: writes('C5') })
    const id = (state.score.staves[0].measures[0].events[0] as { heads: { id: string }[] }).heads[0].id
    const range = { kind: 'range' as const, staffId: 'p1', from: 1, to: 1 }
    expect(describeSelection(state.score, range)).toBe(`staff p1 "Flûte", measure 1 (notes: ${id} C5)`)
    expect(describeSelection(state.score, { kind: 'notes', ids: [id] })).toBe(
      `notes ${id} (p1 "Flûte", m. 1, beat 1: C5 whole)`,
    )
    expect(selectionFocus(state.score, { kind: 'notes', ids: [id] })).toEqual({ from: 1, to: 1 })
    expect(describeSelection(state.score, { kind: 'notes', ids: ['n999'] })).toBeUndefined()
    // The selection reaches the model.
    const provider = new ScriptedProvider([{ text: 'Ok.' }])
    await runSessionCommand(state, 'Mets ça staccato', { provider: () => provider, selection: range })
    const message = provider.requests[0].messages.at(-1)
    expect(message?.role === 'user' && message.text).toContain('Current selection: staff p1 "Flûte", measure 1')
  })
})

describe('renaming and importing', () => {
  it('renames the score and its snapshots, without an undo step', async () => {
    const state = await runSessionCommand(session(), 'Flûte : do5', { provider: writes('C5') })
    const renamed = renameSession(state, '  Sonate   pour flûte ')
    expect(renamed.score.title).toBe('Sonate pour flûte')
    expect(renamed.undoStack.length).toBe(1)
    expect(undo(renamed).score.title).toBe('Sonate pour flûte')
    expect(renameSession(state, '   ').score.title).toBe('Sans titre')
  })

  it('opens an imported score with an entry that is neither undoable nor sent to the model', () => {
    const state = importedSession(session().score, 'Import de a.musicxml', '1 portée', ['voix 2 ignorée'])
    expect(state.entries).toMatchObject([{ id: 1, kind: 'import', status: 'done', warnings: ['voix 2 ignorée'] }])
    expect(canUndo(state)).toBe(false)
    expect(agentHistory(state)).toEqual([])
  })
})

describe('captures', () => {
  it('records a capture as a step that can be undone, then used by a command', async () => {
    let state = recordCapture(session(), performance('G4q A4q Bb4h', { qpm: 90 }))
    expect(state.entries.at(-1)).toMatchObject({
      kind: 'capture',
      status: 'done',
      captures: ['c1'],
      summary: 'c1 : 3 notes en 4,2 s (sol4 la4 si♭4)',
    })
    expect(state.score.captures?.map((c) => c.id)).toEqual(['c1'])
    expect(canUndo(state)).toBe(true)
    const undone = undo(state)
    expect(undone.score.captures ?? []).toEqual([])
    state = redo(undone)
    const provider = () =>
      new ScriptedProvider([
        {
          toolCalls: [
            {
              name: 'insert_capture',
              input: { capture: 'c1', staff: 'p1', measure: 1, grid: 'eighth', keep: 'pitches' },
            },
          ],
        },
        { text: 'Écrit en croches.' },
      ])
    state = await runSessionCommand(state, 'transcris ces notes en croches', { provider })
    expect(state.entries.at(-1)).toMatchObject({ kind: 'agent', status: 'done' })
    expect(state.score.staves[0].measures[0].events.filter((e) => e.kind === 'note')).toHaveLength(3)
  })

  it('keeps what was played when the command fails', async () => {
    const provider = () =>
      new ScriptedProvider([
        { toolCalls: [{ name: 'record_audio', input: { kind: 'notes' } }] },
        ...Array.from({ length: 3 }, () => ({
          toolCalls: [
            { name: 'insert_capture', input: { capture: 'c1', staff: 'p9', measure: 1, grid: 'auto', keep: 'both' } },
          ],
        })),
      ])
    const state = await runSessionCommand(session(), 'insère ce motif au violon', {
      provider,
      recordAudio: async () => performance('C5q D5q'),
    })
    expect(state.entries.map((e) => [e.kind, e.status])).toEqual([
      ['agent', 'failed'],
      ['capture', 'done'],
    ])
    expect(state.entries[0].captures).toEqual(['c1'])
    expect(state.entries[1].command).toBe('Enregistrement (insère ce motif au violon)')
    expect(state.score.captures?.map((c) => c.id)).toEqual(['c1'])
    expect(state.score.staves[0].measures[0].events[0].kind).toBe('rest')
  })
})
