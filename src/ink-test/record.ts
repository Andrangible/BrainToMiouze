/** What the handwriting test page records: strokes in staff units, pages, and how the pen behaves. */
import type { Cell, SessionNumber } from './plan'

/**
 * A point of a stroke: x and y in staff spaces (x from the start of the strip, y down from the top
 * line, so that the lines are at 0 to 4), time in ms since the page was shown, pressure (0 to 1),
 * tilt in degrees.
 */
export type InkPoint = [x: number, y: number, t: number, pressure: number, tiltX: number, tiltY: number]

export interface InkStroke {
  pointer: string
  points: InkPoint[]
}

export interface InkPage {
  session: SessionNumber
  /** Rank in the session. */
  index: number
  at: string
  device: string
  /** Size of a staff space on screen, in CSS pixels, and device pixels per CSS pixel. */
  space: number
  pixelRatio: number
  cells: Cell[]
  strokes: InkStroke[]
  /** Touches ignored because the pen was writing (a palm), strokes the browser cancelled, strokes undone. */
  ignoredTouches: number
  cancelled: number
  undone: number
}

const round = (value: number, digits: number) => Number(value.toFixed(digits))

export function inkPoint(x: number, y: number, t: number, event: PointerEvent): InkPoint {
  return [round(x, 3), round(y, 3), round(t, 1), round(event.pressure, 3), event.tiltX, event.tiltY]
}

/** The strokes of each cell, in order: a stroke belongs to the cell its middle is in. */
export function strokesByCell(cells: Pick<Cell, 'width'>[], strokes: InkStroke[]): InkStroke[][] {
  const result: InkStroke[][] = cells.map(() => [])
  for (const stroke of strokes) {
    const xs = stroke.points.map((point) => point[0])
    const middle = (Math.min(...xs) + Math.max(...xs)) / 2
    let end = 0
    const index = cells.findIndex((cell) => middle < (end += cell.width))
    result[index < 0 ? cells.length - 1 : index].push(stroke)
  }
  return result
}

/** What the pen sent during one step of the device test. */
export interface Probe {
  /** Events other than moves, in order (the first ones). */
  events: { type: string; pointer: string; button: number; buttons: number; t: number }[]
  /** Moves without and with contact, and points received with contact (browsers group several per move). */
  hoverMoves: number
  contactMoves: number
  contactPoints: number
  /** Time spent moving in contact, between the first and last move of each contact. */
  contactMs: number
  hoverButtons: number[]
  contactButtons: number[]
  /** Lowest and highest pressure in contact. */
  pressure?: [number, number]
  tilted: boolean
}

export interface ProbeInput {
  type: string
  pointerType: string
  button: number
  buttons: number
  pressure: number
  tiltX: number
  tiltY: number
  timeStamp: number
  /** Points grouped in this move. */
  points: number
}

const MAX_PROBE_EVENTS = 200

export function emptyProbe(): Probe {
  return {
    events: [],
    hoverMoves: 0,
    contactMoves: 0,
    contactPoints: 0,
    contactMs: 0,
    hoverButtons: [],
    contactButtons: [],
    tilted: false,
  }
}

/** Adds an event; `previousMove` is the time of the previous move of the same contact, if any. */
export function addToProbe(probe: Probe, input: ProbeInput, contact: boolean, previousMove?: number): void {
  if (input.type !== 'pointermove') {
    if (probe.events.length < MAX_PROBE_EVENTS) {
      const { type, pointerType: pointer, button, buttons } = input
      probe.events.push({ type, pointer, button, buttons, t: Math.round(input.timeStamp) })
    }
    return
  }
  if (input.pointerType === 'touch') return
  if (input.tiltX !== 0 || input.tiltY !== 0) probe.tilted = true
  const seen = contact ? probe.contactButtons : probe.hoverButtons
  if (!seen.includes(input.buttons)) seen.push(input.buttons)
  if (!contact) {
    probe.hoverMoves++
    return
  }
  probe.contactMoves++
  if (previousMove !== undefined) {
    probe.contactPoints += input.points
    probe.contactMs += input.timeStamp - previousMove
  }
  const [low, high] = probe.pressure ?? [1, 0]
  probe.pressure = [Math.min(low, round(input.pressure, 3)), Math.max(high, round(input.pressure, 3))]
}

/** The step in one line, in French. */
export function describeProbe(probe: Probe): string {
  const count = (type: string, pointer?: string) =>
    probe.events.filter((event) => event.type === type && (!pointer || event.pointer === pointer)).length
  const parts: string[] = []
  if (probe.hoverMoves) parts.push(`survol vu (buttons ${probe.hoverButtons.join(', ')})`)
  const downs = probe.events.filter((event) => event.type === 'pointerdown' && event.pointer !== 'touch')
  if (downs.length) {
    const buttons = [...new Set(downs.map((event) => event.button))].join(', ')
    parts.push(`${downs.length} contact${downs.length > 1 ? 's' : ''} (button ${buttons})`)
  }
  if (probe.contactMs > 0) parts.push(`${Math.round((probe.contactPoints * 1000) / probe.contactMs)} points/s`)
  if (probe.pressure) parts.push(`pression ${probe.pressure.join(' à ')}`)
  if (probe.contactButtons.length) parts.push(`buttons ${probe.contactButtons.join(', ')} pendant le trait`)
  if (probe.tilted) parts.push('inclinaison reçue')
  const touches = count('pointerdown', 'touch')
  if (touches) parts.push(`${touches} toucher${touches > 1 ? 's' : ''} (doigt ou paume)`)
  const cancels = count('pointercancel')
  if (cancels) parts.push(`${cancels} annulé${cancels > 1 ? 's' : ''} par le navigateur`)
  if (count('contextmenu')) parts.push('menu contextuel demandé')
  return parts.join(' · ') || 'rien reçu'
}

export interface InkExport {
  format: 'btm-ink'
  version: 1
  exportedAt: string
  pages: InkPage[]
  probes: StoredProbe[]
}

export interface StoredProbe {
  step: string
  device: string
  at: string
  probe: Probe
}
