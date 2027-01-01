/**
 * Online storage, whatever the provider: a folder the app writes files into and reads them back from.
 * The debug upload (GitHub today) and the backups of projects (OneDrive next, other providers later)
 * go through this interface only, so that a provider is one more implementation, not a change of the
 * app: a person who installs the app chooses where their files go.
 */

export interface RemoteFile {
  /** Path inside the folder, with `/` between directories. */
  path: string
  data: Uint8Array
}

/** Where the files went: a link for the person, and the provider's id of the change (commit…). */
export interface WriteReceipt {
  url: string
  id: string
}

export interface WriteOptions {
  /** One line describing the change (commit message where the provider keeps history). */
  message: string
  /** Called as files are sent: done and total bytes. */
  onProgress?: (done: number, total: number) => void
}

export interface RemoteFolder {
  /** Provider's name for the person (« Dépôt GitHub andrangible/braintomiouze-debug »). */
  readonly label: string
  /** Writes the files together: all of them or none where the provider allows it (a commit). */
  write(files: RemoteFile[], options: WriteOptions): Promise<WriteReceipt>
  /** Checks that the folder can be written, without writing; resolves with a message for the person. */
  check(): Promise<string>
}

/** A file kept online, as the provider describes it. */
export interface RemoteItem {
  /** The provider's id: stays the same when the file is renamed. */
  id: string
  name: string
  size: number
  /** ISO time of the last change. */
  modified: string
  /** Changes at each write (OneDrive's eTag): a write that expects another version is refused. */
  version: string
}

export interface PutOptions {
  /** Writes over this file (by id) rather than at the path; refused with a conflict if it changed since `expect`. */
  itemId?: string
  expect?: string
  onProgress?: (done: number, total: number) => void
}

/** A folder that keeps files to read back: backups of the projects (OneDrive today). */
export interface RemoteDrive extends RemoteFolder {
  /** Writes one file, replacing what is at the path (or the file `itemId`). */
  put(path: string, data: Uint8Array, options?: PutOptions): Promise<RemoteItem>
  /** The files of a folder; empty if it does not exist yet. */
  list(folder: string): Promise<RemoteItem[]>
  /** The file as it is now, to tell whether it changed; undefined when it is gone. */
  stat(itemId: string): Promise<RemoteItem | undefined>
  read(itemId: string): Promise<Uint8Array>
  rename(itemId: string, name: string): Promise<RemoteItem>
}

/**
 * An error for the person, in French: what failed and what to do. `reason` lets the app react:
 * `signin`, the person must sign in again; `conflict`, the file changed elsewhere; `missing`, it is gone.
 */
export class CloudError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly reason?: 'signin' | 'conflict' | 'missing' | 'offline',
  ) {
    super(message)
    this.name = 'CloudError'
  }
}

/** Bytes → base64, by chunks (a spread of the whole array overflows the stack on large files). */
export function toBase64(bytes: Uint8Array): string {
  let binary = ''
  for (let start = 0; start < bytes.length; start += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(start, start + 0x8000))
  return btoa(binary)
}
