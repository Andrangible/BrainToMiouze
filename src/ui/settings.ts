/**
 * Settings kept in this browser only: one entry per provider (so keys are not mixed up), and voice.
 */
import { CLAUDE_MODELS } from '../agent/providers/claude'
import {
  DEFAULT_SETTINGS,
  PROVIDER_LABELS,
  type ProviderKind,
  type ProviderSettings,
  settingsProblem,
} from '../agent/providers/index'
import { OPENAI_PRESETS } from '../agent/providers/openai'
import type { TranscriptionModel } from '../audio/capture'
import type { CloudDestination } from '../cloud/destinations'

const STORAGE_KEY = 'braintomiouze.settings'

export interface StoredSettings {
  active: ProviderKind
  byKind: Partial<Record<ProviderKind, ProviderSettings>>
  voice?: VoiceSettings
  recording?: RecordingSettings
  /** Absent in settings saved before the mode existed: see `sendMode`. */
  sendMode?: SendMode
  debug?: DebugSettings
  /** Backups of the projects online; absent: none. */
  backup?: BackupSettings
  /** Name of this device in its backups; absent: guessed from the browser (`guessDeviceName`). */
  deviceName?: string
}

/** Where the projects are backed up; `account` is the name of the account signed in last. */
export interface BackupSettings {
  kind: 'onedrive'
  account?: string
}

/** Whisper en renfort: off, its model loading (downloaded the first time), ready, or failed. */
export type WhisperState =
  { phase: 'off' | 'ready' } | { phase: 'loading'; percent: number } | { phase: 'error'; message: string }

/** Debug data for the export (settings → « Débogage »). */
export interface DebugSettings {
  /** Record the sound of each dictated command, in parallel with the browser's recognition. */
  keepDictationAudio: boolean
  /**
   * Record the microphone too during a MIDI take: the sound of the piano is kept with the MIDI capture,
   * to measure the audio transcription against what was played (`scripts/compare-take.ts`).
   */
  micWithMidi: boolean
  /** Where « Envoyer à l'analyse » writes the debug data; absent: not chosen yet. */
  upload?: CloudDestination
}

export const DEFAULT_DEBUG: DebugSettings = { keepDictationAudio: false, micWithMidi: false }

export function debugSettings(stored: StoredSettings): DebugSettings {
  return { ...DEFAULT_DEBUG, ...stored.debug }
}

/** A copy of the settings without API keys, for the debug export: only whether a key is set. */
export function settingsWithoutKeys(stored: StoredSettings): unknown {
  return JSON.parse(
    JSON.stringify(stored, (name, value) =>
      /key|token|secret|password/i.test(name) && typeof value === 'string'
        ? value
          ? '(présente)'
          : '(absente)'
        : value,
    ),
  )
}

/**
 * auto: a dictated command is sent at the end of the phrase, a recording ends after a silence.
 * manual: nothing leaves before « Envoyer » (command) or « Terminer » (recording).
 */
export type SendMode = 'auto' | 'manual'

export function sendMode(stored: StoredSettings): SendMode {
  return stored.sendMode ?? (stored.voice?.autoSend === false ? 'manual' : 'auto')
}

/** Where the music is played: into the microphone, or on a MIDI keyboard (Web MIDI). */
export type RecordingSource = 'microphone' | 'midi'

/** Recording music into the microphone or from a MIDI keyboard (captures). */
export interface RecordingSettings {
  /** Microphone by default: asking for MIDI access shows a permission prompt in Chrome. */
  source: RecordingSource
  /** One measure of clicks before playing: the tempo and the first beat are then known. */
  countIn: boolean
  /** Clicks go on while playing (with headphones only: the microphone would hear them). */
  metronome: boolean
  /** Tempo of the count-in and the metronome, in quarter notes per minute. */
  tempo: number
  /** Seconds of silence after the last note that end the recording. */
  endSilence: number
  /** Start recording as soon as a command announces music to come, without waiting for the agent. */
  anticipate: boolean
  /**
   * Relay: a dictated phrase that ends with an announcement of music ("transcris ceci") hands the
   * microphone to the music, then back to the dictation for the rest of the command.
   */
  relay: boolean
  /** Seconds of silence after the music that end it, in a relay (shorter: the command goes on). */
  relaySilence: number
  /**
   * The network that hears the notes of a microphone take: Basic Pitch (voice, any instrument) or
   * Onsets & Frames (piano only, far fewer wrong notes; 31 MB downloaded the first time).
   */
  transcription: TranscriptionModel
}

