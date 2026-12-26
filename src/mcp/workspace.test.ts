import { mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { toMusicXml } from '../engine/export/musicxml'
import { buildTestScore } from '../engine/fixtures/testScore'
import { parseProject } from '../project/format'
import { Workspace } from './workspace'

let dir: string
let workspace: Workspace
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'btm-mcp-'))
  workspace = new Workspace(dir)
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const saved = (name: string) => parseProject(readFileSync(join(dir, name), 'utf8')).session
const flute = () => workspace.runTool('add_staff', { instrument: 'flute' })
const write = (pitches: string[], measure = 1) =>
  workspace.runTool('insert_notes', {
    staff: workspace.score.staves[0].id,
    measure,
    voice: 1,
    notes: pitches.map((pitch) => ({ duration: 'quarter', pitch })),
  })

describe('Workspace', () => {
  it('creates a project the app can open, and writes it after each change', () => {
    workspace.create('Valse triste')
    expect(readdirSync(dir)).toEqual(['Valse-triste.btm'])
    expect(flute().isError).toBe(false)
    expect(write(['C5', 'D5', 'E5', 'F5']).text).toMatch(/^OK/)
    const session = saved('Valse-triste.btm')
    expect(session.score).toEqual(workspace.score)
    expect(session.score.staves).toHaveLength(1)
  })

  it('never creates over an existing file', () => {
    workspace.create('Valse')
    workspace.create('Valse')
    expect(readdirSync(dir).sort()).toEqual(['Valse (2).btm', 'Valse.btm'])
  })

  it('keeps the changes of a command in one history entry and one undo step', () => {
    workspace.create('Essai')
    workspace.startCommand('ajoute une flûte avec do ré mi fa', false)
    flute()
    write(['C5', 'D5', 'E5', 'F5'])
    workspace.startCommand('puis sol la si do', false)
    write(['G5', 'A5', 'B5', 'C6'], 2)
    expect(saved('Essai.btm').entries.map((entry) => entry.command)).toEqual([
      'ajoute une flûte avec do ré mi fa',
      'puis sol la si do',
    ])
    expect(saved('Essai.btm').undoStack).toHaveLength(2)

    workspace.step('undo')
    expect(workspace.score.staves).toHaveLength(1)
    workspace.step('undo')
    expect(workspace.score.staves).toHaveLength(0)
    expect(workspace.step('undo')).toBe('Nothing to undo.')
    workspace.step('redo')
    expect(saved('Essai.btm').score.staves).toHaveLength(1)
  })

  it('starts a new undo step for a change made after an undo', () => {
    workspace.create('Essai')
    workspace.startCommand('une flûte', false)
    flute()
    workspace.step('undo')
    flute()
    expect(workspace.session.undoStack).toHaveLength(1)
    expect(workspace.session.entries.at(-1)?.command).toContain('add_staff')
  })

  it('changes nothing when a tool refuses', () => {
    workspace.create('Essai')
    const before = readFileSync(join(dir, 'Essai.btm'), 'utf8')
    const reply = workspace.runTool('insert_notes', {
      staff: 's9',
      measure: 1,
      voice: 1,
      notes: [{ duration: 'quarter', pitch: 'C5' }],
    })
    expect(reply.isError).toBe(true)
    expect(readFileSync(join(dir, 'Essai.btm'), 'utf8')).toBe(before)
  })

  it('does not write over a file changed by another program', () => {
    workspace.create('Essai')
    const path = join(dir, 'Essai.btm')
    const other = readFileSync(path, 'utf8').replace('"title": "Essai"', '"title": "Autre"')
    writeFileSync(path, other)
    expect(() => flute()).toThrow(/changed by another program/)
    expect(readFileSync(path, 'utf8')).toBe(other)
    expect(workspace.score.staves).toHaveLength(0)
    workspace.openScore('Essai.btm')
    expect(flute().isError).toBe(false)
  })

  it('imports a MusicXML file beside it, and never touches the original', () => {
    const xml = toMusicXml(buildTestScore())
    writeFileSync(join(dir, 'piece.musicxml'), xml)
    workspace.openScore('piece.musicxml')
    expect(workspace.file).toBe('piece.btm')
    expect(workspace.score.staves.length).toBeGreaterThan(1)
    expect(workspace.exportMusicXml()).toContain('piece (2).musicxml')
    workspace.exportMusicXml()
    expect(readFileSync(join(dir, 'piece.musicxml'), 'utf8')).toBe(xml)
    expect(readdirSync(dir).sort()).toEqual(['piece (2).musicxml', 'piece.btm', 'piece.musicxml'])
  })

  it('goes on in the project of a MusicXML file already imported, unless asked to start over', () => {
    writeFileSync(join(dir, 'piece.musicxml'), toMusicXml(buildTestScore()))
    workspace.openScore('piece.musicxml')
    flute()
    const staves = workspace.score.staves.length

    // The server restarted: the conversation must find its work again, not a fresh import.
    workspace = new Workspace(dir)
    expect(() => flute()).toThrow(/server was restarted.*"piece\.btm"/)
    expect(() => workspace.openScore('piece.musicxml')).toThrow(/already has a project, "piece\.btm"/)
    workspace.openScore('piece.btm')
    expect(workspace.score.staves).toHaveLength(staves)
    workspace.step('undo')
    expect(workspace.score.staves).toHaveLength(staves - 1)

    workspace.openScore('piece.musicxml', true)
    expect(workspace.file).toBe('piece (2).btm')
  })

  it('refuses a damaged file with a message', () => {
    writeFileSync(join(dir, 'abime.btm'), '{ "format": "autre" }')
    writeFileSync(join(dir, 'casse.musicxml'), '<score-partwise><part>')
    expect(() => workspace.openScore('abime.btm')).toThrow(/projet BrainToMiouze/)
    expect(() => workspace.openScore('casse.musicxml')).toThrow()
    expect(workspace.isOpen).toBe(false)
  })

  it('stays in the scores folder', () => {
    const outside = mkdtempSync(join(tmpdir(), 'btm-outside-'))
    try {
      new Workspace(outside).create('Secret')
      symlinkSync(outside, join(dir, 'lien'))
      expect(() => workspace.openScore('../x.btm')).toThrow(/outside/)
      expect(() => workspace.openScore(join(outside, 'Secret.btm'))).toThrow(/outside/)
      expect(() => workspace.openScore('lien/Secret.btm')).toThrow(/outside/)
    } finally {
      rmSync(outside, { recursive: true, force: true })
    }
  })

  it('asks to open a score first', () => {
    expect(() => flute()).toThrow(/No score is open/)
  })
})
