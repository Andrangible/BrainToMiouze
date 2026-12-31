import { expect, type Page, type Route, test } from '@playwright/test'
import { CORPUS } from '../src/corpus/commands'
import { parseProject } from '../src/project/format'

/** A fake OneDrive (Microsoft Graph) in memory: the app folder, uploads, listing, downloads. */
async function fakeGraph(page: Page) {
  const files = new Map<string, { id: string; name: string; data: Buffer; eTag: string; modified: string }>()
  let counter = 0
  const cors = { 'Access-Control-Allow-Origin': '*' }
  const json = (route: Route, status: number, value: unknown) =>
    route.fulfill({ status, contentType: 'application/json', headers: cors, body: JSON.stringify(value) })
  const describe = (path: string) => {
    const file = files.get(path)!
    return {
      id: file.id,
      name: file.name,
      size: file.data.length,
      eTag: file.eTag,
      lastModifiedDateTime: file.modified,
    }
  }
  const auths: (string | null)[] = []
  await page.route('https://graph.microsoft.com/**', async (route) => {
    const request = route.request()
    if (request.method() === 'OPTIONS')
      return route.fulfill({
        status: 204,
        headers: {
          ...cors,
          'Access-Control-Allow-Headers': 'authorization, content-type, if-match',
          'Access-Control-Allow-Methods': 'GET, PUT, POST, PATCH',
        },
      })
    auths.push(await request.headerValue('authorization'))
    const url = decodeURIComponent(new URL(request.url()).pathname.replace('/v1.0', ''))
    const upload = url.match(/^\/me\/drive\/special\/approot:\/(.+):\/content$/)
    if (upload && request.method() === 'PUT') {
      const path = upload[1]
      const known = files.get(path)
      files.set(path, {
        id: known?.id ?? `item${++counter}`,
        name: path.split('/').at(-1)!,
        data: request.postDataBuffer() ?? Buffer.alloc(0),
        eTag: `"v${++counter}"`,
        modified: new Date(Date.now() + counter * 1000).toISOString(),
      })
      return json(route, 201, describe(path))
    }
    const byId = url.match(/^\/me\/drive\/items\/([^/]+)(\/content)?$/)
    if (byId) {
      const path = [...files.keys()].find((key) => files.get(key)!.id === byId[1])
      if (!path) return json(route, 404, { error: { message: 'not found' } })
      if (byId[2] && request.method() === 'PUT') {
        const file = files.get(path)!
        const expected = await request.headerValue('if-match')
        if (expected && expected !== file.eTag) return json(route, 412, { error: { message: 'precondition' } })
        file.data = request.postDataBuffer() ?? Buffer.alloc(0)
        file.eTag = `"v${++counter}"`
        return json(route, 200, describe(path))
      }
      return json(route, 200, { ...describe(path), '@microsoft.graph.downloadUrl': `https://dl.example/${byId[1]}` })
    }
    const children = url.match(/^\/me\/drive\/special\/approot:\/(.+):\/children$/)
    if (children)
      return json(route, 200, {
        value: [...files.keys()]
          .filter((path) => path.startsWith(`${children[1]}/`))
          .map((path) => ({ ...describe(path), file: {} })),
      })
    if (url === '/me/drive/special/approot') return json(route, 200, { id: 'root', name: 'BrainToMiouze' })
    return json(route, 404, { error: { message: `unknown ${url}` } })
  })
  await page.route('https://dl.example/**', async (route) => {
    const id = new URL(route.request().url()).pathname.slice(1)
    const file = [...files.values()].find((entry) => entry.id === id)!
    await route.fulfill({ status: 200, headers: cors, body: file.data })
  })
  return { files, auths }
}

