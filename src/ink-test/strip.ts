/**
 * The writing strip: an enlarged staff of several cells (symbols or measures) that scrolls sideways.
 * The pen (or the mouse) writes, a finger scrolls (src/ink/pen.ts, shared with the app).
 */
import { inkPoint, PenInput } from '../ink/pen'
import type { Cell } from './plan'
import type { InkStroke } from './record'

/** Room above and below the staff, in staff spaces. */
const ABOVE = 5
const BELOW = 5
const HEIGHT = ABOVE + 4 + BELOW
/** Reach of the pen's eraser, in staff spaces. */
const ERASER_RADIUS = 0.5

const INK = '#1746b0'
const PRINT = '#111'
const LINES = '#555'
const BORDER = '#bbb'

export interface StripCounts {
  ignoredTouches: number
  cancelled: number
  undone: number
}

export class WritingStrip {
  strokes: InkStroke[] = []
  counts: StripCounts = { ignoredTouches: 0, cancelled: 0, undone: 0 }
  private cells: Cell[] = []
  private offset = 0
  private startedAt = 0
  private stroke: InkStroke | undefined
  private readonly input: PenInput
  private frame = 0

  constructor(
    private readonly canvas: HTMLCanvasElement,
    /** Holds one model per cell, above the canvas; moved along with it. */
    private readonly models: HTMLElement,
    private size: number,
    private readonly onChange: () => void,
  ) {
    this.input = new PenInput(canvas, {
      write: (points, first) => {
        if (first) this.stroke = { pointer: points[0].pointerType, points: [] }
        this.addPoints(points)
        this.draw()
      },
      lift: () => {
        if (this.stroke) this.strokes.push(this.stroke)
        this.stroke = undefined
        this.changed()
      },
      cancel: () => {
        this.stroke = undefined
        this.counts.cancelled++
        this.changed()
      },
      erase: (event) => this.erase(event),
      offset: () => this.offset,
      scrollTo: (offset) => this.scrollTo(offset),
      ignored: () => this.counts.ignoredTouches++,
    })
    new ResizeObserver(() => this.layout()).observe(canvas.parentElement!)
  }

  /** Size of a staff space, in CSS pixels. */
  get space(): number {
    return this.size
  }

  set space(size: number) {
    this.offset *= size / this.size
    this.size = size
    this.layout()
  }

  show(cells: Cell[]): void {
    this.cells = cells
    this.strokes = []
    this.counts = { ignoredTouches: 0, cancelled: 0, undone: 0 }
    this.stroke = undefined
    this.input.reset()
    this.offset = 0
    this.startedAt = performance.now()
    this.layout()
    this.onChange()
  }

  undo(): void {
    if (this.stroke || !this.strokes.length) return
    this.strokes.pop()
    this.counts.undone++
    this.changed()
  }

  clear(): void {
    if (this.stroke) return
    this.counts.undone += this.strokes.length
    this.strokes = []
    this.changed()
  }

  /** Scrolls by most of the visible width. */
  turn(direction: 1 | -1): void {
    this.scrollBy(direction * this.canvas.clientWidth * 0.8)
  }

  scrollBy(pixels: number): void {
    this.input.scrollBy(pixels)
  }

  /** Brings a cell to the left of the strip. */
  reveal(index: number): void {
    this.scrollTo(this.cells.slice(0, index).reduce((sum, cell) => sum + cell.width, 0) * this.size)
  }

  get scroll(): { offset: number; max: number } {
    return { offset: this.offset, max: this.maxOffset() }
  }

  private maxOffset(): number {
    const width = this.cells.reduce((sum, cell) => sum + cell.width, 0) * this.size
    return Math.max(0, width - this.canvas.clientWidth)
  }

  private scrollTo(offset: number): void {
    this.offset = Math.min(this.maxOffset(), Math.max(0, offset))
    this.models.style.transform = `translateX(${-this.offset}px)`
    this.draw()
    this.onChange()
  }

