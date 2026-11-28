/**
 * Saves the session in the browser (IndexedDB) after every change, and restores it at startup.
 * Failures (private window, storage disabled) are swallowed: the app keeps working without it.
 */
import type { SessionState } from '../session/session'

const DB_NAME = 'braintomiouze'
const STORE = 'session'
const KEY = 'current'

function open(factory: IDBFactory): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = factory.open(DB_NAME, 1)
    request.onupgradeneeded = () => request.result.createObjectStore(STORE)
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

function run<T>(
  factory: IDBFactory,
  mode: IDBTransactionMode,
  action: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  return open(factory).then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const transaction = db.transaction(STORE, mode)
        const request = action(transaction.objectStore(STORE))
        transaction.oncomplete = () => {
          db.close()
          resolve(request.result)
        }
        transaction.onerror = () => {
          db.close()
          reject(transaction.error)
        }
      }),
  )
}

const defaultFactory = (): IDBFactory | undefined => (typeof indexedDB === 'undefined' ? undefined : indexedDB)

export async function loadSession(factory = defaultFactory()): Promise<SessionState | undefined> {
  if (!factory) return undefined
  try {
    const value = await run<unknown>(factory, 'readonly', (store) => store.get(KEY))
    const state = value as SessionState | undefined
    return state && state.version === 1 && state.score && Array.isArray(state.entries) ? state : undefined
  } catch {
    return undefined
  }
}

export async function saveSession(state: SessionState, factory = defaultFactory()): Promise<void> {
  if (!factory) return
  try {
    // Plain JSON copy: reactive proxies and class instances cannot be stored.
    await run(factory, 'readwrite', (store) => store.put(JSON.parse(JSON.stringify(state)), KEY))
  } catch {
    // Not saved; the session still works in memory.
  }
}

export async function clearSession(factory = defaultFactory()): Promise<void> {
  if (!factory) return
  try {
    await run(factory, 'readwrite', (store) => store.delete(KEY))
  } catch {
    // Nothing to clear.
  }
}
