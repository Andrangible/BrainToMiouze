<script lang="ts" module>
  import type { VersionChanges } from '../session/versions'

  /** `here`: this device's version goes on; `online`: the other one; `both`: two scores from now on. */
  export type ConflictChoice = 'here' | 'online' | 'both'

  export interface ConflictVersion extends VersionChanges {
    device: string
    /** ISO time of its last change. */
    at: string
  }

  export interface ConflictView {
    title: string
    here: ConflictVersion
    online: ConflictVersion
    /** Measures that differ between the two. */
    differing?: { from: number; to: number }
  }
</script>

<script lang="ts">
  import { lockPageScroll } from './scrollLock'

  interface Props {
    /** The versions to choose from; undefined: closed. */
    view?: ConflictView
    /** Applies the choice; the window closes when `view` goes away. */
    onChoose: (choice: ConflictChoice) => Promise<void>
    onLater: () => void
  }

  let { view, onChoose, onLater }: Props = $props()

  let dialog: HTMLDialogElement
  let unlockScroll: (() => void) | undefined
  let busy = $state(false)
  let error = $state<string | undefined>()

  $effect(() => {
    if (view && !dialog.open) {
      error = undefined
      dialog.showModal()
      unlockScroll ??= lockPageScroll()
    } else if (!view && dialog.open) dialog.close()
  })
  $effect(() => () => unlockScroll?.())

  function closed(): void {
    unlockScroll?.()
    unlockScroll = undefined
    // Closed by the person (Échap, back on a phone), not because the choice was made.
    if (view && !busy) onLater()
  }

  async function choose(choice: ConflictChoice): Promise<void> {
    busy = true
    error = undefined
    try {
      await onChoose(choice)
    } catch (problem) {
      error = problem instanceof Error ? problem.message : String(problem)
    } finally {
      busy = false
    }
  }

  const SHOWN = 4
  const when = (iso: string) => {
    const date = new Date(iso)
    return Number.isNaN(date.getTime())
      ? 'date inconnue'
      : date.toLocaleString('fr-FR', {
          weekday: 'short',
          day: 'numeric',
          month: 'short',
          hour: '2-digit',
          minute: '2-digit',
        })
  }
  const measures = ({ from, to }: { from: number; to: number }) =>
    from === to ? `à la mesure ${from}` : `entre les mesures ${from} et ${to}`
  const plural = (count: number, word: string) => `${count} ${word}${count > 1 ? 's' : ''}`
  const newest = (view: ConflictView) => (view.here.at >= view.online.at ? 'here' : 'online')
</script>

