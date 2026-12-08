<script lang="ts">
  import type { ManualAction } from '../session/manual'
  import {
    BUTTON_SIZE,
    clampCenter,
    radialItems,
    ringPositions,
    type RadialItem,
    type RadialLevel,
    type RadialPrefs,
  } from './radial'

  interface Props {
    /** Where the menu opens, in client coordinates (the end of the gesture that selected). */
    x: number
    y: number
    /** The agent is working: the commands wait. */
    busy?: boolean
    prefs: RadialPrefs
    onPrefs: (prefs: RadialPrefs) => void
    onAction: (action: ManualAction) => void
    onClose: () => void
  }

  let { x, y, busy = false, prefs, onPrefs, onAction, onClose }: Props = $props()

  let level = $state<RadialLevel>('root')
  let menu = $state<HTMLDivElement>()
  const items = $derived(radialItems(level, prefs))
  const positions = $derived(ringPositions(items.length))
  // The ring stays where it opened in the page, so that it scrolls with the score.
  const origin = { x: scrollX, y: scrollY }
  const center = $derived.by(() => {
    const point = clampCenter({ x, y }, { width: innerWidth, height: innerHeight }, items.length)
    return { x: point.x + origin.x, y: point.y + origin.y }
  })

  function choose(item: RadialItem): void {
    if (item.key === 'back') level = 'root'
    else if (item.open) level = item.open
    else if (item.toggle) onPrefs({ ...prefs, where: prefs.where === 'before' ? 'after' : 'before' })
    else if (item.action && !busy) {
      if (item.action.kind === 'insert') onPrefs({ ...prefs, value: item.action.value })
      onAction(item.action)
      // Erasing ends the work on the selection; moving a pitch or inserting goes on from the same place.
      if (item.action.kind === 'delete') onClose()
    }
  }

  // A press outside the ring closes it (a tap on the score then selects again, and reopens it).
  $effect(() => {
    const outside = (event: PointerEvent) => {
      if (menu && !menu.contains(event.target as Node)) onClose()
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
      class:open={!!item.open || item.key === 'back'}
      class:toggle={item.toggle}
      class:current={item.current}
      class:danger={item.action?.kind === 'delete'}
      class:word={item.label.length > 2}
      disabled={!!item.action && busy}
      aria-label={item.title}
      title={item.title}
      data-key={item.key}
      style:transform="translate({positions[index].x}px, {positions[index].y}px)"
      onclick={() => choose(item)}
    >
      <span class="label">{item.label}</span>
      {#if item.detail}<span class="detail">{item.detail}</span>{/if}
    </button>
  {/each}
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

  button {
    position: absolute;
    left: calc(var(--size) / -2);
    top: calc(var(--size) / -2);
    width: var(--size);
    height: var(--size);
    border-radius: 50%;
    border: 1px solid var(--border);
    background: var(--surface);
    color: var(--text);
    box-shadow: 0 2px 8px rgb(0 0 0 / 0.18);
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 1px;
    padding: 0;
    cursor: pointer;
    pointer-events: auto;
    touch-action: manipulation;
    user-select: none;
    -webkit-user-select: none;
    font: inherit;
    line-height: 1.05;
    animation: appear 0.12s ease-out;
  }

  button:hover:not(:disabled),
  button:focus-visible {
    border-color: var(--accent);
  }

  button:active:not(:disabled) {
    background: var(--accent);
    color: var(--accent-text);
  }

  button.open {
    background: var(--panel);
  }

  button.toggle {
    border-style: dashed;
    border-color: var(--accent);
    color: var(--accent);
  }

  button.current {
    border: 2px solid var(--accent);
  }

  button.danger {
    color: var(--danger);
  }

  button:disabled {
    opacity: 0.45;
    cursor: default;
  }

  .label {
    font-size: 1.05rem;
    font-weight: 600;
  }

  button.word .label {
    font-size: 0.74rem;
  }

  .detail {
    font-size: 0.68rem;
    color: inherit;
    opacity: 0.85;
  }

  @keyframes appear {
    from {
      opacity: 0;
      scale: 0.6;
    }
  }
</style>
