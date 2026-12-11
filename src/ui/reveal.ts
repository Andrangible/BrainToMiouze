/**
 * Keeps the selection on screen while the phone's keyboard opens under the command bar: the page is
 * scrolled so that the selected notes or measures sit in the band left free between the bars.
 */

export interface Band {
  top: number
  bottom: number
}

const MARGIN = 12

/**
 * Vertical scroll (CSS pixels, positive: down) that brings `box` into `band`, or 0 when it is
 * already there. A box taller than the band shows its top.
 */
export function revealDelta(box: Band, band: Band, margin = MARGIN): number {
  const room = band.bottom - band.top
  if (room <= 0) return 0
  const pad = Math.min(margin, Math.max(0, (room - (box.bottom - box.top)) / 2))
  if (box.bottom - box.top > room - 2 * pad) return box.top - band.top - pad
  if (box.top < band.top + pad) return box.top - band.top - pad
  if (box.bottom > band.bottom - pad) return box.bottom - band.bottom + pad
  return 0
}

/** Box around the selected notes and measures of the score, in viewport coordinates. */
export function selectionBox(root: ParentNode = document): Band | undefined {
  const boxes = [...root.querySelectorAll('g.selected, g.selected-range')]
    .map((element) => element.getBoundingClientRect())
    .filter((box) => box.width > 0 || box.height > 0)
  if (boxes.length === 0) return undefined
  return { top: Math.min(...boxes.map((box) => box.top)), bottom: Math.max(...boxes.map((box) => box.bottom)) }
}

/**
 * The band of the screen between the top bar and the command bar. With the keyboard open, the
 * visual viewport may be smaller than the layout viewport, and panned in it.
 */
export function freeBand(topBar: number, bottomBar: number, win: Window = window): Band {
  const viewport = win.visualViewport
  const visibleTop = viewport ? viewport.offsetTop : 0
  const visibleBottom = viewport ? viewport.offsetTop + viewport.height : win.innerHeight
  return {
    top: Math.max(visibleTop, topBar),
    bottom: Math.min(visibleBottom, win.innerHeight) - bottomBar,
  }
}

/** Scrolls the page so that the selection is visible between the bars; true when it scrolled. */
export function revealSelection(topBar: number, bottomBar: number, win: Window = window): boolean {
  const box = selectionBox(win.document)
  if (!box) return false
  const dy = revealDelta(box, freeBand(topBar, bottomBar, win))
  if (Math.abs(dy) < 1) return false
  win.scrollBy(0, dy)
  return true
}

/**
 * While the command field gains the focus, the keyboard opens over some 300 ms and the browser
 * scrolls to show the field: reveal the selection at each viewport change for a while, after the
 * browser's own scroll. Returns a function that stops early.
 */
export function keepSelectionVisible(
  bars: () => { top: number; bottom: number },
  win: Window = window,
  duration = 1500,
): () => void {
  let frame = 0
  const schedule = () => {
    win.cancelAnimationFrame(frame)
    frame = win.requestAnimationFrame(() => {
      const { top, bottom } = bars()
      revealSelection(top, bottom, win)
    })
  }
  const viewport = win.visualViewport
  win.addEventListener('resize', schedule)
  viewport?.addEventListener('resize', schedule)
  viewport?.addEventListener('scroll', schedule)
  const timers = [setTimeout(schedule, 100), setTimeout(schedule, 400)]
  const stop = () => {
    win.cancelAnimationFrame(frame)
    timers.forEach(clearTimeout)
    clearTimeout(end)
    win.removeEventListener('resize', schedule)
    viewport?.removeEventListener('resize', schedule)
    viewport?.removeEventListener('scroll', schedule)
  }
  const end = setTimeout(stop, duration)
  return stop
}
