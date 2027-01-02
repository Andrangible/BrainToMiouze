import { readFileSync } from 'node:fs'
import { strFromU8, unzipSync } from 'fflate'
import { describe, expect, it, vi } from 'vitest'
import { findTool } from '../agent/tools'
import { pianoNotes } from '../audio/analyze'
import { expectsRecording } from '../audio/anticipate'
import { buildTestScore } from '../engine/fixtures/testScore'
import { createEmptyScore } from '../engine/empty'
import type { CaptureData, Score } from '../engine/model/types'
import { addStaff } from '../engine/ops/addStaff'
import { addCapture } from '../engine/ops/captures'
import { insertCapture } from '../engine/ops/insertCapture'
import { setKeyTime } from '../engine/ops/setKeyTime'
import { lastWrittenMeasure } from '../engine/scoreView'
import { parseProject } from '../project/format'
import type { UISelection } from './selection'
import { agentHistory, newSession, recordCapture, redo, type SessionEntry, type SessionState, undo } from './session'
import { suggestedCommands } from './suggest'
import { type DirectAction, frenchWarning, octaveShift, runDirect } from './transcribe'

// The long takes of the corpus take a few seconds each, more on a busy machine.
vi.setConfig({ testTimeout: 30_000 })

/** What is written, whatever the ids. */
const written = (score: Score) =>
  JSON.parse(
    JSON.stringify([score.staves, score.measures], (_key, value: unknown) =>
      typeof value === 'string' && /^[a-z]\d+$/.test(value) ? undefined : value,
    ),
  ) as unknown

const projects = new Map<string, SessionState>()
/** A debug export of André's sessions. */
function project(name: string): SessionState {
  if (!projects.has(name)) {
    const zip = readFileSync(new URL(`../../corpus-dictee/${name}.zip`, import.meta.url))
    const files = unzipSync(zip, { filter: (file) => file.name === 'projet.btm' })
    projects.set(name, parseProject(strFromU8(files['projet.btm'])).session)
  }
  return projects.get(name)!
}

interface Recorded {
  entry: SessionEntry
  /** The session as it was before the command, its take recorded. */
  before: SessionState
  /** The score with the model's choices, written by today's engine. */
  model: Score
}

/** A command of the model that wrote a take, replayed by today's engine. */
function recorded(name: string, entryId: number, id: string): Recorded {
  const session = project(name)
  const entry = session.entries.find((one) => one.id === entryId)!
  // A failed command has no snapshot: the next one starts from the same score.
  const snapshot = session.undoStack.find((one) => one.entryId >= entryId)!
  const score = structuredClone(snapshot.before)
  const capture = session.score.captures!.find((one) => one.id === id)!
  // Recorded during the command: not in the score before it.
  if (!score.captures?.some((one) => one.id === id)) score.captures = [...(score.captures ?? []), capture]
  const model = structuredClone(score)
  for (const call of entry.calls) {
    if (!call.ok || !/^(add_staff|set_key_time|insert_capture|apply_rhythm)$/.test(call.name)) continue
    findTool(call.name)!.run(model, call.input as never)
  }
  return { entry, before: { ...newSession(score), nextEntryId: 100 }, model }
}

const range = (staffId: string, from: number, to = from): UISelection => ({ kind: 'range', staffId, from, to })

async function direct(
  state: SessionState,
  action: DirectAction,
  { selection, answers = [] }: { selection?: UISelection; answers?: (string | undefined)[] } = {},
) {
  const asked: { question: string; choices: string[] }[] = []
  const outcome = await runDirect(state, 'Transcris', action, {
    selection,
    askUser: async (question, choices) => {
      asked.push({ question, choices })
      return answers[asked.length - 1]
    },
  })
  const next = 'state' in outcome ? outcome.state : undefined
  const entry = next?.entries.at(-1)
  const call = (name: string) => entry?.calls.find((one) => one.name === name)?.input
  return { outcome, asked, state: next!, entry: entry!, call }
}
const take = (...captures: string[]): DirectAction => ({ kind: 'transcribe', captures })

