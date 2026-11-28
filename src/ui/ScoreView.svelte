<script lang="ts">
  import { renderMusicXml } from '../render/verovio'
  import type { UISelection } from '../session/session'

  interface Props {
    musicXml: string
    selection?: UISelection
    /** Elements written or modified by the last command. */
    highlightIds?: string[]
    /** Id of each measure of the first staff, in order: Verovio keeps it on the measure group. */
    measureIds: string[]
    /** Staff ids from top to bottom, matching the order of the staff groups in each measure. */
    staffIds: string[]
    /** Note heads sounding during playback. */
    playingIds?: string[]
  }

  let { musicXml, selection = $bindable(), highlightIds = [], measureIds, staffIds, playingIds = [] }: Props = $props()

  let container: HTMLDivElement
  let width = $state(0)
  let pages = $state<string[]>([])
  let error = $state<string | undefined>()

  // Re-render when the score or the available width changes (debounced while resizing).
  $effect(() => {
    const xml = musicXml
    const available = width
    if (available <= 0) return
    const timer = setTimeout(() => {
      renderMusicXml(xml, { width: available })
        .then((result) => {
          pages = result
          error = undefined
        })
        .catch((reason: unknown) => {
          error = reason instanceof Error ? reason.message : String(reason)
        })
    }, 120)
    return () => clearTimeout(timer)
  })

  const byId = (id: string) => container.querySelector(`[id="${CSS.escape(id)}"]`)

  /** Staff group of a measure for a staff index (Verovio writes one group per staff, in order). */
  function staffGroups(measure: Element): Element[] {
    return [...measure.children].filter((child) => child.classList.contains('staff'))
  }

  // Selection and last-change highlights, applied after each render.
  $effect(() => {
    void pages
    for (const cls of ['selected', 'selected-range', 'changed']) {
      container.querySelectorAll(`.${cls}`).forEach((element) => element.classList.remove(cls))
    }
    for (const id of highlightIds) byId(id)?.classList.add('changed')
    if (selection?.kind === 'notes') {
      for (const id of selection.ids) byId(id)?.classList.add('selected')
    } else if (selection?.kind === 'range') {
      const staffIndex = staffIds.indexOf(selection.staffId)
      for (let number = selection.from; number <= selection.to; number++) {
        const measure = measureIds[number - 1] ? byId(measureIds[number - 1]) : null
        if (measure && staffIndex >= 0) staffGroups(measure)[staffIndex]?.classList.add('selected-range')
      }
    }
  })

  /** Max distance, in CSS pixels, between a click and a note or rest for it to be picked. */
  const PICK_RADIUS = 12

  /** The note or rest under the pointer, or the nearest one within PICK_RADIUS (glyphs are small). */
  function pickNote(x: number, y: number, target: EventTarget | null): Element | undefined {
    const direct = target instanceof Element ? target.closest('g.note, g.rest') : null
    if (direct) return direct
    let best: { element: Element; distance: number } | undefined
    for (const element of container.querySelectorAll('g.note, g.rest')) {
      const box = element.getBoundingClientRect()
      const dx = Math.max(box.left - x, 0, x - box.right)
      const dy = Math.max(box.top - y, 0, y - box.bottom)
      const distance = Math.hypot(dx, dy)
      if (distance <= PICK_RADIUS && (!best || distance < best.distance)) best = { element, distance }
    }
    return best?.element
  }

  /** The measure (1-based) and staff under the pointer, from the staff boxes of each measure. */
  function pickMeasure(x: number, y: number): { staffId: string; number: number } | undefined {
    for (const measure of container.querySelectorAll('g.measure')) {
      const number = measureIds.indexOf(measure.id) + 1
      if (number === 0) continue
      const groups = staffGroups(measure)
      for (const [index, group] of groups.entries()) {
        const box = group.getBoundingClientRect()
        const margin = Math.max(8, box.height * 0.4)
        if (x >= box.left && x <= box.right && y >= box.top - margin && y <= box.bottom + margin && staffIds[index]) {
          return { staffId: staffIds[index], number }
        }
      }
    }
    return undefined
  }

  /** A tap or click: the note under the pointer, else the measure of a staff, else nothing. */
  function select(x: number, y: number, target: EventTarget | null, extend: boolean): void {
    const note = pickNote(x, y, target)
    if (note?.id) {
      const ids = extend && selection?.kind === 'notes' ? [...new Set([...selection.ids, note.id])] : [note.id]
      selection = { kind: 'notes', ids }
      return
    }
    const hit = pickMeasure(x, y)
    if (!hit) {
      selection = undefined
      return
    }
    if (extend && selection?.kind === 'range' && selection.staffId === hit.staffId) {
      selection = { ...selection, from: Math.min(selection.from, hit.number), to: Math.max(selection.to, hit.number) }
    } else {
      selection = { kind: 'range', staffId: hit.staffId, from: hit.number, to: hit.number }
    }
  }

  /** Distance, in CSS pixels, from which a press becomes a drag over measures rather than a tap. */
  const DRAG_THRESHOLD = 10
  /** On a touch screen, holding a measure this long starts a selection that can go to other systems. */
  const LONG_PRESS_MS = 450

  interface Press {
    pointerId: number
    x: number
    y: number
    /** Measure under the press: a drag selects from it. */
    start?: { staffId: string; number: number }
    dragging: boolean
    timer?: ReturnType<typeof setTimeout>
  }

  let press: Press | undefined

  function endPress(): Press | undefined {
    const ended = press
    if (ended?.timer) clearTimeout(ended.timer)
    press = undefined
    return ended
  }

  function selectRange(staffId: string, a: number, b: number): void {
    const from = Math.min(a, b)
    const to = Math.max(a, b)
    if (selection?.kind === 'range' && selection.staffId === staffId && selection.from === from && selection.to === to)
      return
    selection = { kind: 'range', staffId, from, to }
  }

  function startDrag(current: Press): void {
    current.dragging = true
    if (current.timer) clearTimeout(current.timer)
    // Keep receiving the moves when the pointer leaves the score.
    container.setPointerCapture?.(current.pointerId)
    if (current.start) selectRange(current.start.staffId, current.start.number, current.start.number)
  }

  function onpointerdown(event: PointerEvent): void {
    if (!event.isPrimary || event.button !== 0) return
    endPress()
    const start = pickMeasure(event.clientX, event.clientY)
    const current: Press = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, start, dragging: false }
    // A swipe scrolls the page on a phone: a long press is what starts a selection across systems.
    if (event.pointerType === 'touch' && start) current.timer = setTimeout(() => startDrag(current), LONG_PRESS_MS)
    press = current
  }

  // Dragging over the measures of a staff selects them, on every system the drag crosses.
  function onpointermove(event: PointerEvent): void {
    if (!press || event.pointerId !== press.pointerId || !press.start) return
    if (!press.dragging) {
      const dx = event.clientX - press.x
      const dy = event.clientY - press.y
      if (Math.hypot(dx, dy) < DRAG_THRESHOLD) return
      // On a touch screen, a vertical swipe without a long press scrolls the page.
      if (event.pointerType === 'touch' && Math.abs(dy) >= Math.abs(dx)) {
        endPress()
        return
      }
      startDrag(press)
    }
    const hit = pickMeasure(event.clientX, event.clientY)
    if (hit && hit.staffId === press.start.staffId) selectRange(hit.staffId, press.start.number, hit.number)
  }

  function onpointerup(event: PointerEvent): void {
    if (!press || event.pointerId !== press.pointerId) return
    const ended = endPress()
    if (!ended?.dragging) select(event.clientX, event.clientY, event.target, event.shiftKey)
  }

  // The browser took over the gesture (the page scrolls): no tap, keep what the drag selected.
  function onpointercancel(): void {
    endPress()
  }

  // While a touch selection is being dragged, the page must not scroll (only a non-passive touch
  // listener can prevent it) nor show the long-press context menu.
  $effect(() => {
    const blockScroll = (event: TouchEvent) => {
      if (press?.dragging && event.cancelable) event.preventDefault()
    }
    container.addEventListener('touchmove', blockScroll, { passive: false })
    return () => container.removeEventListener('touchmove', blockScroll)
  })

  function oncontextmenu(event: MouseEvent): void {
    if (press || (event as PointerEvent).pointerType === 'touch') event.preventDefault()
  }

  // Follow the playback: keep the sounding notes in view.
  $effect(() => {
    void pages
    container.querySelectorAll('.playing').forEach((element) => element.classList.remove('playing'))
    const elements = playingIds.flatMap((id) => byId(id) ?? [])
    for (const element of elements) element.classList.add('playing')
    const first = elements[0]
    if (!first) return
    const box = first.getBoundingClientRect()
    if (box.top < 0 || box.bottom > innerHeight * 0.75) first.scrollIntoView({ block: 'center', behavior: 'smooth' })
  })
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
  class="score-view"
  data-testid="score"
  bind:this={container}
  bind:clientWidth={width}
  {onpointerdown}
  {onpointermove}
  {onpointerup}
  {onpointercancel}
  {oncontextmenu}
>
  {#if error}
    <p class="message">Erreur de rendu : {error}</p>
  {:else if pages.length === 0}
    <p class="message">Chargement de Verovio…</p>
  {:else}
    {#each pages as page, index (index)}
      <div class="page">{@html page}</div>
    {/each}
  {/if}
</div>

<style>
  .score-view {
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 8px;
    min-height: 200px;
    overflow-x: auto;
    color: #000;
    /* Vertical swipes scroll the page; horizontal drags select measures. */
    touch-action: pan-y pinch-zoom;
    user-select: none;
    -webkit-user-select: none;
    -webkit-touch-callout: none;
  }

  .page :global(svg) {
    display: block;
    max-width: 100%;
    height: auto;
  }

  .score-view :global(g.note),
  .score-view :global(g.rest) {
    cursor: pointer;
  }

  .score-view :global(g.changed) {
    fill: var(--accent);
    color: var(--accent);
  }

  .score-view :global(g.playing) {
    fill: var(--success);
    color: var(--success);
  }

  .score-view :global(g.selected),
  .score-view :global(g.selected-range) {
    fill: var(--selected);
    color: var(--selected);
  }

  .message {
    padding: 16px;
    color: #6b6b70;
  }
</style>
