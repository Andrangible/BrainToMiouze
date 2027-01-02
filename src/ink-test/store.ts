/** Recordings of the handwriting test page, in an IndexedDB database of their own, page by page. */
import type { InkPage, StoredProbe } from './record'

const DB_NAME = 'braintomiouze-ink-test'
const PAGES = 'pages'
const PROBES = 'probes'

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1)
    request.onupgradeneeded = () => {
      request.result.createObjectStore(PAGES, { keyPath: ['session', 'index'] })
      request.result.createObjectStore(PROBES, { keyPath: 'step' })
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

async function run<T>(
  stores: string[],
  mode: IDBTransactionMode,
  action: (transaction: IDBTransaction) => IDBRequest<T> | void,
): Promise<T> {
  const db = await open()
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = db.transaction(stores, mode)
      const request = action(transaction)
      transaction.oncomplete = () => resolve(request?.result as T)
      transaction.onerror = transaction.onabort = () => reject(transaction.error)
    })
  } finally {
    db.close()
  }
}

export const savePage = (page: InkPage) => run([PAGES], 'readwrite', (t) => void t.objectStore(PAGES).put(page))
export const loadPages = () => run<InkPage[]>([PAGES], 'readonly', (t) => t.objectStore(PAGES).getAll())
export const saveProbe = (probe: StoredProbe) =>
  run([PROBES], 'readwrite', (t) => void t.objectStore(PROBES).put(probe))
export const loadProbes = () => run<StoredProbe[]>([PROBES], 'readonly', (t) => t.objectStore(PROBES).getAll())
export const clearAll = () =>
  run([PAGES, PROBES], 'readwrite', (t) => {
    t.objectStore(PAGES).clear()
    t.objectStore(PROBES).clear()
  })
