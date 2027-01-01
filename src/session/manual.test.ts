import { describe, expect, it } from 'vitest'
import { createEmptyScore } from '../engine/empty'
import { addStaff } from '../engine/ops/addStaff'
import { insertNotes } from '../engine/ops/insertNotes'
import { setKeyTime } from '../engine/ops/setKeyTime'
import type { Score } from '../engine/model/types'
import { parseProject, serializeProject } from '../project/format'
import { manualLabel, previewChords, runManualCommand, selectionDurationInfo } from './manual'
import { agentHistory, canUndo, newSession, redo, undo, type UISelection } from './session'

function start() {
  const score = createEmptyScore()
  addStaff(score, { instrument: 'flute' })
  addStaff(score, { instrument: 'cello' })
  setKeyTime(score, { key: { tonic: 'C', mode: 'minor' }, time: { beats: 4, beatType: 4 } })
  insertNotes(score, {
    staff: 'flute',
    measure: 1,
    notes: ['G5', 'F5', 'Eb5', 'D5'].map((pitch) => ({ pitch, duration: 'quarter' as const })),
  })
  insertNotes(score, { staff: 'cello', measure: 1, notes: [{ pitch: 'C3', duration: 'half' }] })
  return newSession(score)
}

const headIds = (score: Score, staff: number, measure = 1) =>
  score.staves[staff].measures[measure - 1].events.flatMap((event) =>
    event.kind === 'note' ? event.heads.map((head) => head.id) : [event.id],
  )

