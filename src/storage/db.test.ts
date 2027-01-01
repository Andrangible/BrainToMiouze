import { IDBFactory } from 'fake-indexeddb'
import { describe, expect, it } from 'vitest'
import { createEmptyScore } from '../engine/empty'
import { buildTestScore } from '../engine/fixtures/testScore'
import { newSession, undo } from '../session/session'
import {
  deleteProject,
  duplicateProject,
  getCurrentProjectId,
  listProjects,
  loadCurrentProject,
  loadProject,
  loadSounds,
  saveProject,
  saveSound,
  setCurrentProjectId,
  SOUNDS_PER_PROJECT,
  splitSounds,
} from './db'

/** Writes a version 1 database, as the app did before projects: one session under "current". */
function writeLegacy(factory: IDBFactory, value: unknown): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = factory.open('braintomiouze', 1)
    request.onupgradeneeded = () => request.result.createObjectStore('session')
    request.onsuccess = () => {
      const db = request.result
      const transaction = db.transaction('session', 'readwrite')
      transaction.objectStore('session').put(value, 'current')
      transaction.oncomplete = () => {
        db.close()
        resolve()
      }
      transaction.onerror = () => reject(transaction.error)
    }
    request.onerror = () => reject(request.error)
  })
}

describe('projects in IndexedDB', () => {
  it('saves, lists, loads, duplicates and deletes projects', async () => {
    const factory = new IDBFactory()
    expect(await listProjects(factory)).toEqual([])
    expect(await loadCurrentProject(factory)).toBeUndefined()

    const test = undo(newSession(buildTestScore()))
    expect(await saveProject('a', newSession(createEmptyScore('Premier')), factory)).toBe(true)
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(await saveProject('b', test, factory)).toBe(true)

    const list = await listProjects(factory)
    expect(list.map((p) => [p.id, p.title, p.commands])).toEqual([
      ['b', test.score.title, 0],
      ['a', 'Premier', 0],
    ])
    expect(list[0].staves).toBe(test.score.staves.length)
    expect((await loadProject('b', factory))?.session).toEqual(test)

    // Without a current project, the most recent opens.
    expect((await loadCurrentProject(factory))?.id).toBe('b')
    await setCurrentProjectId('a', factory)
    expect(await getCurrentProjectId(factory)).toBe('a')
    expect((await loadCurrentProject(factory))?.id).toBe('a')

    const copy = await duplicateProject('a', factory)
    expect(copy).toBeDefined()
    expect((await loadProject(copy!, factory))?.title).toBe('Premier (copie)')
    expect((await loadProject('a', factory))?.title).toBe('Premier')

    await deleteProject('a', factory)
    expect(await loadProject('a', factory)).toBeUndefined()
    expect(await getCurrentProjectId(factory)).toBeUndefined()
    expect((await listProjects(factory)).length).toBe(2)
  })

  it('turns the single session of version 1 into the first project', async () => {
    const factory = new IDBFactory()
    const legacy = newSession(buildTestScore())
    await writeLegacy(factory, legacy)
    const current = await loadCurrentProject(factory)
    expect(current?.session).toEqual(legacy)
    expect(current?.title).toBe(legacy.score.title)
    expect(await getCurrentProjectId(factory)).toBe(current?.id)
    expect((await listProjects(factory)).length).toBe(1)
  })

  it('drops an unreadable version 1 session and works without IndexedDB', async () => {
    const factory = new IDBFactory()
    await writeLegacy(factory, { version: 0 })
    expect(await listProjects(factory)).toEqual([])
    expect(await listProjects(undefined)).toEqual([])
    expect(await saveProject('x', newSession(), undefined)).toBe(false)
    expect(await loadCurrentProject(undefined)).toBeUndefined()
  })
})

describe('sounds of the captures', () => {
  const wav = (n: number) => new Uint8Array([82, 73, 70, 70, n])

  it('keeps the takes of a project, the most recent first, and only the last 20', async () => {
    const factory = new IDBFactory()
    await saveProject('a', newSession(), factory)
    expect(await saveSound('a', 1, 'c1', wav(1), factory)).toBe(true)
    await saveSound('b', 1, 'c1', wav(9), factory)
    for (let entry = 2; entry <= 22; entry++) await saveSound('a', entry, `c${entry}`, wav(entry), factory)
    const sounds = await loadSounds('a', factory)
    expect(sounds).toHaveLength(SOUNDS_PER_PROJECT)
    expect(sounds[0]).toMatchObject({ key: '22:c22', entryId: 22, captureId: 'c22' })
    expect([...sounds[0].wav]).toEqual([82, 73, 70, 70, 22])
    expect(sounds.some((sound) => sound.key === '1:c1')).toBe(false)
    expect(await loadSounds('b', factory)).toHaveLength(1)
  })

  it('deletes the sounds with their project, and keeps them through the upgrade from version 2', async () => {
    const factory = new IDBFactory()
    // A version 2 database, as the projects branch wrote it, without the sounds store.
    await new Promise<void>((resolve, reject) => {
      const request = factory.open('braintomiouze', 2)
      request.onupgradeneeded = () => {
        request.result.createObjectStore('projects', { keyPath: 'id' })
        request.result.createObjectStore('meta')
      }
      request.onsuccess = () => {
        request.result.close()
        resolve()
      }
      request.onerror = () => reject(request.error)
    })
    expect(await saveProject('a', newSession(), factory)).toBe(true)
    await saveSound('a', 1, 'c1', wav(1), factory)
    await saveSound('b', 1, 'c1', wav(2), factory)
    await deleteProject('a', factory)
    expect(await loadSounds('a', factory)).toEqual([])
    expect(await loadSounds('b', factory)).toHaveLength(1)
    expect(await listProjects(factory)).toEqual([])
  })
})

describe('sounds of two versions of a project', () => {
  it('copies every sound to the version kept aside, and leaves only the shared ones', async () => {
    const factory = new IDBFactory()
    await saveSound('a', 1, 'c1', new Uint8Array([1]), factory)
    await saveSound('a', 2, 'c2', new Uint8Array([2]), factory)
    await splitSounds('a', ['1:c1'], 'b', factory)
    expect((await loadSounds('a', factory)).map((sound) => sound.key)).toEqual(['1:c1'])
    const aside = await loadSounds('b', factory)
    expect(aside.map((sound) => [sound.key, [...sound.wav]]).sort()).toEqual([
      ['1:c1', [1]],
      ['2:c2', [2]],
    ])
  })
})
