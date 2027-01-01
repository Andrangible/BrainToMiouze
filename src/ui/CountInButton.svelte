<script lang="ts">
  import { tappedTempo } from '../audio/beat'
  import { clampTempo, MAX_TEMPO, MIN_TEMPO, type RecordingSettings } from './settings'

  // Next to ⏺: a click turns the count-in on or off; a right click or a long press opens the tempo
  // (also the metronome during the take). The tempo is also the one of « Écouter », count-in or not.
  // Every change is saved at once.

  interface Props {
    countIn: boolean
    tempo: number
    metronome: boolean
    disabled?: boolean
    onChange: (patch: Partial<Pick<RecordingSettings, 'countIn' | 'tempo' | 'metronome'>>) => void
  }

  let { countIn, tempo, metronome, disabled = false, onChange }: Props = $props()

  /** A press held this long opens the tempo (Safari on iOS has no context menu on a long press). */
  const LONG_PRESS_MS = 500

  let open = $state(false)
  let wrapper: HTMLElement | undefined = $state()
  let button: HTMLButtonElement | undefined = $state()
  let pressTimer: ReturnType<typeof setTimeout> | undefined
  /** The click that ends a long press does not toggle the count-in. */
  let longPressed = false
  let taps: number[] = []

  const title = $derived(
    `Tempo de l’écoute et du décompte : ♩ = ${tempo}, ${countIn ? 'avec' : 'sans'} décompte. Clic : décompte ; clic droit ou appui long : changer le tempo`,
  )

  function openPanel(): void {
    taps = []
    open = true
  }

  function close(focus = false): void {
    open = false
    if (focus) button?.focus()
  }

  function pointerdown(event: PointerEvent): void {
    if (event.button !== 0 || disabled) return
    longPressed = false
    clearTimeout(pressTimer)
    pressTimer = setTimeout(() => {
      longPressed = true
      openPanel()
    }, LONG_PRESS_MS)
  }

  function release(): void {
    clearTimeout(pressTimer)
  }

  function click(): void {
    if (longPressed) {
      longPressed = false
      return
    }
    onChange({ countIn: !countIn })
  }

  function contextmenu(event: MouseEvent): void {
    event.preventDefault()
    clearTimeout(pressTimer)
    if (disabled) return
    // Android fires it during a long press: the click that may follow must not toggle.
    if ((event as Partial<PointerEvent>).pointerType === 'touch') longPressed = true
    openPanel()
  }

  function setTempo(value: number): void {
    onChange({ tempo: clampTempo(value) })
  }

  function tap(): void {
    const now = performance.now()
    taps = [...taps, now].slice(-8)
    const tapped = tappedTempo(taps)
    if (tapped !== undefined) setTempo(tapped)
  }

  function outside(event: PointerEvent): void {
    if (open && wrapper && !wrapper.contains(event.target as Node)) close()
  }

  function keydown(event: KeyboardEvent): void {
    if (open && event.key === 'Escape') {
      event.preventDefault()
      close(true)
    }
  }
</script>

<svelte:window onpointerdown={outside} onkeydown={keydown} />

