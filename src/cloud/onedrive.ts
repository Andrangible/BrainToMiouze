/**
 * OneDrive by Microsoft Graph, straight from the browser (Graph answers CORS requests): the app's own
 * folder (`Applications/BrainToMiouze`, permission Files.ReadWrite.AppFolder: the app sees nothing
 * else of the person's OneDrive). Small files in one request, larger ones by an upload session in
 * pieces; a write can require the version it last saw (If-Match), so that a change made on another
 * device is never overwritten. Authentication is outside, behind `TokenSource` (MSAL in the app, a
 * fake in tests).
 */
import {
  CloudError,
  type PutOptions,
  type RemoteDrive,
  type RemoteFile,
  type RemoteItem,
  type WriteOptions,
  type WriteReceipt,
} from './folder'

/** Id of the app registered in Microsoft Entra (public: a page without a server has no secret). */
export const ONEDRIVE_CLIENT_ID: string =
  (import.meta.env?.VITE_ONEDRIVE_CLIENT_ID as string | undefined) || '7a2f66ff-04ff-4553-bfcd-6e5f17e8b88d'

export interface TokenSource {
  /** An access token for Graph; throws a CloudError with reason `signin` when the person must sign in. */
  token(): Promise<string>
}

const GRAPH = 'https://graph.microsoft.com/v1.0'
const APP_ROOT = '/me/drive/special/approot'
/** Up to this size, one request (Graph accepts 4 MB in a simple upload). */
export const SIMPLE_UPLOAD_MAX = 4 * 1024 * 1024
/** Pieces of an upload session: a multiple of 320 KiB, as Graph requires. */
export const CHUNK = 10 * 320 * 1024

interface DriveItem {
  id: string
  name: string
  size?: number
  eTag?: string
  cTag?: string
  lastModifiedDateTime?: string
  webUrl?: string
  '@microsoft.graph.downloadUrl'?: string
}

const toItem = (item: DriveItem): RemoteItem => ({
  id: item.id,
  name: item.name,
  size: item.size ?? 0,
  modified: item.lastModifiedDateTime ?? '',
  // The content's tag: the eTag also changes when OneDrive updates the file's metadata by itself after
  // an upload, which made every later backup look like a change made elsewhere (14 Dec. 2026).
  version: item.cTag ?? item.eTag ?? '',
})

/** A path inside the app folder, each part encoded (names may have spaces, accents, parentheses). */
const encodePath = (path: string) => path.split('/').map(encodeURIComponent).join('/')