describe('the rules against the choices of the model, on the takes of 7 to 13 Dec. 2026', () => {
  // What the command said (a staff, a measure) is the selection here: the button has no other instructions.
  it.each([
    ['202612070224', 11, 'c1', 'p10', 18],
    ['202612070224', 12, 'c2', 'p4', 5],
    ['202612070224', 14, 'c3', 'p1', 6],
    ['202612070224', 20, 'c6', 'p4', 7],
    ['202612070224', 22, 'c8', 'p7', 12],
    ['202612071309', 23, 'c9', 'p1', 8],
  ])('%s, command %i: writes %s on %s from measure %i as the model did', async (name, entryId, id, staff, measure) => {
    const { before, model } = recorded(`braintomiouze-debug-${name}`, entryId, id)
    const last = before.score.measures.length
    const { state, asked } = await direct(before, take(id), { selection: range(staff, Math.min(measure, last)) })
    expect(asked).toEqual([])
    expect(written(state.score)).toEqual(written(model))
  })

  it.each([
    ['202612100324', 2],
    ['202612100359', 2],
    ['202612101801', 2],
    ['202612111440', 3],
  ])('%s, command %i: a keyboard take on a piano, as the model did', async (name, entryId) => {
    const { before, model } = recorded(`braintomiouze-debug-${name}`, entryId, 'c1')
    const { state, asked } = await direct(before, take('c1'))
    expect(asked).toEqual([])
    expect(written(state.score)).toEqual(written(model))
  })

  it('13 Dec.: asks the time, and with the same answer writes what the model did', async () => {
    const { before, model, entry } = recorded('2026-12-13/braintomiouze-debug-202612131552', 2, 'c1')
    const [question] = entry.questions
    const { state, asked, call } = await direct(before, take('c1'), { answers: [question.answer] })
    expect(asked[0].choices).toEqual(question.choices)
    expect(call('insert_capture')).toMatchObject({ chords: 'split', tempo: 69 })
    expect(written(state.score)).toEqual(written(model))
  })

  it('12 Dec., Chopin: where the model wrote 4/4 without asking, asks, and passes the tempo of the answer', async () => {
    const { before, entry } = recorded('braintomiouze-debug-202612121815', 2, 'c1')
    expect(entry.calls.find((call) => call.name === 'set_key_time')!.input).toMatchObject({ time: { beats: 4 } })
    const { state, asked, call } = await direct(before, take('c1'), { answers: ['Piano', '3/4 (noire ≈ 46)'] })
    expect(asked.map(({ choices }) => choices[0])).toEqual(['Piano', '4/4 (noire ≈ 93)'])
    expect(asked[1].choices).toEqual([
      '4/4 (noire ≈ 93)',
      '3/4 (noire ≈ 93)',
      '3/4 (noire ≈ 46)',
      '6/8 (noire pointée ≈ 31)',
    ])
    expect(call('set_key_time')).toEqual({
      key: { tonic: 'B', mode: 'minor' },
      time: { beats: 3, beat_type: 4 },
    })
    expect(call('insert_capture')).toMatchObject({ tempo: 46 })
    // Nine measures of the prelude in the 37 s played (`prelude-take-notes.json`), and the last one begun.
    expect(state.score.measures).toHaveLength(10)
  })

  it('10 Dec., c2: a count-in, so no question and no tempo, which would change the score', async () => {
    const { before, entry } = recorded('braintomiouze-debug-202612100130', 3, 'c2')
    const { state, asked, call } = await direct(before, take('c2'))
    expect(asked).toEqual([])
    expect(entry.calls.find((one) => one.name === 'insert_capture')!.input).not.toHaveProperty('tempo')
    expect(call('insert_capture')).not.toHaveProperty('tempo')
    // The model did not set the key yet (no likely key in the view of 10 Dec.).
    expect(call('set_key_time')).toEqual({ key: { tonic: 'Eb', mode: 'major' } })
    const withTempo = structuredClone(before.score)
    setKeyTime(withTempo, { key: { tonic: 'Eb', mode: 'major' } })
    const { staff } = addStaff(withTempo, { instrument: 'piano' })
    insertCapture(withTempo, {
      capture: 'c2',
      staff: staff.id,
      measure: 1,
      grid: 'auto',
      keep: 'both',
      chords: 'split',
      tempo: 61,
    })
    expect(written(withTempo)).not.toEqual(written(state.score))
  })

  it('10 Dec., c1: shared between the hands, where the model wrote the take twice and lost the inner notes', async () => {
    const { before, entry } = recorded('braintomiouze-debug-202612100130', 2, 'c1')
    expect(entry.calls.filter((call) => call.ok && call.name === 'insert_capture')).toHaveLength(2)
    const { entry: done, call } = await direct(before, take('c1'))
    expect(done.calls.filter((one) => one.name === 'insert_capture')).toHaveLength(1)
    expect(call('insert_capture')).toMatchObject({ staff: 'p1', chords: 'split' })
  })

  it('7 Dec., c7: every note, where the model kept the top ones and a tempo over the count-in', async () => {
    const { entry, before } = (() => {
      const session = project('braintomiouze-debug-202612070224')
      const entry = session.entries.find((one) => one.id === 21)!
      const score = structuredClone(session.undoStack.find((one) => one.entryId === 21)!.before)
      score.captures = [...(score.captures ?? []), session.score.captures!.find((one) => one.id === 'c7')!]
      return { entry, before: newSession(score) }
    })()
    expect(entry.calls.find((call) => call.ok && call.name === 'insert_capture')!.input).toMatchObject({
      tempo: 90,
      voice: 'top',
    })
    const { call } = await direct(before, take('c7'), { selection: range('p7', 10) })
    expect(call('insert_capture')).toEqual({
      capture: 'c7',
      staff: 'p7',
      measure: 10,
      grid: 'auto',
      keep: 'both',
      chords: 'split',
    })
  })

  it('applies a tapped rhythm to the measures selected as the model did', async () => {
    const { before, model } = recorded('braintomiouze-debug-202612080242', 31, 'c10')
    const { state } = await direct(before, { kind: 'rhythm', capture: 'c10' }, { selection: range('p1', 8, 12) })
    expect(written(state.score)).toEqual(written(model))
  })
})

