/**
 * Debug data kept in the browser, for the debug export (settings → « Exporter les données de
 * débogage »): a log of events (commands, exchanges with the model, dictation, recordings, errors)
 * and, when the setting is on, the sound of dictated commands. In its own IndexedDB database, apart
 * from the projects, so that it can be cleared without touching them. Failures are swallowed: the
 * app works without it.
 */

const DB_NAME = 'braintomiouze-debug'
const DB_VERSION = 1
const EVENTS = 'events'
const DICTATIONS = 'dictations'
/** Events kept: the most recent ones. */
export const MAX_EVENTS = 5000
/** Dictation sounds kept: the most recent ones. */
export const MAX_DICTATIONS = 60

export type DebugEventKind =
  | 'app'
  | 'command'
  | 'exchange'
  | 'command-end'
  | 'speech'
  | 'recording'
  | 'error'
  | 'project'
  | 'undo'
  | 'manual'
  | 'midi'

export interface DebugEvent {
  seq?: number
  /** ISO time. */
  at: string
  kind: DebugEventKind
  projectId?: string
  data: unknown
}

export interface DictationSound {
  key: string
  at: string
  projectId?: string
  /** What the recognizer wrote, and its other readings; empty when it heard nothing. */
  text: string
  alternatives: string[]
  durationMs: number
  mimeType: string
  blob: Blob
}

let factoryOverride: IDBFactory | undefined
/** Tests: an in-memory IndexedDB. */
export function useDebugFactory(factory: IDBFactory | undefined): void {
  factoryOverride = factory
}
const factory = (): IDBFactory | undefined =>
  factoryOverride ?? (typeof indexedDB === 'undefined' ? undefined : indexedDB)

function open(idb: IDBFactory): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = idb.open(DB_NAME, DB_VERSION)
    request.onupgradeneeded = () => {
      const db = request.result
      if (!db.objectStoreNames.contains(EVENTS)) db.createObjectStore(EVENTS, { keyPath: 'seq', autoIncrement: true })
      if (!db.objectStoreNames.contains(DICTATIONS)) db.createObjectStore(DICTATIONS, { keyPath: 'key' })
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

async function withStore<T>(
  store: string,
  mode: IDBTransactionMode,
  action: (objects: IDBObjectStore) => IDBRequest<T> | void,
): Promise<T | undefined> {
  const idb = factory()
  if (!idb) return undefined
  const db = await open(idb)
  return new Promise<T | undefined>((resolve, reject) => {
    const transaction = db.transaction(store, mode)
    const request = action(transaction.objectStore(store))
    transaction.oncomplete = () => {
      db.close()
      resolve(request ? request.result : undefined)
    }
    transaction.onerror = transaction.onabort = () => {
      db.close()
      reject(transaction.error)
    }
  })
}

/** JSON-safe copy: drops functions, class instances and cycles' trouble (big raw values stay). */
function plain(value: unknown): unknown {
  try {
    return JSON.parse(
      JSON.stringify(value, (_, item) =>
        typeof item === 'bigint'
          ? Number(item)
          : item instanceof Error
            ? { name: item.name, message: item.message }
            : item,
      ),
    )
  } catch {
    return String(value)
  }
}

let writes = 0
let chain: Promise<unknown> = Promise.resolve()

/** Adds an event to the log, in order. Never throws. */
export function logEvent(kind: DebugEventKind, data: unknown, projectId?: string): Promise<void> {
  const event: DebugEvent = {
    at: new Date().toISOString(),
    kind,
    data: plain(data),
    ...(projectId ? { projectId } : {}),
  }
  const done = chain.then(async () => {
    try {
      await withStore(EVENTS, 'readwrite', (store) => store.add(event))
      if (++writes % 200 === 0) await pruneEvents()
    } catch {
      // No storage (private window…): the log is simply not kept.
    }
  })
  chain = done
  return done
}

async function pruneEvents(): Promise<void> {
  const keys = (await withStore(EVENTS, 'readonly', (store) => store.getAllKeys())) as number[] | undefined
  if (!keys || keys.length <= MAX_EVENTS) return
  const last = keys[keys.length - MAX_EVENTS - 1]
  await withStore(EVENTS, 'readwrite', (store) => store.delete(IDBKeyRange.upperBound(last)))
}

export async function listEvents(): Promise<DebugEvent[]> {
  await chain
  try {
    return ((await withStore(EVENTS, 'readonly', (store) => store.getAll())) as DebugEvent[] | undefined) ?? []
  } catch {
    return []
  }
}

export async function saveDictation(sound: Omit<DictationSound, 'key'>): Promise<void> {
  try {
    const key = `${sound.at}-${Math.random().toString(36).slice(2, 7)}`
    await withStore(DICTATIONS, 'readwrite', (store) => store.put({ ...sound, key }))
    const keys =
      ((await withStore(DICTATIONS, 'readonly', (store) => store.getAllKeys())) as string[] | undefined) ?? []
    const old = keys.sort().slice(0, Math.max(0, keys.length - MAX_DICTATIONS))
    if (old.length) await withStore(DICTATIONS, 'readwrite', (store) => old.forEach((k) => store.delete(k)))
  } catch {
    // Not kept.
  }
}

export async function listDictations(): Promise<DictationSound[]> {
  try {
    const all =
      ((await withStore(DICTATIONS, 'readonly', (store) => store.getAll())) as DictationSound[] | undefined) ?? []
    return all.sort((a, b) => a.key.localeCompare(b.key))
  } catch {
    return []
  }
}

/** Empties the log and the dictation sounds. */
export async function clearDebugData(): Promise<void> {
  await chain
  try {
    await withStore(EVENTS, 'readwrite', (store) => store.clear())
    await withStore(DICTATIONS, 'readwrite', (store) => store.clear())
  } catch {
    // Nothing to clear.
  }
}

/** Verovio's warnings on tight systems, several at each rendering: they drowned the real errors of the log. */
const LAYOUT_NOISE =
  /^\[Warning\]\s+(Justification is highly compressed|(System full|Non-justifiable|Drawing justifiable) width)/

/** Errors of the page (uncaught, rejected promises, console.error) go to the log. */
export function captureErrors(scope: Window & { console: Console } = window as Window & { console: Console }): void {
  scope.addEventListener(
    'error',
    (event) =>
      void logEvent('error', { type: 'uncaught', message: event.message, source: event.filename, line: event.lineno }),
  )
  scope.addEventListener(
    'unhandledrejection',
    (event) =>
      void logEvent('error', { type: 'unhandledrejection', reason: String(event.reason?.stack ?? event.reason) }),
  )
  for (const level of ['error', 'warn'] as const) {
    const original = scope.console[level].bind(scope.console)
    scope.console[level] = (...args: unknown[]) => {
      original(...args)
      if (LAYOUT_NOISE.test(String(args[0]))) return
      void logEvent('error', {
        type: `console.${level}`,
        message: args
          .map((arg) => (arg instanceof Error ? (arg.stack ?? arg.message) : String(arg)))
          .join(' ')
          .slice(0, 4000),
      })
    }
  }
}
