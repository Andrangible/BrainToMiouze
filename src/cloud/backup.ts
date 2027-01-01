/**
 * Backups of the projects to an online drive (OneDrive today), whatever the provider: a few seconds
 * after each change, the project's .btm (everything: score, history, undo steps) and its MusicXML
 * (opened as it is by MuseScore) are written, and the sounds of its takes once each. Projects waiting
 * for a backup are kept in localStorage, so that a backup missed offline or signed out is made later.
 *
 * The same project can be open on several devices. Each one keeps a fingerprint of the project as it
 * last was both here and online (`content`), and compares three things: that, this device's project and
 * the file online. Only this device changed: written. Only the file online changed: loaded here. Both
 * changed: nothing is written, the person chooses (`onConflict`), and the project waits until then.
 */
import { CloudError, type RemoteDrive, type RemoteItem } from './folder'
import { driveName } from './onedrive'

export const PROJECTS_FOLDER = 'partitions'
export const SOUNDS_FOLDER = 'prises'
const STORAGE_KEY = 'btm.backup'
/** Changes that follow each other within this time make one backup. */
export const BACKUP_DELAY_MS = 4000

interface ItemRef {
  id: string
  name: string
  version: string
  /** The .btm: fingerprint of the project when this device and the file online last held the same. */
  content?: string
  /** Fingerprint of the bytes written last, kept until 1 Jan. 2027 instead of `content`. */
  hash?: string
}

export interface ProjectBackup {
  btm?: ItemRef
  xml?: ItemRef
  /** The .btm was written, its MusicXML not yet. */
  xmlDue?: boolean
  /** Keys of the sounds already sent. */
  sounds: string[]
  /** ISO time of the last backup. */
  at?: string
}

interface BackupStore {
  pending: string[]
  projects: Record<string, ProjectBackup>
}

/** What a backup needs from the app: the project as saved in the browser. */
export interface BackupSource {
  /** `revision` tells `replace` whether the project changed since. */
  project(id: string): Promise<{ title: string; btm: string; musicXml?: string; revision?: unknown } | undefined>
  sounds(id: string): Promise<{ key: string; name: string; wav: Uint8Array }[]>
  /**
   * The project changed on another device and not here: the app takes the file online instead of its own.
   * False when it cannot now (a command is running, the project changed since `revision`): tried again later.
   */
  replace(id: string, online: Uint8Array, revision: unknown): Promise<boolean>
}

/** A project changed here and on another device since they last were the same. */
export interface BackupConflict {
  projectId: string
  title: string
  /** The file online, and what it holds. */
  item: RemoteItem
  online: Uint8Array
}

export type BackupStatus =
  | { phase: 'idle'; at?: string }
  | { phase: 'saving' }
  /** Everything else is backed up; these projects wait for the person's choice. */
  | { phase: 'conflict'; titles: string[] }
  | { phase: 'error'; message: string; reason?: CloudError['reason'] }

export interface BackupEvents {
  onStatus?: (status: BackupStatus) => void
  /**
   * The person must choose a version; told again at each backup or check until `adopt` says what was
   * chosen. Until then the project is not written online.
   */
  onConflict?: (conflict: BackupConflict) => void
  /** A project's backup failed (for the debug log). */
  onError?: (projectId: string, error: unknown) => void
}

/** `Sursis (3f2a9c1b)`: the title for the person, the id's start so that two titles never mix. */
export function backupBaseName(title: string, projectId: string): string {
  return `${driveName(title)} (${projectId.slice(0, 8)})`
}

/**
 * A fingerprint of a file's content (cyrb53 and the length): enough to tell whether two are the same. Synchronous, unlike crypto.subtle, so backups stay in timer order.
 */
