import type { Page } from '@playwright/test'

/** « ⋯ » then « Partition de test »: the test score replaces the current one. */
export async function openTestScore(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Plus d’actions' }).click()
  await page.getByRole('menuitem', { name: 'Partition de test' }).click()
}

export type VoiceWindow = Window & { __phrases: string[]; __spoken: string[] }

/**
 * Replaces the browser's speech recognition and synthesis: each time the microphone listens, it
 * hears the next phrase of `window.__phrases` (half of it first, as an interim result; other readings
 * of the final phrase after "|", as the recognizer's alternatives; "shown>final": only `shown` as an
 * interim result, then `final` when the microphone is stopped, as Chrome gives its last words); what is read
 * aloud goes to `window.__spoken`. `recognition: false` removes speech recognition (as in Firefox).
 */
export async function fakeSpeech(page: Page, options: { recognition?: boolean; speakReplies?: boolean } = {}) {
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
        onStop: (() => void) | undefined
        start() {
          const [phrase, ...others] = (w.__phrases.shift() ?? '').split('|')
          const emit = (text: string, isFinal: boolean) => {
            const readings = isFinal ? [text, ...others] : [text]
            const result = readings.slice(0, this.maxAlternatives).map((transcript) => ({ transcript }))
            this.onresult?.({ results: [Object.assign(result, { isFinal })] })
          }
          const [shown, last] = phrase.split('>')
          if (last !== undefined) {
            setTimeout(() => emit(shown, false), 50)
            this.onStop = () => emit(last, true)
            return
          }
          const words = phrase.split(' ')
          setTimeout(() => emit(words.slice(0, Math.ceil(words.length / 2)).join(' '), false), 50)
          // Continuous (manual mode): the phrase ends only when the microphone button stops it.
          setTimeout(() => {
            emit(phrase, true)
            if (!this.continuous) this.onend?.()
          }, 150)
        }
        stop() {
          this.onStop?.()
          this.onStop = undefined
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

export interface Point {
  x: number
  y: number
}

/** Draws with a pen; `during` runs in the middle of the stroke. */
export async function penStroke(
  page: Page,
  points: Point[],
  during?: () => Promise<void>,
  button = 'left',
): Promise<void> {
  const cdp = await page.context().newCDPSession(page)
  const send = (type: string, point: Point, buttons: number, extra = {}) =>
    cdp.send('Input.dispatchMouseEvent', { type, ...point, pointerType: 'pen', buttons, ...extra } as never)
  const held = button === 'left' ? 1 : 2
  await send('mouseMoved', points[0], 0)
  await send('mousePressed', points[0], held, { button, clickCount: 1, force: 0.5 })
  for (const [index, point] of points.slice(1).entries()) {
    if (index === 1) await during?.()
    await send('mouseMoved', point, held, { force: 0.5 })
  }
  await send('mouseReleased', points.at(-1)!, 0, { button, clickCount: 1 })
  await cdp.detach()
}

/** One finger or several: a single session, as Chromium follows the contacts of each session apart. */
export async function fingers(page: Page) {
  const cdp = await page.context().newCDPSession(page)
  return (type: 'touchStart' | 'touchMove' | 'touchEnd', points: Point[]) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map((point, id) => ({ ...point, id })) })
}
