import { IDBFactory } from 'fake-indexeddb'
import { strFromU8, unzipSync } from 'fflate'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Exchange } from '../agent/agent'
import { referenceProvider } from '../agent/providers/scripted'
import { CORPUS } from '../corpus/commands'
import { runSessionCommand, newSession, undo } from '../session/session'
import { settingsWithoutKeys, type StoredSettings } from '../ui/settings'
import { buildDebugZip } from './export'
import { uploadDebug, uploadFolder } from './upload'
import type { RemoteFile, RemoteFolder } from '../cloud/folder'
import { scoreDiff } from './scoreDiff'
import {
  captureErrors,
  clearDebugData,
  listDictations,
  listEvents,
  logEvent,
  saveDictation,
  useDebugFactory,
} from './store'

beforeEach(() => useDebugFactory(new IDBFactory()))
afterEach(() => useDebugFactory(undefined))

const reference = () => referenceProvider((command) => CORPUS.find((entry) => entry.command === command)?.reference)

describe('debug log', () => {
  it('keeps events in order, and clears them with the dictation sounds', async () => {
    void logEvent('app', { commit: 'abc' })
    void logEvent('speech', { phase: 'final', text: 'fa mi bécarre' }, 'p1')
    await logEvent('error', new Error('boom'))
    const events = await listEvents()
    expect(events.map((event) => event.kind)).toEqual(['app', 'speech', 'error'])
    expect(events[1]).toMatchObject({ projectId: 'p1', data: { text: 'fa mi bécarre' } })
    expect(events[2].data).toEqual({ name: 'Error', message: 'boom' })

    await saveDictation({
      at: '2026-12-01T10:00:00.000Z',
      text: "family d'écart",
      alternatives: ['fa mi bécarre'],
      durationMs: 1200,
      mimeType: 'audio/webm',
      blob: new Blob([new Uint8Array([1, 2, 3])]),
    })
    expect(await listDictations()).toHaveLength(1)
    await clearDebugData()
    expect(await listEvents()).toEqual([])
    expect(await listDictations()).toEqual([])
  })

  it('logs the errors of the console, not the layout warnings of Verovio', async () => {
    const quiet = { error: (..._: unknown[]) => {}, warn: (..._: unknown[]) => {} }
    captureErrors({ addEventListener: () => {}, console: quiet } as unknown as Parameters<typeof captureErrors>[0])
    quiet.warn('[Warning] Justification is highly compressed (ratio smaller than 0.8: 0.45)')
    quiet.warn('[Warning] \tSystem full width: 6070\n')
    quiet.warn('[Warning] Unknown element')
    await logEvent('app', {})
    const messages = (await listEvents()).map((event) => (event.data as { message?: string }).message)
    expect(messages).toEqual(['[Warning] Unknown element', undefined])
  })
})

describe('agent exchanges', () => {
  it('reports each request: what was sent since the previous one, and the answer', async () => {
    const exchanges: Exchange[] = []
    await runSessionCommand(newSession(), CORPUS[0].command, {
      provider: reference,
      onExchange: (exchange) => exchanges.push(exchange),
    })
    expect(exchanges.map((exchange) => exchange.turn)).toEqual([1, 2])
    expect(exchanges[0].sent).toHaveLength(1)
    expect(exchanges[0].sent[0]).toMatchObject({ role: 'user' })
    expect(exchanges[0].response?.toolCalls.length).toBeGreaterThan(0)
    // The second request adds only the tool results.
    expect(exchanges[1].sent.every((message) => message.role === 'tool')).toBe(true)
    expect(exchanges[1].response?.text).toBe(CORPUS[0].reference!.summary)
  })
})

