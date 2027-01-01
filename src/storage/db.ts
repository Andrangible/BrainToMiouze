/**
 * Projects kept in the browser (IndexedDB): every project is a whole session, saved after every change.
 * Failures (private window, storage disabled) are swallowed: the app keeps working without them.
 *
 * Version 1 kept a single session under the key "current" of the store "session"; the upgrade to
 * version 2 turns it into the first project. Version 3 adds the sounds of the audio captures, kept per
 * project (the recent ones only), outside the session so that saving a session stays light.
 */
import type { SessionState } from '../session/session'

const DB_NAME = 'braintomiouze'
const DB_VERSION = 3
const PROJECTS = 'projects'
const SOUNDS = 'sounds'
/** Sounds kept per project: the most recent takes. */
export const SOUNDS_PER_PROJECT = 20
const META = 'meta'
const CURRENT = 'currentProjectId'
const LEGACY_STORE = 'session'
const LEGACY_KEY = 'current'

export interface StoredProject {
  id: string
  /** Copied from the score title at every save, for the list. */
  title: string
  /** Milliseconds since 1970. */
  updatedAt: number
  /** When its content last changed: opening a project saves it too. Absent before 1 Jan. 2027. */
  changedAt?: number
  session: SessionState
}

export interface ProjectSummary {
  id: string
  title: string
  updatedAt: number
  /** Number of commands sent to the agent. */
  commands: number
  staves: number
  measures: number
}

export function newProjectId(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
}

const isSession = (value: unknown): value is SessionState => {
  const state = value as SessionState | undefined
  return !!state && state.version === 1 && !!state.score && Array.isArray(state.entries)
}

