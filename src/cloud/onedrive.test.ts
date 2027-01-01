import { describe, expect, it } from 'vitest'
import { CloudError } from './folder'
import { CHUNK, driveName, OneDriveFolder, SIMPLE_UPLOAD_MAX } from './onedrive'

interface Call {
  method: string
  url: string
  headers: Headers
  size?: number
}

function fakeGraph(respond: (call: Call) => { status: number; body?: unknown }) {
  const calls: Call[] = []
  const fetchImpl = (async (url: string, init: RequestInit = {}) => {
    const body = init.body as Uint8Array | string | undefined
    const call = {
      method: init.method ?? 'GET',
      url,
      headers: new Headers(init.headers),
      size: body === undefined ? undefined : typeof body === 'string' ? body.length : body.length,
    }
    calls.push(call)
    const { status, body: answer } = respond(call)
    return new Response(answer === undefined ? null : JSON.stringify(answer), { status })
  }) as typeof fetch
  return { calls, fetchImpl }
}

const tokens = { token: async () => 'tok' }
const item = (name: string, eTag = '"v1"') => ({
  id: `id-${name}`,
  name,
  size: 3,
  eTag,
  lastModifiedDateTime: '2026-12-14T10:00:00Z',
})

describe('OneDriveFolder', () => {
  it('writes a small file in one request into the app folder, with the version it expects', async () => {
    const graph = fakeGraph(() => ({ status: 201, body: item('Sursis (3f2a9c1b).btm', '"v2"') }))
    const drive = new OneDriveFolder(tokens, graph.fetchImpl)
    const written = await drive.put('partitions/Sursis (3f2a9c1b).btm', new Uint8Array([1, 2, 3]))
    expect(graph.calls[0].method).toBe('PUT')
    expect(graph.calls[0].url).toBe(
      'https://graph.microsoft.com/v1.0/me/drive/special/approot:/partitions/Sursis%20(3f2a9c1b).btm:/content',
    )
    expect(graph.calls[0].headers.get('Authorization')).toBe('Bearer tok')
    expect(written).toEqual({
      id: 'id-Sursis (3f2a9c1b).btm',
      name: 'Sursis (3f2a9c1b).btm',
      size: 3,
      modified: '2026-12-14T10:00:00Z',
      version: '"v2"',
    })

    await drive.put('x', new Uint8Array([1]), { itemId: 'abc', expect: '"v2"' })
    expect(graph.calls[1].url).toBe('https://graph.microsoft.com/v1.0/me/drive/items/abc/content')
    expect(graph.calls[1].headers.get('If-Match')).toBe('"v2"')
  })

  it('takes the content tag as the version: the eTag also changes with the metadata', async () => {
    const graph = fakeGraph(() => ({ status: 200, body: { ...item('a.btm', '"e7"'), cTag: '"c2"' } }))
    const written = await new OneDriveFolder(tokens, graph.fetchImpl).put('a.btm', new Uint8Array([1]))
    expect(written.version).toBe('"c2"')
  })

  it('sends a large file in pieces through an upload session, without the token on the upload address', async () => {
    const size = SIMPLE_UPLOAD_MAX + CHUNK + 10
    const graph = fakeGraph((call) =>
      call.url.endsWith('/createUploadSession')
        ? { status: 200, body: { uploadUrl: 'https://upload.example/session' } }
        : {
            status: call.headers.get('Content-Range')?.endsWith(`-${size - 1}/${size}`) ? 201 : 202,
            body: item('a.wav'),
          },
    )
    const progress: number[] = []
    await new OneDriveFolder(tokens, graph.fetchImpl).put('prises/a.wav', new Uint8Array(size), {
      onProgress: (done) => progress.push(done),
    })
    const pieces = graph.calls.filter((call) => call.url === 'https://upload.example/session')
    expect(pieces.map((call) => call.headers.get('Content-Range'))).toEqual(
      Array.from({ length: Math.ceil(size / CHUNK) }, (_, index) => {
        const start = index * CHUNK
        return `bytes ${start}-${Math.min(start + CHUNK, size) - 1}/${size}`
      }),
    )
    expect(pieces.every((call) => !call.headers.has('Authorization'))).toBe(true)
    expect(progress.at(-1)).toBe(size)
  })

  it('tells a conflict, a missing file and a sign-in apart', async () => {
    const answer = (status: number) =>
      new OneDriveFolder(tokens, fakeGraph(() => ({ status, body: { error: { message: 'x' } } })).fetchImpl).put(
        'a',
        new Uint8Array(1),
      )
    await expect(answer(412)).rejects.toMatchObject({ reason: 'conflict' })
    await expect(answer(404)).rejects.toMatchObject({ reason: 'missing' })
    await expect(answer(401)).rejects.toMatchObject({ reason: 'signin' })
    const signedOut = new OneDriveFolder({
      token: async () => {
        throw new CloudError('Connectez-vous', undefined, 'signin')
      },
    })
    await expect(signedOut.check()).rejects.toMatchObject({ reason: 'signin' })
  })

  it('lists the files of a folder page by page, and nothing for a folder not created yet', async () => {
    const graph = fakeGraph((call) =>
      call.url.includes('page2')
        ? { status: 200, body: { value: [{ ...item('b.btm'), file: {} }] } }
        : {
            status: 200,
            body: {
              value: [
                { ...item('a.btm'), file: {} },
                { id: 'f', name: 'dossier', folder: {} },
              ],
              '@odata.nextLink': 'https://graph.microsoft.com/v1.0/page2',
            },
          },
    )
    const drive = new OneDriveFolder(tokens, graph.fetchImpl)
    expect((await drive.list('partitions')).map((file) => file.name)).toEqual(['a.btm', 'b.btm'])
    const empty = new OneDriveFolder(tokens, fakeGraph(() => ({ status: 404 })).fetchImpl)
    expect(await empty.list('partitions')).toEqual([])
  })

  it('tells the version of a file, and that it is gone', async () => {
    const graph = fakeGraph((call) =>
      call.url.endsWith('/items/x') ? { status: 200, body: { ...item('a.btm'), cTag: '"c1"' } } : { status: 404 },
    )
    const drive = new OneDriveFolder(tokens, graph.fetchImpl)
    expect(await drive.stat('x')).toMatchObject({ name: 'a.btm', version: '"c1"' })
    expect(await drive.stat('gone')).toBeUndefined()
  })

  it('downloads by the pre-authorized address, without the token', async () => {
    const graph = fakeGraph((call) =>
      call.url.endsWith('/items/x')
        ? { status: 200, body: { ...item('a.btm'), '@microsoft.graph.downloadUrl': 'https://dl.example/a' } }
        : { status: 200, body: 'hello' },
    )
    const bytes = await new OneDriveFolder(tokens, graph.fetchImpl).read('x')
    expect(new TextDecoder().decode(bytes)).toBe('"hello"')
    expect(graph.calls[1].headers.has('Authorization')).toBe(false)
  })

  it('keeps names OneDrive accepts', () => {
    expect(driveName('Prélude: op. 28 / nº 6?')).toBe('Prélude- op. 28 - nº 6')
    expect(driveName('  ')).toBe('partition')
  })
})