describe('debug export', () => {
  it('holds the project, the history, the log, the recordings and dictations, without API keys', async () => {
    const stored: StoredSettings = {
      active: 'claude',
      byKind: {
        claude: { kind: 'claude', apiKey: 'sk-ant-secret-123', model: 'claude-haiku-5-5', baseUrl: '' } as never,
      },
    }
    const session = await runSessionCommand(newSession(), CORPUS[0].command, { provider: reference })
    const zip = await buildDebugZip({
      projectId: 'p1',
      session,
      settings: settingsWithoutKeys(stored),
      sounds: [{ key: '1:c1', entryId: 1, captureId: 'c1', savedAt: 0, wav: new Uint8Array([82, 73, 70, 70]) }],
      events: [{ seq: 1, at: '2026-12-01T10:00:00.000Z', kind: 'command', data: { command: CORPUS[0].command } }],
      dictations: [
        {
          key: 'k',
          at: '2026-12-01T10:00:00.000Z',
          text: "family d'écart",
          alternatives: [],
          durationMs: 900,
          mimeType: 'audio/webm;codecs=opus',
          blob: new Blob([new Uint8Array([26, 69, 223, 163])]),
        },
      ],
      device: { cores: 4 },
      build: { commit: 'abc1234' },
      now: new Date('2026-12-01T10:00:00Z'),
    })
    const files = unzipSync(zip)
    expect(
      Object.keys(files)
        .filter((name) => !name.endsWith('/'))
        .sort(),
    ).toEqual([
      'LISEZMOI.txt',
      'agent/outils.json',
      'agent/prompt-systeme.txt',
      'dictees/001.webm',
      'dictees/liste.json',
      'historique.txt',
      'info.json',
      'journal.jsonl',
      'partition.musicxml',
      'prises/commande-001-c1.wav',
      'projet.btm',
    ])
    const info = JSON.parse(strFromU8(files['info.json']))
    expect(info.settings.byKind.claude).toMatchObject({ apiKey: '(présente)', model: 'claude-haiku-5-5' })
    for (const [name, content] of Object.entries(files)) expect(strFromU8(content), name).not.toContain('sk-ant-secret')
    expect(strFromU8(files['historique.txt'])).toContain('add_staff')
    expect(JSON.parse(strFromU8(files['dictees/liste.json']))[0]).toMatchObject({
      file: '001.webm',
      text: "family d'écart",
    })
  })
})

describe('debug upload', () => {
  it('writes the export unzipped into a dated folder, with the message and a summary in NOTE.md', async () => {
    const stored: StoredSettings = {
      active: 'claude',
      byKind: { claude: { kind: 'claude', apiKey: 'sk-ant-secret-123', model: 'claude-haiku-5-5' } as never },
      debug: {
        keepDictationAudio: false,
        micWithMidi: false,
        upload: { kind: 'github', repo: 'me/debug', branch: '', token: 'github_pat_secret' },
      },
    }
    let session = await runSessionCommand(newSession(), CORPUS[0].command, { provider: reference })
    session = { ...session, entries: [...session.entries, { ...session.entries[0], id: 2, status: 'failed' as const }] }
    const written: { files: RemoteFile[]; message: string }[] = []
    const folder: RemoteFolder = {
      label: 'test',
      check: async () => 'ok',
      write: async (files, options) => {
        written.push({ files, message: options.message })
        return { url: 'https://example.test/x', id: 'c1' }
      },
    }
    const now = new Date('2026-12-14T03:32:15Z')
    const sent = await uploadDebug(
      folder,
      {
        projectId: 'p1',
        session,
        settings: settingsWithoutKeys(stored),
        sounds: [],
        events: [{ seq: 1, at: '2026-12-14T03:30:00.000Z', kind: 'error', data: { message: 'boom' } }],
        dictations: [],
        device: { mobile: true, platform: 'Android' },
        build: { commit: 'abc1234' },
        now,
      },
      'la flûte a pris la mauvaise mesure',
    )
    expect(sent.folder).toBe('sessions/2026-12-14-033215-telephone')
    expect(uploadFolder(now, { mobile: false, touch: true })).toBe('sessions/2026-12-14-033215-ordinateur')
    const [{ files, message }] = written
    expect(message).toBe('Debug upload 2026-12-14-033215-telephone: la flûte a pris la mauvaise mesure')
    expect(files.map((file) => file.path)).toContain('sessions/2026-12-14-033215-telephone/projet.btm')
    const note = strFromU8(files.find((file) => file.path.endsWith('/NOTE.md'))!.data)
    expect(note).toContain('la flûte a pris la mauvaise mesure')
    expect(note).toContain('dont 1 en échec')
    expect(note).toContain('❌ échec')
    expect(note).toContain('boom')
    expect(note).toContain('claude claude-haiku-5-5')
    for (const file of files) {
      expect(strFromU8(file.data), file.path).not.toContain('sk-ant-secret')
      expect(strFromU8(file.data), file.path).not.toContain('github_pat_secret')
    }
  })
})

describe('scoreDiff', () => {
  it('keeps what an undone command had written, over the measures it changed', async () => {
    let state = newSession()
    for (const entry of CORPUS.slice(0, 2))
      state = await runSessionCommand(state, entry.command, { provider: reference })
    const undone = undo(state)
    const diff = scoreDiff(state.score, undone.score)!
    // Command 2 wrote the cello arpeggios in measures 1–2; undoing it leaves rests.
    expect(diff).toMatchObject({ from: 1, to: 2 })
    expect(diff.before.find((line) => line.startsWith('p') && line.includes('3['))).toBeDefined()
    expect(diff.after.every((line) => !line.includes('3['))).toBe(true)
    expect(scoreDiff(state.score, state.score)).toBeUndefined()
  })
})
