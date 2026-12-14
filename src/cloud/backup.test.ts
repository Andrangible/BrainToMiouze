import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ProjectBackups, type BackupSource, type BackupStatus } from './backup'
import { CloudError, type PutOptions, type RemoteDrive, type RemoteItem } from './folder'

/** An online drive in memory, with versions like OneDrive's eTags. */
class MemoryDrive implements RemoteDrive {
  readonly label = 'mémoire'
  files = new Map<string, { item: RemoteItem; data: Uint8Array; path: string }>()
  offline = false
  private counter = 0

  private find(path: string) {
    return [...this.files.values()].find((file) => file.path === path)
  }
  text(path: string) {
    const file = this.find(path)
    return file && new TextDecoder().decode(file.data)
  }
  paths() {
    return [...this.files.values()].map((file) => file.path).sort()
  }
  /** Another device writes the file; without data, OneDrive changes its version by itself. */
  touch(path: string, text?: string) {
    const file = this.find(path)!
    if (text !== undefined) file.data = new TextEncoder().encode(text)
    file.item = { ...file.item, version: `v${++this.counter}` }
  }
  failing = new Set<string>()

  async check() {
    return 'ok'
  }
  async write() {
    return { url: '', id: '' }
  }
  async put(path: string, data: Uint8Array, options: PutOptions = {}): Promise<RemoteItem> {
    if (this.offline) throw new CloudError('hors ligne', undefined, 'offline')
    if (this.failing.has(path)) throw new CloudError('refused', 400)
    let file = options.itemId ? this.files.get(options.itemId) : this.find(path)
    if (options.itemId && !file) throw new CloudError('missing', 404, 'missing')
    if (options.expect && file && file.item.version !== options.expect)
      throw new CloudError('conflict', 412, 'conflict')
    const version = `v${++this.counter}`
    if (file) {
      file.data = data
      file.item = { ...file.item, version, size: data.length }
    } else {
      const id = `i${this.counter}`
      const name = path.split('/').at(-1)!
      file = {
        path,
        data,
        item: { id, name, size: data.length, modified: `2026-12-14T10:0${this.counter}:00Z`, version },
      }
      this.files.set(id, file)
    }
    return file.item
  }
  async list(folder: string) {
    return [...this.files.values()].filter((file) => file.path.startsWith(`${folder}/`)).map((file) => file.item)
  }
  async read(itemId: string) {
    return this.files.get(itemId)!.data
  }
  async rename(itemId: string, name: string) {
    const file = this.files.get(itemId)
    if (!file) throw new CloudError('missing', 404, 'missing')
    file.path = file.path.replace(/[^/]+$/, name)
    file.item = { ...file.item, name }
    return file.item
  }
}

class MemoryStorage {
  values = new Map<string, string>()
  getItem(key: string) {
    return this.values.get(key) ?? null
  }
  setItem(key: string, value: string) {
    this.values.set(key, value)
  }
}

const ID = '3f2a9c1b-0000-4000-8000-000000000000'

