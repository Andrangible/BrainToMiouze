<script lang="ts">
  import type { ManualAction } from '../session/manual'
  import { glyph, type GlyphName } from './glyphs'
  import {
    BUTTON_SIZE,
    clampCenter,
    DEFAULT_PREFS,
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
    /** The selected notes or rests, for the duration sub-menu. */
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
  let menu = $state<HTMLDivElement>()
  const rootCount = radialItems('root', DEFAULT_PREFS).length
  const items = $derived(radialItems(level, prefs, durations))
  const positions = $derived(ringPositions(items.length))
  // The ring stays where it opened in the page, so that it scrolls with the score.
  const origin = { x: scrollX, y: scrollY }
  const area = () => ({ left: 0, top: margins.top, right: innerWidth, bottom: innerHeight - margins.bottom })
  const center = $derived.by(() => {
    const root = clampCenter({ x, y }, area(), rootCount)
    let point = root
    if (level !== 'root' && parent) {
      const offset = ringPositions(rootCount)[parent.index]
      point = clampCenter({ x: root.x + offset.x, y: root.y + offset.y }, area(), items.length)
    }
    return { x: point.x + origin.x, y: point.y + origin.y }
  })

  function choose(item: RadialItem, index: number): void {
    if (item.open) {
      parent = { index, glyph: item.glyph, title: item.title }
      level = item.open
    } else if (item.toggle) onPrefs(item.toggle)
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

<div
  class="radial"
  role="menu"
  aria-label="Commandes de la sélection"
  data-testid="radial-menu"
  data-level={level}
  bind:this={menu}
  style:left="{center.x}px"
  style:top="{center.y}px"
  style:--size="{BUTTON_SIZE}px"
>
  {#each items as item, index (item.key)}
    <button
      type="button"
      role="menuitem"
      class:open={!!item.open}
      class:toggle={item.toggle}
      class:current={item.current}
      class:danger={item.action?.kind === 'delete'}
      disabled={!!item.action && busy}
      aria-label={item.title}
      title={item.title}
      data-key={item.key}
      style:transform="translate({positions[index].x}px, {positions[index].y}px)"
      onclick={() => choose(item, index)}
    >
      {@html glyph(item.glyph)}
    </button>
  {/each}
  {#if level !== 'root' && parent}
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
  {/if}
</div>

<style>
  .radial {
    position: absolute;
    z-index: 20;
    width: 0;
    height: 0;
    /* A tap in the hole or between the buttons reaches the score. */
    pointer-events: none;
  }

  /* Dark buttons: they stand out on the white score. */
  button {
    position: absolute;
    left: calc(var(--size) / -2);
    top: calc(var(--size) / -2);
    width: var(--size);
    height: var(--size);
    border-radius: 50%;
    border: 2px solid transparent;
    background: #26262a;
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
    background: #3a3a40;
    outline: none;
  }

  button:active:not(:disabled) {
    background: var(--accent);
  }

  /* Sub-menus and back: a lighter grey. */
  button.open {
    background: #4a4a52;
  }

  button.open:hover:not(:disabled) {
    background: #5a5a63;
  }

  /* The center of a sub-menu: its parent, lit, to go back. */
  button.back {
    background: #4a4a52;
    border-color: var(--accent);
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

  button:disabled {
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
