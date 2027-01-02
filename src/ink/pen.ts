/**
 * Pen, mouse and fingers over a writing strip: the pen (or the mouse) writes, its eraser erases, a
 * finger scrolls, the palm does nothing. The strip does all of the scrolling itself (touch-action:
 * none): left to the browser, a pen would scroll too, and a palm would cancel strokes.
 */

/** A touch this soon after the pen was seen is the hand that holds it. */
const PALM_MS = 500
const ERASER_BUTTON = 5

/**
 * A point of a stroke: x and y in staff spaces (x from the start of the strip or of the measure, y down
 * from the top line, so that the lines are at 0 to 4), time in ms, pressure (0 to 1), tilt in degrees.
 */
export type InkPoint = [x: number, y: number, t: number, pressure: number, tiltX: number, tiltY: number]

const round = (value: number, digits: number) => Number(value.toFixed(digits))

export function inkPoint(x: number, y: number, t: number, event: PointerEvent): InkPoint {
  return [round(x, 3), round(y, 3), round(t, 1), round(event.pressure, 3), event.tiltX, event.tiltY]
}

export interface PenHandlers {
  /** Points of the current stroke, in order; `first` starts a new one. */
  write(points: PointerEvent[], first: boolean): void
  /** The stroke is over. */
  lift(): void
  /** The browser took the stroke back. */
  cancel(): void
  /** The eraser is there; `first` when it has just landed. */
  erase(event: PointerEvent, first: boolean): void
  offset(): number
  scrollTo(offset: number): void
  /** A touch that did nothing, because the pen was writing. */
  ignored?(): void
}

export class PenInput {
  /** The pen and the mouse erase instead of writing. */
  eraser = false
  private stroke: number | undefined
  private erasing: number | undefined
  private pan: { id: number; x: number; offset: number } | undefined
  private penSeen = -Infinity

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly handlers: PenHandlers,
  ) {
    canvas.style.touchAction = 'none'
    canvas.addEventListener('pointerdown', this.down)
    canvas.addEventListener('pointermove', this.move)
    canvas.addEventListener('pointerup', this.up)
    canvas.addEventListener('pointercancel', this.cancel)
    // A pen held still, or its button, asks for a menu.
    canvas.addEventListener('contextmenu', (event) => event.preventDefault())
    canvas.addEventListener(
      'wheel',
      (event) => {
        // Ctrl+wheel stays the browser's zoom.
        if (event.ctrlKey) return
        event.preventDefault()
        this.scrollBy(event.deltaX || event.deltaY)
      },
      { passive: false },
    )
  }

  get writing(): boolean {
    return this.stroke !== undefined
  }

  scrollBy(pixels: number): void {
    // Not under the pen: the stroke would jump.
    if (!this.writing) this.handlers.scrollTo(this.handlers.offset() + pixels)
  }

  /** Forgets what is going on (another page, another staff). */
  reset(): void {
    this.stroke = this.erasing = this.pan = undefined
  }

  private readonly down = (event: PointerEvent): void => {
    event.preventDefault()
    if (event.pointerType === 'touch') {
      if (this.writing || performance.now() - this.penSeen < PALM_MS) this.handlers.ignored?.()
      else if (!this.pan) {
        this.pan = { id: event.pointerId, x: event.clientX, offset: this.handlers.offset() }
        this.canvas.setPointerCapture(event.pointerId)
      }
      return
    }
    this.penSeen = performance.now()
    // The hand landed just before the pen: what it scrolled comes back.
    if (this.pan) {
      this.handlers.ignored?.()
      this.handlers.scrollTo(this.pan.offset)
      this.pan = undefined
    }
    if (this.writing || this.erasing !== undefined) return
    if (event.button === ERASER_BUTTON || (this.eraser && event.button === 0)) {
      this.erasing = event.pointerId
      this.canvas.setPointerCapture(event.pointerId)
      this.handlers.erase(event, true)
    } else if (event.button === 0) {
      this.canvas.setPointerCapture(event.pointerId)
      this.stroke = event.pointerId
      this.handlers.write(grouped(event), true)
    }
  }

  private readonly move = (event: PointerEvent): void => {
    if (event.pointerType === 'touch') {
      if (event.pointerId === this.pan?.id) this.handlers.scrollTo(this.pan.offset + this.pan.x - event.clientX)
      return
    }
    this.penSeen = performance.now()
    if (event.pointerId === this.erasing) for (const point of grouped(event)) this.handlers.erase(point, false)
    else if (event.pointerId === this.stroke) this.handlers.write(grouped(event), false)
  }

  private readonly up = (event: PointerEvent): void => {
    if (event.pointerId === this.pan?.id) this.pan = undefined
    if (event.pointerId === this.erasing) this.erasing = undefined
    if (event.pointerId !== this.stroke) return
    this.penSeen = performance.now()
    this.stroke = undefined
    this.handlers.lift()
  }

  private readonly cancel = (event: PointerEvent): void => {
    if (event.pointerId === this.pan?.id) this.pan = undefined
    if (event.pointerId === this.erasing) this.erasing = undefined
    if (event.pointerId !== this.stroke) return
    this.stroke = undefined
    this.handlers.cancel()
  }
}

/** The points a browser grouped in one event. */
function grouped(event: PointerEvent): PointerEvent[] {
  const points = event.getCoalescedEvents?.() ?? []
  return points.length ? points : [event]
}