describe('a later take', () => {
  it('21 Dec., a waltz heard by the microphone: a clear 3/4, without a question but the instrument', async () => {
    const fixture = JSON.parse(readFileSync(new URL('../audio/fixtures/oaf-waltz.json', import.meta.url), 'utf8')) as {
      duration: number
      notes: number[][]
    }
    const notes = pianoNotes(
      fixture.notes.map(([midi, start, duration, velocity, onset]) => ({ midi, start, duration, velocity, onset })),
    )
    const before = recordCapture(newSession(), { kind: 'notes', duration: fixture.duration, notes })
    const { asked, entry, call } = await direct(before, take('c1'), { answers: ['Piano'] })
    expect(asked.map(({ question }) => question)).toEqual(['Pour quel instrument transcrire cette prise ?'])
    expect(call('set_key_time')).toEqual({ key: { tonic: 'E', mode: 'minor' }, time: { beats: 3, beat_type: 4 } })
    expect(entry.summary).toContain('Armure probable : mi mineur. Mesure : 3/4.')
  })
})

/** Single notes, one every `step` seconds. */
const melody = (midis: number[], patch: Partial<CaptureData> = {}, step = 0.5): CaptureData => ({
  kind: 'notes',
  duration: midis.length * step,
  notes: midis.map((midi, i) => ({ midi, start: i * step, duration: step * 0.95, confidence: 1 })),
  ...patch,
})
const SCALE = [60, 62, 64, 65, 67, 69, 71, 72]
const keyboard = { midi: { from: 'keyboard' as const } }
const withStaves = (...instruments: string[]) => {
  const score = createEmptyScore()
  for (const instrument of instruments) addStaff(score, { instrument })
  return newSession(score)
}

