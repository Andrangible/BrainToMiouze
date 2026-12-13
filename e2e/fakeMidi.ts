import type { Page } from '@playwright/test'

export type MidiWindow = Window & {
  /** Plays MIDI messages on the fake keyboard: [milliseconds from now, bytes]. */
  __midiPlay: (messages: [number, number[]][]) => void
  __midiRequests: number
}

/**
 * Replaces Web MIDI: `requestMIDIAccess` gives one keyboard, "Piano de test", whose messages are
 * played by `window.__midiPlay`, stamped on the page's clock like Chrome's.
 */
export async function fakeMidi(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as MidiWindow
    w.__midiRequests = 0
    const input = new EventTarget() as EventTarget & { name: string; state: string; id: string }
    Object.assign(input, { name: 'Piano de test', state: 'connected', id: 'fake-1' })
    const access = new EventTarget() as EventTarget & { inputs: Map<string, unknown>; outputs: Map<string, unknown> }
    access.inputs = new Map([['fake-1', input]])
    access.outputs = new Map()
    Object.defineProperty(navigator, 'requestMIDIAccess', {
      value: async () => {
        w.__midiRequests += 1
        return access
      },
    })
    w.__midiPlay = (messages) => {
      for (const [delay, bytes] of messages) {
        setTimeout(() => {
          const event = new Event('midimessage') as Event & { data: Uint8Array }
          Object.defineProperty(event, 'data', { value: new Uint8Array(bytes) })
          Object.defineProperty(event, 'timeStamp', { value: performance.now() })
          input.dispatchEvent(event)
        }, delay)
      }
    }
  })
}

/** Four quarter notes at quarter = 120, with the pedal under the last two: [delay, bytes]. */
export const MOTIF: [number, number[]][] = [
  [0, [0x90, 67, 90]],
  [450, [0x80, 67, 0]],
  [500, [0x90, 68, 80]],
  [950, [0x80, 68, 0]],
  [1000, [0xb0, 64, 127]],
  [1000, [0x90, 71, 70]],
  [1200, [0x80, 71, 0]],
  [1500, [0x90, 72, 100]],
  [1700, [0x80, 72, 0]],
  [2400, [0xb0, 64, 0]],
]
