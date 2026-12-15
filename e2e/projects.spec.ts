import { readFileSync } from 'node:fs'
import { devices, expect, type Page, test } from '@playwright/test'
import { CORPUS } from '../src/corpus/commands'
import { parseProject } from '../src/project/format'
import { openTestScore } from './helpers'

async function send(page: Page, command: string): Promise<void> {
  await page.getByRole('textbox', { name: 'Commande' }).fill(command)
  await page.getByRole('button', { name: 'Envoyer' }).click()
  await expect(page.getByTestId('history-pending')).toHaveCount(0)
}

async function menu(page: Page, item: string): Promise<void> {
  await page.getByRole('button', { name: 'Plus d’actions' }).click()
  await page.getByRole('menuitem', { name: item }).click()
}

const title = (page: Page) => page.getByRole('button', { name: /^Renommer la partition/ })

test('several projects are kept in the browser, and survive a reload', async ({ page }) => {
  await page.goto('/?provider=scripted')
  await send(page, CORPUS[0].command)
  await openTestScore(page)
  await expect(title(page)).toHaveText('Partition de test — jalon 1')
  await expect(page.getByTestId('history-item')).toHaveCount(0)

  // The open project comes back after a reload.
  await page.reload()
  await expect(title(page)).toHaveText('Partition de test — jalon 1')

  await menu(page, 'Mes partitions…')
  const items = page.getByTestId('project-item')
  await expect(items).toHaveCount(2)
  await expect(items.first()).toContainText('Partition de test — jalon 1')
  await expect(items.first()).toContainText('ouverte')
  await expect(items.nth(1)).toContainText('Sans titre')
  await expect(items.nth(1)).toContainText('2 portées, 1 mesure · 1 commande')

  // Back to the first project, with its history.
  await items
    .nth(1)
    .getByRole('button', { name: /^Ouvrir « Sans titre »/ })
    .click()
  await expect(page.getByRole('dialog', { name: 'Mes partitions' })).toBeHidden()
  await expect(title(page)).toHaveText('Sans titre')
  await expect(page.getByTestId('history-item')).toHaveCount(1)

  // Duplicate, then delete the copy.
  await menu(page, 'Mes partitions…')
  await items.first().getByRole('button', { name: 'Actions pour « Sans titre »' }).click()
  await page.getByRole('menuitem', { name: 'Dupliquer' }).click()
  await expect(items).toHaveCount(3)
  // The open score stays first; the copy comes next, the most recent.
  await expect(items.first()).toContainText('ouverte')
  await expect(items.nth(1)).toContainText('Sans titre (copie)')
  page.once('dialog', (dialog) => void dialog.accept())
  await items.nth(1).getByRole('button', { name: 'Actions pour « Sans titre (copie) »' }).click()
  await page.getByRole('menuitem', { name: 'Supprimer…' }).click()
  await expect(items).toHaveCount(2)
})

test('an untouched new score does not pile up in the list', async ({ page }) => {
  await page.goto('/')
  await menu(page, 'Nouvelle partition')
  await menu(page, 'Nouvelle partition')
  await openTestScore(page)
  await menu(page, 'Mes partitions…')
  await expect(page.getByTestId('project-item')).toHaveCount(1)
})

test('the score is renamed from its title, and the exported files follow', async ({ page }) => {
  await page.goto('/')
  await openTestScore(page)
  await title(page).click()
  const input = page.getByRole('textbox', { name: 'Titre de la partition' })
  await input.fill('  Nocturne   en do  ')
  await input.press('Enter')
  await expect(title(page)).toHaveText('Nocturne en do')

  // The project is saved to IndexedDB in the background: reload only once it is there.
  await page.waitForFunction(
    (wanted) =>
      new Promise<boolean>((resolve) => {
        const open = indexedDB.open('braintomiouze')
        open.onerror = () => resolve(false)
        open.onsuccess = () => {
          const all = open.result.transaction('projects').objectStore('projects').getAll()
          all.onsuccess = () => {
            open.result.close()
            resolve((all.result as { title: string }[]).some((project) => project.title === wanted))
          }
          all.onerror = () => resolve(false)
        }
      }),
    'Nocturne en do',
  )
  await page.reload()
  await expect(title(page)).toHaveText('Nocturne en do')
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Exporter MusicXML' }).click()
  expect((await download).suggestedFilename()).toBe('Nocturne-en-do.musicxml')

  // Escape keeps the old title.
  await title(page).click()
  await input.fill('Autre chose')
  await input.press('Escape')
  await expect(title(page)).toHaveText('Nocturne en do')
})

