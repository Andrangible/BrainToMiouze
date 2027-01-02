import { describe, expect, it } from 'vitest'
import { expectsRecording } from '../audio/anticipate'
import type { CaptureData } from '../engine/model/types'
import { newSession, pushEntry, recordCapture, type SessionEntry, type SessionState, undo } from './session'
import { previousCommands, suggestedCommands } from './suggest'

const take = (midi?: number): CaptureData => ({
  kind: midi === undefined ? 'rhythm' : 'notes',
  duration: 1,
  notes: [{ start: 0, duration: 0.5, confidence: 1, ...(midi === undefined ? {} : { midi }) }],
})

function agent(state: SessionState, command: string, patch: Partial<SessionEntry> = {}): SessionState {
  const pushed = pushEntry(state, {
    command,
    kind: 'agent',
    status: 'done',
    summary: '',
    warnings: [],
    calls: [],
    questions: [],
    provider: '',
    ...patch,
  })
  return {
    ...state,
    entries: pushed.entries,
    nextEntryId: pushed.nextEntryId,
    undoStack: [...state.undoStack, { entryId: pushed.id, before: state.score, after: state.score }],
  }
}
const wrote = (capture: string) => ({
  calls: [{ name: 'insert_capture', input: { capture }, ok: true, result: 'OK' }] as SessionEntry['calls'],
})
const labels = (state: SessionState, hasSelection = false) =>
  suggestedCommands(state, { hasSelection }).map((suggestion) => suggestion.label)

describe('suggested commands', () => {
  it('offers to write a take, then to tidy it, and to write it again once undone', () => {
    expect(labels(newSession())).toEqual([])
    const recorded = recordCapture(newSession(), take(60))
    expect(suggestedCommands(recorded)).toEqual([
      {
        label: 'Transcrire',
        command: 'Transcris la prise c1',
        direct: { kind: 'transcribe', captures: ['c1'] },
      },
    ])
    expect(labels(recorded, true)).toEqual(['Transcrire', 'Appliquer le rythme à la sélection'])
    const written = agent(recorded, 'Transcris la prise c1', wrote('c1'))
    expect(labels(written)).toEqual(['Corriger le rythme', 'Trouver les accords'])
    expect(labels(undo(written))).toEqual(['Transcrire'])
    expect(labels(undo(undo(written)))).toEqual([])
    expect(labels(agent(written, 'do mineur'))).toEqual([])
  })

  it('knows a tapped rhythm and the tracks of a file', () => {
    const tapped = recordCapture(newSession(), take())
    expect(labels(tapped)).toEqual(['Écrire le rythme'])
    expect(labels(tapped, true)).toEqual(['Appliquer le rythme à la sélection'])
    const tracks = recordCapture(newSession(), [take(60), take(62), take(64)])
    expect(suggestedCommands(tracks)[0]).toMatchObject({
      command: 'Transcris les prises c1, c2 et c3, chacune sur sa portée',
      direct: { kind: 'transcribe', captures: ['c1', 'c2', 'c3'] },
    })
  })

  it('offers to try a failed command again, unless its music was played in the middle', () => {
    expect(suggestedCommands(agent(newSession(), 'do mineur', { status: 'failed' }))).toEqual([
      { label: 'Réessayer', command: 'do mineur' },
    ])
    expect(labels(agent(newSession(), 'transcris ceci (musique jouée) à la flûte', { status: 'failed' }))).toEqual([])
  })

  it('never offers a command that would open the microphone', () => {
    const states = [
      recordCapture(newSession(), take(60)),
      recordCapture(newSession(), take()),
      agent(recordCapture(newSession(), take(60)), 'x', wrote('c1')),
    ]
    for (const state of states)
      for (const hasSelection of [false, true])
        for (const { command } of suggestedCommands(state, { hasSelection }))
          expect(expectsRecording(command, { hasSelection, justRecorded: false }), command).toBe(false)
  })
})

describe('previous commands', () => {
  it('lists what was sent to the model, the last first, each once', () => {
    let state = agent(newSession(), 'do mineur')
    state = agent(state, 'transcris ceci (musique jouée) à la flûte')
    state = undo(recordCapture(agent(state, 'do mineur', { status: 'failed' }), take(60)))
    expect(previousCommands(state.entries)).toEqual(['do mineur', 'transcris ceci à la flûte'])
  })
})
