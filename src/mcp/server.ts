/**
 * MCP server of BrainToMiouze: Claude (Desktop, Code) writes in the scores of a folder with the tools of
 * the app's agent, without an API key. It talks over stdin and stdout, on this computer only.
 *
 * Usage: node server.js [scores folder], or BTM_SCORES_DIR. Built by `npm run build:mcp`.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js'
import {
  CallToolRequestSchema,
  type CallToolResult,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
  type Tool,
} from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import { TOOLS, toolSpecs } from '../agent/tools'
import { ProjectError } from '../project/format'
import { describeSelection } from '../session/selection'
import { drawScore, listenNotes, packSvg, pageOf, previewPage } from './display'
import { forConversation, INSTRUCTIONS, notationGuide } from './guide'
import { Workspace, WorkspaceError } from './workspace'
import { MCP_VERSION } from './version'
import { defaultVersionsDir, sameScore, versionOf, Versions } from './versions'

const VIEW_BASE = 'ui://braintomiouze/score'
/** With the version, so that a client which kept the page of an earlier version asks for the new one. */
export const VIEW_URI = `${VIEW_BASE}-${MCP_VERSION}`
const VIEW_MIME = 'text/html;profile=mcp-app'
const UI_EXTENSION = 'io.modelcontextprotocol/ui'

const empty = z.strictObject({})
/**
 * One server works for every conversation and view: each request, and each call of a view, names its score, since
 * another one may have been opened in between.
 */
const file = z.string().describe('The .btm file this conversation works on, as open_score or create_score named it')
const onFile = z.strictObject({ file })
/** What a view shows: a version kept when it was drawn; the score as it is now without one. */
const version = z.string().optional()

interface ServerTool {
  name: string
  title: string
  description: string
  schema: z.ZodObject
  readOnly?: boolean
  destructive?: boolean
  /** model: called by Claude; app: called by the view only, never shown to Claude. */
  audience?: 'model' | 'app'
  /** Its result is shown in the score view. */
  view?: boolean
  /** `target` holds the file the call names; the tools of the view look for theirs themselves (`shown`). */
  run(input: never, target: Workspace): CallToolResult | Promise<CallToolResult>
}

const text = (value: string, isError = false): CallToolResult => ({
  content: [{ type: 'text', text: value }],
  ...(isError ? { isError: true } : {}),
})

/** What a tool can change, for the hosts that ask before a change. Everything here stays in the scores folder. */
const annotations = (title: string, readOnly = false, destructive = false) => ({
  title,
  readOnlyHint: readOnly,
  destructiveHint: destructive,
  openWorldHint: false,
})