describe('where a take is written', () => {
  it('asks between several staves, a piano being one choice, and writes after the last measure written', async () => {
    const before = recordCapture(newSession(buildTestScore()), melody(SCALE))
    const { asked, state, entry, call } = await direct(before, take('c1'), { answers: ['la flûte'] })
    expect(asked).toHaveLength(1)
    expect(asked[0].choices).toContain('Piano')
    expect(asked[0].choices.join()).not.toMatch(/main/)
    const flute = before.score.staves.find((staff) => staff.instrument === 'flute')!
    expect(call('insert_capture')).toMatchObject({ staff: flute.id, measure: lastWrittenMeasure(flute) + 1 })
    // A score with notes keeps its key and its time.
    expect(call('set_key_time')).toBeUndefined()
    expect(entry.questions[0].answer).toBe('la flûte')
    expect(state.undoStack).toHaveLength(before.undoStack.length + 1)
  })

  it('writes on the only staff without asking, all the notes of its chords', async () => {
    const before = recordCapture(withStaves('flute'), {
      ...melody(SCALE.map((midi) => midi + 12)),
      notes: [72, 76, 79].map((midi) => ({ midi, start: 0, duration: 1, confidence: 1 })),
    })
    const { asked, state, call } = await direct(before, take('c1'))
    expect(asked).toEqual([])
    expect(call('insert_capture')).not.toHaveProperty('chords')
    const [first] = state.score.staves[0].measures[0].events
    expect(first).toMatchObject({ kind: 'note' })
    expect(first.kind === 'note' && first.heads).toHaveLength(3)
  })

  it('starts at the note selected, at its beat', async () => {
    const before = recordCapture(newSession(buildTestScore()), melody(SCALE, {}, 0.25))
    const staff = before.score.staves[0]
    const index = staff.measures.findIndex((measure) => measure.events.length > 1 && measure.events[0].kind === 'note')
    const event = staff.measures[index].events[1]
    const id = event.kind === 'note' ? event.heads[0].id : event.id
    const { call } = await direct(before, take('c1'), { selection: { kind: 'notes', ids: [id] } })
    const input = call('insert_capture') as { staff: string; measure: number; beat?: number }
    expect(input).toMatchObject({ staff: staff.id, measure: index + 1 })
    expect(input.beat).toBeGreaterThan(1)
  })

  it('keeps to the hand selected when the other one has music there', async () => {
    const empty = withStaves('piano')
    const [right, left] = empty.score.staves
    const first = recordCapture(empty, melody([36, 38, 40, 41, 43, 45, 47, 48], { ...keyboard }))
    const { state } = await direct(first, take('c1'))
    expect(lastWrittenMeasure(left)).toBe(0)
    const bass = JSON.stringify(state.score.staves[1].measures)
    const again = recordCapture(state, melody([48, 64, 50, 65, 52, 67, 53, 69], keyboard))
    const { state: done, call, entry } = await direct(again, take('c2'), { selection: range(right.id, 1) })
    expect(call('insert_capture')).toMatchObject({ staff: right.id })
    expect(call('insert_capture')).not.toHaveProperty('chords')
    expect(JSON.stringify(done.score.staves[1].measures)).toBe(bass)
    expect(entry.summary).toContain('Piano main droite')
  })

  it('says when notes were written over', async () => {
    const first = (await direct(recordCapture(withStaves('violin'), melody(SCALE)), take('c1'))).state
    const again = recordCapture(first, melody(SCALE.map((midi) => midi + 2)))
    const { entry } = await direct(again, take('c2'), { selection: range(first.score.staves[0].id, 1) })
    expect(entry.summary).toMatch(/\d+ notes déjà écrites remplacées/)
  })
})

