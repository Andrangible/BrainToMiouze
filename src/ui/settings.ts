/**
 * Settings kept in this browser only: one entry per provider (so keys are not mixed up), and voice.
 */
import { DEFAULT_SETTINGS, type ProviderKind, type ProviderSettings } from '../agent/providers/index'

const STORAGE_KEY = 'braintomiouze.settings'

export interface StoredSettings {
  active: ProviderKind
  byKind: Partial<Record<ProviderKind, ProviderSettings>>
  voice?: VoiceSettings
}

/** Voice commands and spoken replies. */
export interface VoiceSettings {
  /** Read the agent's summaries and questions aloud. */
  speakReplies: boolean
  /** Send a dictated command at the end of the phrase, after a short pause to correct it. */
  autoSend: boolean
}

export const DEFAULT_VOICE: VoiceSettings = { speakReplies: false, autoSend: true }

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