/** Characters OneDrive refuses in a name are replaced; the name stays readable. */
export function driveName(name: string): string {
  return (
    name
      .replace(/["*:<>?/\\|]+/g, '-')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/[-. ]+$/, '') || 'partition'
  )
}

export class OneDriveFolder implements RemoteDrive {
  readonly label = 'OneDrive'

  constructor(
    private readonly tokens: TokenSource,
    private readonly fetchImpl: typeof fetch = (...args) => fetch(...args),
  ) {}

  private async request(url: string, init: RequestInit = {}, authorized = true): Promise<Response> {
    const headers = new Headers(init.headers)
    if (authorized) headers.set('Authorization', `Bearer ${await this.tokens.token()}`)
    let response: Response
    try {
      response = await this.fetchImpl(url.startsWith('https://') ? url : `${GRAPH}${url}`, { ...init, headers })
    } catch {
      throw new CloudError('OneDrive ne répond pas : vérifiez la connexion au réseau.', undefined, 'offline')
    }
    if (!response.ok) throw await this.failure(response)
    return response
  }

  private async json<T>(url: string, init: RequestInit = {}): Promise<T> {
    return (await (await this.request(url, init)).json()) as T
  }

  private async failure(response: Response): Promise<CloudError> {
    let detail = ''
    try {
      const body = (await response.json()) as { error?: { message?: string; code?: string } }
      detail = body.error?.message ?? ''
    } catch {
      // No JSON body.
    }
    const status = response.status
    if (status === 401) return new CloudError('OneDrive demande de vous reconnecter.', status, 'signin')
    if (status === 412) return new CloudError('Le fichier a changé sur OneDrive entre-temps.', status, 'conflict')
    if (status === 404) return new CloudError('Fichier introuvable sur OneDrive.', status, 'missing')
    if (status === 429 || status === 503)
      return new CloudError('OneDrive est surchargé pour l’instant : nouvel essai plus tard.', status)
    if (status === 507) return new CloudError('Votre OneDrive est plein.', status)
    return new CloudError(`OneDrive a répondu ${status}${detail ? ` : ${detail}` : ''}.`, status)
  }

  async check(): Promise<string> {
    await this.json<DriveItem>(APP_ROOT)
    return 'Connecté : les sauvegardes vont dans OneDrive, dossier Applications/BrainToMiouze.'
  }

  async put(path: string, data: Uint8Array, options: PutOptions = {}): Promise<RemoteItem> {
    const target = options.itemId ? `/me/drive/items/${options.itemId}` : `${APP_ROOT}:/${encodePath(path)}:`
    const condition: Record<string, string> = options.expect ? { 'If-Match': options.expect } : {}
    if (data.length <= SIMPLE_UPLOAD_MAX) {
      const item = await this.json<DriveItem>(`${target}/content`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/octet-stream', ...condition },
        body: data as BodyInit,
      })
      options.onProgress?.(data.length, data.length)
      return toItem(item)
    }
    const session = await this.json<{ uploadUrl: string }>(`${target}/createUploadSession`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...condition },
      body: JSON.stringify({ item: { '@microsoft.graph.conflictBehavior': 'replace' } }),
    })
    let last: Response | undefined
    for (let start = 0; start < data.length; start += CHUNK) {
      const piece = data.subarray(start, Math.min(start + CHUNK, data.length))
      // The upload URL is already authorized: Graph refuses an Authorization header there.
      last = await this.request(
        session.uploadUrl,
        {
          method: 'PUT',
          headers: { 'Content-Range': `bytes ${start}-${start + piece.length - 1}/${data.length}` },
          body: piece as BodyInit,
        },
        false,
      )
      options.onProgress?.(start + piece.length, data.length)
    }
    return toItem((await last!.json()) as DriveItem)
  }

  async write(files: RemoteFile[], options: WriteOptions): Promise<WriteReceipt> {
    const total = files.reduce((sum, file) => sum + file.data.length, 0)
    let done = 0
    let last: RemoteItem | undefined
    for (const file of files) {
      last = await this.put(file.path, file.data, {
        onProgress: (part) => options.onProgress?.(done + part, total),
      })
      done += file.data.length
    }
    return { url: 'https://onedrive.live.com/', id: last?.id ?? '' }
  }

  async list(folder: string): Promise<RemoteItem[]> {
    const items: RemoteItem[] = []
    let url: string | undefined =
      `${APP_ROOT}:/${encodePath(folder)}:/children?$select=id,name,size,eTag,cTag,lastModifiedDateTime,file&$top=200`
    try {
      while (url) {
        const page: { value: (DriveItem & { file?: unknown })[]; '@odata.nextLink'?: string } = await this.json(url)
        items.push(...page.value.filter((item) => item.file).map(toItem))
        url = page['@odata.nextLink']
      }
    } catch (error) {
      if (error instanceof CloudError && error.reason === 'missing') return []
      throw error
    }
    return items
  }

  async stat(itemId: string): Promise<RemoteItem | undefined> {
    try {
      return toItem(await this.json<DriveItem>(`/me/drive/items/${itemId}`))
    } catch (error) {
      if (error instanceof CloudError && error.reason === 'missing') return undefined
      throw error
    }
  }

  async read(itemId: string): Promise<Uint8Array> {
    // The download address is pre-authorized, on another host: fetched without the token.
    const item = await this.json<DriveItem>(`/me/drive/items/${itemId}`)
    const url = item['@microsoft.graph.downloadUrl']
    if (!url) throw new CloudError('OneDrive n’a pas donné de lien pour télécharger ce fichier.')
    return new Uint8Array(await (await this.request(url, {}, false)).arrayBuffer())
  }

  async rename(itemId: string, name: string): Promise<RemoteItem> {
    return toItem(
      await this.json<DriveItem>(`/me/drive/items/${itemId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name }),
      }),
    )
  }
}