export function fingerprint(data: Uint8Array): string {
  let h1 = 0xdeadbeef
  let h2 = 0x41c6ce57
  for (const byte of data) {
    h1 = Math.imul(h1 ^ byte, 2654435761)
    h2 = Math.imul(h2 ^ byte, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return `${data.length}:${(h2 >>> 0).toString(16)}${(h1 >>> 0).toString(16)}`
}

/** An object's keys in alphabetical order: the browser's database and a file may not keep the same one. */
const sortKeys = (_: string, value: unknown) =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
    : value

const snapshotIds = (stack: unknown) =>
  Array.isArray(stack) ? stack.map((snapshot: { entryId?: unknown }) => snapshot.entryId) : stack

/**
 * A fingerprint of the project in a .btm: its session only, whatever the time it was saved, the device,
 * the format version and the order of the keys. The undo steps count by their entries: their scores (up
 * to a hundred, most of the file) never change without the history. A file that is not a .btm counts by its bytes.
 */
export function projectFingerprint(data: Uint8Array): string {
  try {
    const { session } = JSON.parse(new TextDecoder().decode(data)) as { session?: Record<string, unknown> }
    if (session) {
      const light = {
        ...session,
        undoStack: snapshotIds(session.undoStack),
        redoStack: snapshotIds(session.redoStack),
      }
      return fingerprint(new TextEncoder().encode(JSON.stringify(light, sortKeys)))
    }
  } catch {
    // Not JSON.
  }
  return fingerprint(data)
}

/** Errors that stop every backup until the person or the network comes back; others stop one project. */
const stopsAll = (error: unknown) =>
  !(error instanceof CloudError) || error.reason === 'signin' || error.reason === 'offline'

/** Copies written next to the file by a conflict until 1 Jan. 2027; the device that wrote one follows it. */
const isConflictCopy = (name: string) => name.includes(' (conflit ')

/** Done, or to try again: the person must choose, or the app was busy. */
type Outcome = 'done' | 'conflict' | 'busy'

export class ProjectBackups {
  private store: BackupStore
  private timer: ReturnType<typeof setTimeout> | undefined
  private running: Promise<void> | undefined
  private again = false
  /** Projects changed again while being backed up: they stay pending. */
  private readonly changed = new Set<string>()
  /** Projects to compare with the file online, without a change here. */
  private readonly checks = new Set<string>()
  /** Conflicts waiting for a choice, by project: the file online is not read again at each change here. */
  private readonly conflicts = new Map<string, BackupConflict>()

  constructor(
    private readonly drive: RemoteDrive,
    private readonly source: BackupSource,
    private readonly events: BackupEvents = {},
    private readonly storage: Pick<Storage, 'getItem' | 'setItem'> = localStorage,
    private readonly now: () => Date = () => new Date(),
  ) {
    this.store = this.load()
  }

  private load(): BackupStore {
    try {
      const value = JSON.parse(this.storage.getItem(STORAGE_KEY) ?? '') as BackupStore
      if (Array.isArray(value.pending) && value.projects) return value
    } catch {
      // Nothing saved yet.
    }
    return { pending: [], projects: {} }
  }

  private save(): void {
    this.storage.setItem(STORAGE_KEY, JSON.stringify(this.store))
  }

  /** What is known of a project's backup (for « Mes partitions »). */
  state(projectId: string): ProjectBackup | undefined {
    return this.store.projects[projectId]
  }

  get pending(): readonly string[] {
    return this.store.pending
  }

  /** A project changed: backed up after a short delay. */
  schedule(projectId: string, delay = BACKUP_DELAY_MS): void {
    this.changed.add(projectId)
    if (!this.store.pending.includes(projectId)) {
      this.store.pending.push(projectId)
      this.save()
    }
    clearTimeout(this.timer)
    this.timer = setTimeout(() => void this.flush(), delay)
  }

  /** A project opened, or the app back to the front: was it changed on another device? */
  check(projectId: string): void {
    if (!this.store.projects[projectId]?.btm) return
    this.checks.add(projectId)
    void this.flush()
  }

  /** The choice is still to be made: nothing settled it since (the other device, the file opened from the drive). */
  isWaiting(conflict: BackupConflict): boolean {
    return this.conflicts.get(conflict.projectId)?.item.version === conflict.item.version
  }

  /** Resolves when no backup is running. */
  async settled(): Promise<void> {
    while (this.running) await this.running
  }

  /**
   * This device has seen what the file online holds (opened from the drive, or compared by the person):
   * later backups write this device's project over it. Call it when no backup is running (`settled`).
   */
  adopt(projectId: string, item: RemoteItem, data: Uint8Array): void {
    this.conflicts.delete(projectId)
    this.follow(projectId, item, projectFingerprint(data))
  }

  private follow(projectId: string, item: RemoteItem, content: string): ProjectBackup {
    const state = (this.store.projects[projectId] ??= { sounds: [] })
    state.btm = { id: item.id, name: item.name, version: item.version, content }
    this.save()
    return state
  }

  /** Backs up every project waiting; one run at a time, another one after it if needed. */
  flush(): Promise<void> {
    clearTimeout(this.timer)
    if (this.running) {
      this.again = true
      return this.running
    }
    this.running = this.run().finally(() => {
      this.running = undefined
      if (this.again) {
        this.again = false
        void this.flush()
      }
    })
    return this.running
  }

  private async run(): Promise<void> {
    const waiting = this.store.pending.length > 0
    const ids = new Set([...this.store.pending, ...this.checks])
    this.checks.clear()
    if (ids.size === 0) return
    if (waiting) this.events.onStatus?.({ phase: 'saving' })
    let failure: unknown
    const undecided: string[] = []
    for (const id of ids) {
      this.changed.delete(id)
      try {
        const outcome = await this.sync(id)
        if (outcome === 'conflict') undecided.push(this.conflicts.get(id)!.title)
        if (outcome !== 'done') continue
      } catch (error) {
        // One project that fails (a name refused, a file too big) does not hold back the others.
        failure = error
        this.events.onError?.(id, error)
        if (stopsAll(error)) break
        continue
      }
      if (!this.changed.has(id)) this.store.pending = this.store.pending.filter((pending) => pending !== id)
      this.save()
    }
    if (failure) {
      const message = failure instanceof Error ? failure.message : String(failure)
      const reason = failure instanceof CloudError ? failure.reason : undefined
      // Nothing to back up, only a look at the file online: being offline is no news.
      if (waiting || reason !== 'offline') this.events.onStatus?.({ phase: 'error', message, reason })
      return
    }
    if (undecided.length > 0) this.events.onStatus?.({ phase: 'conflict', titles: undecided })
    else if (waiting) this.events.onStatus?.({ phase: 'idle', at: this.now().toISOString() })
  }

  /** Brings a project and its file online to the same content, unless both changed. */
  private async sync(id: string): Promise<Outcome> {
    // The file can change online between the comparison and the write: compared again.
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.compare(id)
      } catch (error) {
        const moved = error instanceof CloudError && (error.reason === 'conflict' || error.reason === 'missing')
        if (!moved || attempt === 3) throw error
      }
    }
  }

  private async compare(id: string): Promise<Outcome> {
    const known = this.store.projects[id]?.btm
    const item = (known && (await this.drive.stat(known.id))) ?? (await this.findOnline(id))
    const same = !!known && item?.id === known.id && item.version === known.version
    if (same && !this.store.pending.includes(id)) return 'done'

    const project = await this.source.project(id)
    if (!project) return 'done' // Deleted from this browser: its backup stays online.
    const name = `${backupBaseName(project.title, id)}.btm`
    const data = new TextEncoder().encode(project.btm)
    const here = projectFingerprint(data)
    if (!item) {
      // Never written, or deleted online.
      this.written(id, await this.drive.put(`${PROJECTS_FOLDER}/${name}`, data), here)
      return this.sendRest(id, project)
    }

    let bytes: Uint8Array | undefined
    let online = same ? known.content : undefined
    if (!online) {
      const conflict = this.conflicts.get(id)
      const read = conflict?.item.id === item.id && conflict.item.version === item.version
      bytes = read ? conflict.online : await this.drive.read(item.id)
      online = projectFingerprint(bytes)
    }
    let common = known?.content
    // Followed before `content` was kept: the file online still tells what it was, if it did not change.
    if (!common && known && bytes && (same || known.hash === fingerprint(bytes))) common = online

    if (here === online) {
      // Only the version changed (OneDrive's own updates, the same change made here): nothing to write.
      this.conflicts.delete(id)
      this.follow(id, item, here)
      return this.sendRest(id, project)
    }
    if (online === common) {
      this.conflicts.delete(id)
      const target = `${PROJECTS_FOLDER}/${item.name}`
      this.written(id, await this.drive.put(target, data, { itemId: item.id, expect: item.version }), here)
      await this.rename(id, name)
      return this.sendRest(id, project)
    }
    bytes ??= await this.drive.read(item.id)
    if (here === common) {
      // The sounds first: the other version may not have their takes.
      await this.sendSounds(id, project.title)
      if (!(await this.source.replace(id, bytes, project.revision))) return 'busy'
      this.conflicts.delete(id)
      this.follow(id, item, online)
      return 'done'
    }
    const conflict = { projectId: id, title: project.title, item, online: bytes }
    this.conflicts.set(id, conflict)
    this.events.onConflict?.(conflict)
    return 'conflict'
  }

  /**
   * The project's file online, for a device that does not know it (a .btm opened as a file), whatever
   * its title there; a copy left by an old conflict only when the file itself is gone.
   */
  private async findOnline(id: string): Promise<RemoteItem | undefined> {
    const files = (await this.list()).filter((item) => item.name.includes(` (${id.slice(0, 8)})`))
    return files.find((item) => !isConflictCopy(item.name)) ?? files[0]
  }

  private written(id: string, item: RemoteItem, content: string): void {
    const state = this.follow(id, item, content)
    state.xmlDue = true
    this.save()
  }

  /** The title changed: the file takes its new name. The version written stays the one to compare with. */
  private async rename(id: string, name: string): Promise<void> {
    const btm = this.store.projects[id].btm!
    if (btm.name === name || isConflictCopy(btm.name)) return
    try {
      btm.name = (await this.drive.rename(btm.id, name)).name
      this.save()
    } catch (error) {
      // Name already taken: the file keeps the old one.
      if (stopsAll(error)) throw error
    }
  }

  /** What goes with the .btm: its MusicXML if the .btm was written, and the sounds not sent yet. */
  private async sendRest(id: string, project: { title: string; musicXml?: string }): Promise<Outcome> {
    const state = this.store.projects[id]
    if (state.xmlDue) {
      if (project.musicXml)
        await this.writeXml(state, `${backupBaseName(project.title, id)}.musicxml`, project.musicXml)
      state.xmlDue = undefined
      this.save()
    }
    await this.sendSounds(id, project.title)
    state.at = this.now().toISOString()
    this.save()
    return 'done'
  }

  private async sendSounds(id: string, title: string): Promise<void> {
    const state = this.store.projects[id]
    for (const sound of await this.source.sounds(id)) {
      if (state.sounds.includes(sound.key)) continue
      await this.drive.put(`${SOUNDS_FOLDER}/${backupBaseName(title, id)}/${sound.name}`, sound.wav)
      state.sounds.push(sound.key)
      this.save()
    }
  }

  /** The MusicXML is made from the .btm: written over whatever is there, renamed if the title changed. */
  private async writeXml(state: ProjectBackup, name: string, xml: string): Promise<void> {
    const data = new TextEncoder().encode(xml)
    const path = `${PROJECTS_FOLDER}/${name}`
    const written = (item: RemoteItem) => (state.xml = { id: item.id, name: item.name, version: item.version })
    if (state.xml) {
      try {
        if (state.xml.name !== name) {
          try {
            await this.drive.rename(state.xml.id, name)
          } catch (error) {
            // Name already taken, or file gone: the write below tells which.
            if (stopsAll(error)) throw error
          }
        }
        written(await this.drive.put(path, data, { itemId: state.xml.id }))
        return
      } catch (error) {
        if (!(error instanceof CloudError) || error.reason !== 'missing') throw error
        // Deleted online: written again at its path.
      }
    }
    written(await this.drive.put(path, data))
  }

  /** The projects kept online, newest first. */
  async list(): Promise<RemoteItem[]> {
    const items = await this.drive.list(PROJECTS_FOLDER)
    return items.filter((item) => item.name.endsWith('.btm')).sort((a, b) => b.modified.localeCompare(a.modified))
  }
}