function open(factory: IDBFactory): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = factory.open(DB_NAME, DB_VERSION)
    request.onupgradeneeded = (event) => {
      const db = request.result
      const transaction = request.transaction!
      if (!db.objectStoreNames.contains(PROJECTS)) db.createObjectStore(PROJECTS, { keyPath: 'id' })
      if (!db.objectStoreNames.contains(META)) db.createObjectStore(META)
      if (!db.objectStoreNames.contains(SOUNDS)) {
        db.createObjectStore(SOUNDS, { keyPath: 'key' }).createIndex('project', 'projectId')
      }
      if (event.oldVersion >= 1 && db.objectStoreNames.contains(LEGACY_STORE)) {
        const legacy = transaction.objectStore(LEGACY_STORE).get(LEGACY_KEY)
        legacy.onsuccess = () => {
          if (isSession(legacy.result)) {
            const id = newProjectId()
            const project: StoredProject = {
              id,
              title: legacy.result.score.title,
              updatedAt: Date.now(),
              session: legacy.result,
            }
            transaction.objectStore(PROJECTS).put(project)
            transaction.objectStore(META).put(id, CURRENT)
          }
          db.deleteObjectStore(LEGACY_STORE)
        }
      }
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

function run<T>(
  factory: IDBFactory,
  stores: string[],
  mode: IDBTransactionMode,
  action: (transaction: IDBTransaction) => IDBRequest<T> | undefined,
): Promise<T | undefined> {
  return open(factory).then(
    (db) =>
      new Promise<T | undefined>((resolve, reject) => {
        const transaction = db.transaction(stores, mode)
        const request = action(transaction)
        transaction.oncomplete = () => {
          db.close()
          resolve(request?.result)
        }
        transaction.onerror = () => {
          db.close()
          reject(transaction.error)
        }
        transaction.onabort = () => {
          db.close()
          reject(transaction.error)
        }
      }),
  )
}

const defaultFactory = (): IDBFactory | undefined => (typeof indexedDB === 'undefined' ? undefined : indexedDB)

/** Plain JSON copy: reactive proxies and class instances cannot be stored. */
const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T

export async function listProjects(factory = defaultFactory()): Promise<ProjectSummary[]> {
  if (!factory) return []
  try {
    const all =
      (await run<StoredProject[]>(factory, [PROJECTS], 'readonly', (t) => t.objectStore(PROJECTS).getAll())) ?? []
    return all
      .filter((project) => isSession(project.session))
      .map((project) => ({
        id: project.id,
        title: project.title,
        updatedAt: project.updatedAt,
        commands: project.session.entries.filter((entry) => entry.kind === 'agent').length,
        staves: project.session.score.staves.length,
        measures: project.session.score.measures.length,
      }))
      .sort((a, b) => b.updatedAt - a.updatedAt)
  } catch {
    return []
  }
}

export async function loadProject(id: string, factory = defaultFactory()): Promise<StoredProject | undefined> {
  if (!factory) return undefined
  try {
    const project = await run<StoredProject>(factory, [PROJECTS], 'readonly', (t) => t.objectStore(PROJECTS).get(id))
    return project && isSession(project.session) ? project : undefined
  } catch {
    return undefined
  }
}

/** Saves the session as the project `id` (created if needed). False when it could not be stored (quota…). */
export async function saveProject(
  id: string,
  session: SessionState,
  factory = defaultFactory(),
  changedAt = Date.now(),
): Promise<boolean> {
  if (!factory) return false
  try {
    const project: StoredProject = {
      id,
      title: session.score.title,
      updatedAt: Date.now(),
      changedAt,
      session: plain(session),
    }
    await run(factory, [PROJECTS], 'readwrite', (t) => t.objectStore(PROJECTS).put(project))
    return true
  } catch {
    return false
  }
}

export async function deleteProject(id: string, factory = defaultFactory()): Promise<void> {
  if (!factory) return
  try {
    await run(factory, [PROJECTS, META, SOUNDS], 'readwrite', (t) => {
      t.objectStore(PROJECTS).delete(id)
      t.objectStore(SOUNDS).index('project').openKeyCursor(id).onsuccess = (event) => {
        const cursor = (event.target as IDBRequest<IDBCursor | null>).result
        if (!cursor) return
        t.objectStore(SOUNDS).delete(cursor.primaryKey)
        cursor.continue()
      }
      const current = t.objectStore(META).get(CURRENT)
      current.onsuccess = () => {
        if (current.result === id) t.objectStore(META).delete(CURRENT)
      }
      return undefined
    })
  } catch {
    // Nothing to delete.
  }
}

/** Copies a project under a new id, with " (copie)" after its title. Returns the new id. */
export async function duplicateProject(id: string, factory = defaultFactory()): Promise<string | undefined> {
  const project = await loadProject(id, factory)
  if (!project) return undefined
  const copy = newProjectId()
  const session = { ...project.session, score: { ...project.session.score, title: `${project.title} (copie)` } }
  return (await saveProject(copy, session, factory)) ? copy : undefined
}

export async function getCurrentProjectId(factory = defaultFactory()): Promise<string | undefined> {
  if (!factory) return undefined
  try {
    const id = await run<unknown>(factory, [META], 'readonly', (t) => t.objectStore(META).get(CURRENT))
    return typeof id === 'string' ? id : undefined
  } catch {
    return undefined
  }
}

export async function setCurrentProjectId(id: string, factory = defaultFactory()): Promise<void> {
  if (!factory) return
  try {
    await run(factory, [META], 'readwrite', (t) => t.objectStore(META).put(id, CURRENT))
  } catch {
    // The most recent project opens instead.
  }
}

/** The project to open at startup: the current one, otherwise the most recently saved. */
export async function loadCurrentProject(factory = defaultFactory()): Promise<StoredProject | undefined> {
  const id = await getCurrentProjectId(factory)
  const current = id ? await loadProject(id, factory) : undefined
  if (current) return current
  const [recent] = await listProjects(factory)
  return recent ? loadProject(recent.id, factory) : undefined
}

/** The sound of a capture: WAV bytes, recorded in a project for a history entry. */
export interface StoredSound {
  /** "entry id:capture id", as the history links it. */
  key: string
  entryId: number
  captureId: string
  savedAt: number
  wav: Uint8Array
}

interface SoundRecord extends Omit<StoredSound, 'key'> {
  key: string
  projectId: string
}

const soundKey = (projectId: string, entryId: number, captureId: string) => `${projectId}:${entryId}:${captureId}`

/** Keeps the WAV of a take for a history entry; only the most recent takes of the project stay. */
export async function saveSound(
  projectId: string,
  entryId: number,
  captureId: string,
  wav: Uint8Array,
  factory = defaultFactory(),
): Promise<boolean> {
  if (!factory) return false
  try {
    const record: SoundRecord = {
      key: soundKey(projectId, entryId, captureId),
      projectId,
      entryId,
      captureId,
      savedAt: Date.now(),
      wav: new Uint8Array(wav),
    }
    await run(factory, [SOUNDS], 'readwrite', (t) => {
      const store = t.objectStore(SOUNDS)
      store.put(record)
      const all = store.index('project').getAll(projectId)
      all.onsuccess = () => {
        const records = (all.result as SoundRecord[]).sort((a, b) => b.savedAt - a.savedAt || b.entryId - a.entryId)
        for (const old of records.slice(SOUNDS_PER_PROJECT)) store.delete(old.key)
      }
      return undefined
    })
    return true
  } catch {
    return false
  }
}

/** The sounds kept for a project, most recent first. */
export async function loadSounds(projectId: string, factory = defaultFactory()): Promise<StoredSound[]> {
  if (!factory) return []
  try {
    const records =
      (await run<SoundRecord[]>(factory, [SOUNDS], 'readonly', (t) =>
        t.objectStore(SOUNDS).index('project').getAll(projectId),
      )) ?? []
    return records
      .sort((a, b) => b.savedAt - a.savedAt || b.entryId - a.entryId)
      .map((record) => ({
        key: `${record.entryId}:${record.captureId}`,
        entryId: record.entryId,
        captureId: record.captureId,
        savedAt: record.savedAt,
        wav: record.wav,
      }))
  } catch {
    return []
  }
}

/**
 * A project takes another version of itself (changed on another device): the sounds of the takes the new
 * version does not have (`shared`, their keys) leave it, since its own takes may have the same numbers.
 * With `to`, every sound is first copied to that project, which keeps the version replaced.
 */
export async function splitSounds(
  from: string,
  shared: string[],
  to?: string,
  factory = defaultFactory(),
): Promise<void> {
  if (!factory) return
  const sounds = await loadSounds(from, factory)
  if (sounds.length === 0) return
  try {
    await run(factory, [SOUNDS], 'readwrite', (t) => {
      const store = t.objectStore(SOUNDS)
      for (const { key, entryId, captureId, savedAt, wav } of sounds) {
        if (to) store.put({ key: soundKey(to, entryId, captureId), projectId: to, entryId, captureId, savedAt, wav })
        if (!shared.includes(key)) store.delete(soundKey(from, entryId, captureId))
      }
      return undefined
    })
  } catch {
    // The sounds stay where they were.
  }
}