function setup() {
  const drive = new MemoryDrive()
  const storage = new MemoryStorage()
  const projects = new Map<string, { title: string; btm: string; musicXml?: string }>([
    [ID, { title: 'Sursis', btm: 'btm 1', musicXml: '<xml/>' }],
  ])
  const sounds: { key: string; name: string; wav: Uint8Array }[] = []
  const source: BackupSource = {
    project: async (id) => projects.get(id),
    sounds: async () => sounds,
  }
  const statuses: BackupStatus[] = []
  const conflicts: string[] = []
  const make = () =>
    new ProjectBackups(
      drive,
      source,
      { onStatus: (status) => statuses.push(status), onConflict: (_, copy) => conflicts.push(copy) },
      storage,
      () => new Date('2026-12-14T10:30:00Z'),
    )
  return { drive, storage, projects, sounds, statuses, conflicts, make }
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe('ProjectBackups', () => {
  it('writes the project and its MusicXML a few seconds after a change, then the sounds once', async () => {
    const { drive, sounds, make, statuses } = setup()
    const backups = make()
    sounds.push({ key: '1:c1', name: 'commande-001-c1.wav', wav: new Uint8Array([1]) })
    backups.schedule(ID)
    backups.schedule(ID)
    expect(drive.paths()).toEqual([])
    await vi.advanceTimersByTimeAsync(4000)
    expect(drive.paths()).toEqual([
      'partitions/Sursis (3f2a9c1b).btm',
      'partitions/Sursis (3f2a9c1b).musicxml',
      'prises/Sursis (3f2a9c1b)/commande-001-c1.wav',
    ])
    expect(statuses.at(-1)).toEqual({ phase: 'idle', at: '2026-12-14T10:30:00.000Z' })
    expect(backups.pending).toEqual([])

    const before = drive.files.size
    backups.schedule(ID, 0)
    await backups.flush()
    expect(drive.files.size).toBe(before) // written over, sound not sent again
  })

  it('renames the files when the title changes', async () => {
    const { drive, projects, make } = setup()
    const backups = make()
    backups.schedule(ID, 0)
    await backups.flush()
    projects.set(ID, { title: 'Sursis II', btm: 'btm 2' })
    backups.schedule(ID, 0)
    await backups.flush()
    expect(drive.paths()).toEqual(['partitions/Sursis (3f2a9c1b).musicxml', 'partitions/Sursis II (3f2a9c1b).btm'])
    expect(drive.text('partitions/Sursis II (3f2a9c1b).btm')).toBe('btm 2')
  })

  it('keeps a change made on another device: this version goes next to it, and later backups follow it', async () => {
    const { drive, projects, make, conflicts } = setup()
    const backups = make()
    backups.schedule(ID, 0)
    await backups.flush()
    drive.touch('partitions/Sursis (3f2a9c1b).btm', 'btm of the Surface')
    projects.set(ID, { title: 'Sursis', btm: 'btm of this device' })
    backups.schedule(ID, 0)
    await backups.flush()
    expect(conflicts).toEqual(['Sursis (3f2a9c1b) (conflit 2026-12-14 10h30).btm'])
    expect(drive.text('partitions/Sursis (3f2a9c1b).btm')).toBe('btm of the Surface')
    expect(drive.text('partitions/Sursis (3f2a9c1b) (conflit 2026-12-14 10h30).btm')).toBe('btm of this device')
    projects.set(ID, { title: 'Sursis', btm: 'btm 3' })
    backups.schedule(ID, 0)
    await backups.flush()
    expect(drive.text('partitions/Sursis (3f2a9c1b) (conflit 2026-12-14 10h30).btm')).toBe('btm 3')
    expect(conflicts).toHaveLength(1)
  })

  it('keeps waiting projects across reloads, and backs them up once back online', async () => {
    const { drive, make, statuses } = setup()
    drive.offline = true
    make().schedule(ID, 0)
    await vi.advanceTimersByTimeAsync(0)
    expect(statuses.at(-1)).toMatchObject({ phase: 'error', reason: 'offline' })
    drive.offline = false
    const reloaded = make()
    expect(reloaded.pending).toEqual([ID])
    await reloaded.flush()
    expect(drive.paths()).toContain('partitions/Sursis (3f2a9c1b).btm')
  })

  it('writes over a file opened from the drive, and lists the projects newest first', async () => {
    const { drive, make } = setup()
    const other = await drive.put('partitions/Sursis (3f2a9c1b).btm', new TextEncoder().encode('from the Surface'))
    await drive.put('partitions/Autre (aaaaaaaa).btm', new Uint8Array(1))
    await drive.put('partitions/Autre (aaaaaaaa).musicxml', new Uint8Array(1))
    const backups = make()
    expect((await backups.list()).map((item) => item.name)).toEqual(['Autre (aaaaaaaa).btm', 'Sursis (3f2a9c1b).btm'])
    backups.adopt(ID, other, new TextEncoder().encode('from the Surface'))
    backups.schedule(ID, 0)
    await backups.flush()
    expect(drive.text('partitions/Sursis (3f2a9c1b).btm')).toBe('btm 1')
    expect(drive.paths().filter((path) => path.includes('conflit'))).toEqual([])
  })

  it('writes over a file whose version changed without its content, as OneDrive does after an upload', async () => {
    const { drive, projects, make, conflicts } = setup()
    const backups = make()
    backups.schedule(ID, 0)
    await backups.flush()
    drive.touch('partitions/Sursis (3f2a9c1b).btm')
    projects.set(ID, { title: 'Sursis', btm: 'btm 2' })
    backups.schedule(ID, 0)
    await backups.flush()
    expect(conflicts).toEqual([])
    expect(drive.paths()).toEqual(['partitions/Sursis (3f2a9c1b).btm', 'partitions/Sursis (3f2a9c1b).musicxml'])
    expect(drive.text('partitions/Sursis (3f2a9c1b).btm')).toBe('btm 2')
    // A reload changes nothing either.
    const reloaded = make()
    drive.touch('partitions/Sursis (3f2a9c1b).btm')
    reloaded.schedule(ID, 0)
    await reloaded.flush()
    expect(drive.paths()).toHaveLength(2)
  })

  it('backs up the other projects when one fails, and keeps that one waiting', async () => {
    const { drive, projects, make, statuses } = setup()
    const OTHER = 'aaaaaaaa-0000-4000-8000-000000000000'
    projects.set(OTHER, { title: 'Autre', btm: 'other' })
    drive.failing.add('partitions/Sursis (3f2a9c1b).btm')
    const backups = make()
    backups.schedule(ID, 0)
    backups.schedule(OTHER, 0)
    await backups.flush()
    expect(drive.paths()).toEqual(['partitions/Autre (aaaaaaaa).btm'])
    expect(backups.pending).toEqual([ID])
    expect(statuses.at(-1)).toMatchObject({ phase: 'error', message: 'refused' })
  })

  it('keeps a project waiting when it changes during its backup', async () => {
    const { drive, projects, make } = setup()
    const backups = make()
    const put = drive.put.bind(drive)
    drive.put = async (...args) => {
      backups.schedule(ID, 60_000)
      projects.set(ID, { title: 'Sursis', btm: 'btm 2' })
      drive.put = put
      return put(...args)
    }
    backups.schedule(ID, 0)
    await backups.flush()
    expect(backups.pending).toEqual([ID])
    await vi.advanceTimersByTimeAsync(60_000)
    expect(drive.text('partitions/Sursis (3f2a9c1b).btm')).toBe('btm 2')
    expect(backups.pending).toEqual([])
  })
})
