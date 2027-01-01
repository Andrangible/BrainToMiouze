import {
  type Browser,
  type BrowserContextOptions,
  devices,
  expect,
  type Page,
  type Route,
  test,
} from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { CORPUS } from '../src/corpus/commands'
import { parseProject } from '../src/project/format'

type Files = Map<string, { id: string; name: string; data: Buffer; eTag: string; modified: string }>

/** A fake OneDrive (Microsoft Graph) in memory: the app folder, uploads, listing, downloads; `files` may be shared. */
async function fakeGraph(page: Page, files: Files = new Map()) {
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
        id: known?.id ?? `item${files.size + 1}`,
        name: path.split('/').at(-1)!,
        data: request.postDataBuffer() ?? Buffer.alloc(0),
        eTag: `"${randomUUID()}"`,
        modified: new Date(Date.now() + ++counter * 1000).toISOString(),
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
        file.eTag = `"${randomUUID()}"`
        return json(route, 200, describe(path))
      }
      if (request.method() === 'PATCH') {
        const file = files.get(path)!
        file.name = (request.postDataJSON() as { name: string }).name
        const renamed = path.replace(/[^/]+$/, file.name)
        files.delete(path)
        files.set(renamed, file)
        return json(route, 200, describe(renamed))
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

/** Two devices signed in to the same OneDrive, both showing the same score; the phone opened it from there. */
async function twoDevices(browser: Browser) {
  test.slow() // Several backups, each a few seconds after its change.
  const files: Files = new Map()
  const device = async (name: string, options: BrowserContextOptions) => {
    const page = await (await browser.newContext({ ...options, baseURL: test.info().project.use.baseURL })).newPage()
    await fakeGraph(page, files)
    await page.goto('/?provider=scripted&onedrive=fake')
    await page.evaluate((deviceName) => {
      const settings = JSON.parse(localStorage.getItem('braintomiouze.settings') ?? '{}')
      const value = { active: 'claude', byKind: {}, ...settings, deviceName, backup: { kind: 'onedrive' } }
      localStorage.setItem('braintomiouze.settings', JSON.stringify(value))
      localStorage.setItem('btm.fakeOneDrive', 'andre@example.com')
    }, name)
    await page.reload()
    await expect(page.getByTestId('export-notice')).toContainText('Connecté à OneDrive')
    return page
  }
  const btm = () => [...files.keys()].filter((path) => path.endsWith('.btm')).sort()
  const commands = (path: string) =>
    parseProject(files.get(path)!.data.toString()).session.entries.map((entry) => entry.command)

  const surface = await device('Surface', { viewport: { width: 1280, height: 800 } })
  await send(surface, CORPUS[0].command)
  await expect.poll(() => btm().length, { timeout: 15000 }).toBe(1)
  await expect.poll(() => [...files.keys()].length).toBe(2)
  const { defaultBrowserType: _, ...pixel } = devices['Pixel 7']
  const phone = await device('Pixel 9 Pro', pixel)
  await phone.getByRole('button', { name: 'Plus d’actions' }).click()
  await phone.getByRole('menuitem', { name: 'Mes partitions…' }).click()
  await phone.getByTestId('drive-list').click()
  await phone.getByRole('button', { name: 'Ouvrir « Sans titre » depuis OneDrive' }).click()
  await expect(phone.locator('.app svg g.staff').first()).toBeVisible()
  return { files, surface, phone, btm, commands, main: btm()[0] }
}

async function send(page: Page, command: string): Promise<void> {
  await page.getByRole('textbox', { name: 'Commande' }).fill(command)
  await page.getByRole('button', { name: 'Envoyer' }).click()
  await expect(page.getByTestId('history-pending')).toHaveCount(0)
}
/** The window takes the focus again (another tab, the phone unlocked). */
const front = (page: Page) => page.evaluate(() => void dispatchEvent(new Event('focus')))
const title = (page: Page) => page.evaluate(() => document.querySelector('.app')!.textContent)

test('two devices: a change made on one is loaded on the other without a question, and no copy is made', async ({
  browser,
}) => {
  const { surface, phone, btm, commands, files, main } = await twoDevices(browser)
  const version = files.get(main)!.eTag
  // Opened on the phone and nothing else: the file is left alone.
  await phone.waitForTimeout(5000)
  expect(files.get(main)!.eTag).toBe(version)

  await send(surface, CORPUS[1].command)
  await expect.poll(() => commands(main), { timeout: 15000 }).toEqual([CORPUS[0].command, CORPUS[1].command])
  await front(phone)
  await expect(phone.getByTestId('export-notice')).toContainText(
    'Version plus récente chargée depuis OneDrive (Surface',
  )
  await send(phone, CORPUS[2].command)
  await expect.poll(() => commands(main).length, { timeout: 15000 }).toBe(3)
  await front(surface)
  await expect(surface.getByTestId('history-item')).toHaveCount(3)
  expect(btm()).toEqual([main])
  await expect(surface.getByTestId('conflict-dialog')).toBeHidden()
  await expect(phone.getByTestId('conflict-dialog')).toBeHidden()
})

for (const choice of ['here', 'online', 'both'] as const) {
  test(`two devices: changed on both, the person chooses (${choice})`, async ({ browser }) => {
    const { surface, phone, btm, commands, main } = await twoDevices(browser)
    await send(surface, CORPUS[1].command)
    await expect.poll(() => commands(main).length, { timeout: 15000 }).toBe(2)
    await send(phone, CORPUS[2].command)

    const dialog = phone.getByTestId('conflict-dialog')
    await expect(dialog).toBeVisible({ timeout: 15000 })
    await expect(dialog.getByTestId('conflict-here')).toContainText('Pixel 9 Pro')
    await expect(dialog.getByTestId('conflict-here')).toContainText(CORPUS[2].command)
    await expect(dialog.getByTestId('conflict-online')).toContainText('Surface')
    await expect(dialog.getByTestId('conflict-online')).toContainText(CORPUS[1].command)
    expect(commands(main)).toEqual([CORPUS[0].command, CORPUS[1].command])
    await phone.screenshot({ path: test.info().outputPath('conflict-phone.png') })
    // The whole window fits the screen, its buttons included.
    for (const button of await dialog.getByRole('button').all()) {
      await button.scrollIntoViewIfNeeded()
      await expect(button).toBeInViewport({ ratio: 1 })
    }

    if (choice === 'here') {
      // Put off, then asked again when the app comes back.
      await dialog.getByRole('button', { name: 'Plus tard' }).click()
      await expect(dialog).toBeHidden()
      await phone.waitForTimeout(2100)
      await front(phone)
      await expect(dialog).toBeVisible()
    }
    const names = { here: 'Garder celle de cet appareil', online: 'Garder l’autre', both: 'Garder les deux' }
    await dialog.getByRole('button', { name: names[choice] }).click()
    await expect(dialog).toBeHidden()

    // Both versions are online, as two scores: nothing is lost.
    await expect.poll(() => btm().length, { timeout: 15000 }).toBe(2)
    const aside = btm().find((path) => path !== main)!
    const [mine, theirs] = [
      [CORPUS[0].command, CORPUS[2].command],
      [CORPUS[0].command, CORPUS[1].command],
    ]
    await expect.poll(() => commands(main), { timeout: 15000 }).toEqual(choice === 'here' ? mine : theirs)
    await expect.poll(() => commands(aside), { timeout: 15000 }).toEqual(choice === 'here' ? theirs : mine)
    expect(aside).toContain(choice === 'here' ? 'Sans titre (Surface, ' : 'Sans titre (Pixel 9 Pro, ')
    expect(await title(phone)).toContain(choice === 'online' ? CORPUS[1].command : CORPUS[2].command)

    // The Surface follows, without a question.
    await front(surface)
    await expect.poll(() => title(surface)).toContain(choice === 'here' ? CORPUS[2].command : CORPUS[1].command)
    await expect(surface.getByTestId('conflict-dialog')).toBeHidden()
  })
}

test('two devices: the choice on a computer, both versions side by side', async ({ browser }) => {
  const { surface, phone, commands, main } = await twoDevices(browser)
  await send(phone, CORPUS[2].command)
  await expect.poll(() => commands(main).length, { timeout: 15000 }).toBe(2)
  await send(surface, CORPUS[1].command)
  const dialog = surface.getByTestId('conflict-dialog')
  await expect(dialog).toBeVisible({ timeout: 15000 })
  const [here, online] = [dialog.getByTestId('conflict-here'), dialog.getByTestId('conflict-online')]
  expect((await here.boundingBox())!.y).toBe((await online.boundingBox())!.y)
  await surface.screenshot({ path: test.info().outputPath('conflict-computer.png') })
})
