/**
 * The versions of the scores shown in conversations: a view goes on showing its own, as it was then, whatever
 * happened to the score since. They are kept in the person's folder, apart from the scores (which OneDrive may
 * sync), one small file per version, in the format of the projects, so that later versions of the app can read them.
 */
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { strFromU8, strToU8, unzlibSync, zlibSync } from 'fflate'
import type { Score } from '../engine/model/types'
import { parseProject, serializeProject } from '../project/format'
import { newSession, type SessionState } from '../session/session'
import { WorkspaceError } from './workspace'

export interface ShownVersion {
  score: Score
  /** Notes of the last command then, in blue. */
  changed: string[]
}

/** Sorted keys: a score read again from its file has the same text as the one that was written. */
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, item: unknown) =>
    item && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : item,
  )
const hash = (value: unknown, length: number) =>
  createHash('sha256').update(canonical(value)).digest('hex').slice(0, length)

const ID = /^[0-9a-f]{24}-[0-9a-f]{8}$/
/** Name of a state: its score, then its blue notes. */
export const versionOf = ({ score, lastChangedIds }: SessionState) => `${hash(score, 24)}-${hash(lastChangedIds, 8)}`
/** The same score, whatever notes are in blue. */
export const sameScore = (a: string, b: string) => a.split('-')[0] === b.split('-')[0]

export function defaultVersionsDir(env = process.env.BTM_VERSIONS_DIR): string {
  return env || join(homedir(), '.braintomiouze', 'versions')
}

export class Versions {
  /** Those of this run, so that a folder that cannot be written does not stop the views. */
  private readonly recent = new Map<string, ShownVersion>()

  constructor(private readonly dir: string) {}

  keep(session: SessionState): string {
    const id = versionOf(session)
    if (this.recent.has(id)) return id
    this.recent.set(id, { score: session.score, changed: session.lastChangedIds })
    const alone = { ...newSession(session.score), lastChangedIds: session.lastChangedIds }
    try {
      mkdirSync(this.dir, { recursive: true })
      writeFileSync(join(this.dir, id), zlibSync(strToU8(serializeProject(alone, id))), { flag: 'wx' })
    } catch (error) {
      // Already kept by an earlier run, or by another client.
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') console.error(error)
    }
    return id
  }

  get(id: string): ShownVersion {
    const known = this.recent.get(id)
    if (known) return known
    try {
      if (!ID.test(id)) throw new Error(`Not a version: ${id}`)
      const { session } = parseProject(strFromU8(unzlibSync(new Uint8Array(readFileSync(join(this.dir, id))))))
      const version = { score: session.score, changed: session.lastChangedIds }
      this.recent.set(id, version)
      return version
    } catch (error) {
      console.error(error)
      throw new WorkspaceError(
        `Version ${id} cannot be read`,
        'Cette version de la partition n’est plus gardée sur cet ordinateur.',
      )
    }
  }
}
