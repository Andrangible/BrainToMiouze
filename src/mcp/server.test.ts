import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { strFromU8, unzlibSync } from 'fflate'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { TOOLS } from '../agent/tools'
import { createServer, VIEW_URI } from './server'
import { Versions } from './versions'
import { Workspace } from './workspace'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'btm-mcp-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

/** A client connected to a server on an empty folder: Claude Desktop draws views, Claude Code does not. */
async function connect(views: boolean) {
  const client = new Client(
    { name: 'test', version: '1' },
    {
      capabilities: views
        ? { extensions: { 'io.modelcontextprotocol/ui': { mimeTypes: ['text/html;profile=mcp-app'] } } }
        : {},
    },
  )
  const [near, far] = InMemoryTransport.createLinkedPair()
  await Promise.all([
    createServer(
      new Workspace(join(dir, 'partitions')),
      '<html>vue</html>',
      new Versions(join(dir, 'versions')),
    ).connect(far),
    client.connect(near),
  ])
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result = (await client.callTool({ name, arguments: args })) as CallToolResult
    const first = result.content[0]
    return {
      text: first?.type === 'text' ? first.text : '',
      error: result.isError ?? false,
      data: result.structuredContent as never,
    }
  }
  return { client, call }
}

describe('MCP server', () => {
  it('offers the tools of the app’s agent, and those of the view only to a client that draws it', async () => {
    const names = async (views: boolean) =>
      (await (await connect(views)).client.listTools()).tools.map((tool) => tool.name)
    const desktop = await names(true)
    const code = await names(false)
    for (const tool of TOOLS) expect(code).toContain(tool.name)
    expect(new Set(desktop).size).toBe(desktop.length)
    expect(desktop.filter((name) => !code.includes(name)).sort()).toEqual([
      'view_notes',
      'view_page',
      'view_selection',
      'view_step',
    ])
    expect(code).not.toContain('ask_user')
    expect(code).not.toContain('record_audio')
  })

  it('never names a tool it does not have', async () => {
    const { client } = await connect(true)
    const { tools } = await client.listTools()
    expect(JSON.stringify(tools)).not.toMatch(/ask_user|record_audio/)
  })

  it('writes a score, shows it and takes a selection from the view', async () => {
    const { client, call } = await connect(true)
    expect((await client.listResources()).resources[0].uri).toBe(VIEW_URI)
    const page = (await client.readResource({ uri: VIEW_URI })).contents[0]
    expect(page).toMatchObject({ mimeType: 'text/html;profile=mcp-app', text: '<html>vue</html>' })

    await call('create_score', { title: 'Essai' })
    await call('start_command', { file: 'Essai.btm', command: 'une flûte, do ré mi fa en noires' })
    expect((await call('add_staff', { instrument: 'flute' })).error).toBe(false)
    const written = await call('insert_notes', {
      staff: 'p1',
      measure: 1,
      voice: 1,
      notes: ['C5', 'D5', 'E5', 'F5'].map((pitch) => ({ duration: 'quarter', pitch })),
    })
    expect(written.text).toMatch(/^OK/)

    const shown = await call('show_score', { file: 'Essai.btm' })
    const state = shown.data as { pages: number; changed: string[]; canUndo: boolean }
    expect(state).toMatchObject({ pages: 1, canUndo: true })
    // The drawing goes to the view, never to Claude.
    expect(JSON.stringify(shown)).not.toContain('<svg')

    const drawn = (await call('view_page', { file: 'Essai.btm' })).data as { svg: string }
    const svg = strFromU8(unzlibSync(Buffer.from(drawn.svg, 'base64')))
    const note = state.changed.find((id) => id.startsWith('n') && svg.includes(`id="${id}"`))!
    expect(note).toBeDefined()
    expect((await call('view_selection', { file: 'Essai.btm', ids: [note] })).text).toContain(note)
    expect(((await call('view_notes', { file: 'Essai.btm' })).data as { notes: unknown[] }).notes).toHaveLength(4)

    expect((await call('view_step', { file: 'Essai.btm', direction: 'undo' })).text).toContain('do ré mi fa')
    expect((await call('get_score_view')).text).not.toContain('C5')
  })

  it('keeps the buttons of a view on the score it shows, also after a restart', async () => {
    const first = await connect(true)
    await first.call('create_score', { title: 'Essai' })
    await first.call('add_staff', { instrument: 'flute' })
    await first.call('create_score', { title: 'Autre' })
    await first.call('add_staff', { instrument: 'flute' })
    const step = { file: 'Essai.btm', direction: 'undo' }
    expect((await first.call('view_page', { file: 'Essai.btm' })).data).toMatchObject({ title: 'Essai', pages: 1 })
    expect((await first.call('view_step', step)).error).toBe(false)
    // The other score, still open, is untouched.
    expect((await first.call('get_score_view')).text).toMatch(/"Autre"[^]*Flûte/)

    const restarted = await connect(true)
    expect((await restarted.call('view_step', { ...step, direction: 'redo' })).error).toBe(false)
    expect((await restarted.call('view_page', { file: 'Essai.btm' })).data).toMatchObject({ pages: 1 })
    expect(await restarted.call('view_page', { file: 'Perdu.btm' })).toMatchObject({
      error: true,
      text: expect.stringContaining('n’est plus dans le dossier'),
    })
  })

  it('keeps each view on the version it showed, also after a restart and without its file', async () => {
    const first = await connect(true)
    const file = 'Essai.btm'
    const write = (pitch: string, measure: number) =>
      first.call('insert_notes', { staff: 'p1', measure, voice: 1, notes: [{ duration: 'whole', pitch }] })
    await first.call('create_score', { title: 'Essai' })
    await first.call('add_staff', { instrument: 'flute' })
    await first.call('start_command', { file, command: 'do' })
    await write('C5', 1)
    const { version } = (await first.call('show_score', { file })).data as { version: string }
    expect((await first.call('view_page', { file, version })).data).toMatchObject({ current: true, canUndo: true })
    await first.call('start_command', { file, command: 'ré' })
    await write('D5', 2)

    // After a restart: read again from the disk.
    const { call } = await connect(true)
    const count = async (args: object) =>
      ((await call('view_notes', { file, ...args })).data as { notes: unknown[] }).notes.length
    expect((await call('view_page', { file, version })).data).toMatchObject({ version, current: false, canUndo: false })
    expect(await count({ version })).toBe(1)
    expect(await count({})).toBe(2)
    // It undoes nothing the person does not see there.
    expect(await call('view_step', { file, version, direction: 'undo' })).toMatchObject({
      error: true,
      text: expect.stringContaining('a changé depuis cette vue'),
    })
    expect(await count({})).toBe(2)
    // Back to the same score, whatever notes are in blue: the view is up to date again.
    await call('undo', { file })
    expect((await call('view_page', { file, version })).data).toMatchObject({ current: true, canRedo: true })

    rmSync(join(dir, 'partitions', file))
    expect((await call('view_page', { file, version })).data).toMatchObject({ pages: 1, current: false })
    expect(await call('view_page', { file, version: '../../secret' })).toMatchObject({
      error: true,
      text: expect.stringContaining('n’est plus gardée'),
    })
  })

  it('writes each request in the score it names, whatever another conversation opened', async () => {
    const { call } = await connect(true)
    await call('create_score', { title: 'Essai' })
    await call('create_score', { title: 'Autre' })
    await call('start_command', { file: 'Essai.btm', command: 'une flûte' })
    await call('add_staff', { instrument: 'flute' })
    await call('open_score', { file: 'Autre.btm' })
    expect((await call('get_score_view')).text).not.toContain('Flûte')
    expect((await call('undo', { file: 'Essai.btm' })).text).toContain('une flûte')
  })

  it('explains an error instead of failing the request', async () => {
    const { call } = await connect(false)
    expect(await call('get_score_view')).toMatchObject({
      error: true,
      text: expect.stringContaining('No score is open'),
    })
    expect(await call('open_score', {})).toMatchObject({
      error: true,
      text: expect.stringContaining('invalid arguments'),
    })
    await call('create_score', { title: 'Essai' })
    expect(await call('nothing')).toMatchObject({ error: true, text: expect.stringContaining('unknown tool') })
  })

  it('gives a page to open where the client draws no view', async () => {
    const { call } = await connect(false)
    await call('create_score', { title: 'Essai' })
    await call('add_staff', { instrument: 'piano' })
    expect((await call('show_score', { file: 'Essai.btm' })).text).toMatch(/apercu\.html/)
  })
})
