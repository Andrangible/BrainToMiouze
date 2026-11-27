/** Provider settings, kept in this browser only (one entry per provider, so keys are not mixed up). */
import { DEFAULT_SETTINGS, type ProviderKind, type ProviderSettings } from '../agent/providers/index'

const STORAGE_KEY = 'braintomiouze.settings'

export interface StoredSettings {
  active: ProviderKind
  byKind: Partial<Record<ProviderKind, ProviderSettings>>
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