export const DEFAULT_RECORDING: RecordingSettings = {
  source: 'microphone',
  countIn: false,
  metronome: false,
  tempo: 90,
  endSilence: 2,
  anticipate: true,
  relay: true,
  relaySilence: 1.2,
  transcription: 'basic-pitch',
}

/** Tempos offered for the count-in (quarter notes per minute). */
export const MIN_TEMPO = 40
export const MAX_TEMPO = 208

/** A tempo within the offered range, in whole beats per minute (default when not a number). */
export function clampTempo(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_RECORDING.tempo
  return Math.min(MAX_TEMPO, Math.max(MIN_TEMPO, Math.round(value)))
}

export function recordingSettings(stored: StoredSettings): RecordingSettings {
  const settings = { ...DEFAULT_RECORDING, ...stored.recording }
  return { ...settings, tempo: clampTempo(settings.tempo) }
}

/** Voice commands and spoken replies. */
export interface VoiceSettings {
  /** Read the agent's summaries and questions aloud. */
  speakReplies: boolean
  /** Whisper en renfort: Whisper also reads each dictated phrase, and the agent gets both readings. */
  whisperBoost?: boolean
  /** Replaced by `sendMode` (false: manual); only read from older settings. */
  autoSend?: boolean
}

export const DEFAULT_VOICE: VoiceSettings = { speakReplies: false }

export function voiceSettings(stored: StoredSettings): VoiceSettings {
  return { ...DEFAULT_VOICE, ...stored.voice }
}

export function settingsFor(stored: StoredSettings, kind: ProviderKind = stored.active): ProviderSettings {
  return { ...DEFAULT_SETTINGS, ...stored.byKind[kind], kind }
}

export function loadSettings(): StoredSettings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as StoredSettings
      if (parsed && typeof parsed.active === 'string' && parsed.byKind) return parsed
    }
  } catch {
    // Storage unavailable (private window, blocked site data): start from the defaults.
  }
  return { active: DEFAULT_SETTINGS.kind, byKind: {} }
}

export function saveSettings(stored: StoredSettings): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(stored))
  } catch {
    // Not persisted; the settings still apply until the page is reloaded.
  }
}

/** A model offered by the quick switch (toolbar, Alt+M). */
export interface QuickModel {
  kind: ProviderKind
  model: string
  label: string
  /** The one in use. */
  current: boolean
}

/** « Haiku 5.5 » for claude-haiku-5-5; other models keep their own name. */
export function modelLabel(model: string): string {
  const claude = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?=$|-)/.exec(model)
  if (!claude) return model
  const [, family, major, minor] = claude
  return `${family[0].toUpperCase()}${family.slice(1)} ${major}${minor ? `.${minor}` : ''}`
}

/** The model the settings of a provider mean, its default included; empty when none is chosen. */
export function modelInUse(settings: ProviderSettings): string {
  if (settings.model.trim()) return settings.model.trim()
  if (settings.kind === 'claude') return CLAUDE_MODELS[0]
  const preset = OPENAI_PRESETS[settings.kind]
  return 'defaultModel' in preset ? preset.defaultModel : ''
}

/**
 * The models to switch between without opening the settings: the newest of each family of Claude, the
 * model in use, and the model of each other provider already set up.
 */
export function quickModels(stored: StoredSettings): QuickModel[] {
  const inUse = modelInUse(settingsFor(stored))
  const kinds = (Object.keys(PROVIDER_LABELS) as ProviderKind[])
    .filter((kind) => kind === stored.active || (stored.byKind[kind] && !settingsProblem(settingsFor(stored, kind))))
    .sort((a, b) => Number(b === 'claude') - Number(a === 'claude'))
  return kinds.flatMap((kind) => {
    const own = modelInUse(settingsFor(stored, kind))
    const family = (model: string) => model.split('-')[1]
    const newest =
      kind === 'claude'
        ? CLAUDE_MODELS.filter((model, i, all) => all.findIndex((other) => family(other) === family(model)) === i)
        : []
    // Claude's model in the settings is listed even when it is an older one.
    return [...new Set<string>([...newest, own])].filter(Boolean).map((model) => ({
      kind,
      model,
      label: modelLabel(model),
      current: kind === stored.active && model === inUse,
    }))
  })
}

/** The settings with another model in use. */
export function withModel(stored: StoredSettings, { kind, model }: Pick<QuickModel, 'kind' | 'model'>): StoredSettings {
  return { ...stored, active: kind, byKind: { ...stored.byKind, [kind]: { ...settingsFor(stored, kind), model } } }
}
