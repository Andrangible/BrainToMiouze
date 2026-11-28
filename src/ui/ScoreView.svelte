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
  }

  let { musicXml, selection = $bindable(), highlightIds = [], measureIds, staffIds }: Props = $props()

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
      // Phones: a larger zoom (fewer measures per line) keeps notes big enough for a finger.
      renderMusicXml(xml, { width: available, scale: available < 600 ? 55 : 40 })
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
  /** A finger is less precise than a mouse. */
  const TOUCH_PICK_RADIUS = 24
  let pointerType = 'mouse'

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
      const radius = pointerType === 'touch' ? TOUCH_PICK_RADIUS : PICK_RADIUS
      if (distance <= radius && (!best || distance < best.distance)) best = { element, distance }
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

  // Dragging across measures of one staff selects them (mouse, finger or pen). The score keeps
  // vertical scrolling and pinch-zoom on touch screens (touch-action), so a drag is mostly horizontal.
  let drag: { staffId: string; from: number; moved: boolean } | undefined

  function onpointerdown(event: PointerEvent): void {
    pointerType = event.pointerType
    if (event.button !== 0 || pickNote(event.clientX, event.clientY, event.target)) return
    const hit = pickMeasure(event.clientX, event.clientY)
    drag = hit ? { staffId: hit.staffId, from: hit.number, moved: false } : undefined
  }

  function onpointermove(event: PointerEvent): void {
    if (!drag) return
    const hit = pickMeasure(event.clientX, event.clientY)
    if (!hit || hit.staffId !== drag.staffId || (hit.number === drag.from && !drag.moved)) return
    drag.moved = true
    selection = {
      kind: 'range',
      staffId: drag.staffId,
      from: Math.min(drag.from, hit.number),
      to: Math.max(drag.from, hit.number),
    }
  }

  function onpointerup(): void {
    // The click that follows a drag must not replace the dragged range.
    if (drag?.moved) setTimeout(() => (drag = undefined))
    else drag = undefined
  }

  function onclick(event: MouseEvent): void {
    if (drag?.moved) return
    const note = pickNote(event.clientX, event.clientY, event.target)
    if (note?.id) {
      const ids = event.shiftKey && selection?.kind === 'notes' ? [...new Set([...selection.ids, note.id])] : [note.id]
      selection = { kind: 'notes', ids }
      return
    }
    const hit = pickMeasure(event.clientX, event.clientY)
    if (!hit) {
      selection = undefined
      return
    }
    if (event.shiftKey && selection?.kind === 'range' && selection.staffId === hit.staffId) {
      selection = { ...selection, from: Math.min(selection.from, hit.number), to: Math.max(selection.to, hit.number) }
    } else {
      selection = { kind: 'range', staffId: hit.staffId, from: hit.number, to: hit.number }
    }
  }
</script>

<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
<div
  class="score-view"
  data-testid="score"
  bind:this={container}
  bind:clientWidth={width}
  {onclick}
  {onpointerdown}
  {onpointermove}
  {onpointerup}
  onpointercancel={() => (drag = undefined)}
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
    touch-action: pan-y pinch-zoom;
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 8px;
    min-height: 200px;
    overflow-x: auto;
    color: #000;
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
