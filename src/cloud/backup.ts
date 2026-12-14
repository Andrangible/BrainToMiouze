/**
 * Backups of the projects to an online drive (OneDrive today), whatever the provider: a few seconds
 * after each change, the project's .btm (everything: score, history, undo steps) and its MusicXML
 * (opened as it is by MuseScore) are written, and the sounds of its takes once each. Projects waiting
 * for a backup are kept in localStorage, so that a backup missed offline or signed out is made later.
 * A change made on another device is never overwritten: the .btm is written over its last known
 * version only, otherwise this device's version goes next to it as a copy.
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
}

export interface ProjectBackup {
  btm?: ItemRef
  xml?: ItemRef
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
  project(id: string): Promise<{ title: string; btm: string; musicXml?: string } | undefined>
  sounds(id: string): Promise<{ key: string; name: string; wav: Uint8Array }[]>
}

export type BackupStatus =
  | { phase: 'idle'; at?: string }
  | { phase: 'saving' }
  | { phase: 'error'; message: string; reason?: CloudError['reason'] }

export interface BackupEvents {
  onStatus?: (status: BackupStatus) => void
  /** A project changed elsewhere: this device's version was kept as a copy. */
  onConflict?: (title: string, copyName: string) => void
}

/** `Sursis (3f2a9c1b)`: the title for the person, the id's start so that two titles never mix. */
export function backupBaseName(title: string, projectId: string): string {
  return `${driveName(title)} (${projectId.slice(0, 8)})`
}

const stamp = (now: Date) => now.toISOString().slice(0, 16).replace('T', ' ').replace(':', 'h')

export class ProjectBackups {
  private store: BackupStore
  private timer: ReturnType<typeof setTimeout> | undefined
  private running: Promise<void> | undefined
  private again = false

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
    if (!this.store.pending.includes(projectId)) {
      this.store.pending.push(projectId)
      this.save()
    }
    clearTimeout(this.timer)
    this.timer = setTimeout(() => void this.flush(), delay)
  }

  /** A project opened from the drive: later backups write over that file. */
  adopt(projectId: string, item: RemoteItem): void {
    const known = this.store.projects[projectId]
    this.store.projects[projectId] = { ...known, sounds: known?.sounds ?? [], btm: item }
    this.save()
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
    if (this.store.pending.length === 0) return
    this.events.onStatus?.({ phase: 'saving' })
    for (const id of [...this.store.pending]) {
      try {
        await this.backup(id)
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        const reason = error instanceof CloudError ? error.reason : undefined
        this.events.onStatus?.({ phase: 'error', message, reason })
        return
      }
      this.store.pending = this.store.pending.filter((pending) => pending !== id)
      this.save()
    }
    this.events.onStatus?.({ phase: 'idle', at: this.now().toISOString() })
  }

  private async backup(id: string): Promise<void> {
    const project = await this.source.project(id)
    if (!project) return // Deleted from this browser: its backup stays online.
    const state: ProjectBackup = this.store.projects[id] ?? { sounds: [] }
    const base = backupBaseName(project.title, id)
    const encode = (text: string) => new TextEncoder().encode(text)

    state.btm = await this.writeTracked(state.btm, `${base}.btm`, encode(project.btm), true, (copy) =>
      this.events.onConflict?.(project.title, copy),
    )
    if (project.musicXml) state.xml = await this.writeTracked(state.xml, `${base}.musicxml`, encode(project.musicXml))
    this.store.projects[id] = state
    this.save()

    for (const sound of await this.source.sounds(id)) {
      if (state.sounds.includes(sound.key)) continue
      await this.drive.put(`${SOUNDS_FOLDER}/${base}/${sound.name}`, sound.wav)
      state.sounds.push(sound.key)
      this.save()
    }
    state.at = this.now().toISOString()
    this.save()
  }

  /**
   * Writes a file of the project over the one written last time (renamed if the title changed);
   * with `guarded`, only over the version written last time, otherwise as a copy next to it.
   */
  private async writeTracked(
    known: ItemRef | undefined,
    name: string,
    data: Uint8Array,
    guarded = false,
    onCopy?: (copyName: string) => void,
  ): Promise<ItemRef> {
    if (known) {
      try {
        if (known.name !== name && !known.name.includes(' (conflit ')) {
          try {
            known = { ...known, ...(await this.drive.rename(known.id, name)) }
          } catch (error) {
            // Name already taken, or file gone: the write below tells which.
            if (!(error instanceof CloudError) || error.reason === 'signin' || error.reason === 'offline') throw error
          }
        }
        const item = await this.drive.put(`${PROJECTS_FOLDER}/${name}`, data, {
          itemId: known.id,
          expect: guarded ? known.version : undefined,
        })
        return { id: item.id, name: item.name, version: item.version }
      } catch (error) {
        if (!(error instanceof CloudError)) throw error
        if (error.reason === 'conflict') {
          const copy = name.replace(/(\.[^.]+)$/, ` (conflit ${stamp(this.now())})$1`)
          const item = await this.drive.put(`${PROJECTS_FOLDER}/${copy}`, data)
          onCopy?.(copy)
          return { id: item.id, name: item.name, version: item.version }
        }
        if (error.reason !== 'missing') throw error
        // Deleted online: written again at its path.
      }
    }
    const item = await this.drive.put(`${PROJECTS_FOLDER}/${name}`, data)
    return { id: item.id, name: item.name, version: item.version }
  }

  /** The projects kept online, newest first. */
  async list(): Promise<RemoteItem[]> {
    const items = await this.drive.list(PROJECTS_FOLDER)
    return items.filter((item) => item.name.endsWith('.btm')).sort((a, b) => b.modified.localeCompare(a.modified))
  }
}
