import { execFileSync } from 'node:child_process'
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { expect, test } from '@playwright/test'
import { build, type Rollup } from 'vite'
import { parseProject } from '../src/project/format'

/* The built MCP server, run by Node as Claude Desktop does, and its score view in a stand-in host. No model. */

let folder: string
let client: Client
let hostScript: string

const call = async (name: string, args: Record<string, unknown> = {}) =>
  (await client.callTool({ name, arguments: args })) as CallToolResult
const textOf = (result: CallToolResult) => (result.content[0]?.type === 'text' ? result.content[0].text : '')

declare global {
  interface Window {
    /** Loudest sample the view has sent to the speakers. */
    peak: number
  }
}

/** Runs in the view, before its script: measures what goes to the speakers. */
function meter() {
  window.peak = 0
  const connect = AudioNode.prototype.connect as (this: AudioNode, to: AudioNode) => AudioNode
  AudioNode.prototype.connect = function (this: AudioNode, to: AudioNode) {
    if (to instanceof AudioDestinationNode) {
      const analyser = new AnalyserNode(to.context)
      connect.call(this, analyser)
      const samples = new Float32Array(analyser.fftSize)
      setInterval(() => {
        analyser.getFloatTimeDomainData(samples)
        window.peak = Math.max(window.peak, ...samples.map(Math.abs))
      }, 20)
    }
    return connect.call(this, to)
  } as typeof AudioNode.prototype.connect
}

test.beforeAll(async () => {
  execFileSync('npm', ['run', 'build:mcp'], { stdio: 'pipe' })
  const host = (await build({
    configFile: false,
    logLevel: 'warn',
    build: {
      write: false,
      rollupOptions: { input: 'e2e/mcp/host.ts', output: { format: 'es', codeSplitting: false } },
    },
  })) as Rollup.RollupOutput
  hostScript = host.output.find((item) => item.type === 'chunk')!.code

  // Copied away from the repository: the file must run without node_modules.
  folder = mkdtempSync(join(tmpdir(), 'btm-mcp-e2e-'))
  cpSync('dist-mcp/server.js', join(folder, 'server/server.js'))
  cpSync('dist-mcp/package.json', join(folder, 'server/package.json'))
  client = new Client(
    { name: 'e2e', version: '1' },
    { capabilities: { extensions: { 'io.modelcontextprotocol/ui': { mimeTypes: ['text/html;profile=mcp-app'] } } } },
  )
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [join(folder, 'server/server.js')],
      env: { BTM_SCORES_DIR: join(folder, 'partitions'), BTM_VERSIONS_DIR: join(folder, 'versions') },
      cwd: folder,
    }),
  )
})
test.afterAll(async () => {
  await client?.close()
  if (folder) rmSync(folder, { recursive: true, force: true })
})

