import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import { strFromU8, unzipSync } from 'fflate'
import { CORPUS } from '../src/corpus/commands'
import { fakeSpeech, type VoiceWindow } from './helpers'

// The dictation sound is recorded from Chromium's fake microphone (a tone), next to the fake recognition.
test.use({
  launchOptions: { args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] },
  permissions: ['microphone'],
})

test('the debug export holds the dictation, the exchanges with the model and the project, without API keys', async ({
  page,
}) => {
  await fakeSpeech(page)
  await page.addInitScript(() => {
    if (localStorage.getItem('braintomiouze.settings')) return
    localStorage.setItem(
      'braintomiouze.settings',
      JSON.stringify({
        active: 'claude',
        byKind: { claude: { kind: 'claude', apiKey: 'sk-ant-e2e-secret', model: 'claude-haiku-5-5' } },
        debug: { keepDictationAudio: true },
      }),
    )
  })
  await page.goto('/?provider=scripted')
  const command = CORPUS[0].command
  await page.evaluate(
    (text) => (window as unknown as VoiceWindow).__phrases.push(text),
    `${command}|partition pour flûte et violoncelle`,
  )
  await page.getByRole('button', { name: 'Dicter une commande' }).click()
  await expect(page.getByTestId('history-item')).toHaveCount(1)
  await expect(page.getByTestId('history-item').first()).toContainText(CORPUS[0].reference!.summary)

  await page.getByRole('button', { name: /Agent/ }).first().click()
  await expect(page.getByRole('checkbox', { name: /son des commandes dictées/ })).toBeChecked()
  // The build is shown: a local build has no number, but its time and commit.
  await expect(page.getByTestId('build-info')).toHaveText(/^Build local · .+ · \w+$/)
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Exporter les données de débogage (.zip)' }).click()
  const file = await download
  expect(file.suggestedFilename()).toMatch(/^braintomiouze-debug-\d{12}\.zip$/)
  await expect(page.getByTestId('debug-notice')).toContainText('1 dictée(s)')

  const files = unzipSync(readFileSync((await file.path())!))
  for (const [name, content] of Object.entries(files)) expect(strFromU8(content), name).not.toContain('sk-ant-e2e')
  const events = strFromU8(files['journal.jsonl'])
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as { kind: string; data: Record<string, unknown> })
  const kinds = events.map((event) => event.kind)
  expect(kinds).toContain('app')
  expect(events.find((event) => event.kind === 'command')!.data).toMatchObject({
    command,
    dictated: { alternatives: ['partition pour flûte et violoncelle'] },
  })
  expect(kinds.filter((kind) => kind === 'exchange')).toHaveLength(2)
  expect(events.find((event) => event.kind === 'speech' && event.data.phase === 'final')!.data).toMatchObject({
    text: command,
  })
  const dictations = JSON.parse(strFromU8(files['dictees/liste.json']))
  expect(dictations).toHaveLength(1)
  expect(dictations[0]).toMatchObject({ text: command, alternatives: ['partition pour flûte et violoncelle'] })
  expect(files[`dictees/${dictations[0].file}`].length).toBeGreaterThan(100)
  expect(strFromU8(files['projet.btm'])).toContain('braintomiouze-project')
  expect(strFromU8(files['historique.txt'])).toContain(command)
  expect(JSON.parse(strFromU8(files['info.json'])).settings.byKind.claude.apiKey).toBe('(présente)')

  // « Effacer le journal » empties it.
  await page.getByRole('button', { name: 'Effacer le journal' }).click()
  await expect(page.getByTestId('debug-notice')).toContainText('effacés')
})

