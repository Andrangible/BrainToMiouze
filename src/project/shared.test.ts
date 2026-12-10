import { describe, expect, it } from 'vitest'
import { OPEN_MIME_TYPES, openAccept, TAKE_MIME_TYPES } from '../ui/files'
import { openedForSharedFile, SHARED_CACHE, takeSharedFile } from './shared'

/** Just enough of the Cache API for one cache. */
function fakeCaches(): CacheStorage & { stored: Map<string, Response> } {
  const stored = new Map<string, Response>()
  const cache = {
    match: async (key: string) => stored.get(key),
    delete: async (key: string) => stored.delete(key),
    put: async (key: string, response: Response) => void stored.set(key, response),
  }
  return { stored, open: async (name: string) => (name === SHARED_CACHE ? cache : undefined) } as never
}

describe('opening files on a phone', () => {
  it('offers MIME types only on a phone (no camera, cloud drives listed), extensions too elsewhere', () => {
    const phone = openAccept(true).split(',')
    expect(phone).toEqual(OPEN_MIME_TYPES)
    expect(phone.some((type) => type.startsWith('image/') || type.startsWith('.'))).toBe(false)
    expect(phone).toContain('application/octet-stream')
    expect(openAccept(false).split(',')).toEqual([
      '.btm',
      '.musicxml',
      '.xml',
      '.mxl',
      '.mid',
      '.midi',
      '.wav',
      '.mp3',
      '.m4a',
      '.ogg',
      '.opus',
      '.flac',
      '.webm',
      ...OPEN_MIME_TYPES,
    ])
  })

  it('offers audio and MIDI files only for a take', () => {
    expect(openAccept(true, true).split(',')).toEqual([...TAKE_MIME_TYPES, 'application/octet-stream'])
    const computer = openAccept(false, true).split(',')
    expect(computer).toContain('.m4a')
    expect(computer).toContain('.mid')
    expect(computer).not.toContain('.btm')
    expect(computer).not.toContain('application/xml')
  })

  it('takes the file shared to the app once, with its name', async () => {
    const storage = fakeCaches()
    const base = 'https://example.org/BrainToMiouze/'
    expect(await takeSharedFile(base, storage)).toBeUndefined()
    await (
      await storage.open(SHARED_CACHE)
    ).put(
      `${base}shared-file`,
      new Response('<score-partwise/>', {
        headers: { 'Content-Type': 'application/xml', 'X-File-Name': encodeURIComponent('Valse à 3.musicxml') },
      }),
    )
    const file = await takeSharedFile(base, storage)
    expect(file?.name).toBe('Valse à 3.musicxml')
    expect(await file?.text()).toBe('<score-partwise/>')
    expect(await takeSharedFile(base, storage)).toBeUndefined()
    expect(await takeSharedFile(base, undefined)).toBeUndefined()
    expect(openedForSharedFile(`${base}?shared=1`)).toBe(true)
    expect(openedForSharedFile(base)).toBe(false)
  })
})