test('projects are backed up to OneDrive after each change, and open again from it', async ({ page }) => {
  const graph = await fakeGraph(page)
  await page.goto('/?provider=scripted&onedrive=fake')

  // Sign in from the settings: the fake account comes back at once (a reload, like Microsoft's page).
  await page.getByRole('button', { name: /Agent/ }).first().click()
  await page.getByTestId('backup-kind').selectOption('onedrive')
  await page.getByRole('button', { name: 'Se connecter à OneDrive' }).click()
  await expect(page.getByTestId('export-notice')).toContainText('Connecté à OneDrive (andre@example.com)')

  await page.getByRole('textbox', { name: 'Commande' }).fill(CORPUS[0].command)
  await page.getByRole('button', { name: 'Envoyer' }).click()
  await expect(page.getByTestId('history-pending')).toHaveCount(0)
  await expect
    .poll(() => [...graph.files.keys()].sort(), { timeout: 15000 })
    .toEqual([
      expect.stringMatching(/^partitions\/Sans titre \([0-9a-f]{8}\)\.btm$/),
      expect.stringMatching(/\.musicxml$/),
    ])
  expect(graph.auths.every((auth) => auth === 'Bearer fake-onedrive-token')).toBe(true)
  const btmPath = [...graph.files.keys()].find((path) => path.endsWith('.btm'))!
  await expect
    .poll(() => parseProject(graph.files.get(btmPath)!.data.toString()).session.entries.length, { timeout: 15000 })
    .toBe(1)

  await page.getByRole('button', { name: /Agent/ }).first().click()
  await expect(page.getByTestId('backup-account')).toContainText('andre@example.com')
  await expect(page.getByTestId('backup-state')).toContainText('Dernière sauvegarde')
  await page.getByRole('dialog').getByRole('button', { name: 'Annuler', exact: true }).click()

  // A new score, then the backed-up one opened again from OneDrive.
  await page.getByRole('button', { name: 'Plus d’actions' }).click()
  await page.getByRole('menuitem', { name: 'Nouvelle partition' }).click()
  await expect(page.getByTestId('history-item')).toHaveCount(0)
  await page.getByRole('button', { name: 'Plus d’actions' }).click()
  await page.getByRole('menuitem', { name: 'Mes partitions…' }).click()
  await page.getByTestId('drive-list').click()
  await expect(page.getByTestId('drive-item')).toHaveCount(1)
  // It is still in this browser: its version is replaced by OneDrive's.
  page.once('dialog', (dialog) => void dialog.accept())
  await page.getByRole('button', { name: 'Ouvrir « Sans titre » depuis OneDrive' }).click()
  await expect(page.getByTestId('history-item')).toHaveCount(1)
  await expect(page.getByTestId('history-item').first()).toContainText(CORPUS[0].reference!.summary)
})

test('an expired sign-in to OneDrive is said in the settings, with a button to sign in again', async ({ page }) => {
  const graph = await fakeGraph(page)
  await page.goto('/?provider=scripted&onedrive=fake')
  await page.getByTestId('agent-button').click()
  await page.getByTestId('backup-kind').selectOption('onedrive')
  await page.getByRole('button', { name: 'Se connecter à OneDrive' }).click()
  await expect(page.getByTestId('export-notice')).toContainText('Connecté à OneDrive')

  // A day later: the account is still known, its token no longer renews; nothing waits for a backup.
  await page.evaluate(() => localStorage.setItem('btm.fakeOneDriveExpired', '1'))
  await page.reload()
  await expect(page.getByTestId('export-notice')).toContainText('« Se reconnecter à OneDrive »')
  // A change waits.
  await page.getByRole('textbox', { name: 'Commande' }).fill(CORPUS[0].command)
  await page.getByRole('button', { name: 'Envoyer' }).click()
  await expect(page.getByTestId('history-item')).toHaveCount(1)

  await page.getByTestId('agent-button').click()
  await expect(page.getByTestId('backup-expired')).toContainText('a expiré (andre@example.com)')
  await expect(page.getByTestId('backup-account')).toHaveCount(0)
  await page.getByTestId('backup-expired').scrollIntoViewIfNeeded()
  await page.screenshot({ path: test.info().outputPath('expired.png') })
  await page.getByRole('button', { name: 'Se reconnecter à OneDrive' }).click()

  // Signed in again: what waited is sent.
  await expect
    .poll(
      () => {
        const btm = [...graph.files.keys()].find((path) => path.endsWith('.btm'))
        return btm && parseProject(graph.files.get(btm)!.data.toString()).session.entries.length
      },
      { timeout: 15000 },
    )
    .toBe(1)
  await page.getByTestId('agent-button').click()
  await expect(page.getByTestId('backup-account')).toContainText('Connecté : andre@example.com')
  await expect(page.getByTestId('backup-expired')).toHaveCount(0)
})