{#snippet version(key: 'here' | 'online', value: ConflictVersion, other: ConflictVersion)}
  <section class="version" data-testid={`conflict-${key}`} aria-labelledby={`conflict-${key}-name`}>
    <h3 id={`conflict-${key}-name`}>
      {value.device}
      {#if key === 'here'}<span class="tag">cet appareil</span>{/if}
    </h3>
    <p class="when">
      Modifiée {when(value.at)}{view && newest(view) === key ? ' · la plus récente' : ''}
    </p>
    {#if value.title !== other.title}<p>Titre : « {value.title} »</p>{/if}
    {#if value.commands.length > 0}
      <p>
        {plural(value.commands.length, 'changement')} de son côté{value.measures ? `, ${measures(value.measures)}` : ''} :
      </p>
      <ul>
        {#if value.commands.length > SHOWN}<li class="muted">… {value.commands.length - SHOWN} de plus avant</li>{/if}
        {#each value.commands.slice(-SHOWN) as command, i (i)}<li>{command}</li>{/each}
      </ul>
    {:else}
      <p class="muted">Aucune commande que l’autre n’a pas.</p>
    {/if}
    <p class="muted">{plural(value.staves, 'portée')}, {plural(value.total, 'mesure')}</p>
    <button type="button" disabled={busy} onclick={() => choose(key)}>
      {key === 'here' ? 'Garder celle de cet appareil' : 'Garder l’autre'}
    </button>
  </section>
{/snippet}

<dialog
  bind:this={dialog}
  onclose={closed}
  oncancel={(event) => busy && event.preventDefault()}
  aria-labelledby="conflict-title"
  data-testid="conflict-dialog"
>
  {#if view}
    <div class="content">
      <header>
        <h2 id="conflict-title">Quelle version de « {view.title} » garder ?</h2>
        <p class="muted">
          Elle a changé sur deux appareils{view.differing
            ? ` ; les deux versions diffèrent ${measures(view.differing)}`
            : ''}. Rien n’est perdu : la version non choisie reste dans « Mes partitions », comme une partition à part.
        </p>
      </header>
      <div class="versions">
        {@render version('here', view.here, view.online)}
        {@render version('online', view.online, view.here)}
      </div>
      <footer>
        {#if error}<p class="error" role="alert">{error}</p>{/if}
        <p class="muted">
          Les deux : elles deviennent deux partitions, et vous continuez ici sur celle de cet appareil.
        </p>
        <div class="buttons">
          <button type="button" class="secondary" disabled={busy} onclick={onLater}>Plus tard</button>
          <button type="button" class="secondary" disabled={busy} onclick={() => choose('both')}>
            Garder les deux
          </button>
        </div>
      </footer>
    </div>
  {/if}
</dialog>

<style>
  dialog {
    width: min(680px, calc(100vw - 24px));
    max-height: min(85vh, 85dvh);
    border: 1px solid var(--border);
    border-radius: 12px;
    padding: 0;
    background: var(--panel);
    color: var(--text);
    overflow: hidden;
    overscroll-behavior: contain;
  }

  dialog[open] {
    display: flex;
  }

  dialog::backdrop {
    background: rgb(0 0 0 / 0.4);
  }

  .content {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }

  header,
  footer {
    flex: none;
    padding: 16px 20px;
  }

  header {
    padding-bottom: 8px;
  }

  footer {
    border-top: 1px solid var(--border);
    padding-top: 10px;
  }

  h2,
  h3,
  p {
    margin: 0;
  }

  h2 {
    font-size: 1.15rem;
    margin-bottom: 6px;
    overflow-wrap: anywhere;
  }

  h3 {
    font-size: 1rem;
    overflow-wrap: anywhere;
  }

  .tag {
    margin-left: 4px;
    font-size: 0.75rem;
    color: var(--accent);
  }

  .versions {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    overscroll-behavior: contain;
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 12px;
    padding: 8px 20px 16px;
  }

  .version {
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 12px;
    border: 1px solid var(--border);
    border-radius: 10px;
    background: var(--bg);
    font-size: 0.9rem;
  }

  .version button {
    margin-top: auto;
  }

  ul {
    list-style: none;
    margin: 0;
    padding: 0;
  }

  li {
    overflow-wrap: anywhere;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }

  li::before {
    content: '– ';
  }

  .muted,
  .when {
    color: var(--muted);
    font-size: 0.85rem;
  }

  .error {
    color: var(--danger);
    font-size: 0.85rem;
  }

  .buttons {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
    margin-top: 10px;
  }

  button {
    min-height: 44px;
    padding: 8px 14px;
    border: none;
    border-radius: 8px;
    background: var(--accent);
    color: var(--accent-text);
    cursor: pointer;
    font: inherit;
  }

  button.secondary {
    background: transparent;
    color: var(--text);
    border: 1px solid var(--border);
  }

  button:disabled {
    opacity: 0.6;
    cursor: default;
  }

  /* Too low for fixed bars (a phone on its side): everything scrolls. */
  @media (max-height: 480px) {
    .content {
      overflow-y: auto;
    }

    .versions {
      flex: none;
      overflow: visible;
    }
  }

  /* Phone: one version above the other. */
  @media (max-width: 600px) {
    .versions {
      grid-template-columns: 1fr;
      padding: 8px 16px 12px;
    }

    header,
    footer {
      padding-left: 16px;
      padding-right: 16px;
    }

    .buttons button {
      flex: 1;
    }
  }
</style>