test('a score written by the tools is drawn in the conversation, selected, undone and listened to', async ({
  page,
}) => {
  await call('create_score', { title: 'Valse' })
  await call('start_command', { file: 'Valse.btm', command: 'un piano, do mi sol do à la main droite' })
  await call('add_staff', { instrument: 'piano' })
  const written = await call('insert_notes', {
    staff: 'p1',
    measure: 1,
    voice: 1,
    notes: ['C5', 'E5', 'G5', 'C6'].map((pitch) => ({ duration: 'quarter', pitch })),
  })
  expect(textOf(written)).toMatch(/^OK/)
  await call('start_command', { file: 'Valse.btm', command: 'puis un si en ronde mesure 2' })
  await call('insert_notes', { staff: 'p1', measure: 2, voice: 1, notes: [{ duration: 'whole', pitch: 'B4' }] })

  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (message) => message.type() === 'error' && errors.push(message.text()))
  await page.exposeFunction('callServer', call)
  await page.goto('about:blank')
  await page.addScriptTag({ content: hostScript, type: 'module' })
  await page.waitForFunction(() => 'openView' in window)

  const { contents } = await client.readResource({ uri: 'ui://braintomiouze/score' }) // the address of version 0.1.1
  const html = (contents[0] as { text: string }).text.replace('<head>', `<head><script>(${meter})()</script>`)
  await page.evaluate(([html, result]) => window.openView(html, result), [
    html,
    await call('show_score', { file: 'Valse.btm' }),
  ] as const)

  const view = page.frameLocator('iframe').first()
  await expect(view.locator('#title')).toHaveText('Valse')
  await expect(view.locator('g.note')).toHaveCount(5)
  await expect(view.locator('g.note.changed')).toHaveCount(1)

  // Clicking a note tells Claude which one; a click beside its head, on a staff line, picks it too.
  const head = view.locator('g.note .notehead').first()
  await head.click()
  await expect(view.locator('g.note.selected')).toHaveCount(1)
  await expect.poll(() => page.evaluate(() => window.contexts.at(-1))).toContain('Current selection')
  const box = (await head.boundingBox())!
  await page.mouse.click(box.x - 5, box.y + box.height / 2)
  await expect.poll(() => page.evaluate(() => window.contexts.at(-1))).toContain('No note is selected')

  // Undo goes to the server and the file, and Claude learns it.
  await view.getByRole('button', { name: 'Annuler' }).click()
  await expect(view.locator('g.note')).toHaveCount(4)
  await expect.poll(() => page.evaluate(() => window.contexts.at(-1))).toContain('pressed undo')
  const saved = parseProject(readFileSync(join(folder, 'partitions', 'Valse.btm'), 'utf8')).session
  expect(saved.redoStack).toHaveLength(1)
  await view.getByRole('button', { name: 'Rétablir' }).click()
  await expect(view.locator('g.note')).toHaveCount(5)
  await expect(view.locator('#status')).toHaveText(/Rétabli/)

  await view.getByRole('button', { name: 'Écouter' }).click()
  await expect(view.getByRole('button', { name: 'Arrêter' })).toBeVisible()
  // The synthesizer really sounds: the level at its output, measured in the view.
  const frame = page.frames().at(-1)!
  await expect.poll(() => frame.evaluate(() => window.peak)).toBeGreaterThan(0.01)
  await view.getByRole('button', { name: 'Arrêter' }).click()
  await expect(view.getByRole('button', { name: 'Écouter' })).toBeVisible()

  // Another score opened since: this view goes on with its own.
  await call('create_score', { title: 'Autre' })
  await view.getByRole('button', { name: 'Annuler' }).click()
  await expect(view.locator('g.note')).toHaveCount(4)
  await expect(view.locator('#status')).toHaveText(/Annulé/)
  expect((await call('get_score_view')).content[0]).toMatchObject({ text: expect.stringContaining('"Autre"') })

  // Claude goes on: this view stays as it was, says so, and can show the present score, then its own again.
  await expect(view.locator('#when')).toBeHidden()
  const drawnBefore = await call('show_score', { file: 'Valse.btm' })
  await call('start_command', { file: 'Valse.btm', command: 'encore un si' })
  await call('insert_notes', { staff: 'p1', measure: 2, voice: 1, notes: [{ duration: 'whole', pitch: 'B4' }] })
  await page.evaluate(([html, result]) => window.openView(html, result), [html, drawnBefore] as const)
  const old = page.frameLocator('iframe').last()
  await expect(old.locator('#when')).toContainText('a changé depuis')
  await expect(old.locator('g.note')).toHaveCount(4)
  await expect(old.getByRole('button', { name: 'Annuler' })).toBeDisabled()
  if (process.env.MCP_SHOT) await page.screenshot({ path: process.env.MCP_SHOT, fullPage: true })
  await old.getByRole('button', { name: 'Voir la version actuelle' }).click()
  await expect(old.locator('g.note')).toHaveCount(5)
  await expect(old.getByRole('button', { name: 'Annuler' })).toBeEnabled()
  await old.getByRole('button', { name: 'Revenir à la version d’alors' }).click()
  await expect(old.locator('g.note')).toHaveCount(4)
  // The first view, never redrawn, still has its button: it undoes nothing and says why.
  const first = page.frameLocator('iframe').first()
  await first.getByRole('button', { name: 'Annuler' }).click()
  await expect(first.locator('#status')).toContainText('rien n’a été changé')
  await expect(first.locator('g.note')).toHaveCount(4)
  await expect(first.locator('#when')).toBeVisible()

  // The host is dark here: the view keeps its own white sheet, with dark labels on light buttons.
  const look = await view.locator('#listen').evaluate((element) => {
    const { color, backgroundColor } = getComputedStyle(element)
    return { color, backgroundColor, sheet: getComputedStyle(document.documentElement).backgroundColor }
  })
  expect(look).toEqual({ color: 'rgb(20, 20, 19)', backgroundColor: 'rgb(241, 240, 234)', sheet: 'rgb(255, 255, 255)' })

  expect(errors).toEqual([])
  expect(readdirSync(join(folder, 'partitions'))).toEqual(['Autre.btm', 'Valse.btm'])
})
