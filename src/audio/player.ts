/**
 * Control playback in the browser: the MIDI export played by a SoundFont synthesizer (spessasynth,
 * in an AudioWorklet) with the sound bank of public/sounds. The library, the worklet and the bank
 * are loaded on the first playback only.
 */
import type { Sequencer, WorkletSynthesizer } from 'spessasynth_lib'
import processorUrl from 'spessasynth_lib/dist/spessasynth_processor.min.js?url'

export const SOUND_BANK_URL = `${import.meta.env.BASE_URL}sounds/orchestra.sf3`

interface Engine {
  synth: WorkletSynthesizer
  sequencer: Sequencer
}

export class ScorePlayer {
  private context?: AudioContext
  private loading?: Promise<Engine>
  private engine?: Engine
  private onEnded?: () => void
  /** Incremented by each play and stop: a playback that finishes loading after a stop does not start. */
  private generation = 0

  /**
   * Starts playing a MIDI file from a time in seconds. Must be called from a user gesture (audio
   * policy). Returns false when a stop came while the player was loading.
   */
  async play(midi: Uint8Array, options: { from?: number; onEnded?: () => void } = {}): Promise<boolean> {
    const generation = ++this.generation
    // The context is created and resumed synchronously, while the click still counts as a user gesture.
    this.context ??= new AudioContext()
    const resumed = this.context.resume()
    const { sequencer } = await this.load(this.context)
    await resumed
    if (generation !== this.generation) return false
    this.onEnded = options.onEnded
    sequencer.loadNewSongList([{ binary: midi.slice().buffer, fileName: 'score.mid' }])
    sequencer.currentTime = options.from ?? 0
    sequencer.play()
    return true
  }

  stop(): void {
    this.generation += 1
    this.onEnded = undefined
    if (!this.engine) return
    this.engine.sequencer.pause()
    this.engine.synth.stopAll(true)
  }

  /** Playback position in seconds, smoothed for display; undefined before the player is loaded. */
  position(): number | undefined {
    return this.engine?.sequencer.currentHighResolutionTime
  }

  private load(context: AudioContext): Promise<Engine> {
    this.loading ??= (async () => {
      const [{ Sequencer, WorkletSynthesizer }, , bank] = await Promise.all([
        import('spessasynth_lib'),
        context.audioWorklet.addModule(processorUrl),
        fetchSoundBank(),
      ])
      const synth = new WorkletSynthesizer(context)
      synth.connect(context.destination)
      await synth.soundBankManager.addSoundBank(bank, 'main')
      await synth.isReady
      const sequencer = new Sequencer(synth)
      sequencer.eventHandler.addEvent('songEnded', 'player', () => {
        const done = this.onEnded
        this.onEnded = undefined
        done?.()
      })
      this.engine = { synth, sequencer }
      return this.engine
    })().catch((error: unknown) => {
      // Let the next playback try again (e.g. the sound bank could not be downloaded).
      this.loading = undefined
      throw error
    })
    return this.loading
  }
}

async function fetchSoundBank(): Promise<ArrayBuffer> {
  const response = await fetch(SOUND_BANK_URL)
  if (!response.ok) throw new Error(`banque de sons introuvable (${response.status})`)
  return response.arrayBuffer()
}
