/**
 * Two devices signed in to the same OneDrive, each with its own browser storage: what one sees after
 * the other opened or changed the same score. `Device` follows the app (App.svelte): `openProject`
 * saves the project, and every save schedules a backup; `openFromDrive` first adopts the file.
 *
 * Until 1 Jan. 2027, opening a score was enough to rewrite its file, and the next device to change it
 * wrote a « (conflit …) » copy.
 */
import { describe, expect, it } from 'vitest'
import { parseProject, serializeProject } from '../project/format'
import { newSession, renameSession, type SessionEntry, type SessionState } from '../session/session'
import { type BackupConflict, ProjectBackups } from './backup'
import { CloudError, type PutOptions, type RemoteDrive, type RemoteItem } from './folder'

const ID = '3f2a9c1b-0000-4000-8000-000000000000'
const FILE = 'partitions/Sursis (3f2a9c1b).btm'

/** One OneDrive for every device: a version (cTag) per content, a write refused over another version. */
class SharedDrive implements RemoteDrive {
  readonly label = 'OneDrive partagé'
  private files = new Map<string, { item: RemoteItem; data: Uint8Array; path: string }>()
  private counter = 0

  paths = () => [...this.files.values()].map((file) => file.path).sort()
  conflictCopies = () => this.paths().filter((path) => path.includes('conflit') && path.endsWith('.btm'))
  item = (path: string) => this.at(path)!.item
  text = (path: string) => new TextDecoder().decode(this.at(path)!.data)
  /** The commands kept in a .btm of the drive. */
  commands = (path: string) => parseProject(this.text(path)).session.entries.map((entry) => entry.command)

  private at(path: string) {
    return [...this.files.values()].find((file) => file.path === path)
  }
  async check() {
    return 'ok'
  }
  async write() {
    return { url: '', id: '' }
  }
  async put(path: string, data: Uint8Array, options: PutOptions = {}): Promise<RemoteItem> {
    const file = options.itemId ? this.files.get(options.itemId) : this.at(path)
    if (options.itemId && !file) throw new CloudError('missing', 404, 'missing')
    if (options.expect && file && file.item.version !== options.expect)
      throw new CloudError('conflict', 412, 'conflict')
    const version = `v${++this.counter}`
    const item = file
      ? { ...file.item, version, size: data.length }
      : { id: `i${this.counter}`, name: path.split('/').at(-1)!, size: data.length, modified: '', version }
    this.files.set(item.id, { item, data, path: file?.path ?? path })
    return item
  }
  async list(folder: string) {
    return [...this.files.values()].filter((file) => file.path.startsWith(`${folder}/`)).map((file) => file.item)
  }
  async stat(itemId: string) {
    return this.files.get(itemId)?.item
  }
  async read(itemId: string) {
    return this.files.get(itemId)!.data
  }
  async rename(itemId: string, name: string) {
    const file = this.files.get(itemId)!
    file.path = file.path.replace(/[^/]+$/, name)
    file.item = { ...file.item, name }
    return file.item
  }
}

/** Every save is a minute after the previous one, whatever the device. */
let minutes = 0
const clock = () => new Date(Date.UTC(2027, 0, 1, 10, ++minutes))

/** A browser with its own projects and its own record of what it backed up. */
class Device {
  readonly projects = new Map<string, SessionState>()
  readonly conflicts: BackupConflict[] = []
  private readonly storage = new Map<string, string>()
  private readonly backups: ProjectBackups

  constructor(private readonly drive: SharedDrive) {
    this.backups = new ProjectBackups(
      drive,
      {
        project: async (id) => {
          const session = this.projects.get(id)
          if (!session) return undefined
          return { title: session.score.title, btm: serializeProject(session, id, clock()), revision: session }
        },
        replace: async (id, online, revision) => {
          if (this.projects.get(id) !== revision) return false
          this.save(parseProject(new TextDecoder().decode(online)).session)
          return true
        },
        sounds: async () => [],
      },
      { onConflict: (conflict) => this.conflicts.push(conflict) },
      { getItem: (key) => this.storage.get(key) ?? null, setItem: (key, value) => void this.storage.set(key, value) },
      clock,
    )
  }

