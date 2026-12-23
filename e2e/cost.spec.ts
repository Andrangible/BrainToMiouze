import { expect, test } from '@playwright/test'

// Claude's API answered by the test: the models of the account, then an answer with its tokens.
test('the history shows what a command cost, and the settings list the models of the account', async ({ page }) => {
  await page.addInitScript(() =>
    localStorage.setItem(
      'braintomiouze.settings',
      JSON.stringify({
        active: 'claude',
        byKind: { claude: { kind: 'claude', apiKey: 'sk-ant-e2e', model: 'claude-sonnet-5-6' } },
      }),
    ),
  )
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }
  await page.route('https://api.anthropic.com/**', async (route) => {
    const request = route.request()
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors })
    const model = (id: string) => ({ id, lifecycle: 'active', capabilities: { effort: { supported: true } } })
    if (request.url().includes('/v1/models'))
      return route.fulfill({
        headers: cors,
        json: { data: [model('claude-sonnet-9'), model('claude-haiku-5-5')], has_more: false },
      })
    return route.fulfill({
      headers: cors,
      json: {
        id: 'msg',
        type: 'message',
        role: 'assistant',
        model: 'claude-sonnet-5-6',
        content: [{ type: 'text', text: 'La partition est vide.' }],
        stop_reason: 'end_turn',
        usage: { input_tokens: 1000, output_tokens: 500, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
      },
    })
  })
  await page.goto('/')
  await page.getByRole('textbox', { name: 'Commande' }).fill('Que contient la partition ?')
  await page.getByRole('textbox', { name: 'Commande' }).press('Enter')
  // Two requests (the reminder that no tool was called): 2 × (1000 × 2 $ + 500 × 10 $) per million.
  await expect(page.getByTestId('cost')).toHaveText('≈ 1,4 ¢ US')
  await expect(page.getByTestId('cost')).toHaveAttribute('title', /^Jetons : /)
  await expect(page.getByTestId('total-cost')).toHaveText('≈ 1,4 ¢ US')
  await page.screenshot({ path: test.info().outputPath('history.png') })

  await page.getByRole('button', { name: /Agent/ }).first().click()
  // Every model is offered, whatever the one chosen now.
  const list = page.getByRole('combobox', { name: 'Modèle' })
  await expect(list).toHaveValue('claude-sonnet-5-6')
  await expect(list.locator('option')).toHaveText([
    'Par défaut (claude-haiku-5-5)',
    'claude-sonnet-5-6',
    'claude-haiku-5-5',
    'claude-sonnet-9',
    'Autre…',
  ])
  await expect(page.getByText('2 $ US par million de jetons envoyés, 10 $ US')).toBeVisible()
  await list.selectOption('claude-haiku-5-5')
  await expect(page.getByText('0,1 $ US par million de jetons envoyés')).toBeVisible()
  await page.screenshot({ path: test.info().outputPath('settings.png') })
  await list.selectOption('Autre…')
  await expect(page.getByRole('textbox', { name: 'Modèle' })).toHaveValue('claude-haiku-5-5')
})
