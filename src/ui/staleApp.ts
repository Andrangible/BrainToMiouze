/**
 * A page opened before an update still runs the old version: a module it loads on demand may be gone from
 * the server (GitHub Pages keeps only the latest build). The service worker keeps the files of the last
 * versions (public/sw.js), but a page older than that, or a file never cached, still fails.
 */

/** The browsers' messages for a module script that cannot be loaded (Chrome, Safari, Firefox; Vite's CSS preload). */
const STALE = [
  /Failed to fetch dynamically imported module/i,
  /Importing a module script failed/i,
  /error loading dynamically imported module/i,
  /Unable to preload CSS/i,
]

export function isStaleAppError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  return STALE.some((pattern) => pattern.test(message))
}

export const STALE_APP_TEXT =
  'L’application a été mise à jour depuis l’ouverture de cette page : rechargez-la (vos partitions sont gardées), puis réessayez.'

/** « Échec : … » for the person, in French, with what to do when the page is out of date. */
export function failureText(error: unknown): string {
  if (isStaleAppError(error)) return `Échec : ${STALE_APP_TEXT}`
  return `Échec : ${error instanceof Error ? error.message : String(error)}`
}