describe('key and time', () => {
  const waltz = (() => {
    const notes = Array.from({ length: 36 }, (_, i) => ({
      midi: i % 3 === 0 ? [36, 43, 41, 36][(i / 3) % 4] : [64, 65, 67][i % 3],
      start: i * 0.43,
      duration: 0.4,
      confidence: 1,
    }))
    return { kind: 'notes', duration: 16, notes, ...keyboard } satisfies CaptureData
  })()

  it('keeps a key and a time the person has set on an empty score', async () => {
    const before = withStaves('piano')
    setKeyTime(before.score, { key: { tonic: 'D', mode: 'minor' }, time: { beats: 6, beatType: 8 } })
    const { state, asked } = await direct(recordCapture(before, waltz), take('c1'))
    expect(asked.length).toBeLessThanOrEqual(1)
    expect(state.score.measures[0]).toMatchObject({
      key: { fifths: -1, mode: 'minor' },
      time: { beats: 6, beatType: 8 },
    })
  })
})

describe('a melody out of the range of its instrument', () => {
  const shift = (instrument: string, midis: number[]) => {
    const score = createEmptyScore()
    const { staff } = addStaff(score, { instrument })
    return octaveShift(addCapture(score, melody(midis)), staff)
  }

  it('goes up or down by octaves, and stays as played when it fits or for a stray note', () => {
    // Around C3.
    const low = SCALE.map((midi) => midi - 17)
    expect(shift('flute', low)).toBe(2)
    expect(shift('cello', low)).toBe(0)
    expect(shift('piano', low)).toBe(0)
    expect(
      shift(
        'contrabass',
        SCALE.map((midi) => midi + 24),
      ),
    ).toBeLessThan(0)
    expect(shift('flute', [...SCALE.map((midi) => midi + 12), 40])).toBe(0)
  })
})

describe('tracks of a MIDI file', () => {
  const track = (name: string, midis: number[]): CaptureData =>
    melody(midis, {
      click: { qpm: 120, downbeat: 0 },
      midi: { from: 'file', name: `valse pour piano · ${name}`, time: { beats: 3, beatType: 4 } },
    })
  const high = SCALE.map((midi) => midi + 12)
  const low = SCALE.map((midi) => midi - 12)

  it('writes each on its instrument, two piano tracks on the two staves', async () => {
    const before = recordCapture(newSession(), [track('Flûte', high), track('Piano', low), track('Piano', SCALE)])
    const { state, asked, entry } = await direct(before, take('c1', 'c2', 'c3'))
    expect(asked).toEqual([])
    expect(state.score.staves.map((staff) => staff.name)).toEqual(['Flûte', 'Piano main droite', 'Piano main gauche'])
    expect(state.score.staves.map(lastWrittenMeasure)).toEqual([3, 3, 3])
    expect(state.score.measures[0].time).toEqual({ beats: 3, beatType: 4 })
    const captures = entry.calls.filter((call) => call.name === 'insert_capture').map((call) => call.input)
    expect(captures).toMatchObject([
      { capture: 'c1', staff: state.score.staves[0].id },
      { capture: 'c2', staff: state.score.staves[2].id },
      { capture: 'c3', staff: state.score.staves[1].id },
    ])
    expect(state.undoStack).toHaveLength(before.undoStack.length + 1)
  })

  it('leaves the others to the model: unknown names, staves already there, performances', async () => {
    const unknown = recordCapture(newSession(), [track('Flûte', high), track('piste 2', low)])
    const staves = recordCapture(withStaves('flute'), [track('Flûte', high), track('Violons', SCALE)])
    const played = recordCapture(newSession(), [melody(high, keyboard), melody(low, keyboard)])
    for (const state of [unknown, staves, played])
      expect((await direct(state, take('c1', 'c2'))).outcome).toEqual({ model: 'Transcris' })
  })
})