  private layout(): void {
    const { canvas } = this
    canvas.style.height = `${HEIGHT * this.size}px`
    canvas.width = Math.round(canvas.clientWidth * devicePixelRatio)
    canvas.height = Math.round(HEIGHT * this.size * devicePixelRatio)
    ;[...this.models.children].forEach((model, index) => {
      ;(model as HTMLElement).style.width = `${(this.cells[index]?.width ?? 0) * this.size}px`
    })
    this.scrollTo(this.offset)
  }

  private changed(): void {
    this.draw()
    this.onChange()
  }

  private addPoints(points: PointerEvent[]): void {
    if (!this.stroke) return
    const box = this.canvas.getBoundingClientRect()
    for (const point of points) {
      const x = (point.clientX - box.left + this.offset) / this.size
      const y = (point.clientY - box.top) / this.size - ABOVE
      this.stroke.points.push(inkPoint(x, y, point.timeStamp - this.startedAt, point))
    }
  }

  /** Removes the strokes under the pen's eraser. */
  private erase(event: PointerEvent): void {
    const box = this.canvas.getBoundingClientRect()
    const x = (event.clientX - box.left + this.offset) / this.size
    const y = (event.clientY - box.top) / this.size - ABOVE
    const kept = this.strokes.filter(
      (stroke) => !stroke.points.some((point) => Math.hypot(point[0] - x, point[1] - y) < ERASER_RADIUS),
    )
    if (kept.length === this.strokes.length) return
    this.counts.undone += this.strokes.length - kept.length
    this.strokes = kept
    this.changed()
  }

  private draw(): void {
    this.frame ||= requestAnimationFrame(() => {
      this.frame = 0
      this.paint()
    })
  }

  private paint(): void {
    const context = this.canvas.getContext('2d')!
    const { size } = this
    const ratio = devicePixelRatio
    context.setTransform(1, 0, 0, 1, 0, 0)
    context.fillStyle = '#fff'
    context.fillRect(0, 0, this.canvas.width, this.canvas.height)
    // From here on, in staff spaces.
    context.setTransform(size * ratio, 0, 0, size * ratio, -this.offset * ratio, ABOVE * size * ratio)
    context.lineCap = context.lineJoin = 'round'
    const line = (x1: number, y1: number, x2: number, y2: number) => {
      context.beginPath()
      context.moveTo(x1, y1)
      context.lineTo(x2, y2)
      context.stroke()
    }
    const width = this.cells.reduce((sum, cell) => sum + cell.width, 0)
    context.strokeStyle = LINES
    context.lineWidth = 0.1
    for (let y = 0; y <= 4; y++) line(0, y, width, y)
    let left = 0
    for (const cell of this.cells) {
      for (const note of cell.printed ?? []) this.printNote(context, left + note.x, note.position)
      left += cell.width
      const measure = cell.kind === 'measure'
      context.strokeStyle = measure ? LINES : BORDER
      context.lineWidth = measure ? 0.16 : 0.08
      if (measure) line(left, 0, left, 4)
      else line(left, -ABOVE, left, 4 + BELOW)
    }
    context.strokeStyle = context.fillStyle = INK
    for (const stroke of this.stroke ? [...this.strokes, this.stroke] : this.strokes) {
      const [first, ...rest] = stroke.points
      context.lineWidth = 0.16
      context.beginPath()
      context.moveTo(first[0], first[1])
      // A lone point still shows: a line of no length, with round ends.
      if (!rest.length) context.lineTo(first[0], first[1])
      for (const point of rest) context.lineTo(point[0], point[1])
      context.stroke()
    }
  }

  private printNote(context: CanvasRenderingContext2D, x: number, position: number): void {
    const y = 4 - position / 2
    context.fillStyle = context.strokeStyle = PRINT
    context.beginPath()
    context.ellipse(x, y, 0.62, 0.44, -0.38, 0, Math.PI * 2)
    context.fill()
    context.lineWidth = 0.12
    const up = position < 4
    context.beginPath()
    context.moveTo(x + (up ? 0.56 : -0.56), y)
    context.lineTo(x + (up ? 0.56 : -0.56), y + (up ? -3.5 : 3.5))
    context.stroke()
  }
}