  /** `openProject` and `update` of the app: `persist` saves, then schedules a backup. */
  save(session: SessionState): void {
    this.projects.set(ID, session)
    this.backups.schedule(ID, 60_000)
  }
  /** « Mes partitions → Sur OneDrive »: `adopt`, then `openChosenFile`. */
  async openFromDrive(path = FILE): Promise<void> {
    const item = this.drive.item(path)
    const bytes = await this.drive.read(item.id)
    this.backups.adopt(ID, item, bytes)
    this.save(parseProject(new TextDecoder().decode(bytes)).session)
  }
  /** « Ouvrir un fichier… » or a file shared to the app: the same file, not known as OneDrive's. */
  openAsFile(text: string): void {
    this.save(parseProject(text).session)
  }
  /** « Mes partitions » of this browser, or the score shown again: nothing changes in it. */
  reopen(): void {
    this.save(this.projects.get(ID)!)
  }
  edit(command: string): void {
    const session = this.projects.get(ID)!
    const entry = {
      id: session.nextEntryId,
      command,
      kind: 'manual',
      status: 'done',
      summary: command,
      warnings: [],
      calls: [],
      questions: [],
      provider: '',
    } satisfies SessionEntry
    this.save({ ...session, entries: [...session.entries, entry], nextEntryId: session.nextEntryId + 1 })
  }
  /** The app back to the front. */
  async front(): Promise<void> {
    this.backups.check(ID)
    await this.backups.settled()
  }
  /** The person keeps this device's version (the app saves the other one as a score of its own). */
  keepHere(): void {
    const { item, online } = this.conflicts.at(-1)!
    this.backups.adopt(ID, item, online)
  }
  commands = () => this.projects.get(ID)!.entries.map((entry) => entry.command)
  /** The few seconds after a change, then the backup. */
  backup = () => this.backups.flush()
}

async function surfaceCreates() {
  const drive = new SharedDrive()
  const surface = new Device(drive)
  const phone = new Device(drive)
  surface.save(renameSession(newSession(), 'Sursis'))
  surface.edit('Surface 1')
  await surface.backup()
  return { drive, surface, phone }
}

describe('two devices on the same OneDrive', () => {
  it('opening a score from OneDrive does not write it back', async () => {
    const { drive, phone } = await surfaceCreates()
    const { version } = drive.item(FILE)
    await phone.openFromDrive()
    await phone.backup()
    expect(drive.item(FILE).version).toBe(version)
  })

  it('opened on the phone without a change: the next change on the Surface is no conflict', async () => {
    const { drive, surface, phone } = await surfaceCreates()
    await phone.openFromDrive()
    await phone.backup()
    surface.edit('Surface 2')
    await surface.backup()
    expect(drive.conflictCopies()).toEqual([])
  })

  it('opened on the phone, then only shown again on the Surface: no conflict', async () => {
    const { drive, surface, phone } = await surfaceCreates()
    await phone.openFromDrive()
    await phone.backup()
    surface.reopen()
    await surface.backup()
    expect(drive.conflictCopies()).toEqual([])
  })

  it('an old copy only shown again on the phone is no conflict', async () => {
    const { drive, surface, phone } = await surfaceCreates()
    await phone.openFromDrive()
    await phone.backup()
    await surface.openFromDrive()
    surface.edit('Surface 2')
    await surface.backup()
    phone.reopen()
    await phone.backup()
    expect(drive.conflictCopies()).toEqual([])
  })

  it('changed on the Surface only: the phone takes that version when it comes back to the front', async () => {
    const { drive, surface, phone } = await surfaceCreates()
    await phone.openFromDrive()
    await phone.backup()
    surface.edit('Surface 2')
    await surface.backup()
    const { version } = drive.item(FILE)
    await phone.front()
    await phone.backup()
    expect(phone.commands()).toEqual(['Surface 1', 'Surface 2'])
    expect(drive.item(FILE).version).toBe(version)
    phone.edit('Phone 3')
    await phone.backup()
    await surface.front()
    expect(surface.commands()).toEqual(['Surface 1', 'Surface 2', 'Phone 3'])
    expect([...surface.conflicts, ...phone.conflicts]).toEqual([])
  })

  it('changed on both devices: asked, nothing written before the choice, then both go on together', async () => {
    const { drive, surface, phone } = await surfaceCreates()
    await phone.openFromDrive()
    phone.edit('Phone 1')
    await phone.backup()
    surface.edit('Surface 2')
    await surface.backup()
    expect(surface.conflicts).toHaveLength(1)
    expect(drive.commands(FILE)).toEqual(['Surface 1', 'Phone 1'])
    surface.keepHere()
    await surface.backup()
    expect(drive.commands(FILE)).toEqual(['Surface 1', 'Surface 2'])
    await phone.front()
    expect(phone.commands()).toEqual(['Surface 1', 'Surface 2'])
    expect(phone.conflicts).toEqual([])
    expect(drive.conflictCopies()).toEqual([])
  })

  it('opened as a file rather than from « Sur OneDrive »: never written over a newer version', async () => {
    const { drive, surface, phone } = await surfaceCreates()
    const downloaded = drive.text(FILE)
    surface.edit('Surface 2')
    await surface.backup()
    phone.openAsFile(downloaded)
    await phone.backup()
    expect(drive.commands(FILE)).toEqual(['Surface 1', 'Surface 2'])
    expect(phone.conflicts).toHaveLength(1)
  })
})
