import { expect, type Page, test } from '@playwright/test'
import { CORPUS } from '../src/corpus/commands'

type VoiceWindow = Window & { __phrases: string[]; __spoken: string[] }

/**
 * Replaces the browser's speech recognition and synthesis: each time the microphone listens, it
 * hears the next phrase of `window.__phrases` (half of it first, as an interim result); what is read
 * aloud goes to `window.__spoken`. `recognition: false` removes speech recognition (as in Firefox).
 */
async function fakeSpeech(page: Page, options: { recognition?: boolean; speakReplies?: boolean } = {}) {
  await page.addInitScript(
    ({ recognition, speakReplies }) => {
      const w = window as unknown as VoiceWindow & Record<string, unknown>
      w.__phrases = []
      w.__spoken = []
      class FakeRecognition {
        lang = ''
        continuous = true
        interimResults = false
        maxAlternatives = 1
        onresult: ((event: unknown) => void) | null = null
        onerror: ((event: unknown) => void) | null = null
        onend: (() => void) | null = null
        start() {
          const phrase = w.__phrases.shift() ?? ''
          const emit = (text: string, isFinal: boolean) =>
            this.onresult?.({ results: [Object.assign([{ transcript: text }], { isFinal })] })
          const words = phrase.split(' ')
          setTimeout(() => emit(words.slice(0, Math.ceil(words.length / 2)).join(' '), false), 50)
          setTimeout(() => {
            emit(phrase, true)
            this.onend?.()
          }, 150)
        }
        stop() {
          this.onend?.()
        }
        abort() {}
      }
      delete w.webkitSpeechRecognition
      delete w.SpeechRecognition
      if (recognition) w.SpeechRecognition = FakeRecognition
      class FakeUtterance {
        lang = ''
        voice: unknown = null
        constructor(readonly text: string) {}
      }
      w.SpeechSynthesisUtterance = FakeUtterance
      Object.defineProperty(window, 'speechSynthesis', {
        configurable: true,
        value: { speak: (u: FakeUtterance) => w.__spoken.push(u.text), cancel() {}, getVoices: () => [] },
      })
      if (speakReplies) {
        const voice = { speakReplies: true, autoSend: true }
        localStorage.setItem('braintomiouze.settings', JSON.stringify({ active: 'gemini', byKind: {}, voice }))
      }
    },
    { recognition: options.recognition ?? true, speakReplies: options.speakReplies ?? false },
  )
}

const items = (page: Page) => page.getByTestId('history-item')
const mic = (page: Page) => page.getByRole('button', { name: 'Dicter une commande' })
const input = (page: Page) => page.getByRole('textbox', { name: 'Commande' })

async function say(page: Page, phrase: string): Promise<void> {
  await page.evaluate((text) => (window as unknown as VoiceWindow).__phrases.push(text), phrase)
  await mic(page).click()
}

const spoken = (page: Page) => page.evaluate(() => (window as unknown as VoiceWindow).__spoken)

test('a dictated command appears in the bar, then is sent at the end of the phrase', async ({ page }) => {
  await fakeSpeech(page)
  await page.goto('/?provider=scripted')
  await say(page, CORPUS[0].command)
  await expect(input(page)).toHaveValue(CORPUS[0].command)
  await expect(page.getByTestId('sending-soon')).toBeVisible()
  await expect(items(page)).toHaveCount(1)
  await expect(items(page).first()).toContainText(CORPUS[0].reference!.summary)
  await expect(input(page)).toHaveValue('')

  // « Annule » said alone is handled without the model, even with the punctuation of dictation.
  await say(page, 'Annule.')
  await expect(items(page)).toHaveCount(2)
  await expect(items(page).nth(1)).toContainText('Annulé')
})

test('touching the dictated text keeps it for correction', async ({ page }) => {
  await fakeSpeech(page)
  await page.goto('/?provider=scripted')
  await say(page, 'Partition pour flûte et violoncelle')
  await expect(input(page)).toHaveValue('Partition pour flûte et violoncelle')
  await input(page).click()
  await expect(page.getByTestId('sending-soon')).toHaveCount(0)
  await page.waitForTimeout(2000)
  await expect(items(page)).toHaveCount(0)
  await input(page).fill(CORPUS[0].command)
  await input(page).press('Enter')
  await expect(items(page)).toHaveCount(1)
})

test('replies are read aloud, and a question is answered by voice', async ({ page }) => {
  await fakeSpeech(page, { speakReplies: true })
  await page.goto('/?provider=scripted')
  const vague = CORPUS.find((entry) => entry.id === '16')!
  await say(page, vague.command)
  const question = page.getByTestId('ask-user')
  await expect(question).toContainText('Que voulez-vous ajouter ?')
  await expect.poll(() => spoken(page)).toContainEqual(expect.stringContaining('Choix 3 : Un accord final.'))

  await say(page, 'la troisième')
  await expect(question).toHaveCount(0)
  await expect(items(page)).toHaveCount(1)
  await expect(items(page).first()).toContainText('Question : Que voulez-vous ajouter ? → Un accord final')
  // Then the summary of the command is read, after the question.
  await expect.poll(() => spoken(page)).toHaveLength(2)
  expect((await spoken(page))[1]).toContain('un contrechant au hautbois ou un accord final')
})

test('an unclear spoken answer leaves the question open', async ({ page }) => {
  await fakeSpeech(page)
  await page.goto('/?provider=scripted')
  await say(page, CORPUS.find((entry) => entry.id === '16')!.command)
  await expect(page.getByTestId('ask-user')).toBeVisible()
  await say(page, 'quelque chose de doux')
  await expect(page.getByTestId('voice-notice')).toContainText('je n’ai pas reconnu de choix')
  await expect(page.getByTestId('ask-user')).toBeVisible()
})

test('without speech recognition there is no microphone button', async ({ page }) => {
  await fakeSpeech(page, { recognition: false })
  await page.goto('/?provider=scripted')
  await expect(input(page)).toBeVisible()
  await expect(mic(page)).toHaveCount(0)
})
