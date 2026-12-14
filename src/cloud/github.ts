/**
 * A folder in a GitHub repository, written by the REST API straight from the browser (GitHub answers
 * CORS requests): all the files of a write in one commit (Git Data API: blobs, tree, commit, then the
 * branch moved), so that an interrupted upload leaves nothing half-written. Authentication by a
 * fine-grained personal access token limited to that repository (Contents: read and write): GitHub has
 * no sign-in for a page without a server.
 */
import {
  CloudError,
  toBase64,
  type RemoteFile,
  type RemoteFolder,
  type WriteOptions,
  type WriteReceipt,
} from './folder'

export interface GitHubTarget {
  /** `owner/name`. */
  repo: string
  /** Branch to write to; the repository's default branch when empty. */
  branch?: string
  token: string
}

const API = 'https://api.github.com'
/** GitHub refuses files over 100 MB. */
export const MAX_FILE_BYTES = 100 * 1024 * 1024
/** Blobs sent at the same time. */
const PARALLEL = 3
/** The branch moved meanwhile (another device uploading): build the commit again on top of it. */
const RETRIES = 3

/** Accepts `owner/name`, a github.com address, or `owner/name.git`; undefined if it is not one. */
export function parseRepo(text: string): string | undefined {
  const match = text
    .trim()
    .replace(/^(https?:\/\/)?(www\.)?github\.com\//i, '')
    .replace(/\/+$/, '')
    .replace(/\.git$/i, '')
    .match(/^([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+)$/)
  return match ? `${match[1]}/${match[2]}` : undefined
}

interface Tree {
  path: string
  mode: '100644'
  type: 'blob'
  sha: string
}

export class GitHubFolder implements RemoteFolder {
  readonly label: string
  private readonly repo: string

  constructor(
    private readonly target: GitHubTarget,
    private readonly fetchImpl: typeof fetch = (...args) => fetch(...args),
  ) {
    const repo = parseRepo(target.repo)
    if (!repo) throw new CloudError(`« ${target.repo} » n’est pas un dépôt GitHub : écrivez propriétaire/nom.`)
    if (!target.token.trim()) throw new CloudError('Il manque le jeton d’accès GitHub.')
    this.repo = repo
    this.label = `dépôt GitHub ${repo}`
  }

  private async call<T>(method: string, path: string, body?: unknown): Promise<T> {
    let response: Response
    try {
      response = await this.fetchImpl(`${API}/repos/${this.repo}${path}`, {
        method,
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${this.target.token.trim()}`,
          'X-GitHub-Api-Version': '2022-11-28',
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
    } catch {
      throw new CloudError('GitHub ne répond pas : vérifiez la connexion au réseau.')
    }
    if (!response.ok) throw await this.failure(response)
    return (await response.json()) as T
  }

  private async failure(response: Response): Promise<CloudError> {
    let detail = ''
    try {
      detail = ((await response.json()) as { message?: string }).message ?? ''
    } catch {
      // No JSON body.
    }
    const status = response.status
    const text =
      status === 401
        ? 'GitHub refuse le jeton : il a expiré ou a été mal copié.'
        : status === 403 && /rate limit/i.test(detail)
          ? 'Trop de requêtes vers GitHub pour l’instant : réessayez dans quelques minutes.'
          : status === 403
            ? `Le jeton n’a pas le droit d’écrire dans ${this.repo} (permission « Contents : Read and write »).`
            : status === 404
              ? `Dépôt ${this.repo} introuvable : vérifiez son nom et que le jeton y a accès.`
              : `GitHub a répondu ${status}${detail ? ` : ${detail}` : ''}.`
    return new CloudError(text, status)
  }

  private async branch(): Promise<string> {
    if (this.target.branch?.trim()) return this.target.branch.trim()
    const repo = await this.call<{ default_branch: string }>('GET', '')
    return repo.default_branch
  }

  /** The commit at the tip of the branch; an empty repository gets a first commit (the Git Data API needs one). */
  private async head(branch: string): Promise<string> {
    try {
      const ref = await this.call<{ object: { sha: string } }>('GET', `/git/ref/heads/${encodeURI(branch)}`)
      return ref.object.sha
    } catch (error) {
      if (!(error instanceof CloudError) || error.status !== 409) throw error
    }
    // 409: « Git Repository is empty ». The contents API can create the first commit.
    const created = await this.call<{ commit: { sha: string } }>('PUT', '/contents/README.md', {
      message: 'Start the BrainToMiouze debug repository',
      content: toBase64(new TextEncoder().encode('# Données de débogage de BrainToMiouze\n')),
      branch,
    })
    return created.commit.sha
  }

  async check(): Promise<string> {
    const repo = await this.call<{ default_branch: string; private: boolean; permissions?: { push?: boolean } }>(
      'GET',
      '',
    )
    if (repo.permissions && repo.permissions.push === false)
      throw new CloudError(
        `Le jeton peut lire ${this.repo} mais pas y écrire (permission « Contents : Read and write »).`,
      )
    return `Accès à ${this.repo} vérifié (${repo.private ? 'dépôt privé' : 'dépôt PUBLIC : tout le monde verra les envois'}).`
  }

  async write(files: RemoteFile[], options: WriteOptions): Promise<WriteReceipt> {
    const tooBig = files.find((file) => file.data.length >= MAX_FILE_BYTES)
    if (tooBig) throw new CloudError(`${tooBig.path} dépasse 100 Mo, la limite de GitHub par fichier.`)
    const branch = await this.branch()
    let base = await this.head(branch)

    const total = files.reduce((sum, file) => sum + file.data.length, 0)
    let done = 0
    options.onProgress?.(0, total)
    const tree: Tree[] = new Array(files.length)
    let next = 0
    const worker = async () => {
      while (next < files.length) {
        const index = next++
        const file = files[index]
        const blob = await this.call<{ sha: string }>('POST', '/git/blobs', {
          content: toBase64(file.data),
          encoding: 'base64',
        })
        tree[index] = { path: file.path, mode: '100644', type: 'blob', sha: blob.sha }
        done += file.data.length
        options.onProgress?.(done, total)
      }
    }
    await Promise.all(Array.from({ length: Math.min(PARALLEL, files.length) }, worker))

    for (let attempt = 0; ; attempt++) {
      const parent = await this.call<{ tree: { sha: string } }>('GET', `/git/commits/${base}`)
      const newTree = await this.call<{ sha: string }>('POST', '/git/trees', { base_tree: parent.tree.sha, tree })
      const commit = await this.call<{ sha: string }>('POST', '/git/commits', {
        message: options.message,
        tree: newTree.sha,
        parents: [base],
      })
      try {
        await this.call('PATCH', `/git/refs/heads/${encodeURI(branch)}`, { sha: commit.sha })
        const folder = commonFolder(files.map((file) => file.path))
        return {
          id: commit.sha,
          url: `https://github.com/${this.repo}/${folder ? `tree/${branch}/${folder}` : `commit/${commit.sha}`}`,
        }
      } catch (error) {
        // 422: not a fast-forward, the branch moved since `base`.
        if (!(error instanceof CloudError) || error.status !== 422 || attempt >= RETRIES) throw error
        base = await this.head(branch)
      }
    }
  }
}

/** The deepest folder holding all the paths (`sessions/2026-…`), empty if none. */
function commonFolder(paths: string[]): string {
  const split = paths.map((path) => path.split('/').slice(0, -1))
  const first = split[0] ?? []
  let depth = 0
  while (depth < first.length && split.every((parts) => parts[depth] === first[depth])) depth++
  return first.slice(0, depth).join('/')
}
