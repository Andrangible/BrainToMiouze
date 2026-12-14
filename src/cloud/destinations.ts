/**
 * Destinations the person can choose for online files, by provider. Each kind is one implementation of
 * `RemoteFolder`; adding a provider (OneDrive, Google Drive, Dropbox, WebDAV…) adds a kind here, its
 * settings and its class, nothing else.
 */
import type { RemoteFolder } from './folder'
import { GitHubFolder } from './github'

export interface GitHubDestination {
  kind: 'github'
  /** `owner/name`. */
  repo: string
  /** Empty: the repository's default branch. */
  branch: string
  /** Fine-grained personal access token, kept in this browser only (masked in the debug export). */
  token: string
}

export type CloudDestination = GitHubDestination

export type DestinationKind = CloudDestination['kind']

export const DESTINATION_LABELS: Record<DestinationKind, string> = { github: 'Dépôt GitHub' }

export function emptyDestination(kind: DestinationKind): CloudDestination {
  switch (kind) {
    case 'github':
      return { kind, repo: '', branch: '', token: '' }
  }
}

export function openDestination(destination: CloudDestination, fetchImpl?: typeof fetch): RemoteFolder {
  switch (destination.kind) {
    case 'github':
      return new GitHubFolder(destination, fetchImpl)
  }
}

/**
 * GitHub's page to create a fine-grained token, with the fields GitHub may read from the address (name,
 * description, expiry, Contents: write; ignored otherwise); the repository is chosen by hand.
 */
export const GITHUB_TOKEN_PAGE =
  'https://github.com/settings/personal-access-tokens/new?name=BrainToMiouze%20debug&description=Envoi%20des%20donn%C3%A9es%20de%20d%C3%A9bogage%20de%20BrainToMiouze&expires_in=365&contents=write'

/** For the person: « dépôt GitHub owner/name ». */
export function destinationLabel(destination: CloudDestination): string {
  switch (destination.kind) {
    case 'github':
      return `dépôt GitHub ${destination.repo.trim()}`
  }
}