test('a project saved as a file opens elsewhere with its history and undo', async ({ page, browser }) => {
  await page.goto('/?provider=scripted')
  await send(page, CORPUS[0].command)
  await send(page, CORPUS[1].command)
  const downloadPromise = page.waitForEvent('download')
  await menu(page, 'Enregistrer le projet')
  const download = await downloadPromise
  expect(download.suggestedFilename()).toBe('Sans-titre.btm')
  const path = await download.path()
  const saved = parseProject(readFileSync(path, 'utf8'))
  expect(saved.session.entries.length).toBe(2)

  // Another browser profile: an empty IndexedDB.
  const context = await browser.newContext()
  const other = await context.newPage()
  await other.goto('/?provider=scripted')
  await expect(other.getByTestId('empty-score')).toBeVisible()
  await other.getByTestId('open-file').setInputFiles(path)
  await expect(other.getByTestId('history-item')).toHaveCount(2)
  await other.getByTestId('score').locator('g.measure').first().waitFor({ timeout: 30_000 })
  await other.getByRole('button', { name: 'Annuler', exact: true }).click()
  await expect(other.getByTestId('history-item')).toHaveCount(3)
  await other.getByRole('button', { name: 'Annuler', exact: true }).click()
  await expect(other.getByTestId('empty-score')).toBeVisible()
  await context.close()

  // Opened again where it came from: the browser's version can be kept, as a copy of the file.
  await page.getByRole('button', { name: 'Annuler', exact: true }).click()
  page.once('dialog', (dialog) => void dialog.dismiss())
  await page.getByTestId('open-file').setInputFiles(path)
  await expect(page.getByTestId('history-item')).toHaveCount(2)
  await menu(page, 'Mes partitions…')
  await expect(page.getByTestId('project-item')).toHaveCount(2)
})

test('a file that is neither a project nor MusicXML is refused with a message', async ({ page }) => {
  await page.goto('/')
  await page.getByTestId('open-file').setInputFiles({
    name: 'notes.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('bonjour'),
  })
  await expect(page.getByTestId('export-notice')).toContainText(
    'n’est ni un projet BrainToMiouze, ni un fichier MusicXML, ni un fichier MIDI',
  )
})

test('Mes partitions: search, rename another score, a new score from the window', async ({ page }) => {
  await page.goto('/?provider=scripted')
  await send(page, CORPUS[0].command)
  await openTestScore(page)
  await menu(page, 'Mes partitions…')
  const dialog = page.getByRole('dialog', { name: 'Mes partitions' })
  const items = page.getByTestId('project-item')
  await expect(items).toHaveCount(2)

  await dialog.getByRole('searchbox', { name: 'Rechercher une partition' }).fill('sans')
  await expect(items).toHaveCount(1)
  await items.first().getByRole('button', { name: 'Actions pour « Sans titre »' }).click()
  await page.getByRole('menuitem', { name: 'Renommer' }).click()
  await dialog.getByRole('textbox', { name: 'Nouveau titre' }).fill('Flûte et violoncelles')
  await page.keyboard.press('Enter')
  // Renamed, it no longer matches the search.
  await expect(items).toHaveCount(0)
  await dialog.getByRole('searchbox', { name: 'Rechercher une partition' }).fill('')
  await expect(items).toHaveCount(2)
  await expect(items.nth(1)).toContainText('Flûte et violoncelles')
  // The open score keeps its title.
  await expect(title(page)).toHaveText('Partition de test — jalon 1')

  // Title and buttons stay in the window, whatever the length of the list.
  await dialog.getByRole('button', { name: '＋ Nouvelle partition' }).click()
  await expect(dialog).toBeHidden()
  await expect(title(page)).toHaveText('Sans titre')
})

