<script lang="ts">
  import { renderMusicXml } from '../render/verovio'

  interface Props {
    musicXml: string
    selectedId?: string
  }

  let { musicXml, selectedId = $bindable() }: Props = $props()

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

  // Highlight the selected element after each render.
  $effect(() => {
    void pages
    container.querySelectorAll('.selected').forEach((element) => element.classList.remove('selected'))
    if (selectedId) container.querySelector(`[id="${CSS.escape(selectedId)}"]`)?.classList.add('selected')
  })

  /** Max distance, in CSS pixels, between a click and a note or rest for it to be picked. */
  const PICK_RADIUS = 12

  /** The note or rest under the pointer, or the nearest one within PICK_RADIUS (glyphs are small). */
  function pick(x: number, y: number, target: EventTarget | null): Element | undefined {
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

  function onclick(event: MouseEvent): void {
    selectedId = pick(event.clientX, event.clientY, event.target)?.id || undefined
  }
</script>

<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
<div class="score-view" data-testid="score" bind:this={container} bind:clientWidth={width} {onclick}>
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

  .score-view :global(g.selected) {
    fill: var(--selected);
    color: var(--selected);
  }

  .message {
    padding: 16px;
    color: #6b6b70;
  }
</style>
