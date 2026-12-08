/**
 * Keeps the page from scrolling while a modal window is open: scrolling its content, or the backdrop
 * around it, used to scroll the score behind. The scrollbar's room is kept as padding, so that the
 * score keeps its width (and is not rendered again by Verovio).
 */
let locks = 0
let saved: { overflow: string; paddingRight: string } | undefined

/** Locks the page's scrolling until the returned function is called (locks may nest). */
export function lockPageScroll(root: HTMLElement = document.documentElement): () => void {
  if (locks++ === 0) {
    const gap = Math.max(0, (root.ownerDocument.defaultView?.innerWidth ?? 0) - root.clientWidth)
    saved = { overflow: root.style.overflow, paddingRight: root.style.paddingRight }
    root.style.overflow = 'hidden'
    if (gap > 0) root.style.paddingRight = `${gap}px`
  }
  let released = false
  return () => {
    if (released) return
    released = true
    if (--locks > 0 || !saved) return
    root.style.overflow = saved.overflow
    root.style.paddingRight = saved.paddingRight
    saved = undefined
  }
}