const { defaultBrowserType: _chromium, ...pixel } = devices['Pixel 7']

test.describe('on a phone', () => {
  test.use(pixel)

  test('the project file goes to the share sheet', async ({ page }) => {
    await page.addInitScript(() => {
      const w = window as unknown as { __shared: { name: string; text: string }[] }
      w.__shared = []
      Object.assign(navigator, {
        canShare: () => true,
        share: async ({ files }: { files: File[] }) =>
          void w.__shared.push({ name: files[0].name, text: await files[0].text() }),
      })
    })
    await page.goto('/')
    await openTestScore(page)
    await menu(page, 'Enregistrer le projet')
    const shared = await page.waitForFunction(() => (window as unknown as { __shared: unknown[] }).__shared[0])
    const file = (await shared.jsonValue()) as { name: string; text: string }
    expect(file.name).toBe('Partition-de-test-jalon-1.btm')
    expect(parseProject(file.text).session.score.title).toBe('Partition de test — jalon 1')
  })

  test('Mes partitions fills the screen, a score’s actions open at the bottom', async ({ page }) => {
    await page.goto('/')
    await openTestScore(page)
    await menu(page, 'Mes partitions…')
    const dialog = page.getByRole('dialog', { name: 'Mes partitions' })
    const box = (await dialog.boundingBox())!
    const viewport = page.viewportSize()!
    expect(box.width).toBe(viewport.width)
    expect(box.height).toBe(viewport.height)
    await page.getByRole('button', { name: /^Actions pour « Partition de test/ }).click()
    const sheet = page.getByRole('menu')
    const sheetBox = (await sheet.boundingBox())!
    expect(Math.round(sheetBox.y + sheetBox.height)).toBe(viewport.height)
    await expect(sheet.getByRole('menuitem', { name: 'Ouvrir' })).toHaveCount(0)
    await expect(sheet.getByRole('menuitem', { name: 'Supprimer…' })).toBeVisible()
    // A touch above the sheet closes it.
    await page.mouse.click(viewport.width / 2, 100)
    await expect(sheet).toBeHidden()
    await dialog.getByRole('button', { name: 'Fermer la fenêtre' }).click()
    await expect(dialog).toBeHidden()
  })

  test('the settings: a list of groups, then one group, and the buttons always in view', async ({ page }) => {
    await page.goto('/')
    await page.getByTestId('agent-button').click()
    const dialog = page.getByRole('dialog', { name: 'Réglages' })
    const save = dialog.getByRole('button', { name: 'Enregistrer', exact: true })
    await expect(dialog.getByRole('button', { name: /^Modèle d’IA/ })).toBeVisible()
    await expect(dialog.getByRole('button', { name: /^Enregistrement/ })).toContainText('décompte')
    await expect(dialog.getByTestId('backup-kind')).toBeHidden()
    await dialog.getByRole('button', { name: /^Sauvegarde en ligne/ }).click()
    await expect(dialog.getByTestId('backup-kind')).toBeVisible()
    await expect(dialog.getByTestId('upload-kind')).toBeHidden()
    await expect(save).toBeInViewport()
    await dialog.getByRole('button', { name: 'Retour aux réglages' }).click()
    await dialog.getByRole('button', { name: /^Débogage/ }).click()
    await expect(dialog.getByTestId('upload-kind')).toBeVisible()
    await dialog.getByTestId('settings-body').evaluate((body) => body.scrollTo(0, body.scrollHeight))
    await expect(save).toBeInViewport()
    await dialog.getByRole('button', { name: 'Annuler' }).click()
    await expect(dialog).toBeHidden()
  })
})
