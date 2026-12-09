<script lang="ts">
  import type { NoteValue } from '../engine/model/types'
  import type { ManualAction } from '../session/manual'
  import { glyph, type GlyphName } from './glyphs'
  import {
    BUTTON_SIZE,
    clampCenter,
    initialNudgeValue,
    radialItems,
    ringPositions,
    type RadialItem,
    type RadialLevel,
    type RadialPrefs,
    type SelectionDurations,
  } from './radial'

  interface Props {
    /** Where the menu opens, in client coordinates (the tap on the selection, the right click). */
    x: number
    y: number
    /** The agent is working: the commands wait. */
    busy?: boolean
    prefs: RadialPrefs
    /** The selected notes or rests, for the duration and nudge sub-menus. */
    durations?: SelectionDurations
    /** Heights of the bars at the top and the bottom of the screen: the ring stays between them. */
    margins?: { top: number; bottom: number }
    onPrefs: (prefs: RadialPrefs) => void
    onAction: (action: ManualAction) => void
    /** Escape, or the selection erased. */
    onClose: () => void
    /** A press outside the buttons: the menu closes, and the press does not select (see App). */
    onOutside: (event: PointerEvent) => void
  }

  let {
    x,
    y,
    busy = false,
    prefs,
    durations,
    margins = { top: 0, bottom: 0 },
    onPrefs,
    onAction,
    onClose,
    onOutside,
  }: Props = $props()

  let level = $state<RadialLevel>('root')
  /** The button of the root ring whose sub-menu is open: the sub-menu opens around it. */
  let parent = $state<{ index: number; glyph: GlyphName; title: string }>()
  /** How far a nudge goes: the first selected value each time the sub-menu opens, then cycled by a tap. */
  let nudgeValue = $state<NoteValue>('quarter')
  let menu = $state<HTMLDivElement>()
  const rootItems = $derived(radialItems('root', prefs, durations))
  const rootPositions = $derived(ringPositions(rootItems.length))
  const items = $derived(level === 'root' ? [] : radialItems(level, prefs, durations, nudgeValue))
  const positions = $derived(ringPositions(items.length))
  // The ring stays where it opened in the page, so that it scrolls with the score.
  const origin = { x: scrollX, y: scrollY }
  const area = () => ({ left: 0, top: margins.top, right: innerWidth, bottom: innerHeight - margins.bottom })
  const rootCenter = $derived(clampCenter({ x, y }, area(), rootItems.length))
  const subCenter = $derived.by(() => {
    if (!parent) return rootCenter
    const offset = rootPositions[parent.index]
    return clampCenter({ x: rootCenter.x + offset.x, y: rootCenter.y + offset.y }, area(), items.length)
  })
  const inPage = (point: { x: number; y: number }) => ({ x: point.x + origin.x, y: point.y + origin.y })

  function choose(item: RadialItem, index: number): void {
    if (item.open) {
      parent = { index, glyph: item.glyph, title: item.title }
      if (item.open === 'nudge') nudgeValue = initialNudgeValue(durations)
      level = item.open
    } else if (item.cycle) nudgeValue = item.cycle
    else if (item.toggle) onPrefs(item.toggle)
    else if (item.action && !busy) {
      if (item.action.kind === 'insert') onPrefs({ ...prefs, value: item.action.value })
      onAction(item.action)
      // Erasing ends the work on the selection; a pitch, a duration or an insertion goes on from there.
      if (item.action.kind === 'delete') onClose()
    }
  }

  // A press outside the buttons (the hole and the gaps between them included) closes the ring.
  $effect(() => {
    const outside = (event: PointerEvent) => {
      if (menu && !menu.contains(event.target as Node)) onOutside(event)
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('pointerdown', outside, true)
    window.addEventListener('keydown', escape)
    return () => {
      window.removeEventListener('pointerdown', outside, true)
      window.removeEventListener('keydown', escape)
    }
  })
</script>

{#snippet ring(list: RadialItem[], places: { x: number; y: number }[], behind: boolean)}
  {#each list as item, index (item.key)}
    <button
      type="button"
      role="menuitem"
      class:open={!!item.open}
      class:toggle={item.toggle || item.cycle}
      class:current={item.current}
      class:danger={item.action?.kind === 'delete'}
      class:behind
      disabled={!behind && !!item.action && busy}
      aria-label={behind ? `${item.title} (toucher pour fermer le sous-menu)` : item.title}
      title={behind ? 'Fermer le sous-menu' : item.title}
      data-key={item.key}
      style:transform="translate({places[index].x}px, {places[index].y}px)"
      onclick={() => (behind ? (level = 'root') : choose(item, index))}
    >
      {@html glyph(item.glyph)}
    </button>
  {/each}
{/snippet}

<div
  class="radial-menu"
  role="menu"
  aria-label="Commandes de la sélection"
  data-testid="radial-menu"
  data-level={level}
  bind:this={menu}
  style:--size="{BUTTON_SIZE}px"
>
  <!-- The root ring stays, faded, behind a sub-menu: it shows where one is; a tap on it closes the sub-menu. -->
  <div class="ring" style:left="{inPage(rootCenter).x}px" style:top="{inPage(rootCenter).y}px">
    {@render ring(rootItems, rootPositions, level !== 'root')}
  </div>
  {#if level !== 'root' && parent}
    <div class="ring" style:left="{inPage(subCenter).x}px" style:top="{inPage(subCenter).y}px">
      {@render ring(items, positions, false)}
      <!-- The center of a sub-menu: the button that opened it, which leads back. -->
      <button
        type="button"
        role="menuitem"
        class="back"
        aria-label="Retour"
        title="Retour ({parent.title})"
        data-key="back"
        onclick={() => (level = 'root')}
      >
        {@html glyph(parent.glyph)}
      </button>
    </div>
  {/if}
</div>

<style>
  .radial-menu {
    display: contents;
  }

  .ring {
    position: absolute;
    z-index: 20;
    width: 0;
    height: 0;
    /* A tap in the hole or between the buttons reaches the score. */
    pointer-events: none;
  }

  /* Dark buttons, a little transparent: they stand out on the white score, which shows through. */
  button {
    position: absolute;
    left: calc(var(--size) / -2);
    top: calc(var(--size) / -2);
    width: var(--size);
    height: var(--size);
    border-radius: 50%;
    border: 2px solid transparent;
    background: rgb(38 38 42 / 0.84);
    color: #fff;
    box-shadow: 0 2px 10px rgb(0 0 0 / 0.35);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 0;
    cursor: pointer;
    pointer-events: auto;
    touch-action: manipulation;
    user-select: none;
    -webkit-user-select: none;
    animation: appear 0.12s ease-out;
  }

  button :global(svg) {
    display: block;
  }

  button:hover:not(:disabled),
  button:focus-visible {
    background: rgb(58 58 64 / 0.9);
    outline: none;
  }

  button:active:not(:disabled) {
    background: var(--accent);
  }

  /* Sub-menus and back: a lighter grey. */
  button.open {
    background: rgb(74 74 82 / 0.84);
  }

  button.open:hover:not(:disabled) {
    background: rgb(90 90 99 / 0.9);
  }

  /* The center of a sub-menu: its parent, lit, to go back. */
  button.back {
    background: rgb(74 74 82 / 0.9);
    border-color: var(--accent);
  }

  /* The root ring behind a sub-menu: pale and blurred, still there to show the way. */
  button.behind {
    opacity: 0.32;
    filter: blur(1.2px);
    box-shadow: none;
    transition:
      opacity 0.12s,
      filter 0.12s;
  }

  button.behind:hover {
    opacity: 0.6;
    filter: none;
  }

  button.toggle {
    border: 2px dashed #8fb3ff;
    color: #cfe0ff;
  }

  button.current {
    border-color: #8fb3ff;
  }

  button.danger {
    color: #ff9a8a;
  }

  button:disabled:not(.behind) {
    opacity: 0.5;
    cursor: default;
  }

  @keyframes appear {
    from {
      opacity: 0;
      scale: 0.6;
    }
  }
</style>
