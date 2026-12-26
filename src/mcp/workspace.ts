/**
 * The score Claude works on through the MCP server: one open project of the scores folder, written back
 * to its .btm after each change. The engine and the session are those of the app, so a file edited here
 * opens there with its history and its undo steps.
 */
import { createHash, randomUUID } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { DOMParser } from '@xmldom/xmldom'
import { executeTool } from '../agent/agent'
import { captureView } from '../engine/captureView'
import { createEmptyScore } from '../engine/empty'
import { toMusicXml } from '../engine/export/musicxml'
import type { XmlDocument } from '../engine/import/musicxml'
import type { Score } from '../engine/model/types'
import { scoreView, viewRange } from '../engine/scoreView'
import { fileBaseName, PROJECT_EXTENSION, serializeProject } from '../project/format'
import { importScoreFile, type ParseXml } from '../project/import'
import { openBytes } from '../project/open'
import { newSession, pushEntry, redo, type SessionState, undo, UNDO_LIMIT } from '../session/session'

/** Shown in the app's history next to the commands made from Claude. */
export const MCP_PROVIDER = 'Claude (MCP)'
const SCORE_EXTENSIONS = [PROJECT_EXTENSION, '.musicxml', '.xml', '.mxl']
const LIST_LIMIT = 200

/** An error whose message is for Claude, who fixes the call or tells the user. */
export class WorkspaceError extends Error {
  /** The same in French, when the person can read it in the score view. */
  readonly forPerson: string

  constructor(message: string, forPerson = message) {
    super(message)
    this.forPerson = forPerson
  }
}

export interface ToolReply {
  text: string
  isError: boolean
}

interface OpenProject {
  path: string
  id: string
  session: SessionState
  /** Hash of the file as last read or written: another program's change is noticed, never overwritten. */
  hash: string
}

interface CurrentCommand {
  text: string
  /** The score when the command started, for the engine's checks on lost and reordered notes. */
  origin: Score
  confirmed: boolean
  /** History entry of the command, once it has changed something. */
  entryId?: number
}

const hashOf = (data: string | Uint8Array) => createHash('sha256').update(data).digest('hex')

const parseXml: ParseXml = (text) => {
  // xmldom only logs what it can repair: an unreadable file must fail instead.
  const parser = new DOMParser({
    onError: (level, message) => {
      if (level !== 'warning') throw new Error(message)
    },
  })
  return parser.parseFromString(text, 'application/xml') as unknown as XmlDocument
}

export class Workspace {
  private project: OpenProject | undefined
  private command: CurrentCommand | undefined
  /** Files exported since the server started, by project: only those are written again. */
  private readonly exports = new Map<string, string>()
  /** Files shown by views while another one is open. */
  private readonly sides = new Map<string, Workspace>()
  readonly dir: string

  constructor(dir: string) {
    mkdirSync(dir, { recursive: true })
    this.dir = realpathSync(dir)
  }

  /** A path of the scores folder; anything outside it is refused, links included. */
  private pathOf(name: string): string {
    const path = resolve(this.dir, name)
    const inside = (candidate: string) => {
      const rest = relative(this.dir, candidate)
      return rest !== '' && rest !== '..' && !rest.startsWith(`..${sep}`) && !isAbsolute(rest)
    }
    if (!inside(path)) throw new WorkspaceError(`"${name}" is outside the scores folder (${this.dir})`)
    // The file, or the nearest folder that exists: a link must not lead out of the folder.
    let existing = path
    while (!existsSync(existing)) existing = dirname(existing)
    const real = realpathSync(existing)
    if (real !== this.dir && !inside(real))
      throw new WorkspaceError(`"${name}" leads outside the scores folder (${this.dir})`)
    return path
  }

  private get open(): OpenProject {
    if (this.project) return this.project
    // The server restarts with its client: the conversation may go on from before, its work is in the .btm.
    const latest = this.scoreFiles().find((name) => name.toLowerCase().endsWith(PROJECT_EXTENSION))
    throw new WorkspaceError(
      'No score is open: call open_score or create_score first.' +
        (latest
          ? ` If this conversation already changed a score, the server was restarted since: open its ${PROJECT_EXTENSION} ` +
            `file again, everything is in it, undo steps included (last changed: "${latest}")`
          : ''),
      'Aucune partition n’est ouverte : demandez à Claude de l’ouvrir.',
    )
  }

  get session(): SessionState {
    return this.open.session
  }

  get score(): Score {
    return this.open.session.score
  }

  get isOpen(): boolean {
    return this.project !== undefined
  }

  /** Path of the open file inside the scores folder. */
  get file(): string {
    return relative(this.dir, this.open.path)
  }

  private modified(name: string): Date {
    return statSync(join(this.dir, name)).mtime
  }

  /** Names of the scores of the folder, latest first. */
  private scoreFiles(): string[] {
    return readdirSync(this.dir, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile() && SCORE_EXTENSIONS.includes(extname(entry.name).toLowerCase()))
      .map((entry) => relative(this.dir, join(entry.parentPath, entry.name)))
      .map((name) => ({ name, time: this.modified(name).getTime() }))
      .sort((a, b) => b.time - a.time)
      .map((file) => file.name)
  }