describe('manual commands', () => {
  it('names the commands in French', () => {
    expect(manualLabel({ kind: 'pitch', by: 'semitone', direction: 1 })).toBe('Monter d’un demi-ton')
    expect(manualLabel({ kind: 'pitch', by: 'octave', direction: -1 })).toBe('Descendre d’une octave')
    expect(manualLabel({ kind: 'insert', rest: false, value: 'quarter', where: 'after' })).toBe(
      'Insérer une noire après',
    )
    expect(manualLabel({ kind: 'insert', rest: true, value: 'quarter', where: 'before' })).toBe(
      'Insérer un soupir avant',
    )
    expect(manualLabel({ kind: 'insert', rest: true, value: 'eighth', where: 'after', mode: 'overwrite' })).toBe(
      'Insérer un demi-soupir après (en écrasant)',
    )
    expect(manualLabel({ kind: 'duration', value: 'half', mode: 'insert' })).toBe('Durée : blanche (en insérant)')
    expect(manualLabel({ kind: 'nudge', direction: 1, value: 'quarter', mode: 'overwrite' })).toBe(
      'Décaler d’une noire plus tard',
    )
    expect(manualLabel({ kind: 'nudge', direction: -1, value: '16th', mode: 'insert' })).toBe(
      'Décaler d’une double croche plus tôt (en insérant)',
    )
  })

  it('is one undoable step, kept selected, and seen by the model', () => {
    let state = start()
    const [, f] = headIds(state.score, 0)
    const outcome = runManualCommand(
      state,
      { kind: 'pitch', by: 'semitone', direction: 1 },
      { kind: 'notes', ids: [f] },
    )
    state = outcome.state
    expect(outcome.selection).toEqual({ kind: 'notes', ids: [f] })
    expect(state.entries.at(-1)).toMatchObject({
      kind: 'manual',
      status: 'done',
      command: 'Monter d’un demi-ton',
      summary: 'Monté d’un demi-ton → fa♯5 (Flûte, mesure 1)',
    })
    expect(state.lastChangedIds).toEqual([f])
    expect(agentHistory(state).at(-1)?.command).toMatch(/^\(done by the user from the menu, without you\) Monter/)
    expect(canUndo(state)).toBe(true)
    const before = state
    state = undo(state)
    expect(state.score).toEqual(start().score)
    state = redo(state)
    expect(state.score).toEqual(before.score)
  })

  it('writes the selected notes under their other name', () => {
    const state = start()
    const range = { kind: 'range' as const, staffId: state.score.staves[0].id, from: 1, to: 1 }
    const { state: next } = runManualCommand(state, { kind: 'enharmonic' }, range)
    expect(next.entries.at(-1)).toMatchObject({ command: 'Enharmonie', status: 'done' })
    expect(next.entries.at(-1)?.summary).toBe('Enharmonie → la♭♭5 mi♯5 ré♯5 mi♭♭5 (Flûte, mesure 1)')
    // A sharp or a flat, twice: back to the score as it was.
    const [, f, eb] = headIds(state.score, 0)
    const pair = { kind: 'notes' as const, ids: [f, eb] }
    const once = runManualCommand(state, { kind: 'enharmonic' }, pair).state
    expect(once.entries.at(-1)?.summary).toBe('Enharmonie → mi♯5 ré♯5 (Flûte, mesure 1)')
    const twice = runManualCommand(once, { kind: 'enharmonic' }, pair).state
    expect(twice.score.staves[0].measures[0]).toEqual(state.score.staves[0].measures[0])
    expect(manualLabel({ kind: 'enharmonic' })).toBe('Enharmonie')
  })

  it('works on a range of several staves', () => {
    const state = start()
    const { state: next } = runManualCommand(
      state,
      { kind: 'pitch', by: 'octave', direction: -1 },
      { kind: 'range', staffId: state.score.staves[0].id, lastStaffId: state.score.staves[1].id, from: 1, to: 1 },
    )
    expect(next.entries.at(-1)?.summary).toBe(
      'Descendu d’une octave → sol4 fa4 mi♭4 ré4 do2 (Flûte et Violoncelles, mesure 1)',
    )
  })

  it('inserts and selects the new note', () => {
    const state = start()
    const [g] = headIds(state.score, 0)
    const outcome = runManualCommand(
      state,
      { kind: 'insert', rest: false, value: 'eighth', where: 'after' },
      { kind: 'notes', ids: [g] },
    )
    expect(outcome.state.entries.at(-1)?.summary).toBe(
      'Croche sol5 insérée après (Flûte, mesure 1) ; la suite est décalée jusqu’au silence suivant',
    )
    const inserted = headIds(outcome.state.score, 0)[1]
    expect(outcome.selection).toEqual({ kind: 'notes', ids: [inserted] })
    expect(outcome.state.score.measures).toHaveLength(2)
  })

  it('erases, then selects the rests', () => {
    const state = start()
    const [g, f] = headIds(state.score, 0)
    const outcome = runManualCommand(state, { kind: 'delete' }, { kind: 'notes', ids: [g, f] })
    expect(outcome.state.entries.at(-1)?.summary).toBe('Effacé (Flûte, mesure 1) : silences à la place')
    expect(outcome.selection?.kind).toBe('notes')
    const rangeOutcome = runManualCommand(
      state,
      { kind: 'delete' },
      { kind: 'range', staffId: state.score.staves[1].id, from: 1, to: 1 },
    )
    expect(rangeOutcome.state.entries.at(-1)?.summary).toBe('Effacé (Violoncelles, mesure 1) : silences à la place')
  })

  it('fails without changing the score, with a French reason', () => {
    const state = start()
    const rest = headIds(state.score, 1).slice(1)
    const outcome = runManualCommand(
      state,
      { kind: 'pitch', by: 'semitone', direction: 1 },
      { kind: 'notes', ids: rest },
    )
    expect(outcome.state.score).toBe(state.score)
    expect(outcome.state.entries.at(-1)).toMatchObject({ kind: 'manual', status: 'failed' })
    expect(outcome.state.entries.at(-1)?.summary).toMatch(/aucune note/)
    expect(canUndo(outcome.state)).toBe(false)
    expect(agentHistory(outcome.state)).toEqual([])
    const gone = runManualCommand(state, { kind: 'delete' }, { kind: 'notes', ids: ['n999'] })
    expect(gone.state.entries.at(-1)?.summary).toBe('La sélection n’existe plus.')
  })

  it('is saved in project files', () => {
    const state = start()
    const [g] = headIds(state.score, 0)
    const { state: next } = runManualCommand(state, { kind: 'delete' }, { kind: 'notes', ids: [g] })
    expect(parseProject(serializeProject(next, 'p')).session.entries.at(-1)?.kind).toBe('manual')
  })

  it('makes a run of pitch moves on the same selection one step, undone at once', () => {
    const start0 = start()
    const [g, f] = headIds(start0.score, 0)
    const up = { kind: 'pitch', by: 'semitone', direction: 1 } as const
    const notes: UISelection = { kind: 'notes', ids: [f] }
    let state = runManualCommand(start0, up, notes).state
    state = runManualCommand(state, up, notes).state
    expect(state.entries).toHaveLength(1)
    expect(state.entries[0]).toMatchObject({
      command: 'Monter de 2 demi-tons',
      summary: 'Monté de 2 demi-tons → sol5 (Flûte, mesure 1)',
    })
    state = runManualCommand(state, { kind: 'pitch', by: 'octave', direction: -1 }, notes).state
    expect(state.entries).toHaveLength(1)
    expect(state.entries[0].command).toBe('Hauteur : −1 octave +2 demi-tons')
    expect(state.undoStack).toHaveLength(1)
    // Another selection starts a new step; so does a move after an undo.
    state = runManualCommand(state, up, { kind: 'notes', ids: [g] }).state
    expect(state.entries).toHaveLength(2)
    state = undo(state)
    state = runManualCommand(state, up, { kind: 'notes', ids: [g] }).state
    expect(state.entries.at(-1)?.command).toBe('Monter d’un demi-ton')
    state = undo(undo(state))
    expect(state.score).toEqual(start0.score)
    // Down and back up again: the run says so.
    const back = runManualCommand(runManualCommand(start0, up, notes).state, { ...up, direction: -1 }, notes).state
    expect(back.entries.map((entry) => entry.summary)).toEqual([
      'Revenu à la hauteur de départ → fa5 (Flûte, mesure 1)',
    ])
    expect(parseProject(serializeProject(back, 'p')).session.entries[0].pitchRun?.semitones).toBe(0)
  })

  it('changes durations, as one step, with the selection kept', () => {
    let state = start()
    const [g] = headIds(state.score, 0)
    const notes: UISelection = { kind: 'notes', ids: [g] }
    let outcome = runManualCommand(state, { kind: 'duration', value: 'half' }, notes)
    state = outcome.state
    expect(state.entries.at(-1)).toMatchObject({
      command: 'Durée : blanche',
      status: 'done',
      summary: 'Durée : blanche (Flûte, mesure 1) ; ce qui suivait est écrasé',
    })
    expect(outcome.selection).toEqual(notes)
    outcome = runManualCommand(state, { kind: 'dot' }, notes)
    expect(outcome.state.entries.at(-1)).toMatchObject({
      command: 'Ajouter le point',
      summary: 'Point ajouté (Flûte, mesure 1) ; ce qui suivait est écrasé',
    })
    expect(outcome.state.undoStack).toHaveLength(2)
    state = undo(undo(outcome.state))
    expect(state.score).toEqual(start().score)

    // Rests are named as rests; a shorter value leaves rests.
    const rest = headIds(state.score, 1).at(-1)!
    const shorter = runManualCommand(state, { kind: 'duration', value: 'quarter' }, { kind: 'notes', ids: [rest] })
    expect(shorter.state.entries.at(-1)).toMatchObject({
      command: 'Durée : soupir',
      summary: 'Durée : soupir (Violoncelles, mesure 1) ; des silences complètent la place',
    })
  })

  it('changes a duration in insert mode, and nudges the selection', () => {
    let state = start()
    const [g, f] = headIds(state.score, 0)
    let outcome = runManualCommand(
      state,
      { kind: 'duration', value: 'eighth', mode: 'insert' },
      { kind: 'notes', ids: [g] },
    )
    expect(outcome.state.entries.at(-1)).toMatchObject({
      command: 'Durée : croche (en insérant)',
      summary: 'Durée : croche (Flûte, mesure 1) ; la suite est avancée jusqu’au silence suivant',
    })
    state = undo(outcome.state)

    const selection: UISelection = { kind: 'notes', ids: [f] }
    outcome = runManualCommand(state, { kind: 'nudge', direction: 1, value: 'eighth', mode: 'overwrite' }, selection)
    expect(outcome.state.entries.at(-1)).toMatchObject({
      command: 'Décaler d’une croche plus tard',
      status: 'done',
      summary: 'Décalé d’une croche plus tard (Flûte, mesure 1) ; ce qui suivait est écrasé',
    })
    expect(outcome.selection).toEqual(selection)
    // Nudges one after the other on the same notes: one entry and one undo step, with the net move.
    outcome = runManualCommand(outcome.state, { kind: 'nudge', direction: 1, value: 'quarter' }, outcome.selection!)
    expect(outcome.state.entries.at(-1)).toMatchObject({
      command: 'Décaler de 3 croches plus tard',
      summary: expect.stringMatching(/^Décalé de 3 croches plus tard \(Flûte, mesures? 1/),
    })
    outcome = runManualCommand(outcome.state, { kind: 'nudge', direction: -1, value: '16th' }, outcome.selection!)
    expect(outcome.state.entries.at(-1)?.command).toBe('Décaler de 5 doubles croches plus tard')
    expect(outcome.state.undoStack).toHaveLength(1)
    expect(parseProject(serializeProject(outcome.state, 'p')).session.entries.at(-1)?.nudgeRun?.net).toBe(10)
    // Another mode: a new step.
    const other = runManualCommand(
      outcome.state,
      { kind: 'nudge', direction: -1, value: 'quarter', mode: 'insert' },
      outcome.selection!,
    )
    expect(other.state.entries.at(-1)?.command).toBe('Décaler d’une noire plus tôt (en insérant)')
    expect(other.state.undoStack).toHaveLength(2)
    expect(undo(outcome.state).score).toEqual(state.score)

    // Too early: a French reason, nothing changed.
    const failed = runManualCommand(state, { kind: 'nudge', direction: -1, value: 'half' }, { kind: 'notes', ids: [g] })
    expect(failed.state.entries.at(-1)).toMatchObject({ status: 'failed' })
    expect(failed.state.entries.at(-1)?.summary).toMatch(/trop près du début/)
    expect(failed.state.score).toEqual(state.score)
  })

  it('makes and removes tuplets, any ratio, each as one step', () => {
    expect(manualLabel({ kind: 'tuplet', actual: 3, normal: 2 })).toBe('Triolet 3:2')
    expect(manualLabel({ kind: 'tuplet', actual: 11, normal: 8, mode: 'insert' })).toBe('N-olet 11:8 (en insérant)')
    expect(manualLabel({ kind: 'untuplet' })).toBe('Retirer le n-olet')
    let state = start()
    const [g] = headIds(state.score, 0)
    let outcome = runManualCommand(state, { kind: 'tuplet', actual: 3, normal: 2 }, { kind: 'notes', ids: [g] })
    state = outcome.state
    expect(state.entries.at(-1)).toMatchObject({
      command: 'Triolet 3:2',
      status: 'done',
      summary: 'Triolet 3:2 : la note suivie de silences (Flûte, mesure 1)',
    })
    expect(outcome.selection).toEqual({ kind: 'notes', ids: [g] })
    expect(selectionDurationInfo(state.score, { kind: 'notes', ids: [g] }).tuplet).toEqual({ actual: 3, normal: 2 })

    outcome = runManualCommand(state, { kind: 'untuplet' }, { kind: 'notes', ids: [g] })
    state = outcome.state
    expect(state.entries.at(-1)).toMatchObject({
      command: 'Retirer le n-olet',
      summary: 'N-olet retiré (Flûte, mesure 1) ; ce qui suivait est écrasé',
    })
    expect(selectionDurationInfo(state.score, { kind: 'notes', ids: [g] }).tuplet).toBeUndefined()

    // Two quarters do not make a quintuplet: the reason, nothing changed.
    state = start()
    const [, f, eb] = headIds(state.score, 0)
    outcome = runManualCommand(state, { kind: 'tuplet', actual: 5, normal: 4 }, { kind: 'notes', ids: [f, eb] })
    expect(outcome.state.entries.at(-1)).toMatchObject({ status: 'failed' })
    expect(outcome.state.entries.at(-1)!.summary).toMatch(/il faut 5 noires/)
    expect(outcome.state.score).toBe(state.score)
    expect(canUndo(outcome.state)).toBe(false)
  })

  it('ties and unties, named by what it did', () => {
    let state = start()
    const [g, f] = headIds(state.score, 0)
    let outcome = runManualCommand(state, { kind: 'pitch', by: 'octave', direction: 1 }, { kind: 'notes', ids: [f] })
    outcome = runManualCommand(outcome.state, { kind: 'tie' }, { kind: 'notes', ids: [g] })
    expect(outcome.state.entries.at(-1)).toMatchObject({
      status: 'failed',
      summary: expect.stringMatching(/Rien à lier/),
    })

    // G5 then G5 (the second note moved): they tie.
    state = start()
    const ids = headIds(state.score, 0)
    outcome = runManualCommand(state, { kind: 'pitch', by: 'semitone', direction: 1 }, { kind: 'notes', ids: [ids[1]] })
    outcome = runManualCommand(
      outcome.state,
      { kind: 'pitch', by: 'semitone', direction: 1 },
      { kind: 'notes', ids: [ids[1]] },
    )
    const selection: UISelection = { kind: 'notes', ids: ids.slice(0, 2) }
    expect(selectionDurationInfo(outcome.state.score, selection).tied).toBe(false)
    outcome = runManualCommand(outcome.state, { kind: 'tie' }, selection)
    expect(outcome.state.entries.at(-1)).toMatchObject({ command: 'Lier', summary: 'Lié (Flûte, mesure 1)' })
    expect(selectionDurationInfo(outcome.state.score, selection).tied).toBe(true)
    outcome = runManualCommand(outcome.state, { kind: 'tie' }, selection)
    expect(outcome.state.entries.at(-1)).toMatchObject({ command: 'Délier', summary: 'Délié (Flûte, mesure 1)' })
    state = undo(outcome.state)
    expect(selectionDurationInfo(state.score, selection).tied).toBe(true)
  })

  it('moves notes to the other hand of the piano, as one step', () => {
    const score = createEmptyScore()
    addStaff(score, { instrument: 'piano' })
    setKeyTime(score, { key: { tonic: 'C', mode: 'major' }, time: { beats: 4, beatType: 4 } })
    insertNotes(score, {
      staff: score.staves[0].id,
      measure: 1,
      notes: [{ chord: ['C3', 'C5'], duration: 'whole' }],
    })
    const state = newSession(score)
    const [c3] = headIds(state.score, 0)
    const selection: UISelection = { kind: 'notes', ids: [c3] }
    expect(selectionDurationInfo(state.score, selection).otherHand).toBe('gauche')
    // Not up from the right hand: a failed entry, the score unchanged.
    const refused = runManualCommand(state, { kind: 'hand', direction: -1 }, selection)
    expect(refused.state.entries.at(-1)).toMatchObject({
      status: 'failed',
      summary: expect.stringContaining('déjà à la main droite'),
    })
    expect(refused.state.score).toBe(state.score)
    const outcome = runManualCommand(state, { kind: 'hand', direction: 1 }, selection)
    expect(outcome.state.entries.at(-1)).toMatchObject({
      command: 'Passer à la main gauche',
      status: 'done',
      summary: '1 note à la main gauche (Piano main gauche, mesure 1)',
    })
    expect(headIds(outcome.state.score, 1)).toEqual([c3])
    expect(selectionDurationInfo(outcome.state.score, outcome.selection!).otherHand).toBe('droite')
    expect(canUndo(outcome.state)).toBe(true)
    expect(headIds(undo(outcome.state).score, 0)).toContain(c3)
  })

  it('moves notes to another voice, splits and merges stems, each as one step', () => {
    let state = start()
    // A chord on the cello: C3 Eb3 G3 in a half note.
    const score = structuredClone(state.score)
    insertNotes(score, { staff: 'cello', measure: 1, notes: [{ chord: ['C3', 'Eb3', 'G3'], duration: 'half' }] })
    state = newSession(score)
    const chord = headIds(state.score, 1)
    let outcome = runManualCommand(state, { kind: 'split' }, { kind: 'notes', ids: [chord[0]] })
    // One head chosen: it goes to voice 2.
    expect(outcome.state.entries.at(-1)).toMatchObject({
      command: 'Séparer les hampes',
      status: 'done',
      summary: 'Hampes séparées : 1 note en voix suivante (Violoncelles, mesure 1)',
    })
    expect(outcome.selection).toEqual({ kind: 'notes', ids: [chord[0]] })
    expect(selectionDurationInfo(outcome.state.score, outcome.selection!).voices).toEqual([2])
    outcome = runManualCommand(outcome.state, { kind: 'merge' }, outcome.selection!)
    expect(outcome.state.entries.at(-1)).toMatchObject({
      command: 'Fusionner les hampes',
      summary: 'Hampes fusionnées : 1 note en accords (Violoncelles, mesure 1)',
    })
    expect(outcome.state.score.staves[1].measures[0].extraVoices).toBeUndefined()
    // The flute's F5 to voice 2, then back by undo.
    const [, f] = headIds(outcome.state.score, 0)
    outcome = runManualCommand(outcome.state, { kind: 'voice', voice: 2 }, { kind: 'notes', ids: [f] })
    expect(outcome.state.entries.at(-1)).toMatchObject({
      command: 'Passer en voix 2',
      summary: '1 note en voix 2 (Flûte, mesure 1)',
    })
    expect(outcome.state.score.staves[0].measures[0].extraVoices).toHaveLength(1)
    expect(undo(outcome.state).score.staves[0].measures[0].extraVoices).toBeUndefined()
    // Already there: a failed entry, in French.
    outcome = runManualCommand(outcome.state, { kind: 'voice', voice: 2 }, { kind: 'notes', ids: [f] })
    expect(outcome.state.entries.at(-1)).toMatchObject({
      status: 'failed',
      summary: 'Les notes choisies sont déjà dans la voix 2.',
    })
  })

  it('hides the rests of the selection and shows them again, each as one step', () => {
    let state = start()
    const score = structuredClone(state.score)
    // Voice 2 of the flute, measure 1: a quarter rest, then a C5 for three beats.
    insertNotes(score, {
      staff: 'flute',
      measure: 1,
      voice: 2,
      notes: [
        { rest: true, duration: 'quarter' },
        { pitch: 'C5', duration: 'half', dots: 1 },
      ],
    })
    state = newSession(score)
    const range: UISelection = { kind: 'range', staffId: state.score.staves[0].id, from: 1, to: 1 }
    expect(selectionDurationInfo(state.score, range).hiddenRests).toBe(false)
    let outcome = runManualCommand(state, { kind: 'hide' }, range)
    expect(outcome.state.entries.at(-1)).toMatchObject({
      command: 'Cacher les silences',
      status: 'done',
      summary: '1 silence caché (Flûte, mesure 1)',
    })
    expect(selectionDurationInfo(outcome.state.score, range).hiddenRests).toBe(true)
    outcome = runManualCommand(outcome.state, { kind: 'hide' }, range)
    expect(outcome.state.entries.at(-1)).toMatchObject({
      command: 'Montrer les silences',
      summary: '1 silence montré (Flûte, mesure 1)',
    })
    expect(undo(outcome.state).score.staves[0].measures[0].extraVoices![0][0]).toMatchObject({ hidden: true })
    // Notes only: nothing to hide.
    const [f] = headIds(outcome.state.score, 0)
    outcome = runManualCommand(outcome.state, { kind: 'hide' }, { kind: 'notes', ids: [f] })
    expect(outcome.state.entries.at(-1)).toMatchObject({
      status: 'failed',
      summary: 'La sélection ne contient aucun silence.',
    })
  })
})

describe('chord symbols from the menu', () => {
  it('names the chords of the whole score, writes those of the form, erases them, each an undo step', () => {
    let state = start()
    const range: UISelection = { kind: 'range', staffId: state.score.staves[0].id, from: 1, to: 1 }
    const info = selectionDurationInfo(state.score, range).chords!
    expect(info).toMatchObject({ staff: 'Flûte', any: false, byNotes: false })
    expect(info.rows[0].measure).toBe(1)
    expect(info.rows[0].slots.map((slot) => [slot.beat, slot.text])).toEqual([
      ['1', ''],
      ['2', ''],
      ['3', ''],
      ['4', ''],
    ])
    // Each beat suggests the chords its notes make: G over C (C, Cm: their third is not heard), then F over C;
    // nothing for a lone note.
    expect(info.rows[0].slots[0].suggestions.standard).toEqual(['C5', 'C', 'Cm'])
    expect(info.rows[0].slots[1].suggestions.jazz[0]).toBe('Csus')
    expect(info.rows[0].slots[2].suggestions.standard).toEqual([])
    // What « Trouver » proposes in the form: by measure on beat 1, by half measure on beats 1 and 3.
    expect(info.rows[0].slots[0].found?.measure?.jazz[0]).toBe('C-')
    expect(info.rows[0].slots[1].found?.measure).toBeUndefined()
    expect(info.rows[0].slots[2].found?.half).toBeDefined()

    // Flute G F Eb D over a cello C: C minor, written the jazz way.
    state = runManualCommand(state, { kind: 'chords-detect', grid: 'measure', style: 'jazz' }, range).state
    expect(state.entries.at(-1)).toMatchObject({ command: 'Trouver les accords par mesure', status: 'done' })
    // The other readings are offered: the D and the F could make a C-(add9), a G7sus over C or a Csus (not
    // a C-9: no B♭ is heard).
    expect(state.entries.at(-1)!.summary).toBe(
      'Accords trouvés de toutes les portées : C- (m. 1, ou C-(add9), ou G7sus/C, ou Csus)',
    )
    expect(state.score.staves[0].measures[0].chords?.map((chord) => chord.text)).toEqual(['-'])

    state = runManualCommand(
      state,
      {
        kind: 'chords-set',
        chords: [
          { measure: 1, beat: 1, symbol: 'A7' },
          { measure: 1, beat: 3, symbol: 'C-' },
        ],
      },
      range,
    ).state
    expect(state.entries.at(-1)!.summary).toBe('Accords : A7 (m. 1), C- (m. 1, temps 3) (Flûte)')
    // With the notes rewritten: under B7 the flute's E♭ becomes D♯; G, F, D and the cello's C are not B7's
    // tones under these names and stay.
    const respelled = runManualCommand(
      state,
      { kind: 'chords-set', chords: [{ measure: 1, symbol: 'B7' }], respell: true },
      range,
    ).state
    expect(respelled.entries.at(-1)).toMatchObject({ command: 'Écrire les accords et réécrire les notes' })
    expect(respelled.entries.at(-1)!.summary).toBe('Accords : B7 (m. 1) (Flûte) ; 1 note réécrite selon les accords')
    // The chord form's preview: the same change on a copy, the score left as it was.
    const before = JSON.stringify(state.score)
    const preview = previewChords(
      state.score,
      { kind: 'chords-set', chords: [{ measure: 1, symbol: 'B7' }], respell: true },
      range,
    )
    expect(JSON.stringify(preview!.score)).toBe(JSON.stringify(respelled.score))
    expect(preview!.changedIds).toEqual(respelled.lastChangedIds)
    expect(JSON.stringify(state.score)).toBe(before)
    expect(
      previewChords(state.score, { kind: 'chords-set', chords: [{ measure: 1, symbol: 'Hm' }] }, range),
    ).toBeUndefined()
    // A symbol's suggestions cover the notes up to the next symbol.
    const slots = selectionDurationInfo(state.score, range).chords!.rows[0].slots
    expect(slots[0].suggestions.standard).toEqual(['Csus4'])
    expect(slots.map((slot) => slot.text)).toEqual(['A7', '', 'C-', ''])

    state = runManualCommand(state, { kind: 'chords-clear' }, range).state
    expect(state.score.staves[0].measures[0].chords).toBeUndefined()
    state = undo(state)
    expect(state.score.staves[0].measures[0].chords).toHaveLength(2)
  })

  it('names the chord of the selected notes, above the top staff, and explains what it cannot read', () => {
    let state = start()
    const cello = headIds(state.score, 1)
    const notes: UISelection = { kind: 'notes', ids: [cello[0], ...headIds(state.score, 0).slice(0, 2)] }
    expect(selectionDurationInfo(state.score, notes).chords).toMatchObject({ staff: 'Flûte', byNotes: true })
    state = runManualCommand(state, { kind: 'chords-detect', grid: 'beat', style: 'standard' }, notes).state
    expect(state.entries.at(-1)!.summary).toMatch(/^Accords trouvés des notes choisies : Csus4 \(m\. 1\)$/)
    const failed = runManualCommand(state, { kind: 'chords-set', chords: [{ measure: 1, symbol: 'Hm' }] }, notes)
    expect(failed.state.entries.at(-1)).toMatchObject({ status: 'failed' })
    expect(failed.state.entries.at(-1)!.summary).toMatch(/commence par une note/)
  })
})

describe('copy, cut and paste', () => {
  const notes = (...ids: string[]): UISelection => ({ kind: 'notes', ids })

  it('copies without touching the score or the history, then pastes as one undoable step', () => {
    const state = start()
    const [g, f] = headIds(state.score, 0)
    const copied = runManualCommand(state, { kind: 'copy' }, notes(g, f))
    expect(copied.state).toBe(state)
    expect(copied.notice).toBe('Copié : 2 notes (Flûte, mesure 1). Choisissez où coller.')
    const [c] = headIds(state.score, 1)
    const pasted = runManualCommand(state, { kind: 'paste' }, notes(c), copied.clipboard)
    expect(pasted.state.entries.at(-1)).toMatchObject({
      kind: 'manual',
      status: 'done',
      command: 'Coller',
      summary: 'Collé : 2 notes → Violoncelles, mesure 1\u00a0; ce qui était là est écrasé',
    })
    expect(pasted.state.lastChangedIds).toEqual(headIds(pasted.state.score, 1).slice(0, 2))
    expect(pasted.selection).toEqual(notes(...headIds(pasted.state.score, 1).slice(0, 2)))
    expect(undo(pasted.state).score).toEqual(state.score)
    // The clipboard outlives the score it came from.
    const other = newSession(start().score)
    const range = { kind: 'range' as const, staffId: other.score.staves[1].id, from: 1, to: 1 }
    const insert = runManualCommand(other, { kind: 'paste', mode: 'insert' }, range, copied.clipboard)
    expect(insert.state.entries.at(-1)).toMatchObject({
      command: 'Coller (en insérant)',
      summary: 'Collé : 2 notes → Violoncelles, mesure 1\u00a0; la suite est décalée jusqu’au silence suivant',
    })
  })

  it('cuts to the clipboard, and selects the pasted measures', () => {
    const state = start()
    const [flute, cello] = state.score.staves.map((staff) => staff.id)
    const both: UISelection = { kind: 'range', staffId: flute, lastStaffId: cello, from: 1, to: 1 }
    const cut = runManualCommand(state, { kind: 'cut' }, both)
    expect(cut.state.entries.at(-1)).toMatchObject({
      command: 'Couper',
      summary: 'Coupé : 1 mesure (Flûte et Violoncelles), mesure 1\u00a0; silences à la place',
    })
    expect(cut.state.score.staves.every((staff) => staff.measures[0].events[0].kind === 'rest')).toBe(true)
    const back = runManualCommand(
      cut.state,
      { kind: 'paste' },
      { kind: 'range', staffId: flute, from: 1, to: 1 },
      cut.clipboard,
    )
    expect(back.selection).toEqual(both)
    expect(back.state.entries.at(-1)?.summary).toBe(
      'Collé : 1 mesure (Flûte et Violoncelles) → Flûte et Violoncelles, mesure 1',
    )
  })

  it('explains an empty clipboard, and leaves the score alone', () => {
    const state = start()
    const failed = runManualCommand(state, { kind: 'paste' }, notes(headIds(state.score, 0)[0]))
    expect(failed.state.entries.at(-1)).toMatchObject({
      status: 'failed',
      summary: expect.stringMatching(/^Rien à coller/),
    })
    expect(failed.state.score).toBe(state.score)
  })
})