<span class="count-in" bind:this={wrapper}>
  <button
    bind:this={button}
    type="button"
    class="toggle"
    class:on={countIn}
    aria-label="Décompte"
    aria-pressed={countIn}
    aria-haspopup="dialog"
    aria-expanded={open}
    {title}
    {disabled}
    data-testid="count-in"
    onclick={click}
    oncontextmenu={contextmenu}
    onpointerdown={pointerdown}
    onpointerup={release}
    onpointerleave={release}
    onpointercancel={release}
  >
    <span class="note" aria-hidden="true">♩</span><span class="value">{tempo}</span>
  </button>
  {#if open}
    <div class="panel" role="dialog" aria-label="Tempo" data-testid="tempo-panel">
      <div class="tempo">
        <button type="button" aria-label="Plus lent" onclick={() => setTempo(tempo - 1)}>−</button>
        <label>
          <span class="note" aria-hidden="true">♩</span> =
          <input
            type="number"
            aria-label="Tempo"
            min={MIN_TEMPO}
            max={MAX_TEMPO}
            value={tempo}
            onchange={(event) => setTempo(Number(event.currentTarget.value))}
          />
        </label>
        <button type="button" aria-label="Plus vite" onclick={() => setTempo(tempo + 1)}>+</button>
      </div>
      <input
        type="range"
        aria-label="Tempo (curseur)"
        min={MIN_TEMPO}
        max={MAX_TEMPO}
        value={tempo}
        oninput={(event) => setTempo(Number(event.currentTarget.value))}
      />
      <p class="help">Pour écouter la partition, le décompte et le métronome.</p>
      <button type="button" class="tap" onclick={tap}>Taper le tempo</button>
      <label class="check">
        <input
          type="checkbox"
          checked={countIn}
          onchange={(event) => onChange({ countIn: event.currentTarget.checked })}
        />
        Décompte d’une mesure avant de jouer
      </label>
      <label class="check">
        <input
          type="checkbox"
          checked={metronome}
          disabled={!countIn}
          onchange={(event) => onChange({ metronome: event.currentTarget.checked })}
        />
        Métronome pendant la prise (avec des écouteurs)
      </label>
      <p class="help">Sans écouteurs, suivez les temps qui s’allument pendant la prise.</p>
      <button type="button" class="close" onclick={() => close(true)}>Fermer</button>
    </div>
  {/if}
</span>

<style>
  .count-in {
    position: relative;
    display: inline-flex;
  }

  button {
    border-radius: 10px;
    cursor: pointer;
    font: inherit;
  }

  button:disabled {
    opacity: 0.5;
    cursor: default;
  }

  .toggle {
    display: inline-flex;
    align-items: baseline;
    justify-content: center;
    gap: 1px;
    padding: 10px 8px;
    background: var(--panel);
    color: var(--muted);
    border: 1px solid var(--border);
    font-size: 0.85rem;
    /* A long press opens the tempo, not the selection or the browser's callout. */
    -webkit-touch-callout: none;
    user-select: none;
    touch-action: manipulation;
  }

  .toggle.on {
    color: var(--accent);
    border-color: var(--accent);
    font-weight: 600;
  }

  .note {
    font-size: 1.35em;
    line-height: 0.8;
  }

  .toggle .value {
    font-variant-numeric: tabular-nums;
  }

  .panel {
    position: absolute;
    bottom: calc(100% + 8px);
    left: 0;
    z-index: 10;
    display: flex;
    flex-direction: column;
    gap: 8px;
    width: min(260px, 80vw);
    padding: 12px;
    border: 1px solid var(--border);
    border-radius: 12px;
    background: var(--bg);
    box-shadow: 0 6px 24px rgb(0 0 0 / 0.18);
    font-size: 0.9rem;
  }

  .tempo {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }

  .tempo button,
  .tap,
  .close {
    padding: 6px 12px;
    background: var(--panel);
    color: var(--text);
    border: 1px solid var(--border);
  }

  .tempo button {
    min-width: 2.4em;
    font-size: 1.1rem;
  }

  .tempo label {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-weight: 600;
  }

  .tempo input {
    width: 4em;
    font: inherit;
    padding: 4px 6px;
    border: 1px solid var(--border);
    border-radius: 6px;
    background: var(--panel);
    color: var(--text);
    text-align: center;
  }

  .tap {
    touch-action: manipulation;
  }

  .check {
    display: flex;
    gap: 6px;
    align-items: flex-start;
  }

  .help {
    margin: 0;
    color: var(--muted);
    font-size: 0.8rem;
  }

  .close {
    align-self: flex-end;
  }

  @media (max-width: 600px) {
    /* The note above the tempo: the command input keeps its width. */
    .toggle {
      flex-direction: column;
      align-items: center;
      gap: 2px;
      padding: 4px 5px;
      font-size: 0.7rem;
    }
  }
</style>
