import { describe, expect, it } from 'vitest'
import { whisperBoost, type BoostTranscriber, type ParallelTake } from './boost'
import type { SpeechInput, SpeechInputHandlers } from './input'

/** A recognizer that hears `text` (with `alternatives`) or nothing, then ends. */
function fakeRecognizer(text: string | undefined, alternatives: string[] = []): SpeechInput & { starts: unknown[] } {
  const starts: unknown[] = []
  return {
    starts,
    start(handlers, options) {
      starts.push(options)
      queueMicrotask(() => {
        if (text) {
          handlers.onInterim(text)
          handlers.onFinal(text, alternatives)
        }
        handlers.onEnd()
      })
    },
    stop() {},
  }
}

function listen(input: SpeechInput, options?: { plain?: boolean }): Promise<string[]> {
  return new Promise((resolve) => {
    const log: string[] = []
    const handlers: SpeechInputHandlers = {
      onInterim: (text) => log.push(`interim:${text}`),
      onChecking: () => log.push('checking'),
      onFinal: (text, alternatives, second) =>
        log.push(
          `final:${text}${alternatives.length ? ` [${alternatives.join('/')}]` : ''}${second ? ` {${second}}` : ''}`,
        ),
      onEnd: () => {
        log.push('end')
        resolve(log)
      },
      onError: (message) => log.push(`error:${message}`),
    }
    input.start(handlers, options)
  })
}

const take =
  (blob: Blob | undefined): (() => Promise<ParallelTake>) =>
  async () => ({ stop: async () => blob })
const sound = new Blob([new Uint8Array([1, 2, 3])], { type: 'audio/webm' })
const whisper = (text: string, calls: Blob[] = []): BoostTranscriber => ({
  transcribe: async (blob) => {
    calls.push(blob)
    return text
  },
})

describe('Whisper en renfort', () => {
  it('reads the recorded phrase with Whisper and gives both readings at the end', async () => {
    const calls: Blob[] = []
    const input = whisperBoost(
      fakeRecognizer('famille bécarré en noir mesure 3', ['famille bécarré en noire mesure 3']),
      {
        enabled: () => true,
        transcriber: () => whisper(' Fa, mi bécarre, ré, en noire, mesure 3. ', calls),
        record: take(sound),
      },
    )
    expect(await listen(input)).toEqual([
      'interim:famille bécarré en noir mesure 3',
      'checking',
      'final:famille bécarré en noir mesure 3 [famille bécarré en noire mesure 3] {Fa, mi bécarre, ré, en noire, mesure 3.}',
      'end',
    ])
    expect(calls).toEqual([sound])
  })

  it('lets the phrase go as heard when off, not loaded, asked for a plain answer, or when nothing was heard', async () => {
    const results: { ms: number; text?: string; error?: string }[] = []
    const base = { record: take(sound), onResult: (result: (typeof results)[number]) => results.push(result) }
    const off = whisperBoost(fakeRecognizer('la deuxième'), {
      ...base,
      enabled: () => false,
      transcriber: () => whisper('x'),
    })
    expect(await listen(off)).toEqual(['interim:la deuxième', 'final:la deuxième', 'end'])
    const loading = whisperBoost(fakeRecognizer('do ré'), {
      ...base,
      enabled: () => true,
      transcriber: () => undefined,
    })
    expect(await listen(loading)).toEqual(['interim:do ré', 'final:do ré', 'end'])
    const recognizer = fakeRecognizer('la deuxième')
    const answer = whisperBoost(recognizer, { ...base, enabled: () => true, transcriber: () => whisper('x') })
    expect(await listen(answer, { plain: true })).toEqual(['interim:la deuxième', 'final:la deuxième', 'end'])
    expect(recognizer.starts).toEqual([{ plain: true }])
    const silent = whisperBoost(fakeRecognizer(undefined), {
      ...base,
      enabled: () => true,
      transcriber: () => whisper('x'),
    })
    expect(await listen(silent)).toEqual(['end'])
    expect(results).toEqual([])
  })

  it('gives up Whisper when it fails or is too slow, and keeps the browser reading', async () => {
    const results: { ms: number; text?: string; error?: string }[] = []
    const failing = whisperBoost(fakeRecognizer('do ré mi'), {
      enabled: () => true,
      transcriber: () => ({ transcribe: async () => Promise.reject(new Error('out of memory')) }),
      record: take(sound),
      onResult: (result) => results.push(result),
    })
    expect(await listen(failing)).toEqual(['interim:do ré mi', 'checking', 'final:do ré mi', 'end'])
    const slow = whisperBoost(fakeRecognizer('do ré mi'), {
      enabled: () => true,
      transcriber: () => ({ transcribe: () => new Promise<string>(() => {}) }),
      record: take(sound),
      timeoutMs: 20,
      onResult: (result) => results.push(result),
    })
    expect(await listen(slow)).toEqual(['interim:do ré mi', 'checking', 'final:do ré mi', 'end'])
    expect(results.map((result) => result.error)).toEqual(['Error: out of memory', 'Error: no answer within 20 ms'])
    // No microphone for the parallel recording: no second reading either.
    const noMic = whisperBoost(fakeRecognizer('do'), {
      enabled: () => true,
      transcriber: () => whisper('x'),
      record: take(undefined),
    })
    expect(await listen(noMic)).toEqual(['interim:do', 'final:do', 'end'])
  })
})
