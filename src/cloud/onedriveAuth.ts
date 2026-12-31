/**
 * Signing in to OneDrive with MSAL (Microsoft's library, MIT), loaded only once OneDrive is chosen:
 * authorization code with PKCE, by redirection (a popup would lose its opener in the installed app
 * and under the page's cross-origin isolation), tokens kept in localStorage by MSAL. A token is
 * renewed silently while MSAL can (refresh token, 24 h for a page without a server); after that the
 * app goes once through Microsoft's page without a prompt (`renew`: Microsoft's own session signs in
 * again), else the person signs in again with one tap, and backups wait meanwhile.
 * MSAL encrypts its localStorage cache with a key kept in a session cookie: closing the app (to take a
 * new version) lost the key, and with it the account. The key is kept next to the cache
 * (`keepCacheKey`), which makes the cache as readable as MSAL's unencrypted cache of earlier versions.
 * `?onedrive=fake` (tests) replaces MSAL with a fake account and token.
 */
import { CloudError } from './folder'
import { ONEDRIVE_CLIENT_ID, type TokenSource } from './onedrive'

export interface OneDriveAuth extends TokenSource {
  /** Finishes a sign-in after the redirection, if the page comes back from one; the account's name. */
  ready(): Promise<string | undefined>
  /** Leaves the page for Microsoft's sign-in, then comes back to it; `account`: the one to sign in again. */
  signIn(account?: string): Promise<void>
  /** Forgets the account in this browser (not a sign-out of Microsoft). */
  signOut(): Promise<void>
  /** Goes through Microsoft's page without a prompt and comes back signed in, if Microsoft still knows
   * the person; otherwise `ready` then fails with `interaction_required` or `login_required`. */
  renew(account: string): Promise<void>
}

const SCOPES = ['Files.ReadWrite.AppFolder']

/** The page comes back from Microsoft's sign-in (code and state in the address). */
export function returnsFromSignIn(href: string): boolean {
  const url = new URL(href)
  const params = new URLSearchParams(url.hash.slice(1) || url.search)
  return params.has('state') && (params.has('code') || params.has('error'))
}

/** MSAL's cookie that holds the key of its encrypted cache (a session cookie). */
const MSAL_KEY_COOKIE = 'msal.cache.encryption'
const KEPT_KEY = 'btm.msalCacheKey'

function readCookie(cookies: string, name: string): string | undefined {
  for (const part of cookies.split(';')) {
    const [key, ...value] = part.trim().split('=')
    if (key === encodeURIComponent(name)) return value.join('=')
  }
  return undefined
}

/** Puts MSAL's cache key back before MSAL starts, if the session cookie went away with the app. */
export function restoreCacheKey(doc: { cookie: string }, storage: Pick<Storage, 'getItem'>): void {
  const kept = storage.getItem(KEPT_KEY)
  if (kept && !readCookie(doc.cookie, MSAL_KEY_COOKIE))
    doc.cookie = `${encodeURIComponent(MSAL_KEY_COOKIE)}=${kept};path=/;SameSite=None;Secure;`
}

/** Keeps MSAL's cache key (still encoded as in the cookie) once MSAL has started. */
export function keepCacheKey(doc: { cookie: string }, storage: Pick<Storage, 'getItem' | 'setItem'>): void {
  const key = readCookie(doc.cookie, MSAL_KEY_COOKIE)
  if (key && storage.getItem(KEPT_KEY) !== key) storage.setItem(KEPT_KEY, key)
}

export function msalAuth(redirectUri: string): OneDriveAuth {
  const app = (async () => {
    restoreCacheKey(document, localStorage)
    const { createStandardPublicClientApplication } = await import('@azure/msal-browser')
    const client = await createStandardPublicClientApplication({
      auth: { clientId: ONEDRIVE_CLIENT_ID, authority: 'https://login.microsoftonline.com/common', redirectUri },
      cache: { cacheLocation: 'localStorage' },
    })
    keepCacheKey(document, localStorage)
    return client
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
    async signIn(again) {
      const client = await app
      // The same account again: Microsoft goes straight to it (its password only if it asks for one).
      await client.loginRedirect({ scopes: SCOPES, ...(again ? { loginHint: again } : { prompt: 'select_account' }) })
    },
    async signOut() {
      const client = await app
      const current = await account()
      await client.clearCache(current ? { account: current } : undefined)
    },
    async renew(hint) {
      const client = await app
      await client.loginRedirect({ scopes: SCOPES, loginHint: hint, prompt: 'none' })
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
/** Set by a test: the account is known, but its token no longer renews (24 h later). */
const FAKE_EXPIRED_KEY = 'btm.fakeOneDriveExpired'

/** Tests: an account that signs in at once, and a fixed token. */
export function fakeAuth(storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> = localStorage): OneDriveAuth {
  return {
    ready: async () => storage.getItem(FAKE_KEY) ?? undefined,
    signIn: async () => {
      storage.setItem(FAKE_KEY, 'andre@example.com')
      storage.removeItem(FAKE_EXPIRED_KEY)
      location.reload()
    },
    signOut: async () => storage.removeItem(FAKE_KEY),
    renew: async () => {},
    token: async () => {
      if (!storage.getItem(FAKE_KEY)) throw new CloudError('Connectez-vous à OneDrive.', undefined, 'signin')
      if (storage.getItem(FAKE_EXPIRED_KEY))
        throw new CloudError('OneDrive demande de vous reconnecter.', undefined, 'signin')
      return 'fake-onedrive-token'
    },
  }
}