describe('what stays for the model, and what is stopped', () => {
  it('sends an answer in other words to the model with the command, without opening the microphone', async () => {
    const before = recordCapture(newSession(buildTestScore()), melody(SCALE))
    const { outcome } = await direct(before, take('c1'), { answers: ['à la flûte en croches mesure 5'] })
    expect(outcome).toEqual({ model: 'Transcris : à la flûte en croches mesure 5' })
    const command = 'Transcris la prise c1 : à la flûte en croches mesure 5'
    expect(expectsRecording(command, { hasSelection: false, justRecorded: true })).toBe(false)
  })

  it('leaves a rhythm the engine refuses to the model', async () => {
    const before = recordCapture(withStaves('flute'), { ...melody(SCALE), kind: 'rhythm', notes: [] })
    const selection = range(before.score.staves[0].id, 1)
    const { outcome } = await direct(before, { kind: 'rhythm', capture: 'c1' }, { selection })
    expect(outcome).toEqual({ model: 'Transcris' })
  })

  it('changes nothing when the question is ignored, and offers to transcribe again', async () => {
    const before = recordCapture(newSession(buildTestScore()), melody(SCALE))
    const { state, entry } = await direct(before, take('c1'), { answers: [undefined] })
    expect(entry).toMatchObject({ status: 'failed', summary: 'Aucune portée choisie : rien n’a changé.', calls: [] })
    expect(state.score).toBe(before.score)
    expect(state.undoStack).toBe(before.undoStack)
    expect(suggestedCommands(state).map(({ label }) => label)).toEqual(['Transcrire'])
  })
})

describe('after a transcription', () => {
  it('is undone at once, offers the next commands, and tells the model how the take was written', async () => {
    const before = recordCapture(newSession(), melody(SCALE, keyboard))
    const [suggestion] = suggestedCommands(before)
    const { state, entry } = await direct(before, suggestion.direct!)
    expect(entry).toMatchObject({ kind: 'manual', status: 'done' })
    expect(state.lastChangedIds.length).toBeGreaterThan(0)
    expect(suggestedCommands(state).map(({ label }) => label)).toEqual(['Corriger le rythme', 'Trouver les accords'])
    expect(suggestedCommands(state).every(({ direct }) => !direct)).toBe(true)
    expect(agentHistory(state).at(-1)!.command).toContain('insert_capture {"capture":"c1","staff":"p1"')
    const undone = undo(state)
    expect(undone.score).toEqual(before.score)
    expect(undone.score.staves).toEqual([])
    expect(suggestedCommands(undone).map(({ label }) => label)).toEqual(['Transcrire'])
    expect(redo(undone).score).toEqual(state.score)
  })

  it('gives the warnings of the engine in French', async () => {
    expect(frenchWarning('c1 note 3 (F#4 at 1.98 s) is uncertain: it may be G4')).toBe(
      'c1, note 3 (fa♯4, à 1,98 s) incertaine : peut-être sol4',
    )
    expect(frenchWarning('something new')).toBe('something new')
    for (const [name, entryId, id] of [
      ['braintomiouze-debug-202612100130', 3, 'c2'],
      ['braintomiouze-debug-202612121815', 2, 'c1'],
      ['2026-12-13/braintomiouze-debug-202612131552', 2, 'c1'],
    ] as const) {
      const { before } = recorded(name, entryId, id)
      const { entry } = await direct(before, take(id), { answers: name.includes('1815') ? ['Piano'] : [] })
      expect(entry.status).toBe('done')
      for (const warning of entry.warnings)
        expect(warning).not.toMatch(/\b(note \d+ \(.* at|was|written|uncertain|may)\b/)
    }
  })
})
