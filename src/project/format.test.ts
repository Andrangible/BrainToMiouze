import { describe, expect, it } from 'vitest'
import { ScriptedProvider } from '../agent/providers/scripted'
import { captureView } from '../engine/captureView'
import { buildTestScore } from '../engine/fixtures/testScore'
import { newSession, recordCapture, runSessionCommand, undo } from '../session/session'
import { fileBaseName, parseProject, ProjectError, serializeProject } from './format'

async function editedSession() {
  const provider = () =>
    new ScriptedProvider([
      {
        toolCalls: [
          { name: 'insert_notes', input: { staff: 'p1', measure: 1, notes: [{ pitch: 'C5', duration: 'whole' }] } },
        ],
      },
      { text: 'Do5 écrit.' },
    ])
  const first = await runSessionCommand(newSession(buildTestScore()), 'Flûte : do5', { provider })
  return undo(await runSessionCommand(first, 'Encore', { provider }))
}

describe('project file', () => {
  it('saves and opens the whole session: score, history, undo and redo', async () => {
    const session = await editedSession()
    expect(session.undoStack.length).toBe(1)
    expect(session.redoStack.length).toBe(1)
    const text = serializeProject(session, 'proj-1', new Date('2026-11-28T12:00:00Z'))
    const opened = parseProject(text)
    expect(opened).toEqual({ id: 'proj-1', savedAt: '2026-11-28T12:00:00.000Z', session })
  })

  it('refuses files that are not projects, with a message for the user', () => {
    expect(() => parseProject('<score-partwise/>')).toThrow(ProjectError)
    expect(() => parseProject('{"hello": 1}')).toThrow('n’est pas un projet BrainToMiouze')
    const text = serializeProject(newSession(buildTestScore()), 'p')
    expect(() => parseProject(text.replace('"version": 8', '"version": 99'))).toThrow('version plus récente')
  })

  it('opens version 1 to 7 files (before manual commands, several voices, MIDI captures, chord symbols, barlines, hidden names, the jazz double bass)', () => {
    const session = newSession(buildTestScore())
    for (const version of [1, 2, 3, 4, 5, 6, 7]) {
      const text = serializeProject(session, 'p').replace('"version": 8', `"version": ${version}`)
      expect(text).toContain(`"version": ${version}`)
      expect(parseProject(text).session).toEqual(session)
    }
  })

  it('checks the extra voices', () => {
    const file = JSON.parse(serializeProject(newSession(buildTestScore()), 'p'))
    const right = file.session.score.staves.find((staff: { name: string }) => staff.name === 'Piano main droite')
    expect(right.measures[2].extraVoices).toHaveLength(1)
    delete right.measures[2].extraVoices[0][1].value
    expect(() => parseProject(JSON.stringify(file))).toThrow(
      /abîmé : session\.score\.staves\.\d\.measures\.2\.extraVoices/,
    )
  })

  it('checks the chord symbols', () => {
    const file = JSON.parse(serializeProject(newSession(buildTestScore()), 'p'))
    const right = file.session.score.staves.find((staff: { name: string }) => staff.name === 'Piano main droite')
    expect(right.measures[3].chords.map((chord: { text: string }) => chord.text)).toEqual(['7', '-'])
    right.measures[3].chords[1].kind = 'mineur'
    expect(() => parseProject(JSON.stringify(file))).toThrow(/abîmé : session\.score\.staves\.\d\.measures\.3\.chords/)
  })

  it('refuses a damaged project', () => {
    const file = JSON.parse(serializeProject(newSession(buildTestScore()), 'p'))
    delete file.session.score.staves[0].measures[0].events[0].value
    expect(() => parseProject(JSON.stringify(file))).toThrow(/abîmé : session\.score\.staves\.0/)

    // Valid shape, but a measure that is not full: validateScore catches it.
    const overfull = JSON.parse(serializeProject(newSession(buildTestScore()), 'p'))
    const events = overfull.session.score.staves[0].measures[0].events
    events.push(events[0])
    expect(() => parseProject(JSON.stringify(overfull))).toThrow(/abîmé \(partition\)/)
  })

  it('names files after the title', () => {
    expect(fileBaseName('Partition de test (jalon 1)')).toBe('Partition-de-test-jalon-1')
    expect(fileBaseName('  ')).toBe('partition')
  })
})

describe('project file and audio captures', () => {
  it('keeps the recordings of the score and their history entries', () => {
    const session = recordCapture(newSession(buildTestScore()), {
      kind: 'notes',
      duration: 2.5,
      click: { qpm: 90, downbeat: 0.4 },
      notes: [
        { midi: 67, start: 0.5, duration: 0.4, confidence: 0.9 },
        { midi: 69, start: 1, duration: 0.4, confidence: 0.6, alt: 68 },
      ],
      ignored: 3,
    })
    expect(session.score.captures?.length).toBe(1)
    expect(session.score.captures?.[0].ignored).toBe(3)
    const opened = parseProject(serializeProject(session, 'p')).session
    expect(opened).toEqual(session)
    expect(opened.entries[0]).toMatchObject({ kind: 'capture', captures: ['c1'] })
  })

  it('keeps the name of an audio file opened as a capture, said to the model and in the history', () => {
    const session = recordCapture(
      newSession(buildTestScore()),
      {
        kind: 'notes',
        duration: 1.5,
        notes: [{ midi: 67, start: 0, duration: 1, confidence: 0.9 }],
        file: 'prise.m4a',
      },
      'Fichier audio « prise.m4a »',
    )
    expect(session.entries.at(-1)?.summary).toMatch(/^c1 : fichier audio « prise\.m4a », 1 notes/)
    expect(captureView(session.score)).toContain('audio file "prise.m4a"')
    expect(parseProject(serializeProject(session, 'p')).session).toEqual(session)
  })

  it('keeps fields it does not know, so that a newer model field is never dropped', () => {
    const file = JSON.parse(serializeProject(newSession(buildTestScore()), 'p'))
    file.session.score.futureField = { tempo: 90 }
    file.session.score.staves[0].futureField = 'x'
    const opened = parseProject(JSON.stringify(file)).session as unknown as Record<string, Record<string, unknown>>
    expect(opened.score.futureField).toEqual({ tempo: 90 })
  })
})
