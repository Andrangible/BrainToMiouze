/**
 * Score zoom: a factor applied to the device's default Verovio scale, kept in this browser.
 * Pure functions (no DOM) so that the limits and steps are unit-tested.
 */
import { defaultScale } from '../render/verovio'

/** Smallest Verovio scale: about a whole printed page across a phone screen. */
export const MIN_SCALE = 15
/** Largest Verovio scale: twice the phone default. */
export const MAX_SCALE = 110

/** Zoom levels of the − and + buttons, as factors of the default size (like a browser's zoom). */
export const ZOOM_STEPS = [0.25, 0.33, 0.5, 0.67, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3]

const STORAGE_KEY = 'braintomiouze.zoom'

/** The Verovio scale for a width and a zoom factor, within MIN_SCALE and MAX_SCALE. */
export function scaleFor(width: number, zoom: number): number {
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, Math.round(defaultScale(width) * zoom)))
}

/** The zoom factor actually shown at a width (the scale is bounded), e.g. 1 for the default size. */
export function effectiveZoom(width: number, zoom: number): number {
  return scaleFor(width, zoom) / defaultScale(width)
}

/** The zoom factor bounded by the scale limits at this width. */
export function clampZoom(width: number, zoom: number): number {
  const base = defaultScale(width)
  return Math.min(MAX_SCALE / base, Math.max(MIN_SCALE / base, zoom))
}

/**
 * Next button step up (direction 1) or down (-1) that changes the scale, bounded by the scale limits.
 * The scale is rounded: at 91 % on a phone (scale 50), the 90 % step is still scale 50.
 */
export function stepZoom(width: number, zoom: number, direction: 1 | -1): number {
  const current = scaleFor(width, zoom)
  const steps = direction > 0 ? ZOOM_STEPS : [...ZOOM_STEPS].reverse()
  const next = steps.find((step) => direction * (scaleFor(width, step) - current) > 0)
  return clampZoom(width, next ?? (direction > 0 ? Infinity : 0))
}

/** Whether a button step in this direction would change the scale. */
export function canStep(width: number, zoom: number, direction: 1 | -1): boolean {
  return scaleFor(width, stepZoom(width, zoom, direction)) !== scaleFor(width, zoom)
}

export function loadZoom(storage: Pick<Storage, 'getItem'> | undefined = globalStorage()): number {
  try {
    const value = Number(storage?.getItem(STORAGE_KEY))
    if (Number.isFinite(value) && value > 0) return value
  } catch {
    // Storage unavailable (private window, blocked site data): the default size.
  }
  return 1
}

export function saveZoom(zoom: number, storage: Pick<Storage, 'setItem'> | undefined = globalStorage()): void {
  try {
    storage?.setItem(STORAGE_KEY, String(Math.round(zoom * 1000) / 1000))
  } catch {
    // Not persisted; the zoom still applies until the page is reloaded.
  }
}

function globalStorage(): Storage | undefined {
  try {
    return globalThis.localStorage
  } catch {
    return undefined
  }
}
