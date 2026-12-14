/**
 * Signing in to OneDrive with MSAL (Microsoft's library, MIT), loaded only once OneDrive is chosen:
 * authorization code with PKCE, by redirection (a popup would lose its opener in the installed app
 * and under the page's cross-origin isolation), tokens kept in localStorage by MSAL. A token is
 * renewed silently while MSAL can (refresh token, 24 h for a page without a server); after that the
 * person signs in again with one tap, and backups wait meanwhile.
 * `?onedrive=fake` (tests) replaces MSAL with a fake account and token.
 */
import { CloudError } from './folder'
import { ONEDRIVE_CLIENT_ID, type TokenSource } from './onedrive'

export interface OneDriveAuth extends TokenSource {
  /** Finishes a sign-in after the redirection, if the page comes back from one; the account's name. */
  ready(): Promise<string | undefined>
  /** Leaves the page for Microsoft's sign-in, then comes back to it. */
  signIn(): Promise<void>
  /** Forgets the account in this browser (not a sign-out of Microsoft). */
  signOut(): Promise<void>
}

const SCOPES = ['Files.ReadWrite.AppFolder']

/** The page comes back from Microsoft's sign-in (code and state in the address). */
export function returnsFromSignIn(href: string): boolean {
  const url = new URL(href)
  const params = new URLSearchParams(url.hash.slice(1) || url.search)
  return params.has('state') && (params.has('code') || params.has('error'))
}

export function msalAuth(redirectUri: string): OneDriveAuth {
  const app = (async () => {
    const { createStandardPublicClientApplication } = await import('@azure/msal-browser')
    return createStandardPublicClientApplication({
      auth: { clientId: ONEDRIVE_CLIENT_ID, authority: 'https://login.microsoftonline.com/common', redirectUri },
      cache: { cacheLocation: 'localStorage' },
    })
  })()

  const account = async () => {
    const client = await app
    return client.getActiveAccount() ?? client.getAllAccounts()[0] ?? null
  }

  return {
    async ready() {
      const client = await app
      const result = await client.handleRedirectPromise()
      if (result?.account) client.setActiveAccount(result.account)
      return (await account())?.username
    },
    async signIn() {
      const client = await app
      await client.loginRedirect({ scopes: SCOPES, prompt: 'select_account' })
    },
    async signOut() {
      const client = await app
      const current = await account()
      await client.clearCache(current ? { account: current } : undefined)
    },
    async token() {
      const client = await app
      const current = await account()
      if (!current) throw new CloudError('Connectez-vous à OneDrive.', undefined, 'signin')
      const { InteractionRequiredAuthError, BrowserAuthError } = await import('@azure/msal-browser')
      try {
        return (await client.acquireTokenSilent({ scopes: SCOPES, account: current })).accessToken
      } catch (error) {
        if (error instanceof BrowserAuthError && error.errorCode === 'no_network_connectivity')
          throw new CloudError('OneDrive ne répond pas : vérifiez la connexion au réseau.', undefined, 'offline')
        if (error instanceof InteractionRequiredAuthError || error instanceof BrowserAuthError)
          throw new CloudError('OneDrive demande de vous reconnecter.', undefined, 'signin')
        throw new CloudError(`Connexion à OneDrive impossible : ${error instanceof Error ? error.message : error}`)
      }
    },
  }
}

const FAKE_KEY = 'btm.fakeOneDrive'

/** Tests: an account that signs in at once, and a fixed token. */
export function fakeAuth(storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> = localStorage): OneDriveAuth {
  return {
    ready: async () => storage.getItem(FAKE_KEY) ?? undefined,
    signIn: async () => {
      storage.setItem(FAKE_KEY, 'andre@example.com')
      location.reload()
    },
    signOut: async () => storage.removeItem(FAKE_KEY),
    token: async () => {
      if (!storage.getItem(FAKE_KEY)) throw new CloudError('Connectez-vous à OneDrive.', undefined, 'signin')
      return 'fake-onedrive-token'
    },
  }
}