  list(): string {
    const files = this.scoreFiles()
    if (files.length === 0) return `No score in ${this.dir}. Create one with create_score.`
    const lines = files
      .slice(0, LIST_LIMIT)
      .map((name) => `- ${name} (${this.modified(name).toISOString().slice(0, 16)}Z)`)
    const more = files.length > LIST_LIMIT ? [`… and ${files.length - LIST_LIMIT} older files`] : []
    return [`Scores in ${this.dir}, latest first:`, ...lines, ...more].join('\n')
  }

  /** A .btm name of the folder that no file has yet. */
  private freeName(base: string, folder = ''): string {
    for (let n = 1; ; n++) {
      const name = join(folder, `${base}${n > 1 ? ` (${n})` : ''}${PROJECT_EXTENSION}`)
      if (!existsSync(join(this.dir, name))) return name
    }
  }

  /** A new file: never over an existing one. */
  private startProject(name: string, session: SessionState): void {
    const path = this.pathOf(name)
    const id = randomUUID()
    const text = serializeProject(session, id)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, text, { flag: 'wx' })
    this.project = { path, id, session, hash: hashOf(text) }
    this.command = undefined
  }

  create(title: string): string {
    const name = this.freeName(fileBaseName(title))
    this.startProject(name, newSession(createEmptyScore(title)))
    return `Created ${name}: one empty measure in C major, 4/4, no staff yet.\n\n${this.view()}`
  }

  /** The latest project beside a MusicXML file with its name, as an earlier import (or the app's backup) left it. */
  private projectBeside(path: string): string | undefined {
    const base = basename(path, extname(path))
    return this.scoreFiles().find((name) => {
      if (extname(name).toLowerCase() !== PROJECT_EXTENSION || join(this.dir, dirname(name)) !== dirname(path))
        return false
      const other = basename(name, extname(name))
      return other === base || (other.startsWith(`${base} (`) && /^\d+\)$/.test(other.slice(base.length + 2)))
    })
  }

  /** Whether the open project is this file, as it is on the disk now. */
  private holds(name: string): boolean {
    const { project } = this
    return (
      project !== undefined &&
      project.path === this.pathOf(name) &&
      existsSync(project.path) &&
      hashOf(readFileSync(project.path)) === project.hash
    )
  }

  /**
   * Goes on in this file: opened when another conversation opened another one, when the server restarted, or when
   * the app or OneDrive wrote a new version. Nothing is lost by it, since every change is already in its file.
   */
  use(name: string): void {
    if (!this.holds(name)) this.openScore(name)
  }

  /**
   * For the score view, which shows one file, whatever score is open now: that file, without changing the open one.
   */
  shown(name: string): Workspace {
    if (this.project?.path === this.pathOf(name)) {
      this.use(name)
      return this
    }
    let side = this.sides.get(name)
    if (!side) this.sides.set(name, (side = new Workspace(this.dir)))
    side.use(name)
    return side
  }

  openScore(name: string, importAgain = false): string {
    const path = this.pathOf(name)
    if (!existsSync(path))
      throw new WorkspaceError(
        `No file "${name}" in ${this.dir}. list_scores gives the names`,
        `« ${name} » n’est plus dans le dossier des partitions.`,
      )
    if (!SCORE_EXTENSIONS.includes(extname(path).toLowerCase()))
      throw new WorkspaceError(`"${name}" is not a score this server opens (${SCORE_EXTENSIONS.join(', ')})`)
    const existing = extname(path).toLowerCase() === PROJECT_EXTENSION ? undefined : this.projectBeside(path)
    if (existing && !importAgain)
      throw new WorkspaceError(
        `"${name}" already has a project, "${existing}", with the changes made since: open that one. Only if the user ` +
          'wants to start over from the MusicXML file, call open_score with import_again: true, which makes a new project',
      )
    const bytes = new Uint8Array(readFileSync(path))
    const opened = openBytes(bytes, basename(path), (data, fileName) => importScoreFile(data, fileName, parseXml))
    if (opened.kind === 'project') {
      this.project = { path, id: opened.id, session: opened.session, hash: hashOf(bytes) }
      this.command = undefined
      return `Opened ${this.file}.\n\n${this.view()}`
    }
    if (opened.kind !== 'import')
      throw new WorkspaceError(`"${name}" is a recording: open it in the BrainToMiouze app, which writes it as a take`)
    // The imported file stays as it is: the score goes on in a project beside it.
    const folder = relative(this.dir, dirname(path))
    const copy = this.freeName(basename(path, extname(path)), folder)
    this.startProject(copy, opened.session)
    const [entry] = opened.session.entries
    const notes = entry.warnings.map((warning) => `Warning: ${warning}`)
    return [`Imported ${name} as ${copy} (${entry.summary})`, ...notes, '', this.view()].join('\n')
  }

  /** Writes a new state of the open project, unless the file changed since it was read. */
  private save(session: SessionState): void {
    const project = this.open
    if (!existsSync(project.path))
      throw new WorkspaceError(
        `${this.file} is no longer in the folder: nothing was changed. Open or create a score again`,
        `${this.file} n’est plus dans le dossier : rien n’a été changé.`,
      )
    if (hashOf(readFileSync(project.path)) !== project.hash)
      throw new WorkspaceError(
        `${this.file} was changed by another program (the BrainToMiouze app, OneDrive…) since it was opened: nothing ` +
          'was changed here. Call open_score again to work on the new version',
        `${this.file} a été changé ailleurs (application, OneDrive…) : rien n’a été changé ici. Demandez à Claude de le rouvrir.`,
      )
    const text = serializeProject(session, project.id)
    // Written beside, then renamed: an interrupted write never leaves half a file.
    const temporary = `${project.path}.${process.pid}.tmp`
    try {
      writeFileSync(temporary, text)
      renameSync(temporary, project.path)
    } catch (error) {
      rmSync(temporary, { force: true })
      throw new WorkspaceError(
        `${this.file} could not be written (${error instanceof Error ? error.message : String(error)}): nothing was changed`,
        `${this.file} n’a pas pu être écrit : rien n’a été changé. Réessayez.`,
      )
    }
    this.project = { ...project, session, hash: hashOf(text) }
  }

  /** The score as text, around the written end or on given measures, with the captures of the project. */
  view(): string {
    const { score } = this
    return [scoreView(score, viewRange(score)), captureView(score)].filter(Boolean).join('\n\n')
  }

  startCommand(text: string, confirmed: boolean): string {
    this.command = { text, origin: this.score, confirmed }
    return this.view()
  }

  /** Runs one of the app's tools on the open score and writes the file. */
  runTool(name: string, input: unknown): ToolReply {
    const { score, session } = this
    const command = this.command
    const context = {
      origin: command?.origin ?? score,
      confirmed: command?.confirmed ?? false,
      command: command?.text,
      answers: command?.confirmed ? [command.text] : [],
    }
    const outcome = executeTool(score, { id: 'mcp', name, input }, context)
    const { content, isError } = outcome.result
    if (isError || outcome.score === score) return { text: content, isError }

    const call = { name, input, ok: true, result: content }
    const previous = command?.entryId
    const last = session.undoStack.at(-1)
    if (command && previous !== undefined && last?.entryId === previous) {
      // Same command: the change joins its history entry and its undo step.
      const entries = session.entries.map((entry) => {
        if (entry.id !== previous) return entry
        const calls = [...entry.calls, call]
        return {
          ...entry,
          calls,
          summary: summaryOf(calls),
          warnings: [...new Set([...entry.warnings, ...outcome.warnings])],
        }
      })
      this.save({
        ...session,
        score: outcome.score,
        entries,
        undoStack: [...session.undoStack.slice(0, -1), { ...last, after: outcome.score }],
        redoStack: [],
        lastChangedIds: [...new Set([...session.lastChangedIds, ...outcome.changedIds])],
      })
      return { text: content, isError }
    }
    const pushed = pushEntry(session, {
      command: command?.text ?? `Modification depuis Claude (${name})`,
      kind: 'agent',
      status: 'done',
      summary: summaryOf([call]),
      warnings: outcome.warnings,
      calls: [call],
      questions: [],
      provider: MCP_PROVIDER,
    })
    this.save({
      ...session,
      score: outcome.score,
      entries: pushed.entries,
      nextEntryId: pushed.nextEntryId,
      undoStack: [...session.undoStack, { entryId: pushed.id, before: score, after: outcome.score }].slice(-UNDO_LIMIT),
      redoStack: [],
      lastChangedIds: outcome.changedIds,
    })
    if (command) command.entryId = pushed.id
    return { text: content, isError }
  }

  /** Undoes or redoes one step: a command from here, or one made in the app. */
  step(direction: 'undo' | 'redo'): string {
    const { session } = this
    const next = direction === 'undo' ? undo(session) : redo(session)
    const entry = next.entries[next.entries.length - 1]
    if (entry.status === 'failed') return direction === 'undo' ? 'Nothing to undo.' : 'Nothing to redo.'
    this.save(next)
    this.command = undefined
    return entry.summary
  }

  /** Writes the MusicXML beside the project, for MuseScore: over its own last export, never over another file. */
  exportMusicXml(): string {
    const path = this.open.path.slice(0, -extname(this.open.path).length)
    const known = this.exports.get(this.open.path)
    let target = known ?? `${path}.musicxml`
    for (let n = 2; !known && existsSync(target); n++) target = `${path} (${n}).musicxml`
    writeFileSync(target, toMusicXml(this.score))
    this.exports.set(this.open.path, target)
    return `Exported to ${target}. MuseScore Studio opens it.`
  }
}

function summaryOf(calls: { name: string }[]): string {
  return `Depuis Claude : ${[...new Set(calls.map((call) => call.name))].join(', ')}.`
}