export function createServer(
  workspace: Workspace,
  viewHtml: string,
  versions = new Versions(defaultVersionsDir()),
): Server {
  const server = new Server(
    { name: 'braintomiouze', title: 'BrainToMiouze', version: MCP_VERSION },
    { capabilities: { tools: {}, resources: {} }, instructions: INSTRUCTIONS },
  )

  /** Whether the host draws views (Claude Desktop does, Claude Code does not). */
  const drawsViews = () => {
    const extensions = (server.getClientCapabilities() as { extensions?: Record<string, unknown> } | undefined)
      ?.extensions
    return extensions?.[UI_EXTENSION] !== undefined
  }

  /** What a view needs to draw a version of a file; without a version, the score as it is now, which is kept. */
  const viewState = async (name: string, asked?: string) => {
    let now: Workspace | undefined
    try {
      now = workspace.shown(name)
    } catch (error) {
      // A version can be shown even when its file is gone or damaged.
      if (!asked) throw error
    }
    const id = asked ?? versions.keep(now!.session)
    const { score, changed } = versions.get(id)
    const current = now !== undefined && sameScore(versionOf(now.session), id)
    const drawn = await drawScore(score)
    const state = {
      file: name,
      version: id,
      /** Whether the score is still as this version shows it. */
      current,
      title: score.title,
      pages: drawn.length,
      page: pageOf(drawn, changed),
      changed,
      canUndo: current && now!.session.undoStack.length > 0,
      canRedo: current && now!.session.redoStack.length > 0,
    }
    return { state, drawn }
  }

  const own: ServerTool[] = [
    {
      name: 'list_scores',
      title: 'List scores',
      description: 'Lists the scores of the folder (.btm projects, MusicXML files), latest first.',
      schema: empty,
      readOnly: true,
      run: () => text(workspace.list()),
    },
    {
      name: 'open_score',
      title: 'Open a score',
      description:
        'Opens a score of the folder and returns it as text. A MusicXML file (.musicxml, .xml, .mxl) is imported into a new .btm ' +
        'beside it and stays unchanged; once imported, open the .btm. The tools then work on this score until another one is opened.',
      schema: z.strictObject({
        file: z.string().describe('Name as given by list_scores'),
        import_again: z
          .boolean()
          .optional()
          .describe('true only to start over from a MusicXML file that already has a .btm beside it'),
      }),
      run: ({ file, import_again }: { file: string; import_again?: boolean }) =>
        text(workspace.openScore(file, import_again)),
    },
    {
      name: 'create_score',
      title: 'Create a score',
      description: 'Creates an empty score (one measure, C major, 4/4, no staff) in the folder and opens it.',
      schema: z.strictObject({ title: z.string().describe('Title of the piece, also used for the file name') }),
      run: ({ title }: { title: string }) => text(workspace.create(title.trim() || 'Sans titre')),
    },
    {
      name: 'get_notation_guide',
      title: 'Notation guide',
      description:
        'How to write in a score with these tools: workflow, pitches, defaults, voices, piano, chord symbols, takes. Read it once, ' +
        'before the first change of a conversation.',
      schema: empty,
      readOnly: true,
      run: () => text(notationGuide()),
    },
    {
      name: 'start_command',
      title: 'Start a command',
      description:
        'Call it first for each request of the user that changes the score, with their words. Returns the score as it is now. ' +
        'The changes made until the next start_command are one step of the history, undone together.',
      schema: z.strictObject({
        file,
        command: z.string().describe("The request in the user's own words"),
        confirmed: z
          .boolean()
          .optional()
          .describe(
            'true only when the user has just answered your question about this change (lost notes, a new order)',
          ),
      }),
      run: ({ command, confirmed }: { command: string; confirmed?: boolean }) =>
        text(workspace.startCommand(command, confirmed ?? false)),
    },
    {
      name: 'show_score',
      title: 'Show the score',
      description:
        'Shows the engraved score to the user as it is now, with the notes of the last command in blue. Call it once, when a change ' +
        'is finished or when the user asks to see the score. The scores shown earlier stay as they were then.',
      schema: onFile,
      readOnly: true,
      view: true,
      run: async (_input, target) => {
        const { state, drawn } = await viewState(target.file)
        const what = `"${state.title}" (${target.score.measures.length} measures, ${state.pages} page(s))`
        if (state.pages === 0)
          return { ...text(`"${state.title}" has no staff yet: nothing to draw.`), structuredContent: state }
        if (drawsViews()) return { ...text(`The user sees ${what}.`), structuredContent: state }
        const folder = join(tmpdir(), 'braintomiouze')
        mkdirSync(folder, { recursive: true })
        const path = join(folder, 'apercu.html')
        writeFileSync(path, previewPage(state.title, drawn, state.changed))
        return text(
          `This client does not draw scores. ${what} is drawn in ${path}: tell the user to open it in a browser.`,
        )
      },
    },
    {
      name: 'undo',
      title: 'Undo',
      description:
        'Undoes the last command of this score, all its changes together; each score has its own history, the others are untouched. ' +
        'Call it again to go further back.',
      schema: onFile,
      run: (_input, target) => text(target.step('undo')),
    },
    {
      name: 'redo',
      title: 'Redo',
      description: 'Redoes the last undone command.',
      schema: onFile,
      run: (_input, target) => text(target.step('redo')),
    },
    {
      name: 'export_musicxml',
      title: 'Export to MusicXML',
      description:
        'Writes the open score as MusicXML beside its .btm, to open it in MuseScore Studio or another editor.',
      schema: onFile,
      run: (_input, target) => text(target.exportMusicXml()),
    },
    {
      name: 'view_page',
      title: 'Draw a page',
      description: 'For the score view: one page of the score, drawn.',
      schema: z.strictObject({ file, version, page: z.int().optional() }),
      readOnly: true,
      audience: 'app',
      run: async (input: { file: string; version?: string; page?: number }) => {
        const { state, drawn } = await viewState(input.file, input.version)
        const page = Math.min(Math.max(input.page ?? state.page, 0), Math.max(drawn.length - 1, 0))
        return {
          ...text(''),
          structuredContent: { ...state, page, svg: drawn.length > 0 ? packSvg(drawn[page]) : '' },
        }
      },
    },
    {
      name: 'view_step',
      title: 'Undo or redo from the view',
      description: 'For the score view: undoes or redoes one command.',
      schema: z.strictObject({ file, version, direction: z.enum(['undo', 'redo']) }),
      audience: 'app',
      run: (input: { file: string; version?: string; direction: 'undo' | 'redo' }) => {
        const target = workspace.shown(input.file)
        // A view drawn before other changes must not undo one the person does not see.
        if (input.version && !sameScore(versionOf(target.session), input.version))
          throw new WorkspaceError(
            'The score changed since this view was drawn: nothing was changed',
            'La partition a changé depuis cette vue : rien n’a été changé.',
          )
        return text(target.step(input.direction))
      },
    },
    {
      name: 'view_notes',
      title: 'Notes to listen to',
      description: 'For the score view: the notes of the score with their times.',
      schema: z.strictObject({ file, version }),
      readOnly: true,
      audience: 'app',
      run: (input: { file: string; version?: string }) => {
        const { score } = input.version ? versions.get(input.version) : workspace.shown(input.file)
        return { ...text(''), structuredContent: { notes: listenNotes(score) } }
      },
    },
    {
      name: 'view_selection',
      title: 'Describe the selection',
      description: 'For the score view: the selected notes, described for the model.',
      schema: z.strictObject({ file, version, ids: z.array(z.string()) }),
      readOnly: true,
      audience: 'app',
      run: ({ ids, ...input }: { file: string; version?: string; ids: string[] }) => {
        const { score } = input.version ? versions.get(input.version) : workspace.shown(input.file)
        return text(describeSelection(score, ids.length > 0 ? { kind: 'notes', ids } : undefined) ?? '')
      },
    },
  ]

  const specs = new Map(toolSpecs().map((spec) => [spec.name, spec]))

  server.setRequestHandler(ListToolsRequestSchema, () => {
    const tools: Tool[] = own
      .filter((tool) => tool.audience !== 'app' || drawsViews())
      .map((tool) => ({
        name: tool.name,
        title: tool.title,
        description: tool.description,
        inputSchema: z.toJSONSchema(tool.schema) as Tool['inputSchema'],
        annotations: annotations(tool.title, tool.readOnly, tool.destructive),
        ...(tool.view || tool.audience === 'app'
          ? {
              _meta: {
                ui: {
                  ...(tool.view ? { resourceUri: VIEW_URI } : {}),
                  visibility: tool.audience === 'app' ? ['app'] : ['model', 'app'],
                },
                // The older name of the same field, which some hosts still read.
                ...(tool.view ? { 'ui/resourceUri': VIEW_URI } : {}),
              },
            }
          : {}),
      }))
    // The app's own tools, with the schemas its agent uses.
    for (const tool of TOOLS) {
      const spec = specs.get(tool.name)!
      tools.push({
        name: tool.name,
        description: forConversation(spec.description),
        inputSchema: spec.inputSchema as Tool['inputSchema'],
        annotations: annotations(tool.name.replace(/_/g, ' '), tool.readOnly, tool.name === 'delete'),
      })
    }
    return { tools }
  })

  server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    try {
      const tool = own.find((candidate) => candidate.name === params.name)
      if (!tool) {
        const reply = workspace.runTool(params.name, params.arguments ?? {})
        return text(forConversation(reply.text), reply.isError)
      }
      const parsed = tool.schema.safeParse(params.arguments ?? {})
      if (!parsed.success) {
        const issues = parsed.error.issues.map((issue) => `${issue.path.join('.') || 'input'}: ${issue.message}`)
        return text(`Error: invalid arguments: ${issues.join('; ')}`, true)
      }
      if ('file' in tool.schema.shape && tool.name !== 'open_score' && tool.audience !== 'app')
        workspace.use((parsed.data as { file: string }).file)
      return await tool.run(parsed.data as never, workspace)
    } catch (error) {
      // Messages of the app's files are in French, for the person: Claude passes them on.
      const known = error instanceof WorkspaceError || error instanceof ProjectError
      if (!known) console.error(error)
      if (error instanceof WorkspaceError && own.some((tool) => tool.name === params.name && tool.audience === 'app'))
        return text(`Error: ${error.forPerson}`, true)
      return text(`Error: ${error instanceof Error ? error.message : String(error)}`, true)
    }
  })

  server.setRequestHandler(ListResourcesRequestSchema, () => ({
    resources: [{ uri: VIEW_URI, name: 'Partition', mimeType: VIEW_MIME }],
  }))
  server.setRequestHandler(ReadResourceRequestSchema, ({ params }) => {
    // Older conversations still name the page of an earlier version: they get this one.
    if (!params.uri.startsWith(VIEW_BASE)) throw new Error(`Unknown resource ${params.uri}`)
    return {
      contents: [{ uri: params.uri, mimeType: VIEW_MIME, text: viewHtml, _meta: { ui: { prefersBorder: true } } }],
    }
  })
  return server
}

export function defaultScoresDir(argument = process.argv[2], env = process.env.BTM_SCORES_DIR): string {
  return argument || env || join(homedir(), 'BrainToMiouze')
}

export async function serve(viewHtml: string, transport: Transport = new StdioServerTransport()): Promise<void> {
  // stdout carries the protocol: whatever a library prints (Verovio's warnings) goes to stderr.
  console.log = console.info = console.warn = console.error
  await createServer(new Workspace(defaultScoresDir()), viewHtml).connect(transport)
}
