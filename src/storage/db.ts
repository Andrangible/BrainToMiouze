/**
 * Projects kept in the browser (IndexedDB): every project is a whole session, saved after every change.
 * Failures (private window, storage disabled) are swallowed: the app keeps working without them.
 *
 * Version 1 kept a single session under the key "current" of the store "session"; the upgrade to
 * version 2 turns it into the first project.
 */
import type { SessionState } from '../session/session'

const DB_NAME = 'braintomiouze'
const DB_VERSION = 2
const PROJECTS = 'projects'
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
export async function saveProject(id: string, session: SessionState, factory = defaultFactory()): Promise<boolean> {
  if (!factory) return false
  try {
    const project: StoredProject = { id, title: session.score.title, updatedAt: Date.now(), session: plain(session) }
    await run(factory, [PROJECTS], 'readwrite', (t) => t.objectStore(PROJECTS).put(project))
    return true
  } catch {
    return false
  }
}

export async function deleteProject(id: string, factory = defaultFactory()): Promise<void> {
  if (!factory) return
  try {
    await run(factory, [PROJECTS, META], 'readwrite', (t) => {
      t.objectStore(PROJECTS).delete(id)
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