test('« Envoyer à l’analyse » writes the debug data to the GitHub repository chosen in the settings', async ({
  page,
}) => {
  // A fake GitHub API: records what is sent, answers like the real one.
  const sent: { method: string; path: string; body?: Record<string, unknown>; auth: string | null }[] = []
  let counter = 0
  await page.route('https://api.github.com/**', async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname.replace('/repos/me/debug', '')
    const body = request.postData() ? (JSON.parse(request.postData()!) as Record<string, unknown>) : undefined
    sent.push({ method: request.method(), path, body, auth: await request.headerValue('authorization') })
    const json = (status: number, value: unknown) =>
      route.fulfill({
        status,
        contentType: 'application/json',
        headers: { 'Access-Control-Allow-Origin': '*' },
        body: JSON.stringify(value),
      })
    if (request.method() === 'OPTIONS')
      return route.fulfill({
        status: 204,
        headers: {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Headers': 'authorization, content-type, accept, x-github-api-version',
          'Access-Control-Allow-Methods': 'GET, POST, PATCH, PUT',
        },
      })
    if (path === '') return json(200, { default_branch: 'main', private: true, permissions: { push: true } })
    if (path === '/git/ref/heads/main') return json(200, { object: { sha: 'c0' } })
    if (path === '/git/blobs') return json(201, { sha: `b${++counter}` })
    if (path === '/git/commits/c0') return json(200, { tree: { sha: 't0' } })
    if (path === '/git/trees') return json(201, { sha: 't1' })
    if (path === '/git/commits') return json(201, { sha: 'c1' })
    if (path === '/git/refs/heads/main') return json(200, { object: { sha: 'c1' } })
    return json(404, { message: 'Not Found' })
  })
  await page.goto('/?provider=scripted')

  // Without a destination, the window points to the settings.
  await page.getByRole('button', { name: 'Plus d’actions' }).click()
  await page.getByRole('menuitem', { name: 'Envoyer à l’analyse…' }).click()
  await page.getByRole('button', { name: 'Ouvrir les réglages' }).click()

  await page.getByTestId('upload-kind').selectOption('github')
  await page.getByTestId('upload-repo').fill('me/debug')
  await page.getByTestId('upload-token').fill('github_pat_e2e_secret')
  // The token can be shown to check what was pasted, then hidden again.
  await expect(page.getByTestId('upload-token')).toHaveAttribute('type', 'password')
  await page.getByTestId('upload-token-toggle').click()
  await expect(page.getByTestId('upload-token')).toHaveAttribute('type', 'text')
  await expect(page.getByTestId('upload-token')).toHaveValue('github_pat_e2e_secret')
  await page.getByTestId('upload-token-toggle').click()
  await expect(page.getByTestId('upload-token')).toHaveAttribute('type', 'password')
  await page.getByRole('button', { name: 'Vérifier l’accès' }).click()
  await expect(page.getByTestId('upload-notice')).toContainText('Accès à me/debug vérifié')
  await page.getByRole('button', { name: 'Enregistrer', exact: true }).click()

  await page.getByRole('button', { name: 'Plus d’actions' }).click()
  await page.getByRole('menuitem', { name: 'Envoyer à l’analyse…' }).click()
  await expect(page.getByRole('dialog')).toContainText('dépôt GitHub me/debug')
  await page.getByTestId('debug-note').fill('la flûte a pris la mauvaise mesure')
  await page.getByRole('dialog').getByRole('button', { name: 'Envoyer' }).click()
  await expect(page.getByTestId('debug-send-result')).toContainText('Envoyé')
  await expect(page.getByRole('link', { name: 'Voir l’envoi' })).toHaveAttribute(
    'href',
    /^https:\/\/github\.com\/me\/debug\/tree\/main\/sessions\/\d{4}-\d\d-\d\d-\d{6}-(telephone|ordinateur)$/,
  )

  expect(
    sent.filter((call) => call.method !== 'OPTIONS').every((call) => call.auth === 'Bearer github_pat_e2e_secret'),
  ).toBe(true)
  const tree = sent.find((call) => call.path === '/git/trees')!.body!.tree as { path: string }[]
  const paths = tree.map((entry) => entry.path.replace(/^sessions\/[^/]+\//, ''))
  expect(paths).toEqual(expect.arrayContaining(['NOTE.md', 'info.json', 'projet.btm', 'journal.jsonl']))
  const blobs = sent
    .filter((call) => call.path === '/git/blobs')
    .map((call) => Buffer.from(String(call.body!.content), 'base64').toString('utf8'))
  expect(blobs.some((text) => text.includes('la flûte a pris la mauvaise mesure'))).toBe(true)
  // The token never leaves in the data (info.json masks it).
  for (const text of blobs) expect(text).not.toContain('github_pat_e2e_secret')
})
