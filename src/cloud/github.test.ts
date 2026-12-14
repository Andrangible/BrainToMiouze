import { describe, expect, it } from 'vitest'
import { CloudError } from './folder'
import { GitHubFolder, parseRepo } from './github'

interface Call {
  method: string
  path: string
  body?: Record<string, unknown>
}

/** A fake GitHub API: one branch, blobs, trees and commits by counters. */
function fakeGitHub(options: { empty?: boolean; moveOnce?: boolean; status?: number; message?: string } = {}) {
  const calls: Call[] = []
  let head = options.empty ? undefined : 'c0'
  let moved = !options.moveOnce
  let counter = 0
  const respond = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
  const fetchImpl = (async (url: string, init: RequestInit) => {
    const path = url.replace('https://api.github.com/repos/me/debug', '')
    const body = init.body ? JSON.parse(String(init.body)) : undefined
    const method = init.method ?? 'GET'
    calls.push({ method, path, body })
    expect(new Headers(init.headers).get('Authorization')).toBe('Bearer tok')
    if (options.status) return respond(options.status, { message: options.message ?? '' })
    if (path === '') return respond(200, { default_branch: 'main', private: true, permissions: { push: true } })
    if (path === '/git/ref/heads/main')
      return head ? respond(200, { object: { sha: head } }) : respond(409, { message: 'Git Repository is empty.' })
    if (path === '/contents/README.md') {
      head = 'c-readme'
      return respond(201, { commit: { sha: head } })
    }
    if (path === '/git/blobs') return respond(201, { sha: `b${++counter}` })
    if (path.startsWith('/git/commits/')) return respond(200, { tree: { sha: `t-${path.slice(13)}` } })
    if (path === '/git/trees') return respond(201, { sha: `t${++counter}` })
    if (path === '/git/commits') return respond(201, { sha: `c${++counter}` })
    if (path === '/git/refs/heads/main') {
      if (!moved) {
        moved = true
        head = 'c-other'
        return respond(422, { message: 'Update is not a fast forward' })
      }
      head = body.sha
      return respond(200, { object: { sha: head } })
    }
    return respond(404, { message: 'Not Found' })
  }) as typeof fetch
  return { calls, fetchImpl, head: () => head }
}

const files = [
  { path: 'sessions/s1/NOTE.md', data: new TextEncoder().encode('# Note') },
  { path: 'sessions/s1/prises/a.wav', data: new Uint8Array([82, 73, 70, 70]) },
]

describe('parseRepo', () => {
  it('reads owner/name from what is pasted', () => {
    expect(parseRepo('andrangible/braintomiouze-debug')).toBe('andrangible/braintomiouze-debug')
    expect(parseRepo(' https://github.com/Andrangible/braintomiouze-debug.git/ ')).toBe(
      'Andrangible/braintomiouze-debug',
    )
    expect(parseRepo('braintomiouze-debug')).toBeUndefined()
  })
})

describe('GitHubFolder', () => {
  it('writes all the files in one commit and moves the branch', async () => {
    const github = fakeGitHub()
    const folder = new GitHubFolder({ repo: 'me/debug', token: 'tok' }, github.fetchImpl)
    const progress: number[] = []
    const receipt = await folder.write(files, { message: 'Debug upload', onProgress: (done) => progress.push(done) })
    const tree = github.calls.find((call) => call.path === '/git/trees')!
    expect(tree.body).toMatchObject({ base_tree: 't-c0' })
    expect((tree.body!.tree as { path: string }[]).map((entry) => entry.path)).toEqual(files.map((file) => file.path))
    const blob = github.calls.find((call) => call.path === '/git/blobs')!
    expect(blob.body).toMatchObject({ content: btoa('# Note'), encoding: 'base64' })
    expect(github.calls.find((call) => call.path === '/git/commits')!.body).toMatchObject({
      message: 'Debug upload',
      parents: ['c0'],
    })
    expect(github.head()).toBe(receipt.id)
    expect(receipt.url).toBe('https://github.com/me/debug/tree/main/sessions/s1')
    expect(progress.at(-1)).toBe(10)
  })

  it('starts an empty repository with a first commit', async () => {
    const github = fakeGitHub({ empty: true })
    const folder = new GitHubFolder({ repo: 'me/debug', token: 'tok' }, github.fetchImpl)
    await folder.write(files, { message: 'Debug upload' })
    expect(github.calls.some((call) => call.method === 'PUT' && call.path === '/contents/README.md')).toBe(true)
    expect(github.calls.find((call) => call.path === '/git/commits')!.body).toMatchObject({ parents: ['c-readme'] })
  })

  it('builds the commit again when the branch moved meanwhile', async () => {
    const github = fakeGitHub({ moveOnce: true })
    const folder = new GitHubFolder({ repo: 'me/debug', branch: 'main', token: 'tok' }, github.fetchImpl)
    await folder.write(files, { message: 'Debug upload' })
    const commits = github.calls.filter((call) => call.path === '/git/commits')
    expect(commits.map((call) => call.body!.parents)).toEqual([['c0'], ['c-other']])
    // Blobs are sent once.
    expect(github.calls.filter((call) => call.path === '/git/blobs')).toHaveLength(2)
  })

  it('explains a refused token, a missing repository and a missing right in French', async () => {
    const write = (status: number, message?: string) =>
      new GitHubFolder({ repo: 'me/debug', token: 'tok' }, fakeGitHub({ status, message }).fetchImpl).write(files, {
        message: 'x',
      })
    await expect(write(401)).rejects.toThrow(/expiré ou a été mal copié/)
    await expect(write(404)).rejects.toThrow(/introuvable/)
    await expect(write(403, 'Resource not accessible by personal access token')).rejects.toThrow(/Contents/)
    await expect(write(403, 'API rate limit exceeded')).rejects.toThrow(/Trop de requêtes/)
    expect(() => new GitHubFolder({ repo: 'debug', token: 'tok' })).toThrow(CloudError)
    expect(() => new GitHubFolder({ repo: 'me/debug', token: ' ' })).toThrow(/jeton/)
  })

  it('checks access without writing', async () => {
    const github = fakeGitHub()
    const text = await new GitHubFolder({ repo: 'me/debug', token: 'tok' }, github.fetchImpl).check()
    expect(text).toMatch(/vérifié.*privé/)
    expect(github.calls.every((call) => call.method === 'GET')).toBe(true)
  })
})
