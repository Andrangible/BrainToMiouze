<script lang="ts">
  import { CLAUDE_PRICES } from '../agent/cost'
  import type { QuickModel } from './settings'

  // In the toolbar: the model in use, and the others one tap away. Applied and saved at once.

  interface Props {
    models: QuickModel[]
    disabled?: boolean
    onChoose: (model: QuickModel) => void
    onSettings: () => void
  }

  let { models, disabled = false, onChoose, onSettings }: Props = $props()
  let open = $state(false)
  let wrapper: HTMLElement | undefined = $state()
  let button: HTMLButtonElement | undefined = $state()

  const current = $derived(models.find((model) => model.current))
  const name = $derived(current?.label ?? 'à choisir')
  /** « Haiku » where the toolbar is narrow. */
  const [family, version] = $derived.by(() => {
    const at = current?.kind === 'claude' ? name.indexOf(' ') : -1
    return at < 0 ? [name, ''] : [name.slice(0, at), name.slice(at)]
  })
  const price = ({ kind, model }: QuickModel) => {
    const prices = kind === 'claude' ? CLAUDE_PRICES[model] : undefined
    return prices && prices.slice(0, 2).map((value) => `${value.toLocaleString('fr-FR')} $`)
  }

  function choose(model: QuickModel): void {
    open = false
    button?.focus()
    if (!model.current) onChoose(model)
  }
</script>

<svelte:window
  onpointerdown={(event) => {
    if (open && wrapper && !wrapper.contains(event.target as Node)) open = false
  }}
  onkeydown={(event) => {
    if (!open || event.key !== 'Escape') return
    open = false
    button?.focus()
  }}
/>

<div class="model" bind:this={wrapper}>
  <button
    bind:this={button}
    type="button"
    class="toggle"
    aria-label={`Modèle : ${name}`}
    title={`Modèle : ${name}. Changer de modèle (Alt+M : le suivant)`}
    aria-haspopup="menu"
    aria-expanded={open}
    {disabled}
    data-testid="model-button"
    onclick={() => (open = !open)}
  >
    <span class="name">{family}<span class="version">{version}</span></span>
    <span aria-hidden="true">▾</span>
  </button>
  {#if open}
    <div class="items" role="menu" aria-label="Modèle des prochaines commandes">
      {#each models as model (`${model.kind} ${model.model}`)}
        <button type="button" role="menuitemradio" aria-checked={model.current} onclick={() => choose(model)}>
          <span class="check" aria-hidden="true">{model.current ? '✓' : ''}</span>
          <span>{model.label}</span>
          {#if price(model)}
            <span class="price" title="Prix en dollars US par million de jetons envoyés, puis reçus">
              {price(model)!.join(' / ')}
            </span>
          {/if}
        </button>
      {/each}
      <hr />
      <button
        type="button"
        role="menuitem"
        onclick={() => {
          open = false
          onSettings()
        }}
      >
        <span class="check"></span>
        <span>Autres modèles…</span>
      </button>
    </div>
  {/if}
</div>

<style>
  .model {
    position: relative;
    min-width: 0;
  }

  button {
    font: inherit;
    font-size: 0.9rem;
    color: var(--text);
    background: transparent;
    cursor: pointer;
  }

  button:disabled {
    opacity: 0.5;
    cursor: default;
  }

  .toggle {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    height: 36px;
    max-width: 160px;
    padding: 0 10px;
    border: 1px solid var(--border);
    border-radius: 8px;
  }

  .name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .version {
    white-space: pre;
  }

  .items {
    position: absolute;
    left: 0;
    top: calc(100% + 4px);
    z-index: 5;
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 230px;
    padding: 6px;
    border: 1px solid var(--border);
    border-radius: 10px;
    background: var(--panel);
    box-shadow: 0 6px 20px rgb(0 0 0 / 0.15);
  }

  .items button {
    display: flex;
    align-items: baseline;
    gap: 8px;
    padding: 9px 10px;
    border: none;
    border-radius: 8px;
    text-align: left;
  }

  .items button:hover {
    background: var(--bg);
  }

  .check {
    width: 1em;
    color: var(--accent);
  }

  .price {
    margin-left: auto;
    color: var(--muted);
    font-size: 0.8rem;
    white-space: nowrap;
  }

  hr {
    width: 100%;
    margin: 2px 0;
    border: none;
    border-top: 1px solid var(--border);
  }

  /* Phone: the whole toolbar stays on one row. */
  @media (max-width: 700px) {
    .toggle {
      max-width: 30vw;
      gap: 2px;
      padding: 0 6px;
      font-size: 0.8rem;
    }

    .version {
      display: none;
    }
  }
</style>
